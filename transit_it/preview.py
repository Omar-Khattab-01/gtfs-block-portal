#!/usr/bin/env python3
"""Local Transit IT preview. Fetch now rebuilds from OC Transpo's official URL."""
import argparse
from http.server import SimpleHTTPRequestHandler,ThreadingHTTPServer
import json
import mimetypes
from pathlib import Path
import subprocess
import sys
import threading
import urllib.parse

ROOT=Path(__file__).resolve().parent
mimetypes.add_type('text/javascript','.mjs')
LOCK=threading.Lock()
STATUS={'busy':False,'error':None}

class Handler(SimpleHTTPRequestHandler):
    def __init__(self,*args,**kwargs):super().__init__(*args,directory=str(ROOT/'dist'),**kwargs)
    def reply(self,data,status=200):
        body=json.dumps(data).encode();self.send_response(status);self.send_header('Content-Type','application/json');self.send_header('Cache-Control','no-store');self.send_header('Content-Length',str(len(body)));self.end_headers();self.wfile.write(body)
    def do_GET(self):
        if urllib.parse.urlparse(self.path).path=='/api/refresh':
            return self.reply(dict(configured=True,daily_enabled=False,message='Local preview; daily schedule connects on Cloudflare.',**STATUS))
        return super().do_GET()
    def end_headers(self):
        if self.path.startswith('/data/manifest.json'):self.send_header('Cache-Control','no-store')
        self.send_header('X-Content-Type-Options','nosniff');super().end_headers()
    def do_POST(self):
        if self.path!='/api/refresh':return self.reply({'error':'Not found'},404)
        origin=self.headers.get('Origin')
        if self.headers.get('X-Portal-Request')!='1' or (origin and origin!='http://'+self.headers.get('Host','')):
            return self.reply({'error':'Use the portal refresh button'},403)
        if not LOCK.acquire(blocking=False):return self.reply({'error':'A refresh is already running'},409)
        STATUS.update(busy=True,error=None)
        def rebuild():
            try:
                subprocess.run([sys.executable,str(ROOT/'build.py')],check=True,cwd=ROOT.parent)
            except Exception as e:STATUS['error']=str(e)
            finally:STATUS['busy']=False;LOCK.release()
        threading.Thread(target=rebuild,daemon=True).start()
        return self.reply({'accepted':True},202)

if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--port',type=int,default=8770);args=parser.parse_args()
    if not (ROOT/'dist'/'data'/'manifest.json').exists():
        subprocess.run([sys.executable,str(ROOT/'build.py')],check=True)
    server=ThreadingHTTPServer(('127.0.0.1',args.port),Handler)
    print(f'Transit IT Portal: http://127.0.0.1:{args.port}',flush=True)
    try:server.serve_forever()
    except KeyboardInterrupt:pass
    finally:server.server_close()
