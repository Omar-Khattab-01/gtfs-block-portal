import unittest
from transit_it.hybrid_assets import route_profile, trip_bucket

class HybridAssetsTests(unittest.TestCase):
    def test_nonzero_first_distance_and_curved_partial_route(self):
        shape=[[45,-75],[45.001,-75],[45.001,-74.998]]
        stops=[[1,500,'A'],[2,600,'B'],[3,800,'C']]
        coords={'A':['A',45,-75],'B':['B',45.001,-75],'C':['C',45.001,-74.998]}
        p=route_profile(shape,stops,coords,.001)
        self.assertAlmostEqual(p['distance_km'],.3)
        self.assertEqual([v[2] for v in p['points']],[0,.1,.3])
        self.assertEqual(trip_bucket('T'),67)

    def test_invalid_missing_or_nonmonotonic_anchors_are_not_fabricated(self):
        shape=[[45,-75],[45.001,-75]]
        coords={'A':['A',45,-75],'B':['B',45.001,-75]}
        for stops in [[[1,None,'A'],[2,600,'B']],[[1,600,'A'],[2,500,'B']],[[1,500,'A'],[2,600,'missing']]]:
            self.assertIsNone(route_profile(shape,stops,coords,.001))
        self.assertIsNone(route_profile(shape,[[1,500,'A'],[2,600,'B']],coords,None))

    def test_geometry_and_distance_scale_must_be_compatible(self):
        self.assertIsNone(route_profile([[45,-75],[46,-75]],[[1,0,'A'],[2,100,'B']],{'A':['A',45,-75],'B':['B',46,-75]},.001))

if __name__=='__main__':unittest.main()
