"""Read-only GTFS analytics. Python standard library only."""
from __future__ import annotations
import csv
import datetime as dt
import hashlib
import io
import itertools
import json
import math
from pathlib import Path
import re
import sqlite3
import statistics
import time
import zipfile

SCHEMA_VERSION = 2
WEEKDAYS = ('monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday')


def seconds(value):
    if not re.fullmatch(r'\d+:[0-5]\d:[0-5]\d', value or ''):
        return None
    h, m, s = map(int, value.split(':'))
    return h * 3600 + m * 60 + s


def number(value):
    try:
        n = float(value)
        return n if math.isfinite(n) and n >= 0 else None
    except (ValueError, TypeError):
        return None


def haversine(a, b):
    lat1, lon1, lat2, lon2 = map(math.radians, (*a, *b))
    k = math.sin((lat2-lat1)/2)**2 + math.cos(lat1)*math.cos(lat2)*math.sin((lon2-lon1)/2)**2
    return 6371000 * 2 * math.asin(min(1, math.sqrt(k)))


def summarize_stop_times(rows, units):
    issues = []
    try:
        if any(not re.fullmatch(r'\d+', r.get('stop_sequence', '')) for r in rows):
            raise ValueError()
        ordered = sorted(rows, key=lambda r: int(r['stop_sequence']))
        if len({int(r['stop_sequence']) for r in ordered}) != len(ordered):
            raise ValueError()
    except ValueError:
        return dict(distance_km=None, raw_distance=None, start=None, end=None, duration_s=None,
                    first_stop='', last_stop='', stop_count=len(rows), issues=['Invalid or duplicate stop_sequence'])
    if len(ordered) < 2:
        issues.append('Fewer than two stop times')
    ds = [number(r.get('shape_dist_traveled')) for r in ordered]
    raw_distance = None
    if not ds or any(d is None for d in ds):
        issues.append('Missing or invalid shape_dist_traveled')
    elif any(b < a for a, b in zip(ds, ds[1:])):
        issues.append('Nonmonotonic shape_dist_traveled')
    elif len(ds) >= 2:
        raw_distance = ds[-1] - ds[0]
        if raw_distance == 0 and len({r.get('stop_id') for r in ordered}) > 1:
            issues.append('Zero cumulative distance across distinct stops; distance unavailable')
            raw_distance = None
    distance = raw_distance * {'meters': .001, 'kilometers': 1}.get(units, 0) if raw_distance is not None and units != 'unknown' else None
    if units == 'unknown':
        issues.append('Distance unit unconfirmed')
    start = seconds(ordered[0].get('departure_time')) if ordered else None
    end = seconds(ordered[-1].get('arrival_time')) if ordered else None
    duration = end-start if start is not None and end is not None and end >= start and len(ordered) >= 2 else None
    if duration is None:
        issues.append('Missing or reversed trip endpoint times')
    # Blank intermediate times are permitted by GTFS; malformed or decreasing supplied times are not.
    previous = None
    for row in ordered:
        for field in ('arrival_time', 'departure_time'):
            raw = row.get(field, '')
            t = seconds(raw)
            if raw and (t is None or (previous is not None and t < previous)):
                if 'Invalid or decreasing stop times' not in issues:
                    issues.append('Invalid or decreasing stop times')
                duration = None
            if t is not None:
                previous = t
    return dict(distance_km=distance, raw_distance=raw_distance, start=start, end=end, duration_s=duration,
                first_stop=ordered[0].get('stop_id', '') if ordered else '',
                last_stop=ordered[-1].get('stop_id', '') if ordered else '', stop_count=len(rows), issues=issues)


def active_services(calendar, exceptions, date):
    day = dt.date.fromisoformat(date)
    compact = day.strftime('%Y%m%d')
    active = {r['service_id'] for r in calendar if r['start_date'] <= compact <= r['end_date'] and r.get(WEEKDAYS[day.weekday()]) == '1'}
    for row in exceptions:
        if row['date'] == compact:
            if row['exception_type'] == '1':
                active.add(row['service_id'])
            elif row['exception_type'] == '2':
                active.discard(row['service_id'])
    return active


