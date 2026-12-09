import test from 'node:test';
import {failureReason} from '../realtime/failure.mjs';
import assert from 'node:assert/strict';
test('Failure diagnostics retain database causes without recording payloads',()=>{
 assert.match(failureReason(Error('D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10 second window.')),/overloaded/);
 assert.equal(failureReason(Error('unexpected private payload 45.123 -75.123')),'Error');
 assert.equal(failureReason(Error('D1_ERROR: malformed value "private input"')),'D1_ERROR: malformed value [value]');
});
import {routeProgress,localDate} from '../web/outing-math.mjs';
import {tripBucket} from '../realtime/route-context.mjs';
import worker,{collect,waitForVehicleCapture,calendarBoundary} from '../realtime/worker.js';
import {applyVehicleSnapshot} from '../realtime/vehicles.mjs';
import {execFileSync} from 'node:child_process';
import {routeContext,matcherCell} from '../realtime/route-context.mjs';
// The original full scan is an independent oracle for matching semantics.
export function fullScan(profile,r,previous=null){
 const cos=Math.cos(r.lat*Math.PI/180),scale=111194.9266,dt=previous?r.timestamp-previous.timestamp:null;
 let best=null;const candidates=[];
 for(let i=1;i<profile.points.length;i++){
  const a=profile.points[i-1],b=profile.points[i],dx=(b[1]-a[1])*scale*cos,dy=(b[0]-a[0])*scale,l2=dx*dx+dy*dy;if(!l2)continue;
  const x=(r.lon-a[1])*scale*cos,y=(r.lat-a[0])*scale,u=Math.max(0,Math.min(1,(x*dx+y*dy)/l2)),km=a[2]+u*(b[2]-a[2]);
  if(previous&&dt>0&&dt<=180&&(km<previous.km-.05||km>previous.km+dt*.06+.1))continue;
  const p={km,error:Math.hypot(x-u*dx,y-u*dy)};if(!best||p.error<best.error)best=p;candidates.push(p);
 }
 if(!best||best.error>100||candidates.some(p=>p.error<=best.error+15&&Math.abs(p.km-best.km)>.3))return null;
 return {km:best.km,total:profile.distance_km,timestamp:r.timestamp};
}
export function syntheticProfile(count=4000){return {distance_km:40,points:Array.from({length:count},(_,i)=>[45+i*.00006,-75+Math.sin(i/60)*.004,i*40/(count-1)])};}
test('Fast route matching agrees exactly with the full scan, including loops, thresholds and sequential bounds',()=>{
 const profiles=[syntheticProfile(),{distance_km:2,points:[[45,-75,0],[45.001,-75,.1],[45.001,-74.99,1],[45,-75,2]]},{distance_km:.2,points:[[45,-75,0],[45,-75,0],[45.001,-75,.2]]}];
 let random=42;const next=()=>((random=Math.imul(random,1664525)+1013904223|0)>>>0)/4294967296;
 for(const profile of profiles)for(let i=0;i<500;i++){
  const p=profile.points[Math.floor(next()*profile.points.length)],r={lat:p[0]+(next()-.5)*.005,lon:p[1]+(next()-.5)*.008,timestamp:1000};
  const previous=i%2?{km:p[2]-.1,timestamp:940}:null;
  assert.deepEqual(routeProgress(profile,r,previous),fullScan(profile,r,previous));
 }
 for(const metres of [99.999,100,100.001,114.999,115,115.001]){
  const p={distance_km:1,points:[[45,-75,0],[45.01,-75,1]]},r={lat:45.005,lon:-75+metres/(111194.9266*Math.cos(45.005*Math.PI/180)),timestamp:1000};
  assert.deepEqual(routeProgress(p,r),fullScan(p,r));
 }
});
test('Trip lookup supports both existing snapshots and smaller 4096-file snapshots',()=>{
 assert.equal(tripBucket('T'),'43');assert.equal(tripBucket('T',4096),'b43');
 for(let i=0;i<1000;i++){assert.match(tripBucket(String(i),4096),/^[0-9a-f]{3}$/);assert.equal(parseInt(tripBucket(String(i),4096),16)%256,parseInt(tripBucket(String(i)),16));}
});
test('Build-time matcher packs give exactly the same matches as full geometry for sampled positions and loops',async()=>{
 const profiles=[syntheticProfile(),{distance_km:2,points:[[45,-75,0],[45.001,-75,.1],[45.001,-74.99,1],[45,-75,2]]}];
 for(const profile of profiles){
  const packs=JSON.parse(execFileSync('python3',['-c','import sys,json;from transit_it.hybrid_assets import matcher_packs;print(json.dumps(matcher_packs(json.load(sys.stdin))))'],{cwd:new URL('../..',import.meta.url),input:JSON.stringify(profile),maxBuffer:32*1024*1024,encoding:'utf8'}));
  for(let i=0;i<300;i++){
   const a=profile.points[i%profile.points.length],r={timestamp:1000,lat:a[0]+Math.sin(i)*.0012,lon:a[1]+Math.cos(i)*.0018},cell=matcherCell(r),pack=packs[parseInt(cell.pack,16)],segments=(pack.cells[cell.key]||[]).map(i=>pack.segments[i].map(j=>pack.points[j]));
   const previous=i%2?{km:a[2]-.1,timestamp:940}:null;
   assert.deepEqual(routeProgress({distance_km:profile.distance_km,segments},r,previous),fullScan(profile,r,previous));
  }
 }
});
test('The hot route lookup uses a matcher pack and retries unsuccessful geometry retention',async()=>{
 const p=syntheticProfile(),r={trip_id:'T',route_id:'R',start_date:'20261209',relationship:'SCHEDULED',timestamp:1000,lat:p.points[10][0],lon:p.points[10][1]},cell=matcherCell(r),calls=[];
 const schedule={sha256:'b'.repeat(64),hybrid:{path:'/data/matcher-test/hybrid/',trip_buckets:4096},calendar:[],exceptions:[{service_id:'S',date:'20261209',exception_type:'1'}]};
 let retained=0;const budget={remaining:36,fetch:async url=>{calls.push(url);return Response.json(url.includes('/trips/')?{T:{service_id:'S',route_id:'R',start:0,profile:'d'.repeat(24),distance_km:p.distance_km,matcher:1}}:{distance_km:p.distance_km,points:p.points,segments:[[9,10],[10,11]],cells:{[cell.key]:[0,1]}});},ensureProfile:async()=>++retained>1,readProfile:()=>assert.fail('Full geometry must not be decoded')};
 for(let i=0;i<3;i++){const c=await routeContext(r,schedule,budget);assert.equal(c.profile.segments.length,2);}
 assert.equal(retained,2);assert.equal(calls.length,2);assert.ok(calls[0].endsWith('/trips/b43.json'));
});
test('Dispatcher isolates terminated capture and partition invocations, continues all partitions and releases its lock',async()=>{
 const now=Math.floor(Date.now()/1000),calls=[],writes=[],original=globalThis.fetch;
 globalThis.fetch=async()=>new Response('Unavailable',{status:503});
 const db={prepare(sql){return {bind(...args){this.args=args;return this;},async first(){return sql.includes('RETURNING')?{id:1}:null;},async run(){writes.push([sql,this.args]);return {};}};},async batch(statements){return Promise.all(statements.map(s=>s.run()));}};
 const env={DB:db,COLLECTOR:{async fetch(url){calls.push(url);if(url.endsWith('kind=tu')||url.endsWith('/vehicles?partition=1'))throw Error('Worker exceeded CPU time limit');if(url.endsWith('/merge?partition=2'))return new Response('Failed',{status:503});return Response.json({ok:true});}}};
 try{await collect(env,now);}finally{globalThis.fetch=original;}
 assert.equal(calls.length,14);assert.ok(calls.at(-1).endsWith('partition=7'));
 const status=JSON.parse(writes.find(([sql])=>sql.includes("VALUES ('collection'"))[1][0]);
 assert.equal(status.partial,true);assert.equal(status.partitions.length,12);assert.equal(status.partitions.filter(r=>!r.ok).length,2);assert.equal(status.feeds.filter(r=>!r.ok).length,1);
 assert.ok(writes.some(([sql])=>sql.includes('collection_failed_at')));assert.ok(writes.some(([sql])=>sql.includes('last_failure_at')));assert.equal(writes.at(-1)[0],'UPDATE rt_lock SET until_at=0 WHERE id=1');
});
test('A failed vehicle partition blocks the next interval even if the feed resumes within two minutes',()=>{
 const t=Date.parse('2026-12-09T13:00:00Z')/1000,r={vehicle_id:'4001',timestamp:t,lat:45,lon:-75};
 const feed=timestamp=>({timestamp,received_at:timestamp});
 const first=applyVehicleSnapshot(null,[r],feed(t),t).document;
 const previous={...first,collection_failed_at:t+60};
 const next=applyVehicleSnapshot(previous,[{...r,timestamp:t+120,lat:45.001}],feed(t+120),t+120).document;
 const outing=next.vehicles['4001'].activity.outings[0];assert.equal(Object.keys(outing.days).length,0);assert.equal(outing.gaps[0].reason,'Feed continuity uncertain');assert.equal(next.collection_failed_at,undefined);
});
test('Public reads never launch a collection or consume the HTTP background deadline',async()=>{
 const env={DB:{prepare(){return {bind(){return this;},async all(){return {results:[]};}};}},COLLECTOR:{fetch(){assert.fail('A page view must not start collection');}}};
 const context={waitUntil(){assert.fail('No background collection from reads');}};
 for(const path of ['/live?date=2026-12-09','/vehicles'])assert.equal((await worker.fetch(new Request('https://api.test'+path),env,context)).status,200);
});
test('The secondary schedule tolerates a 34-second trigger offset and bounds unsuccessful polls',async()=>{
 const now=1800000000;let reads=0;
 const env={DB:{prepare(){return {async first(){return {received_at:++reads>=18?now:now-60};}};}}};
 assert.equal(await waitForVehicleCapture(env,now,async()=>{}),true);assert.equal(reads,18);
 reads=0;const unavailable={DB:{prepare(){return {async first(){reads++;return null;}};}}};
 assert.equal(await waitForVehicleCapture(unavailable,now,async()=>{}),false);assert.equal(reads,25);
});
test('Cached Ottawa dates agree with exact formatting at midnight, fractional seconds and DST boundaries',()=>{
 const exact=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Toronto',year:'numeric',month:'2-digit',day:'2-digit'});
 for(const instant of ['2026-12-09T05:00:00Z','2026-03-08T07:00:00Z','2026-11-01T06:00:00Z','1960-01-01T05:00:00Z']){
  const t=Date.parse(instant)/1000;
  for(const delta of [-60,-.001,0,.001,59.999,60])assert.equal(localDate(t+delta),exact.format(new Date((t+delta)*1000)));
 }
});
test('Daily retention uses Ottawa midnight including the 23/25-hour daylight-saving dates',()=>{
 for(const [date,utc] of [['2026-12-09','2026-12-09T05:00:00Z'],['2026-03-08','2026-03-08T05:00:00Z'],['2026-03-09','2026-03-09T04:00:00Z'],['2026-11-01','2026-11-01T04:00:00Z'],['2026-11-02','2026-11-02T05:00:00Z']])assert.equal(calendarBoundary(date),Date.parse(utc)/1000);
});
