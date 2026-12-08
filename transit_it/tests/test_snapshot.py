import contextlib
import gzip
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT));sys.path.insert(0,str(ROOT/'tests'))
from engine import Feed
from test_engine import synthetic_feed
from transit_it.build import write_snapshot,bucket

class SnapshotTests(unittest.TestCase):
    def test_snapshot_shards_preserve_source_and_drilldown_inputs(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);archive=root/'fixture.zip';synthetic_feed(archive);before=archive.read_bytes()
            feed=Feed.load(archive,root/'cache','meters')
            with contextlib.redirect_stdout(io.StringIO()):manifest=write_snapshot(feed,root/'site')
            self.assertEqual(archive.read_bytes(),before)
            self.assertEqual(manifest['refresh_schedule']['cron'],'5 0 * * *')
            self.assertEqual(manifest['meta']['sha256'],feed.meta['sha256'])
            services=[]
            for entry in manifest['services'].values():
                with gzip.open(root/'site'/entry['path'].lstrip('/'),'rt') as f:services.extend(json.load(f))
            self.assertEqual(len(services),6)
            self.assertEqual(next(t for t in services if t['trip_id']=='t1')['distance_km'],2)
            path=root/'site'/manifest['stop_path'].lstrip('/')/f'{bucket("t1"):02x}.json.gz'
            with gzip.open(path,'rt') as f:stops=json.load(f)['t1']
            self.assertEqual(stops[0][0],'2');self.assertEqual(stops[-1][0],'10')
            self.assertEqual(stops[0][4],'500');self.assertEqual(stops[-1][4],'2500')
            files=[p for p in (root/'site').rglob('*') if p.is_file()]
            self.assertLess(len(files),20000);self.assertTrue(all(p.stat().st_size<25*1024*1024 for p in files))
            self.assertEqual(json.loads((root/'site/data/manifest.json').read_text())['snapshot'],manifest['snapshot'])
            self.assertIn('Route &amp; Block Distance',(root/'site/index.html').read_text())
    def test_failed_asset_limit_check_retains_previous_manifest(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);archive=root/'fixture.zip';synthetic_feed(archive);feed=Feed.load(archive,root/'cache')
            with contextlib.redirect_stdout(io.StringIO()):write_snapshot(feed,root/'site')
            old=(root/'site/data/manifest.json').read_bytes()
            with (root/'site/oversized.bin').open('wb') as f:f.truncate(25*1024*1024+1)
            with contextlib.redirect_stdout(io.StringIO()),self.assertRaises(ValueError):write_snapshot(feed,root/'site')
            self.assertEqual((root/'site/data/manifest.json').read_bytes(),old)

if __name__=='__main__':unittest.main()
