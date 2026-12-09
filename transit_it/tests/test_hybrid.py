import unittest
from transit_it.hybrid_assets import route_profile, trip_bucket, matcher_packs
import math

class HybridAssetsTests(unittest.TestCase):
    def test_nonzero_first_distance_and_curved_partial_route(self):
        shape=[[45,-75],[45.001,-75],[45.001,-74.998]]
        stops=[[1,500,'A'],[2,600,'B'],[3,800,'C']]
        coords={'A':['A',45,-75],'B':['B',45.001,-75],'C':['C',45.001,-74.998]}
        p=route_profile(shape,stops,coords,.001)
        self.assertAlmostEqual(p['distance_km'],.3)
        self.assertEqual([v[2] for v in p['points']],[0,.1,.3])
        self.assertEqual(trip_bucket('T'),67)
        self.assertEqual(trip_bucket('T',4096),0xb43)

    def test_matcher_cells_preserve_exact_segments_including_boundaries_and_loops(self):
        profile={'distance_km':2,'points':[[45,-75,0],[45.001,-75,.1],[45.001,-74.99,1],[45,-75,2]]}
        packs=matcher_packs(profile)
        self.assertEqual(len(packs),16)
        for i,(a,b) in enumerate(zip(profile['points'],profile['points'][1:])):
            for f in [0,.1,.5,.9,1]:
                lat,lon=a[0]+f*(b[0]-a[0]),a[1]+f*(b[1]-a[1])
                for offset in [-114.99,0,114.99]:
                    rlat=lat+offset/111194.9266
                    x,y=math.floor(rlat*400),math.floor(lon*400)
                    pack=packs[((x*31)^y)&15]
                    segments=[[pack['points'][j] for j in pack['segments'][k]] for k in pack['cells'][f'{x}:{y}']]
                    self.assertIn([a,b],segments)
        self.assertIsNone(matcher_packs({'distance_km':1,'points':[[89,0,0],[89.01,0,1]]}))

    def test_invalid_missing_or_nonmonotonic_anchors_are_not_fabricated(self):
        shape=[[45,-75],[45.001,-75]]
        coords={'A':['A',45,-75],'B':['B',45.001,-75]}
        for stops in [[[1,None,'A'],[2,600,'B']],[[1,600,'A'],[2,500,'B']],[[1,500,'A'],[2,600,'missing']]]:
            self.assertIsNone(route_profile(shape,stops,coords,.001))
        self.assertIsNone(route_profile(shape,[[1,500,'A'],[2,600,'B']],coords,None))

    def test_geometry_and_distance_scale_must_be_compatible(self):
        self.assertIsNone(route_profile([[45,-75],[46,-75]],[[1,0,'A'],[2,100,'B']],{'A':['A',45,-75],'B':['B',46,-75]},.001))

if __name__=='__main__':unittest.main()
