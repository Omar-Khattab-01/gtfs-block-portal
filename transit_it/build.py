#!/usr/bin/env python3
"""Build the Cloudflare portal from a freshly fetched official OC Transpo feed."""
from __future__ import annotations
import argparse
import datetime as dt
import gzip
import hashlib
import itertools
import json
from pathlib import Path
import shutil
import sys

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT.parent))
import app
from engine import Feed

STOP_FIELDS = ('stop_sequence', 'stop_id', 'arrival_time', 'departure_time', 'shape_dist_traveled', 'timepoint')
TRIP_FIELDS = ('trip_id','block_id','service_id','route_id','route_label','route_name','trip_headsign','shape_id',
               'frequency_template','distance_km','raw_distance','start','end','duration_s','first_stop_name','last_stop_name','stop_count','issues')


def compact(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':'), allow_nan=False)


def bucket(trip_id):
    return hashlib.sha256(trip_id.encode()).digest()[0] % 128


def write_snapshot(feed, output):
    """Write derived assets only; never rewrite, extract or repackage the source ZIP."""
    output = Path(output)
    output.mkdir(parents=True, exist_ok=True)
    generated = dt.datetime.now(dt.timezone.utc)
    snapshot = feed.meta['sha256'][:12] + '-' + generated.strftime('%Y%m%dT%H%M%S%f')
    data = output / 'data' / snapshot
    data.mkdir(parents=True)
    services_dir, stops_dir = data / 'services', data / 'stops'
    services_dir.mkdir(); stops_dir.mkdir()
    services = {}
    for trip in feed.trips:
        services.setdefault(trip['service_id'], []).append({k:trip.get(k) for k in TRIP_FIELDS})
    service_index = {}
    for service_id, trips in services.items():
        name = hashlib.sha256(service_id.encode()).hexdigest()[:24] + '.json.gz'
        with gzip.open(services_dir/name, 'wt', encoding='utf-8', compresslevel=6) as f:
            f.write(compact(trips))
        service_index[service_id] = dict(path=f'/data/{snapshot}/services/{name}', trips=len(trips))
    print('Writing stop-time drilldown shards', flush=True)
    writers = [gzip.open(stops_dir/f'{i:02x}.json.gz', 'wt', encoding='utf-8', compresslevel=6) for i in range(128)]
    populated = set()
    try:
        for writer in writers: writer.write('{')
        with feed.connect() as connection:
            rows = connection.execute('SELECT trip_id,payload FROM stop_times ORDER BY trip_id,seq')
            for trip_id, group in itertools.groupby(rows, key=lambda r:r[0]):
                i = bucket(trip_id)
                writer = writers[i]
                if i in populated: writer.write(',')
                populated.add(i)
                writer.write(compact(trip_id)+':[')
                first = True
                for row in group:
                    stop = json.loads(row[1])
                    if not first: writer.write(',')
                    first = False
                    writer.write(compact([stop.get(k, '') for k in STOP_FIELDS]))
                writer.write(']')
        for writer in writers: writer.write('}')
    finally:
        for writer in writers: writer.close()
    meta = feed.public_meta()
    manifest = dict(meta=meta, calendar=feed.meta['calendar'], exceptions=feed.meta['exceptions'],
                    services=service_index, snapshot=snapshot, generated_at=generated.isoformat(),
                    stop_path=f'/data/{snapshot}/stops/', stop_fields=STOP_FIELDS,
                    refresh_schedule=dict(cron='5 0 * * *', timezone='UTC', display='Daily at 00:05 UTC'))
    for source in (ROOT/'web').iterdir():
        if source.is_file(): shutil.copyfile(source, output/source.name)
    # Publish the manifest last so an interrupted local rebuild retains the previous snapshot.
    temporary = output/'data'/'manifest.tmp'
    temporary.write_text(compact(manifest), encoding='utf-8')
    files = [p for p in output.rglob('*') if p.is_file()]
    oversized = [str(p) for p in files if p.stat().st_size > 25*1024*1024]
    if len(files)>20000 or oversized:
        temporary.unlink(missing_ok=True)
        raise ValueError(f'Cloudflare Free asset limit exceeded: files={len(files)}, oversized={oversized}')
    temporary.replace(output/'data'/'manifest.json')
    files = [p for p in output.rglob('*') if p.is_file()]
    report = dict(snapshot=snapshot, files=len(files), total_bytes=sum(p.stat().st_size for p in files),
                  largest_asset_bytes=max(p.stat().st_size for p in files), source_sha256=feed.meta['sha256'],
                  trip_count=feed.meta['trip_count'], stop_time_count=feed.meta['stop_time_count'])
    print(json.dumps(report, indent=2), flush=True)
    return manifest


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output',type=Path,default=ROOT/'dist')
    parser.add_argument('--cache',type=Path,default=ROOT.parent/'data')
    args=parser.parse_args()
    # Production builds always download the official URL; no fixed ZIP input exists.
    app.DATA=args.cache.resolve(); app.DATA.mkdir(parents=True,exist_ok=True)
    print(f'Fetching official feed: {app.OFFICIAL}',flush=True)
    archive=app.download()
    feed=app.load(archive,'meters',lambda message:print(message,flush=True))
    write_snapshot(feed,args.output)

if __name__=='__main__':main()
