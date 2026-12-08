"""Exercise the browser/API contract, uploads, and failed-import retention locally."""
import csv
import http.client
import io
import json
from pathlib import Path
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

import app
from engine import Feed
from test_engine import synthetic_feed


class HTTPIntegration(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp=tempfile.TemporaryDirectory();cls.root=Path(cls.temp.name)
        cls.archive=cls.root/'fixture.zip';synthetic_feed(cls.archive)
        cls.feed=Feed.load(cls.archive,cls.root/'cache','meters')
        cls.old_state,cls.old_data=app.STATE,app.DATA
        app.DATA=cls.root
        class QuietHandler(app.Handler):
            def log_message(self,*args):pass
        try:
            cls.server=app.ThreadingHTTPServer(('127.0.0.1',0),QuietHandler)
        except PermissionError:
            app.STATE,app.DATA=cls.old_state,cls.old_data
            cls.temp.cleanup()
            raise unittest.SkipTest('Loopback binding restricted; rerun with local network permission')
        cls.port=cls.server.server_address[1]
        cls.thread=threading.Thread(target=cls.server.serve_forever,daemon=True);cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown();cls.server.server_close();cls.thread.join()
        app.STATE,app.DATA=cls.old_state,cls.old_data
        cls.temp.cleanup()

    def setUp(self):
        app.STATE=app.State();app.STATE.feed=self.feed

    def request(self,path,method='GET',body=None,headers=None):
        c=http.client.HTTPConnection('127.0.0.1',self.port,timeout=10)
        c.request(method,path,body=body,headers=headers or {})
        r=c.getresponse();status=r.status;data=r.read();response_headers=dict(r.getheaders());c.close()
        return status,data,response_headers

    def wait_ready(self):
        deadline=time.monotonic()+10
        while time.monotonic()<deadline:
            _,data,_=self.request('/api/status');status=json.loads(data)
            if not status['busy']:return status
            time.sleep(.01)
        self.fail('Import did not finish')

    def test_query_drilldown_and_csv(self):
        status,data,_=self.request('/api/query?date=2026-12-08&route=label%3A2')
        result=json.loads(data);self.assertEqual(status,200);self.assertEqual(result['total'],1)
        self.assertEqual(result['rows'][0]['trips'],2)
        status,data,_=self.request('/api/trip?id=t1');self.assertEqual(status,200)
        self.assertEqual(json.loads(data)['trip']['distance_km'],2)
        status,data,headers=self.request('/api/export?date=2026-12-08')
        rows=list(csv.DictReader(io.StringIO(data.decode('utf-8-sig'))))
        self.assertEqual(status,200);self.assertIn('attachment',headers['Content-Disposition'])
        missing=next(r for r in rows if r['block_id']=='b3')
        self.assertEqual(missing['distance_km'],'');self.assertEqual(missing['distance_missing'],'1')

    def test_upload_requires_local_request_header(self):
        status,_,_=self.request('/api/upload?units=meters','POST',self.archive.read_bytes())
        self.assertEqual(status,403)
        status,_,_=self.request('/api/upload','POST',self.archive.read_bytes(),{'X-Portal-Request':'1','Origin':'https://example.org'})
        self.assertEqual(status,403)

    def test_successful_upload_with_unknown_units(self):
        status,_,_=self.request('/api/upload?units=unknown','POST',self.archive.read_bytes(),{'X-Portal-Request':'1'})
        self.assertEqual(status,202);self.assertIsNone(self.wait_ready()['error'])
        self.assertEqual(app.STATE.feed.meta['units'],'unknown')
        self.assertIsNone(app.STATE.feed.by_id['t1']['distance_km'])
        self.assertEqual(json.loads((self.root/'active.json').read_text())['units'],'unknown')

    def test_invalid_zip_preserves_previous_feed(self):
        with patch('traceback.print_exc'):
            status,_,_=self.request('/api/upload?units=meters','POST',b'not a zip',{'X-Portal-Request':'1'})
            self.assertEqual(status,202);self.assertTrue(self.wait_ready()['error'])
        self.assertIs(app.STATE.feed,self.feed)
        self.assertEqual(self.request('/api/meta')[0],200)

    def test_refresh_uses_official_flow(self):
        with patch('app.download',return_value=self.archive):
            status,_,_=self.request('/api/refresh','POST',headers={'X-Portal-Request':'1'})
            self.assertEqual(status,202);self.assertIsNone(self.wait_ready()['error'])
            self.assertEqual(app.STATE.feed.meta['units'],'meters')

    def test_invalid_date_and_static_assets(self):
        self.assertEqual(self.request('/api/query?date=invalid')[0],400)
        status,body,headers=self.request('/')
        self.assertEqual(status,200);self.assertIn(b'Blockwise',body)
        self.assertIn("script-src 'self'",headers['Content-Security-Policy'])
        self.assertEqual(self.request('/engine.py')[0],404)

if __name__=='__main__':unittest.main()
