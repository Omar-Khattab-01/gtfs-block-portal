#!/usr/bin/env python3
"""Local Route & Block Distance preview. Rebuild snapshots with build.py."""
import argparse
from http.server import SimpleHTTPRequestHandler,ThreadingHTTPServer
import json
import mimetypes
from pathlib import Path
import subprocess
import sys

ROOT=Path(__file__).resolve().parent
mimetypes.add_type('text/javascript','.mjs')
class Handler(SimpleHTTPRequestHandler):
    def __init__(self,*args,**kwargs):super().__init__(*args,directory=str(ROOT/'dist'),**kwargs)
    def reply(self,data,status=200):
        body=json.dumps(data).encode();self.send_response(status);self.send_header('Content-Type','application/json');self.send_header('Cache-Control','no-store');self.send_header('Content-Length',str(len(body)));self.end_headers();self.wfile.write(body)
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
