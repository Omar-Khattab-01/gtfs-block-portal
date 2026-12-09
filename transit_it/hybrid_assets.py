"""Small, versioned route profiles derived from the portal's read-only GTFS snapshot."""
import bisect
import gzip
import hashlib
import json
import math


TRIP_BUCKETS = 4096


def matcher_packs(profile):
    """Exact segments in 0.0025-degree cells, grouped into at most 16 files.

    Expand each segment's box by at least 115 m, including the full latitude
    extent of a query cell. No geometry is simplified or distance recalculated.
    """
    packs = [{'distance_km':profile['distance_km'],'points':[], 'segments':[], 'cells':{}} for _ in range(16)]
    seen = [{} for _ in packs]
    vertices = [{} for _ in packs]
    for index, (a, b) in enumerate(zip(profile['points'],profile['points'][1:])):
        latitude = max(abs(a[0]), abs(b[0])) + .0025
        if latitude >= 80:
            return None
        dy = 115 / 111194.9266
        dx = dy / math.cos(math.radians(latitude))
        x0,x1 = math.floor((min(a[0],b[0])-dy)*400),math.floor((max(a[0],b[0])+dy)*400)
        y0,y1 = math.floor((min(a[1],b[1])-dx)*400),math.floor((max(a[1],b[1])+dx)*400)
        # Reject pathological segments rather than creating unbounded assets.
        if (x1-x0+1)*(y1-y0+1)>4096:
            return None
        for x in range(x0,x1+1):
            for y in range(y0,y1+1):
                pack_id = ((x*31)^y)&15
                pack, lookup = packs[pack_id], seen[pack_id]
                if index not in lookup:
                    lookup[index] = len(pack['segments'])
                    endpoints = []
                    for original, point in [(index,a),(index+1,b)]:
                        if original not in vertices[pack_id]:
                            vertices[pack_id][original] = len(pack['points'])
                            pack['points'].append(point)
                        endpoints.append(vertices[pack_id][original])
                    pack['segments'].append(endpoints)
                pack['cells'].setdefault(f'{x}:{y}',[]).append(lookup[index])
    return packs


def trip_bucket(value, count=256):
    h = 2166136261
    for c in value:
        h = ((h ^ ord(c)) * 16777619) & 0xffffffff
    return h % count


def route_profile(shape, stops, coordinates, factor):
    if not factor or len(shape) < 2 or len(stops) < 2:
        return None
    scale, along = 111194.9266, [0.0]
    for a, b in zip(shape, shape[1:]):
        along.append(along[-1] + math.hypot((b[1]-a[1])*scale*math.cos(math.radians((a[0]+b[0])/2)), (b[0]-a[0])*scale))
    anchors = []
    for stop in stops:
        coordinate = coordinates.get(stop[2])
        distance = stop[1]
        if not coordinate or coordinate[1] is None or coordinate[2] is None or distance is None:
            return None
        if not math.isfinite(distance) or distance < 0 or anchors and distance*factor < anchors[-1][1]:
            return None
        lat, lon = coordinate[1:]
        cosine = math.cos(math.radians(lat))
        candidates = []
        for i, (a, b) in enumerate(zip(shape, shape[1:])):
            dx, dy = (b[1]-a[1])*scale*cosine, (b[0]-a[0])*scale
            length2 = dx*dx+dy*dy
            if not length2:
                continue
            x, y = (lon-a[1])*scale*cosine, (lat-a[0])*scale
            u = max(0, min(1, (x*dx+y*dy)/length2))
            progress = along[i]+u*(along[i+1]-along[i])
            if anchors and progress < anchors[-1][0]+0.01:
                continue
            candidates.append((math.hypot(x-u*dx,y-u*dy),progress))
        if not candidates:
            return None
        error, progress = min(candidates)
        if error > 100:
            return None
        anchors.append((progress,distance*factor))
    if anchors[-1][0] <= anchors[0][0] or anchors[-1][1] <= anchors[0][1]:
        return None
    # Reject incompatible geometry/units rather than stretching it arbitrarily.
    ratio = (anchors[-1][1]-anchors[0][1])*1000/(anchors[-1][0]-anchors[0][0])
    if not 0.5 <= ratio <= 2:
        return None
    def point(position, km):
        i = max(0, min(len(shape)-2, bisect.bisect_right(along,position)-1))
        f = (position-along[i])/(along[i+1]-along[i]) if along[i+1] != along[i] else 0
        a,b = shape[i:i+2]
        return [round(a[0]+(b[0]-a[0])*f,7),round(a[1]+(b[1]-a[1])*f,7),round(km-anchors[0][1],6)]
    points = [point(*anchors[0])]
    anchor_along = [a[0] for a in anchors]
    for position, coordinate in zip(along,shape):
        if not anchors[0][0] < position < anchors[-1][0]:
            continue
        i = max(0,min(len(anchors)-2,bisect.bisect_right(anchor_along,position)-1))
        a,b = anchors[i:i+2]
        km = a[1]+(b[1]-a[1])*(position-a[0])/(b[0]-a[0])
        points.append([coordinate[0],coordinate[1],round(km-anchors[0][1],6)])
    points.append(point(*anchors[-1]))
    return {'points':points,'distance_km':round(anchors[-1][1]-anchors[0][1],6)}