def totals(trips):
    return dict(trips=len(trips), distance_km=(sum(t['distance_km'] for t in trips if t['distance_km'] is not None) if not trips or any(t['distance_km'] is not None for t in trips) else None),
                distance_missing=sum(t['distance_km'] is None for t in trips),
                running_s=(sum(t['duration_s'] for t in trips if t['duration_s'] is not None) if not trips or any(t['duration_s'] is not None for t in trips) else None),
                duration_missing=sum(t['duration_s'] is None for t in trips),
                flagged=sum(bool(t['issues']) for t in trips))


def block_summary(block_id, trips):
    ordered = sorted(trips, key=lambda t: (t['start'] is None, t['start'] or 0, t['trip_id']))
    complete = all(t['duration_s'] is not None for t in ordered)
    span = max(t['end'] for t in ordered)-min(t['start'] for t in ordered) if complete and ordered else None
    gaps = []
    overlap = 0
    frontier = None
    for t in ordered:
        if t['duration_s'] is None:
            continue
        if frontier is not None:
            gap = t['start']-frontier
            gaps.append(max(0, gap))
            overlap += max(0, min(frontier, t['end'])-t['start'])
        frontier = max(frontier or t['end'], t['end'])
    base = totals(ordered)
    base.update(block_id=block_id, routes=sorted({t['route_label'] for t in ordered}),
                start=min((t['start'] for t in ordered if t['start'] is not None), default=None),
                end=max((t['end'] for t in ordered if t['end'] is not None), default=None),
                span_s=span, gaps_s=sum(gaps) if complete else None, overlap_s=overlap if complete else None,
                service_ids=sorted({t['service_id'] for t in ordered}))
    return base


