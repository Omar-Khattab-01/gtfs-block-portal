#!/usr/bin/env python3
"""Independent CSV cross-check of a dated live feed against the analytics index."""
import argparse
import collections
import csv
import datetime as dt
import hashlib
import io
import json
import math
from pathlib import Path
import sys
import zipfile
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from engine import Feed


def sha(path):
    h=hashlib.sha256()
    with path.open('rb') as f:
        for chunk in iter(lambda:f.read(1024*1024),b''):h.update(chunk)
    return h.hexdigest()


def run(archive,date):
    before=sha(archive)
    feed=Feed.load(archive,archive.parent/'cache','meters')
    day=dt.date.fromisoformat(date);compact=day.strftime('%Y%m%d')
    with zipfile.ZipFile(archive) as z:
        assert z.testzip() is None
        def read(name):
            if name not in z.namelist():return
            with z.open(name) as f:
                yield from csv.DictReader(io.TextIOWrapper(f,encoding='utf-8-sig',newline=''))
        weekday=('monday','tuesday','wednesday','thursday','friday','saturday','sunday')[day.weekday()]
        services={r['service_id'] for r in read('calendar.txt') if r[weekday]=='1' and r['start_date']<=compact<=r['end_date']}
        for r in read('calendar_dates.txt'):
            if r['date']==compact:
                (services.add if r['exception_type']=='1' else services.discard)(r['service_id'])
        frequency_ids={r['trip_id'] for r in read('frequencies.txt')}
        trips={r['trip_id']:r for r in read('trips.txt') if r['service_id'] in services and r['trip_id'] not in frequency_ids}
        observed=collections.defaultdict(list)
        for r in read('stop_times.txt'):
            if r['trip_id'] in trips:
                observed[r['trip_id']].append((int(r['stop_sequence']),r['arrival_time'],r['departure_time'],float(r['shape_dist_traveled']),r['stop_id']))
        assert set(trips)=={t['trip_id'] for t in feed.day(date)}
        def time_seconds(value):
            h,m,s=map(int,value.split(':'));return h*3600+m*60+s
        block_distances=collections.defaultdict(list)
        known=0;missing=0;running=0
        for trip_id,t in trips.items():
            rows=sorted(observed[trip_id]);first,last=rows[0],rows[-1]
            ds=[r[3] for r in rows]
            unavailable=(any(not math.isfinite(d) or d<0 for d in ds) or any(b<a for a,b in zip(ds,ds[1:])) or (ds[-1]==ds[0] and len({r[4] for r in rows})>1))
            actual=feed.by_id[trip_id]
            if unavailable:
                assert actual['distance_km'] is None
                missing+=1
            else:
                distance=(last[3]-first[3])/1000
                assert math.isclose(actual['distance_km'],distance,abs_tol=1e-8)
                known+=distance
                if t.get('block_id'):block_distances[t['block_id']].append(distance)
            duration=time_seconds(last[1])-time_seconds(first[2])
            assert actual['duration_s']==duration
            running+=duration
        api=feed.query(date,view='trips',limit=0)
        assert math.isclose(api['totals']['distance_km'] or 0,known,abs_tol=1e-7)
        assert api['totals']['running_s']==running
        assert api['totals']['distance_missing']==missing
        blocks=feed.query(date,limit=0)
        for b in blocks['rows']:
            assert math.isclose(b['distance_km'] or 0,sum(block_distances[b['block_id']]),abs_tol=1e-8)
        manifest=[dict(name=i.filename,create_system=i.create_system,external_attr=i.external_attr,crc=i.CRC,size=i.file_size) for i in z.infolist()]
    assert before==sha(archive)==feed.meta['sha256']
    return dict(date=date,sha256=before,trip_count=len(trips),block_count=blocks['total'],unassigned_trips=api['unassigned_trips'],
                known_distance_km=known,distance_unavailable=missing,running_s=running,block_totals=blocks['totals'],
                example_block=feed.block(date,'63-01')['summary'],zip_integrity='passed',source_bytes_unchanged=True,
                archive_metadata_unchanged=True,archive_manifest=manifest)

if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('archive',type=Path);p.add_argument('--date',default='2026-12-08');p.add_argument('--output',type=Path)
    args=p.parse_args();result=run(args.archive.resolve(),args.date);text=json.dumps(result,indent=2)
    if args.output:args.output.write_text(text+'\n')
    print(text)
