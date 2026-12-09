import contextlib
import gzip
import io
import json
from pathlib import Path
import sys
import tempfile
import zipfile
import stat
import unittest
ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT));sys.path.insert(0,str(ROOT/'tests'))
from engine import Feed
from test_engine import synthetic_feed
from transit_it.build import write_snapshot,bucket,write_map_assets

class SnapshotTests(unittest.TestCase):
    def test_snapshot_shards_preserve_source_and_drilldown_inputs(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);archive=root/'fixture.zip';synthetic_feed(archive);before=archive.read_bytes()
            feed=Feed.load(archive,root/'cache','meters')
            with contextlib.redirect_stdout(io.StringIO()):manifest=write_snapshot(feed,root/'site',archive)
            self.assertEqual(archive.read_bytes(),before)
            self.assertEqual(manifest['refresh_schedule']['cron'],'5 0 * * *')
            self.assertEqual(manifest['meta']['sha256'],feed.meta['sha256'])
            services=[]
            for entry in manifest['services'].values():
                with gzip.open(root/'site'/entry['path'].lstrip('/'),'rt') as f:services.extend(json.load(f))
            self.assertEqual(len(services),6)
            self.assertEqual(next(t for t in services if t['trip_id']=='t1')['distance_km'],2)
            self.assertEqual(next(t for t in services if t['trip_id']=='t1')['stop_progress'],[[2,500,'A',85800,85800],[10,2500,'B',87000,87000]])
            path=root/'site'/manifest['stop_path'].lstrip('/')/f'{bucket("t1"):02x}.json.gz'
            with gzip.open(path,'rt') as f:stops=json.load(f)['t1']
            self.assertEqual(stops[0][0],'2');self.assertEqual(stops[-1][0],'10')
            self.assertEqual(stops[0][4],'500');self.assertEqual(stops[-1][4],'2500')
            files=[p for p in (root/'site').rglob('*') if p.is_file()]
            self.assertLess(len(files),20000);self.assertTrue(all(p.stat().st_size<25*1024*1024 for p in files))
            self.assertEqual(json.loads((root/'site/data/manifest.json').read_text())['snapshot'],manifest['snapshot'])
            with gzip.open(root/'site'/manifest['maps']['stops'].lstrip('/'),'rt') as f:coordinates=json.load(f)
            self.assertEqual(coordinates['A'],['Alpha',45.0,-75.0])
            self.assertIn('Route &amp; Block Distance',(root/'site/index.html').read_text())
    def test_map_shapes_sort_numeric_sequences_and_reject_bad_coordinates(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);archive=root/'map-fixture.zip'
            files={
                'stops.txt':'stop_id,stop_name,stop_lat,stop_lon\nA,Alpha,45,-75\nB,Bad,NaN,200\n',
                'shapes.txt':'shape_id,shape_pt_sequence,shape_pt_lat,shape_pt_lon\ns1,10,45.2,-75\ns1,2,45.1,-75\nbad,1,999,-75\nbad,2,45,-75\nduplicate,1,45,-75\nduplicate,1,46,-75\nunused,1,45,-75\n'}
            with zipfile.ZipFile(archive,'w') as z:
                for name,content in files.items():
                    info=zipfile.ZipInfo(name);info.create_system=3;info.external_attr=(stat.S_IFREG|0o644)<<16
                    z.writestr(info,content)
            before=archive.read_bytes()
            maps=write_map_assets(archive,root,'test',{'s1','bad','duplicate'})
            with gzip.open(root/'map-stops.json.gz','rt') as f:stops=json.load(f)
            self.assertEqual(stops['A'],['Alpha',45,-75]);self.assertEqual(stops['B'],['Bad',None,None])
            shapes={}
            for path in (root/'shapes').glob('*.gz'):
                with gzip.open(path,'rt') as f:shapes.update(json.load(f))
            self.assertEqual(shapes,{'s1':[[45.1,-75],[45.2,-75]]})
            self.assertEqual(maps['shape_buckets'],64);self.assertEqual(archive.read_bytes(),before)
            with zipfile.ZipFile(archive) as z:self.assertIsNone(z.testzip())
    def test_failed_asset_limit_check_retains_previous_manifest(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);archive=root/'fixture.zip';synthetic_feed(archive);feed=Feed.load(archive,root/'cache')
            with contextlib.redirect_stdout(io.StringIO()):write_snapshot(feed,root/'site',archive)
            old=(root/'site/data/manifest.json').read_bytes()
            with (root/'site/oversized.bin').open('wb') as f:f.truncate(25*1024*1024+1)
            with contextlib.redirect_stdout(io.StringIO()),self.assertRaises(ValueError):write_snapshot(feed,root/'site',archive)
            self.assertEqual((root/'site/data/manifest.json').read_bytes(),old)

if __name__=='__main__':unittest.main()
