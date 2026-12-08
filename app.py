#!/usr/bin/env python3
"""Local GTFS portal, bound to loopback. No third-party packages required."""
from __future__ import annotations
import argparse
import csv
import datetime as dt
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
import json
from pathlib import Path
import threading
import traceback
import urllib.parse
import urllib.request
import uuid

from engine import Feed

ROOT = Path(__file__).resolve().parent
DATA = ROOT / 'data'
STATIC = ROOT / 'static'
OFFICIAL = 'https://oct-gtfs-emasagcnfmcgeham.z01.azurefd.net/public-access/GTFSExport.zip'
MAX_UPLOAD = 200 * 1024 * 1024


def download():
    DATA.mkdir(exist_ok=True)
    path = DATA / f'oc-transpo-{dt.datetime.now(dt.timezone.utc):%Y%m%dT%H%M%SZ}-{uuid.uuid4().hex[:6]}.zip'
    try:
        req = urllib.request.Request(OFFICIAL, headers={'User-Agent': 'GTFS-Block-Portal/1.0'})
        with urllib.request.urlopen(req, timeout=90) as response, path.open('xb') as out:
            size = 0
            while chunk := response.read(1024*1024):
                size += len(chunk)
                if size > MAX_UPLOAD:
                    raise ValueError('Download exceeds 200 MB limit')
                out.write(chunk)
        provenance = dict(url=OFFICIAL, publisher='OC Transpo', retrieved_at=dt.datetime.now(dt.timezone.utc).isoformat(),
                          units_basis='Meters requested by user; inspect the geometric plausibility check in Feed details.')
        path.with_suffix('.source.json').write_text(json.dumps(provenance, indent=2))
        return path
    except Exception:
        path.unlink(missing_ok=True)
        raise


def load(path, units, progress=print):
    provenance_path = path.with_suffix('.source.json')
    provenance = json.loads(provenance_path.read_text()) if provenance_path.exists() else {'type':'local upload', 'units_basis':'Selected by uploader; no universal GTFS distance unit.'}
    return Feed.load(path, DATA / 'cache', units, provenance, progress)


class State:
    feed = None
    status = {'busy': False, 'message':'No feed loaded', 'error': None}
    lock = threading.Lock()

    def activate(self, feed, path, units):
        # No source ZIP is rewritten. A separate SQLite analytics cache is generated.
        tmp = DATA / 'active.tmp'
        tmp.write_text(json.dumps({'archive':str(path.resolve()), 'units':units}))
        tmp.replace(DATA / 'active.json')
        self.feed = feed

    def start(self, work):
        with self.lock:
            if self.status['busy']:
                raise ValueError('A feed import is already running')
            self.status = {'busy':True, 'message':'Starting import', 'error':None}
        def run():
            try:
                path, units = work()
                def progress(message):
                    self.status = {'busy':True, 'message':message, 'error':None}
                feed = load(path, units, progress)
                self.activate(feed, path, units)
                self.status = {'busy':False, 'message':'Feed ready', 'error':None}
            except Exception as e:
                traceback.print_exc()
                self.status = {'busy':False, 'message':'Import failed; previous feed retained', 'error':str(e)}
        threading.Thread(target=run, daemon=True).start()


STATE = State()


def safe_csv(value):
    # Prevent text identifiers from becoming formulas when opened in Excel.
    if isinstance(value, (list, dict)):
        value = json.dumps(value, ensure_ascii=False)
    if isinstance(value, str) and value.startswith(('=', '+', '-', '@', '\t', '\r')):
        return "'" + value
    return value


