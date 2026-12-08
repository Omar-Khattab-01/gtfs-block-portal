import csv
import io
from pathlib import Path
import stat
import tempfile
import unittest
import zipfile
from engine import Feed, block_summary, seconds, summarize_stop_times
from app import safe_csv


def row(seq, distance, arrival='23:50:00', departure=None, stop='A'):
    return dict(stop_sequence=str(seq), shape_dist_traveled=distance, arrival_time=arrival,
                departure_time=departure or arrival, stop_id=stop)


def synthetic_feed(path):
    """Create a NEW test ZIP with explicitly stored Unix 0644 files."""
    files={
      'agency.txt':'agency_id,agency_name,agency_url,agency_timezone\n1,Test Agency,https://example.org,America/Toronto\n',
      'routes.txt':'route_id,route_short_name,route_long_name\nr1,1,First\nr2,2,Second\n',
      'stops.txt':'stop_id,stop_name,stop_lat,stop_lon\nA,Alpha,45,-75\nB,Beta,45.01,-75\n',
      'trips.txt':'route_id,service_id,trip_id,block_id,shape_id\nr1,weekday,t1,b1,s1\nr2,weekday,t2,b1,s1\nr1,sunday,t3,b1,s1\nr1,weekday,t4,,s1\nr1,weekday,frequency,b2,s1\nr1,weekday,nostops,b3,s1\n',
      'calendar.txt':'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nweekday,1,1,1,1,1,0,0,20261201,20261231\nsunday,0,0,0,0,0,0,1,20261201,20261231\n',
      'calendar_dates.txt':'service_id,date,exception_type\nweekday,20261209,2\nsunday,20261209,1\n',
      'frequencies.txt':'trip_id,start_time,end_time,headway_secs\nfrequency,08:00:00,10:00:00,600\n'
    }
    data=io.StringIO(newline='')
    fields=['trip_id','stop_sequence','stop_id','arrival_time','departure_time','shape_dist_traveled']
    writer=csv.DictWriter(data,fieldnames=fields);writer.writeheader()
    for trip,start,end in [('t1','23:50:00','24:10:00'),('t2','24:20:00','24:50:00'),('t3','07:00:00','07:20:00'),('t4','10:00:00','10:20:00'),('frequency','08:00:00','08:20:00')]:
        writer.writerow(dict(trip_id=trip,stop_sequence=10,stop_id='B',arrival_time=end,departure_time=end,shape_dist_traveled='2500'))
        writer.writerow(dict(trip_id=trip,stop_sequence=2,stop_id='A',arrival_time=start,departure_time=start,shape_dist_traveled='500'))
    files['stop_times.txt']=data.getvalue()
    with zipfile.ZipFile(path,'w',compression=zipfile.ZIP_DEFLATED) as z:
        for name,text in files.items():
            info=zipfile.ZipInfo(name);info.create_system=3;info.external_attr=(stat.S_IFREG|0o644)<<16
            z.writestr(info,text)


class Calculations(unittest.TestCase):
    def test_unordered_nonzero_first_distance_and_24_hours(self):
        x=summarize_stop_times([row(10,'2500','24:10:30'),row(2,'500')],'meters')
        self.assertEqual((x['distance_km'],x['duration_s'],x['issues']),(2,1230,[]))

    def test_kilometers_and_unknown(self):
        rows=[row(1,'2'),row(2,'7')]
        self.assertEqual(summarize_stop_times(rows,'kilometers')['distance_km'],5)
        x=summarize_stop_times(rows,'unknown')
        self.assertIsNone(x['distance_km']);self.assertEqual(x['raw_distance'],5)
        self.assertIn('Distance unit unconfirmed',x['issues'])

    def test_missing_invalid_and_nonmonotonic_distance(self):
        for value in ('','NaN','inf','-10','oops'):
            with self.subTest(value=value):
                self.assertIsNone(summarize_stop_times([row(1,'0'),row(2,value)],'meters')['distance_km'])
        x=summarize_stop_times([row(1,'10'),row(2,'5'),row(3,'20')],'meters')
        self.assertIsNone(x['distance_km']);self.assertIn('Nonmonotonic shape_dist_traveled',x['issues'])

    def test_invalid_sequence_or_single_stop(self):
        for rows in ([row(1,'0'),row(1,'10')],[row('oops','0'),row(2,'10')],[row(1,'0')],[]):
            self.assertIsNone(summarize_stop_times(rows,'meters')['distance_km'])
            self.assertIsNone(summarize_stop_times(rows,'meters')['duration_s'])

    def test_missing_reversed_and_malformed_time(self):
        for rows in ([row(1,'0','25:00:00'),row(2,'10','24:00:00')],[row(1,'0',''),row(2,'10','24:00:00')],[row(1,'0'),row(2,'5','23:20:00'),row(3,'10','24:10:00')]):
            self.assertIsNone(summarize_stop_times(rows,'meters')['duration_s'])
        self.assertEqual(seconds('27:01:02'),97262)
        for t in ('24:60:00','-1:00:00','12:00','NaN'):
            self.assertIsNone(seconds(t))

    def test_blank_intermediate_times_are_permitted(self):
        self.assertEqual(summarize_stop_times([row(1,'0','23:00:00'),row(2,'5',''),row(3,'10','24:00:00')],'meters')['duration_s'],3600)

    def test_span_gaps_and_overlap(self):
        def trip(id,start,end):
            return dict(trip_id=id,start=start,end=end,duration_s=end-start,distance_km=2,route_label='1',service_id='s',issues=[])
        s=block_summary('b',[trip('b',30,60),trip('a',0,20)])
        self.assertEqual((s['running_s'],s['span_s'],s['gaps_s'],s['overlap_s']),(50,60,10,0))
        s=block_summary('b',[trip('a',0,100),trip('b',20,30),trip('c',90,110)])
        self.assertEqual((s['running_s'],s['span_s'],s['gaps_s'],s['overlap_s']),(130,110,0,20))
        bad=trip('bad',0,1);bad['duration_s']=None;bad['distance_km']=None
        s=block_summary('b',[trip('a',0,20),bad])
        self.assertEqual((s['duration_missing'],s['distance_missing']),(1,1))
        self.assertIsNone(s['span_s']);self.assertIsNone(s['gaps_s'])

    def test_constant_zero_distance_for_distinct_stops(self):
        x=summarize_stop_times([row(1,'0',stop='A'),row(2,'0',stop='B')],'meters')
        self.assertIsNone(x['distance_km'])
        self.assertTrue(any('Zero cumulative' in i for i in x['issues']))
        bad=dict(trip_id='bad',start=None,end=None,duration_s=None,distance_km=None,route_label='1',service_id='s',issues=['missing'])
        s=block_summary('b',[bad])
        self.assertIsNone(s['distance_km']);self.assertIsNone(s['running_s'])

    def test_excel_formula_escaping(self):
        self.assertEqual(safe_csv('=HYPERLINK("x")'),'\'=HYPERLINK("x")')
        self.assertEqual(safe_csv('1001'),'1001');self.assertEqual(safe_csv(-10),-10)


