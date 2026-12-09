#!/usr/bin/env python3
"""Local Route & Block Distance preview. Rebuild snapshots with build.py."""
import argparse
from http.server import SimpleHTTPRequestHandler,ThreadingHTTPServer
import json
import mimetypes
import os
import urllib.request
import urllib.parse
import urllib.error
from pathlib import Path
import subprocess
import sys

ROOT=Path(__file__).resolve().parent
mimetypes.add_type('text/javascript','.mjs')
class Handler(SimpleHTTPRequestHandler):
    def __init__(self,*args,**kwargs):super().__init__(*args,directory=str(ROOT/'dist'),**kwargs)
    def reply(self,data,status=200):
        body=json.dumps(data).encode();self.send_response(status);self.send_header('Content-Type','application/json');self.send_header('Cache-Control','no-store');self.send_header('Content-Length',str(len(body)));self.end_headers();self.wfile.write(body)
    def do_GET(self):
        parsed=urllib.parse.urlparse(self.path)
        if parsed.path in ('/api/live','/api/vehicles','/api/route-profile'):
            source=os.environ.get('LIVE_WORKER_URL','')
            if source!='https://route-block-live.okhattabom.workers.dev':
                return self.reply({'configured':False,'error':'Live connection is not configured in this local preview.'},503)
            date=urllib.parse.parse_qs(parsed.query).get('date',[''])[0]
            try:
                incoming=urllib.parse.parse_qs(parsed.query)
                keys=['id'] if parsed.path=='/api/route-profile' else ['date','start','end','vehicle','cursor'] if parsed.path=='/api/vehicles' else ['date']
                endpoint={'/api/live':'/live?','/api/vehicles':'/vehicles?','/api/route-profile':'/profile?'}[parsed.path]+urllib.parse.urlencode({key:incoming[key][0] for key in keys if key in incoming})
                with urllib.request.urlopen(urllib.request.Request(source+endpoint,headers={'User-Agent':'RouteBlockDistance/1.0','Accept':'application/json'}),timeout=20) as response:
                    return self.reply(json.load(response))
            except Exception:
                return self.reply({'error':'Live observations are temporarily unavailable'},503)
        return super().do_GET()
    def end_headers(self):
        if self.path.startswith('/data/manifest.json'):self.send_header('Cache-Control','no-store')
        policy=next(line.strip().split(': ',1)[1] for line in (ROOT/'web'/'_headers').read_text().splitlines() if line.strip().startswith('Content-Security-Policy:'))
        self.send_header('Content-Security-Policy',policy)
        self.send_header('Referrer-Policy','strict-origin-when-cross-origin')
        self.send_header('X-Content-Type-Options','nosniff');super().end_headers()
    def do_POST(self):
        return self.reply({'error':'Not available'},410)

if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--port',type=int,default=8770);args=parser.parse_args()
    if not (ROOT/'dist'/'data'/'manifest.json').exists():
        subprocess.run([sys.executable,str(ROOT/'build.py')],check=True)
    server=ThreadingHTTPServer(('127.0.0.1',args.port),Handler)
    print(f'Route & Block Distance: http://127.0.0.1:{args.port}',flush=True)
    try:server.serve_forever()
    except KeyboardInterrupt:pass
    finally:server.server_close()