class Handler(BaseHTTPRequestHandler):
    def send(self, body, status=200, content_type='application/json; charset=utf-8', headers=None):
        if not isinstance(body, bytes):
            body = json.dumps(body, allow_nan=False).encode() if content_type.startswith('application/json') else body.encode()
        self.send_response(status)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Content-Security-Policy', "default-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'")
        if headers:
            for k,v in headers.items():
                self.send_header(k,v)
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        try:
            u = urllib.parse.urlparse(self.path)
            params = {k:v[-1] for k,v in urllib.parse.parse_qs(u.query).items()}
            if u.path == '/api/status':
                return self.send(dict(STATE.status, has_feed=STATE.feed is not None))
            if not u.path.startswith('/api/'):
                files = {'/':('index.html','text/html; charset=utf-8'), '/app.js':('app.js','text/javascript; charset=utf-8'), '/style.css':('style.css','text/css; charset=utf-8')}
                if u.path not in files:
                    return self.send({'error':'Not found'},404)
                name, mime = files[u.path]
                return self.send((STATIC/name).read_bytes(), content_type=mime)
            feed = STATE.feed  # Keep each request on one immutable feed snapshot.
            if feed is None:
                return self.send({'error':'Load a GTFS ZIP to begin'},409)
            if u.path == '/api/meta':
                return self.send(feed.public_meta())
            if u.path == '/api/trip':
                return self.send(feed.trip(params['id']))
            date = params.get('date', dt.date.today().isoformat())
            dt.date.fromisoformat(date)
            if u.path == '/api/block':
                return self.send(feed.block(date, params['id']))
            if u.path in ('/api/query','/api/export'):
                kwargs = dict(date=date, view=params.get('view','blocks'), route=params.get('route',''), search=params.get('search',''), quality=params.get('quality','all'), sort=params.get('sort','distance'))
                if u.path == '/api/query':
                    offset = max(0, int(params.get('offset',0)))
                    limit = max(1, min(500,int(params.get('limit',100))))
                    return self.send(feed.query(**kwargs, offset=offset, limit=limit))
                result = feed.query(**kwargs, limit=0)
                rows = result['rows']
                fields = (['block_id','routes','trips','distance_km','distance_missing','running_s','duration_missing','span_s','gaps_s','overlap_s','start','end','service_ids','flagged'] if kwargs['view'] == 'blocks' else
                          ['trip_id','block_id','service_id','route_id','route_label','trip_headsign','first_stop_name','last_stop_name','distance_km','raw_distance','duration_s','start','end','stop_count','issues'])
                text = io.StringIO(newline='')
                writer = csv.DictWriter(text, fieldnames=['service_date','distance_units_assumption','feed_sha256', *fields], extrasaction='ignore')
                writer.writeheader()
                for row in rows:
                    enriched = dict(row, service_date=date, distance_units_assumption=feed.meta['units'], feed_sha256=feed.meta['sha256'])
                    writer.writerow({k:safe_csv(enriched.get(k)) for k in writer.fieldnames})
                return self.send(text.getvalue().encode('utf-8-sig'), content_type='text/csv; charset=utf-8', headers={'Content-Disposition':f'attachment; filename="gtfs-{kwargs["view"]}-{date}.csv"'})
            return self.send({'error':'Not found'},404)
        except (ValueError, KeyError) as e:
            self.send({'error':str(e)},400)
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception:
            traceback.print_exc()
            self.send({'error':'Unexpected server error; see server log'},500)

    def do_POST(self):
        try:
            # Custom header plus Origin/Host checks reject drive-by cross-site requests.
            if self.headers.get('X-Portal-Request') != '1':
                return self.send({'error':'Missing local portal request header'},403)
            origin = self.headers.get('Origin')
            if origin and origin != 'http://' + self.headers.get('Host',''):
                return self.send({'error':'Cross-origin request rejected'},403)
            u = urllib.parse.urlparse(self.path)
            params = urllib.parse.parse_qs(u.query)
            if u.path == '/api/refresh':
                STATE.start(lambda:(download(),'meters'))
                return self.send({'accepted':True},202)
            if u.path == '/api/upload':
                units = params.get('units',['unknown'])[0]
                if units not in ('unknown','meters','kilometers'):
                    raise ValueError('Invalid distance unit')
                length = int(self.headers.get('Content-Length','0'))
                if not 0 < length <= MAX_UPLOAD:
                    raise ValueError('Choose a ZIP between 1 byte and 200 MB')
                if STATE.status['busy']:
                    raise ValueError('A feed import is already running')
                path = DATA / f'upload-{uuid.uuid4().hex}.zip'
                self.connection.settimeout(120)
                try:
                    with path.open('xb') as f:
                        remaining = length
                        while remaining:
                            chunk = self.rfile.read(min(1024*1024, remaining))
                            if not chunk:
                                raise ValueError('Incomplete upload')
                            f.write(chunk)
                            remaining -= len(chunk)
                    STATE.start(lambda:(path,units))
                except Exception:
                    path.unlink(missing_ok=True)
                    raise
                return self.send({'accepted':True},202)
            return self.send({'error':'Not found'},404)
        except (ValueError, TimeoutError) as e:
            self.send({'error':str(e)},400)
        except Exception:
            traceback.print_exc()
            self.send({'error':'Unable to import; see server log'},500)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port',type=int,default=8765)
    parser.add_argument('--feed',type=Path,help='Read-only GTFS ZIP path')
    parser.add_argument('--units',choices=['meters','kilometers','unknown'],default='meters',help='Unit assumption for --feed (default meters, as requested for OC Transpo)')
    parser.add_argument('--fetch',action='store_true',help='Download current OC Transpo static GTFS before starting')
    parser.add_argument('--import-only',action='store_true')
    args = parser.parse_args()
    DATA.mkdir(exist_ok=True)
    path, units = args.feed, args.units
    if args.fetch:
        print('Downloading current official OC Transpo feed',flush=True)
        path, units = download(), 'meters'
    elif not path and (DATA/'active.json').exists():
        saved = json.loads((DATA/'active.json').read_text())
        path, units = Path(saved['archive']), saved['units']
    if path:
        STATE.activate(load(path,units,lambda s:print(s,flush=True)),path,units)
        STATE.status['message'] = 'Feed ready'
        print(json.dumps(STATE.feed.public_meta(),indent=2),flush=True) if args.import_only else None
    if args.import_only:
        return
    server = ThreadingHTTPServer(('127.0.0.1',args.port),Handler)
    print(f'GTFS Block Portal running at http://127.0.0.1:{args.port}',flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print('\nStopped')
    finally:
        server.server_close()

if __name__ == '__main__':
    main()