class FeedIntegration(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp=tempfile.TemporaryDirectory();cls.root=Path(cls.temp.name);cls.zip=cls.root/'synthetic.zip'
        synthetic_feed(cls.zip);cls.original=cls.zip.read_bytes();cls.feed=Feed.load(cls.zip,cls.root/'cache','meters')
    @classmethod
    def tearDownClass(cls):
        cls.temp.cleanup()

    def test_date_scoped_block_joins_and_excludes_frequencies(self):
        q=self.feed.query('2026-12-08');b=next(r for r in q['rows'] if r['block_id']=='b1')
        self.assertEqual((b['trips'],b['distance_km'],b['running_s'],b['span_s'],b['gaps_s']),(2,4,3000,3600,600))
        self.assertEqual(q['unassigned_trips'],1);self.assertEqual(q['frequency_templates_excluded'],1)
        self.assertEqual(q['totals']['distance_missing'],1)

    def test_route_filter_retains_whole_blocks(self):
        q=self.feed.query('2026-12-08',route='r2')
        self.assertEqual(q['total'],1);self.assertEqual(q['rows'][0]['routes'],['1','2']);self.assertEqual(q['totals']['trips'],2)
        self.assertEqual(self.feed.query('2026-12-08',route='label:2')['total'],1)

    def test_calendar_exceptions_replace_weekday(self):
        q=self.feed.query('2026-12-09',view='trips')
        self.assertEqual([t['trip_id'] for t in q['rows']],['t3']);self.assertEqual(q['active_services'],['sunday']);self.assertEqual(len(q['exceptions']),2)

    def test_sunday_and_outside_coverage(self):
        self.assertEqual([t['trip_id'] for t in self.feed.day('2026-12-06')],['t3'])
        q=self.feed.query('2027-01-01');self.assertEqual(q['total'],0);self.assertTrue(q['outside_coverage'])

    def test_unassigned_and_trip_drilldown(self):
        q=self.feed.query('2026-12-08',view='unassigned');self.assertEqual([t['trip_id'] for t in q['rows']],['t4'])
        self.assertEqual([r['stop_sequence'] for r in self.feed.trip('t1')['stop_times']],['2','10'])
        self.assertEqual(len(self.feed.block('2026-12-08','b1')['trips']),2)

    def test_cache_source_read_only_and_permissions(self):
        cached=Feed.load(self.zip,self.root/'cache','meters')
        self.assertEqual(cached.meta['sha256'],self.feed.meta['sha256']);self.assertEqual(self.zip.read_bytes(),self.original)
        refreshed=Feed.load(self.zip,self.root/'cache','meters',source={'retrieved_at':'new retrieval'})
        self.assertEqual(refreshed.meta['source']['retrieved_at'],'new retrieval')
        with zipfile.ZipFile(self.zip) as z:
            self.assertIsNone(z.testzip());self.assertTrue(all(i.create_system==3 and (i.external_attr>>16)&0o777==0o644 for i in z.infolist()))

    def test_bad_feed_is_rejected(self):
        bad=self.root/'invalid.zip';bad.write_bytes(b'not a zip')
        with self.assertRaises(zipfile.BadZipFile):Feed.load(bad,self.root/'cache')

if __name__=='__main__':unittest.main()