class Feed:
    def __init__(self, database):
        self.database = Path(database)
        with self.connect() as c:
            self.meta = json.loads(c.execute('SELECT payload FROM metadata').fetchone()[0])
            self.trips = [json.loads(r[0]) for r in c.execute('SELECT payload FROM trip_summary')]
        self.by_id = {t['trip_id']: t for t in self.trips}

    def connect(self):
        c = sqlite3.connect(f'file:{self.database}?mode=ro', uri=True)
        c.row_factory = sqlite3.Row
        return c

    @classmethod
    def load(cls, archive, cache_dir, units='meters', source=None, progress=lambda s: None):
        if units not in ('meters', 'kilometers', 'unknown'):
            raise ValueError('Choose meters, kilometers, or unknown units')
        archive = Path(archive)
        digest_builder = hashlib.sha256()
        with archive.open('rb') as source_file:
            for chunk in iter(lambda: source_file.read(1024 * 1024), b''):
                digest_builder.update(chunk)
        digest = digest_builder.hexdigest()
        cache_dir = Path(cache_dir)
        cache_dir.mkdir(parents=True, exist_ok=True)
        target = cache_dir / f'{digest}-{units}-v{SCHEMA_VERSION}.sqlite'
        if target.exists():
            cached = cls(target)
            cached.meta['filename'] = archive.name
            if source is not None:
                cached.meta['source'] = source
            return cached
        temp = target.with_suffix('.building')
        temp.unlink(missing_ok=True)
        try:
            cls._build(archive, temp, units, digest, source or {}, progress)
            temp.replace(target)
        except Exception:
            temp.unlink(missing_ok=True)
            raise
        return cls(target)

    @staticmethod
    def _build(archive, target, units, digest, source, progress):
        started = time.monotonic()
        with zipfile.ZipFile(archive) as z, sqlite3.connect(target) as c:
            names = z.namelist()
            if len(names) != len(set(names)):
                raise ValueError('Duplicate ZIP member names are not supported')
            for name in ('trips.txt', 'routes.txt', 'stop_times.txt', 'stops.txt'):
                if name not in names:
                    raise ValueError(f'Missing root-level {name}')
            if sum(i.file_size for i in z.infolist()) > 3_000_000_000:
                raise ValueError('Feed expands beyond the 3 GB local import limit')
            progress('Checking ZIP integrity')
            bad = z.testzip()
            if bad:
                raise ValueError(f'ZIP integrity failure: {bad}')
            def records(name):
                if name not in names:
                    return
                with z.open(name) as f:
                    yield from csv.DictReader(io.TextIOWrapper(f, encoding='utf-8-sig', newline=''))
            progress('Reading routes, trips, stops and calendars')
            routes = {r['route_id']: r for r in records('routes.txt')}
            stops = {r['stop_id']: r for r in records('stops.txt')}
            calendar, exceptions = list(records('calendar.txt')), list(records('calendar_dates.txt'))
            if not calendar and not exceptions:
                raise ValueError('calendar.txt or calendar_dates.txt is required for service-date analytics')
            # Validate calendar dates once, not on every request.
            dates = []
            for r in calendar:
                for k in ('start_date', 'end_date'):
                    dates.append(dt.datetime.strptime(r[k], '%Y%m%d').date().isoformat())
            for r in exceptions:
                dates.append(dt.datetime.strptime(r['date'], '%Y%m%d').date().isoformat())
                if r.get('exception_type') not in ('1', '2'):
                    raise ValueError('Invalid calendar exception_type')
            frequencies = {r['trip_id'] for r in records('frequencies.txt')}
            trips = {}
            for r in records('trips.txt'):
                if r['trip_id'] in trips:
                    raise ValueError('Duplicate trip_id')
                route = routes.get(r['route_id'], {})
                r.update(route_label=route.get('route_short_name') or route.get('route_long_name') or r['route_id'],
                         route_name=route.get('route_long_name', ''), block_id=r.get('block_id', '').strip(),
                         frequency_template=r['trip_id'] in frequencies)
                trips[r['trip_id']] = r
            c.executescript('PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF; CREATE TABLE stop_times (trip_id TEXT, seq INTEGER, payload TEXT); CREATE TABLE trip_summary (payload TEXT); CREATE TABLE metadata (payload TEXT);')
            batch = []
            count = 0
            orphan = 0
            progress('Indexing stop_times; large feeds may take a minute')
            for r in records('stop_times.txt'):
                count += 1
                orphan += r['trip_id'] not in trips
                seq = int(r['stop_sequence']) if re.fullmatch(r'\d+', r.get('stop_sequence', '')) else -1
                batch.append((r['trip_id'], seq, json.dumps(r, separators=(',', ':'))))
                if len(batch) == 10000:
                    c.executemany('INSERT INTO stop_times VALUES (?,?,?)', batch)
                    batch.clear()
            c.executemany('INSERT INTO stop_times VALUES (?,?,?)', batch)
            c.execute('CREATE INDEX stop_times_trip ON stop_times (trip_id, seq)')
            progress(f'Calculating {len(trips):,} trips from {count:,} stop times')
            summaries = []
            ratios = []
            for trip_id, group in itertools.groupby(c.execute('SELECT trip_id,payload FROM stop_times ORDER BY trip_id,seq'), key=lambda r: r[0]):
                rows = [json.loads(r[1]) for r in group]
                if trip_id not in trips:
                    continue
                trip = trips.pop(trip_id)
                metrics = summarize_stop_times(rows, units)
                trip.update(metrics)
                trip.update(first_stop_name=stops.get(trip['first_stop'], {}).get('stop_name', trip['first_stop']),
                            last_stop_name=stops.get(trip['last_stop'], {}).get('stop_name', trip['last_stop']))
                if trip['frequency_template']:
                    trip['issues'].append('Frequency template excluded from scheduled totals')
                if trip['route_id'] not in routes:
                    trip['issues'].append('Missing route metadata')
                if len(ratios) < 500 and metrics['raw_distance'] and not any('sequence' in i for i in metrics['issues']):
                    try:
                        coords = [(float(stops[r['stop_id']]['stop_lat']), float(stops[r['stop_id']]['stop_lon'])) for r in sorted(rows, key=lambda r: int(r['stop_sequence']))]
                        chord = sum(haversine(a, b) for a, b in zip(coords, coords[1:]))
                        if chord > 1000:
                            ratios.append(metrics['raw_distance']/chord)
                    except (KeyError, ValueError):
                        pass
                summaries.append(trip)
            for t in trips.values():
                t.update(summarize_stop_times([], units), first_stop_name='', last_stop_name='')
                summaries.append(t)
            known_services = {r['service_id'] for r in calendar} | {r['service_id'] for r in exceptions if r['exception_type'] == '1'}
            for t in summaries:
                if t['service_id'] not in known_services:
                    t['issues'].append('Undefined service_id; never selected by calendar')
            meta = dict(schema_version=SCHEMA_VERSION, filename=archive.name, sha256=digest, units=units,
                        source=source, imported_at=dt.datetime.now(dt.timezone.utc).isoformat(),
                        agencies=list(records('agency.txt')), feed_info=list(records('feed_info.txt')),
                        calendar=calendar, exceptions=exceptions, coverage_start=min(dates), coverage_end=max(dates),
                        routes=list(routes.values()), trip_count=len(summaries), stop_time_count=count,
                        orphan_stop_times=orphan, frequency_templates=len(frequencies),
                        undefined_service_trips=sum(t['service_id'] not in known_services for t in summaries),
                        quality=totals([t for t in summaries if not t['frequency_template']]),
                        unit_evidence=dict(sample_trips=len(ratios), median_raw_units_per_meter=statistics.median(ratios) if ratios else None,
                                           method='First 500 eligible trips: cumulative distance delta / sum of straight-line distances between successive stop coordinates. Supports plausibility, not an authoritative unit declaration.'),
                        zip_integrity='passed', archive_modified=False, import_seconds=round(time.monotonic()-started, 2))
            c.executemany('INSERT INTO trip_summary VALUES (?)', ((json.dumps(t),) for t in summaries))
            c.execute('INSERT INTO metadata VALUES (?)', (json.dumps(meta),))
            progress('Feed ready')

    def public_meta(self):
        return {k:v for k,v in self.meta.items() if k not in ('calendar', 'exceptions')}

    def day(self, date):
        active = active_services(self.meta['calendar'], self.meta['exceptions'], date)
        return [t for t in self.trips if t['service_id'] in active and not t['frequency_template']]

    def query(self, date, view='blocks', route='', search='', quality='all', sort='distance', offset=0, limit=100):
        if view not in ('blocks', 'trips', 'unassigned'):
            raise ValueError('Invalid view')
        all_trips = self.day(date)
        active = active_services(self.meta['calendar'], self.meta['exceptions'], date)
        q = search.casefold().strip()
        def match(t):
            text = ' '.join(str(t.get(k, '')) for k in ('trip_id', 'block_id', 'trip_headsign', 'route_label', 'first_stop_name', 'last_stop_name')).casefold()
            route_match = not route or (t['route_label'] == route[6:] if route.startswith('label:') else t['route_id'] == route)
            return route_match and (not q or q in text)
        if view == 'blocks':
            groups = {}
            for t in all_trips:
                if t['block_id']:
                    groups.setdefault(t['block_id'], []).append(t)
            selected = [ts for ts in groups.values() if any(match(t) for t in ts)]
            if quality == 'flagged':
                selected = [ts for ts in selected if any(t['issues'] for t in ts) or block_summary(ts[0]['block_id'], ts)['overlap_s']]
            rows = [block_summary(ts[0]['block_id'], ts) for ts in selected]
            included = [t for ts in selected for t in ts]
        else:
            included = [t for t in all_trips if match(t) and (view != 'unassigned' or not t['block_id']) and (quality != 'flagged' or t['issues'])]
            rows = included[:]
        if sort == 'distance':
            rows.sort(key=lambda r: (r.get('distance_km') is None, -(r.get('distance_km') or 0), r.get('block_id') or r.get('trip_id')))
        elif sort == 'start':
            rows.sort(key=lambda r: (r['start'] is None, r['start'] or 0, r.get('block_id') or r.get('trip_id')))
        elif sort == 'id':
            rows.sort(key=lambda r: r.get('block_id', '') if view == 'blocks' else r['trip_id'])
        else:
            raise ValueError('Invalid sort')
        exceptions = [r for r in self.meta['exceptions'] if r['date'] == date.replace('-', '')]
        return dict(date=date, view=view, rows=rows[offset:offset+limit] if limit else rows, total=len(rows),
                    totals=totals(included), active_services=sorted(active),
                    exceptions=exceptions, unassigned_trips=sum(not t['block_id'] for t in all_trips),
                    frequency_templates_excluded=sum(t['service_id'] in active and t['frequency_template'] for t in self.trips),
                    outside_coverage=not self.meta['coverage_start'] <= date <= self.meta['coverage_end'])

    def block(self, date, block_id):
        trips = sorted((t for t in self.day(date) if t['block_id'] == block_id and block_id), key=lambda t: (t['start'] is None, t['start'] or 0, t['trip_id']))
        return dict(summary=block_summary(block_id, trips), trips=trips)

    def trip(self, trip_id):
        if trip_id not in self.by_id:
            raise ValueError('Trip not found')
        with self.connect() as c:
            rows = [json.loads(r[0]) for r in c.execute('SELECT payload FROM stop_times WHERE trip_id=? ORDER BY seq', (trip_id,))]
        return dict(trip=self.by_id[trip_id], stop_times=rows)