def write_hybrid_assets(data, snapshot, maps, services, units):
    root = data/'hybrid'
    (root/'trips').mkdir(parents=True)
    (root/'profiles').mkdir()
    (root/'matchers').mkdir()
    def read(path):
        with gzip.open(path,'rt',encoding='utf-8') as f:
            return json.load(f)
    coordinates = read(data/'map-stops.json.gz') if maps else {}
    shapes = {}
    if maps:
        for path in (data/'shapes').glob('*.gz'):
            shapes.update(read(path))
    factor = {'meters':0.001,'kilometers':1}.get(units)
    indexes, profiles, matched = [{} for _ in range(TRIP_BUCKETS)], {}, set()
    for entry in services.values():
        for trip in read(data/'services'/entry['path'].rsplit('/',1)[1]):
            profile_id = None
            if trip.get('distance_km') is not None and not trip.get('frequency_template'):
                pattern = [trip.get('shape_id'),[(s[2],s[1]) for s in trip.get('stop_progress',[])]]
                key = hashlib.sha256(json.dumps(pattern,separators=(',',':')).encode()).hexdigest()[:24]
                if key not in profiles:
                    profiles[key] = route_profile(shapes.get(trip.get('shape_id'),[]),trip.get('stop_progress',[]),coordinates,factor)
                    if profiles[key]:
                        (root/'profiles'/f'{key}.json').write_text(json.dumps(profiles[key],separators=(',',':')),encoding='utf-8')
                        packs = matcher_packs(profiles[key])
                        if packs:
                            matched.add(key)
                            (root/'matchers'/key).mkdir()
                            for pack_id,pack in enumerate(packs):
                                (root/'matchers'/key/f'{pack_id:x}.json').write_text(json.dumps(pack,separators=(',',':')),encoding='utf-8')
                if profiles[key]:
                    profile_id = key
            indexes[trip_bucket(trip['trip_id'], TRIP_BUCKETS)][trip['trip_id']] = {
                'route_id':trip['route_id'],'block_id':trip.get('block_id',''),'service_id':trip['service_id'],
                'start':trip.get('start'),'end':trip.get('end'),'distance_km':trip.get('distance_km'),
                'frequency_template':trip.get('frequency_template',False),'profile':profile_id,'matcher':1 if profile_id in matched else None}
    for i,index in enumerate(indexes):
        (root/'trips'/f'{i:03x}.json').write_text(json.dumps(index,separators=(',',':')),encoding='utf-8')
    return {'path':f'/data/{snapshot}/hybrid/','trip_buckets':TRIP_BUCKETS,'profiles':sum(bool(p) for p in profiles.values()),'method':'GPS positions on route geometry calibrated to stop_times.shape_dist_traveled'}
