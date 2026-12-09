import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
const dependency=name=>process.env.PORTAL_RUNTIME_MODULES?import(pathToFileURL(createRequire(resolve(process.env.PORTAL_RUNTIME_MODULES,'../package.json')).resolve(name)).href):import(name);
const {build}=await dependency('esbuild');
const {Miniflare,convertV4MiniflareOptions}=await dependency('miniflare');
const bindings=(await dependency('gtfs-realtime-bindings')).default;
import {decodeProtobuf} from './protobuf.mjs';
import {normalizeFeed,shard,instanceKey} from './feed.mjs';
import {outingTotals,localDate} from '../web/outing-math.mjs';
const directory=new URL('.',import.meta.url).pathname,sha='a'.repeat(64);
const secondary=(await build({entryPoints:[resolve(directory,'slices.js')],bundle:true,write:false,format:'esm',target:'es2022'})).outputFiles[0].text;
test('Selective protobuf agrees with published bindings for VP presence, odometer and signed TU delays',()=>{
 const now=Math.floor(Date.now()/1000);
 const doc={header:{gtfsRealtimeVersion:'2.0',timestamp:now},entity:[{id:'V',vehicle:{trip:{tripId:'T',startDate:'20261208',startTime:'23:50:00'},vehicle:{id:'BUS',label:'6723'},timestamp:now,currentStopSequence:10,currentStatus:'STOPPED_AT',position:{latitude:45,longitude:-75,odometer:123456.5}}},{id:'T',tripUpdate:{trip:{tripId:'T',startDate:'20261208'},timestamp:now,delay:-60,stopTimeUpdate:[{stopSequence:10,arrival:{time:now+60,delay:-30}},{stopSequence:20,arrival:{time:now+120,delay:-20}}]}}]};
 const bytes=bindings.transit_realtime.FeedMessage.encode(bindings.transit_realtime.FeedMessage.fromObject(doc)).finish();
 const decoded=decodeProtobuf(bytes),vp=normalizeFeed(decoded,'vp',now).records[0],tu=normalizeFeed(decoded,'tu',now).records[0];
 assert.equal(vp.sequence,10);assert.equal(vp.status,'STOPPED_AT');assert.equal(vp.odometer,123456.5);assert.equal(vp.vehicle_label,'6723');assert.equal(tu.delay_s,-60);assert.equal(tu.next_stop.delay_s,-30);assert.equal(tu.next_stop.sequence,10);
 assert.throws(()=>decodeProtobuf(bytes.subarray(0,bytes.length-1)));
});
test('Vehicle visibility persists independently of trip/date assignment and distinguishes absence from a failed feed in D1',async()=>{
 const bundle=await build({entryPoints:[resolve(directory,'collector.js')],bundle:true,write:false,format:'esm',target:'es2022'});
 const collector=bundle.outputFiles[0].text.replace('await fetch(url,','await env.FIXTURES.fetch(url,');
 const now=Math.floor(Date.now()/1000);let stage=0;
 const response=()=>stage===3?new Response('Unavailable',{status:503}):Response.json({header:{gtfs_realtime_version:'2.0',timestamp:now-90+stage*30},entity:stage===1?[]:[{id:'bus',vehicle:{vehicle:{id:'BUS\"odd',label:'6723'},timestamp:now-90+stage*30,position:{latitude:45,longitude:-75},...(stage===2?{trip:{trip_id:'new-trip'}}:{})}}]});
 const mf=new Miniflare(convertV4MiniflareOptions({workers:[
  {name:'collector',modules:[{type:'ESModule',path:resolve(directory,'fixture-presence.js'),contents:collector}],modulesRoot:directory,compatibilityDate:'2026-12-01',d1Databases:{DB:'presence-runtime'},bindings:{PROD_API_KEY:'fixture-only'},serviceBindings:{SLICES:'collector',FIXTURES:async()=>response()}},
  {name:'api',modules:[{type:'ESModule',path:resolve(directory,'worker.js'),contents:await readFile(resolve(directory,'worker.js'),'utf8')}],modulesRoot:directory,compatibilityDate:'2026-12-01',d1Databases:{DB:'presence-runtime'},serviceBindings:{COLLECTOR:'collector'}}
 ]}));
 try{
  const db=await mf.getD1Database('DB','api');await db.exec((await readFile(resolve(directory,'schema.sql'),'utf8')).replaceAll('\n',' '));
  await db.prepare("INSERT INTO rt_meta(id,payload,updated_at) VALUES ('collection',?,?)").bind(JSON.stringify({last_check:now}),now).run();
  const privateWorker=await mf.getWorker('collector'),api=await mf.getWorker('api'),part=shard('BUS\"odd');
  const collect=async()=>{await privateWorker.fetch('https://collector.internal/capture?kind=vp',{method:'POST',headers:{'Content-Type':'application/json'},body:'{"schedule_sha256":null}'});return privateWorker.fetch('https://collector.internal/vehicles?partition='+part,{method:'POST'});};
  const read=async()=>{const r=await api.fetch('https://api.test/vehicles');assert.equal(r.status,200);const text=await r.text();assert.ok(!text.includes('fixture-only'));return JSON.parse(text);};
  const vehicle=p=>p.shards.flatMap(d=>Object.values(d.vehicles)).find(v=>v.vehicle_id==='BUS\"odd');
  assert.equal((await collect()).status,200);let p=await read();assert.equal(vehicle(p).present,true);assert.equal(vehicle(p).last.trip_id,'');assert.equal(vehicle(p).vehicle_label,'6723');
  // The optimized collector and API also accept the previous flat feed layout.
  const packed=JSON.parse((await db.prepare("SELECT payload FROM rt_meta WHERE id='feed:vp'").first()).payload);
  packed.records=packed.vehicle_buckets.flat();delete packed.vehicle_buckets;delete packed.count;delete packed.unidentified;delete packed.undated;
  await db.prepare("UPDATE rt_meta SET payload=? WHERE id='feed:vp'").bind(JSON.stringify(packed)).run();
  p=await read();assert.equal(p.meta.vp.count,1);assert.equal(p.meta.vp.unidentified,0);
  stage=1;await collect();p=await read();assert.equal(vehicle(p).present,false);assert.equal(vehicle(p).absent_since,now-60);
  stage=2;await collect();p=await read();assert.equal(vehicle(p).present,true);assert.equal(vehicle(p).last.trip_id,'new-trip');assert.equal(vehicle(p).first_seen_at,now-90);
  stage=3;await collect();p=await read();assert.equal(p.meta.vp.error,'OC Transpo returned HTTP 503');assert.equal(vehicle(p).present,true);assert.equal(vehicle(p).last_seen_at,now-30);
  assert.equal((await db.prepare('SELECT count(*) AS n FROM rt_state').first()).n,0);
  assert.equal((await api.fetch('https://api.test/vehicles',{method:'POST'})).status,405);
 }finally{await mf.dispose();}
});
test('Real Workers runtime persists two GPS observations through D1 and serves a read-only secret-free API',async()=>{
 const fixture=`import collector from ${JSON.stringify(resolve(directory,'collector.js'))};export default {fetch:(request,env,ctx)=>collector.fetch(request,env,ctx)}`;
 const bundle=await build({stdin:{contents:fixture,resolveDir:directory,sourcefile:'runtime-entry.js'},bundle:true,write:false,format:'esm',target:'es2022'});
 const now=Math.floor(Date.now()/1000),date=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Toronto',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());let second=false;
 const doc=()=>({header:{gtfs_realtime_version:'2.0',timestamp:now},entity:[{id:'bus',vehicle:{trip:{trip_id:'T',route_id:'R',start_date:date.replaceAll('-',''),start_time:'23:50:00'},vehicle:{id:'BUS'},timestamp:now-(second?20:80),position:{latitude:second?45.001:45,longitude:-75}}}]});
 // Intercept only the official publisher origin; no real subscription key is used.
 const collector=bundle.outputFiles[0].text.replace('await fetch(url,','await env.FIXTURES.fetch(url,');
 const mf=new Miniflare(convertV4MiniflareOptions({workers:[
  {name:'collector',modules:[{type:'ESModule',path:resolve(directory,'fixture-collector.js'),contents:collector}],modulesRoot:directory,compatibilityDate:'2026-12-01',d1Databases:{DB:'live-runtime'},bindings:{PROD_API_KEY:'fixture-only'},serviceBindings:{SLICES:'collector',FIXTURES:async request=>new Response(JSON.stringify(doc()),{headers:{'Content-Type':'application/json'}})}},
  {name:'api',modules:[{type:'ESModule',path:resolve(directory,'worker.js'),contents:await readFile(resolve(directory,'worker.js'),'utf8')}],modulesRoot:directory,compatibilityDate:'2026-12-01',d1Databases:{DB:'live-runtime'},serviceBindings:{COLLECTOR:'collector'}}
 ]}));
 try{
  const db=await mf.getD1Database('DB','api');
  await db.exec((await readFile(resolve(directory,'schema.sql'),'utf8')).replaceAll('\n',' '));
  await db.prepare("INSERT INTO rt_meta(id,payload,updated_at) VALUES ('collection',?,?)").bind(JSON.stringify({last_check:now}),now).run();
  const privateWorker=await mf.getWorker('collector'),api=await mf.getWorker('api');
  const capture=()=>privateWorker.fetch('https://collector.internal/capture?kind=vp',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({schedule_sha256:sha})});
  assert.equal((await capture()).status,200);
  const key=instanceKey({trip_id:'T',start_time:'23:50:00',schedule_sha256:sha}),part=Math.floor(shard(key)/4);
  assert.equal((await privateWorker.fetch('https://collector.internal/merge?partition='+part,{method:'POST'})).status,200);
  second=true;await capture();await privateWorker.fetch('https://collector.internal/merge?partition='+part,{method:'POST'});
  const response=await api.fetch('https://api.test/live?date='+date),body=await response.text();
  assert.equal(response.status,200);assert.ok(!body.includes('fixture-only'));
  const state=Object.values(Object.assign({},...JSON.parse(body).shards))[0];assert.equal(state.observations,2);assert.ok(state.gps_m>110&&state.gps_m<112);assert.equal(state.gps_s,60);assert.equal(state.odometer_m,null);assert.equal(state.schedule_sha256,sha);
  assert.equal((await api.fetch('https://api.test/live?date='+date,{method:'POST'})).status,405);
 }finally{await mf.dispose();}
});
test('Dispatcher continues vehicle capture when the static schedule manifest is unavailable',async()=>{
 const bundle=await build({entryPoints:[resolve(directory,'collector.js')],bundle:true,write:false,format:'esm',target:'es2022'});
 const collector=bundle.outputFiles[0].text.replace('await fetch(url,','await env.FIXTURES.fetch(url,');
 const worker=(await readFile(resolve(directory,'worker.js'),'utf8')).replace("await fetch('https://route-block-distance.pages.dev/data/manifest.json',","await env.SCHEDULE.fetch('https://route-block-distance.pages.dev/data/manifest.json',");
 const now=Math.floor(Date.now()/1000),doc={header:{gtfs_realtime_version:'2.0',timestamp:now},entity:[{id:'bus',vehicle:{vehicle:{id:'UNASSIGNED'},timestamp:now,position:{latitude:45,longitude:-75}}}]};
 const mf=new Miniflare(convertV4MiniflareOptions({workers:[
  {name:'collector',modules:[{type:'ESModule',path:resolve(directory,'fixture-dispatcher.js'),contents:collector}],modulesRoot:directory,compatibilityDate:'2026-12-01',d1Databases:{DB:'dispatcher-runtime'},bindings:{PROD_API_KEY:'fixture-only'},serviceBindings:{SLICES:'collector',FIXTURES:async()=>Response.json(doc)}},
  {name:'secondary',modules:[{type:'ESModule',path:resolve(directory,'fixture-secondary.js'),contents:secondary}],modulesRoot:directory,compatibilityDate:'2026-12-01',d1Databases:{DB:'dispatcher-runtime'},serviceBindings:{COLLECTOR:'collector'}},
  {name:'api',modules:[{type:'ESModule',path:resolve(directory,'worker.js'),contents:worker}],modulesRoot:directory,compatibilityDate:'2026-12-01',d1Databases:{DB:'dispatcher-runtime'},serviceBindings:{COLLECTOR:'collector',SCHEDULE:async()=>new Response('Unavailable',{status:503})}}
 ]}));
 try{
  const db=await mf.getD1Database('DB','api');await db.exec((await readFile(resolve(directory,'schema.sql'),'utf8')).replaceAll('\n',' '));
  const historical=new Map();
  for(const [id,timestamp] of [['KEPT',now-2*86400],['EXPIRED',now-8*86400]]){
   const bucket=shard(id);if(!historical.has(bucket))historical.set(bucket,{snapshot_at:now-60,received_at:now-60,vehicles:{}});
   historical.get(bucket).vehicles[id]={vehicle_id:id,vehicle_label:'',first_seen_at:timestamp,last_seen_at:timestamp,last_received_at:timestamp,present:false,absent_since:timestamp+60,seen_dates:['1900-01-01',localDate(timestamp)],last:{vehicle_id:id,timestamp,lat:45,lon:-75},activity:{version:1,started_at:timestamp,has_started:true,outings:[],last_observation:null,healthy_absence_s:900}};
  }
  for(const [bucket,document] of historical)await db.prepare('INSERT INTO rt_vehicles(bucket,payload,updated_at) VALUES (?,?,?)').bind(bucket,JSON.stringify(document),now-60).run();
  const api=await mf.getWorker('api');
  await api.scheduled({scheduledTime:now*1000,cron:'* * * * *'});
  await (await mf.getWorker('secondary')).scheduled({scheduledTime:now*1000,cron:'* * * * *'});
  let collected;for(let n=0;n<100;n++){collected=await db.prepare("SELECT payload FROM rt_meta WHERE id='collection'").first();if(collected)break;await new Promise(resolve=>setTimeout(resolve,30));}
  assert.ok(collected,'Scheduled dispatcher completed');const status=JSON.parse(collected.payload);assert.match(status.schedule_error,/Vehicle visibility continues/);assert.equal(status.partitions.length,12);
  const p=await (await api.fetch('https://api.test/vehicles')).json();const records=p.shards.flatMap(d=>Object.values(d.vehicles));assert.equal(records.length,2);assert.equal(records.find(v=>v.vehicle_id==='UNASSIGNED').present,true);assert.equal(records.find(v=>v.vehicle_id==='EXPIRED'),undefined);const kept=records.find(v=>v.vehicle_id==='KEPT');assert.deepEqual(kept.seen_dates,[localDate(now-2*86400)]);assert.equal(kept.activity.outings.length,0);assert.equal(kept.activity.healthy_absence_s,900);
  let cacheHit=false;for(let attempt=0;attempt<20;attempt++){const response=await api.fetch('https://api.test/vehicles');cacheHit=response.headers.get('X-Report-Cache')==='hit';await response.text();if(cacheHit)break;await new Promise(resolve=>setTimeout(resolve,10));}assert.equal(cacheHit,true,'Actual Workers cache reuses a completed public report');
  await db.prepare("UPDATE rt_meta SET updated_at=? WHERE id='vehicle_collection'").bind(now+1).run();const invalidated=await api.fetch('https://api.test/vehicles');assert.equal(invalidated.headers.get('X-Report-Cache'),'miss');await invalidated.text();
 }finally{await mf.dispose();}
});
test('Hybrid route assets produce persisted vehicle outing revenue estimates through the real Workers/D1 API',async()=>{
 const bundle=await build({entryPoints:[resolve(directory,'collector.js')],bundle:true,write:false,format:'esm',target:'es2022'});
 const collector=bundle.outputFiles[0].text.replace('await fetch(url,','await env.FIXTURES.fetch(url,');
 const now=Math.floor(Date.now()/1000),date=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Toronto',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());let second=false,absent=false;
 const doc=()=>({header:{gtfs_realtime_version:'2.0',timestamp:absent?now:now-(second?30:90)},entity:absent?[]:[{id:'v',vehicle:{vehicle:{id:'0042'},trip:{trip_id:'T',route_id:'R',start_date:date.replaceAll('-',''),start_time:'23:50:00'},timestamp:now-(second?30:90),position:{latitude:second?45.0008:45.0002,longitude:-75}}}]});
 const geometry={distance_km:.3,points:[[45,-75,0],[45.001,-75,.1],[45.001,-74.998,.3]]};
 const assets=async request=>{const path=new URL(request.url).pathname;return Response.json(path.includes('/trips/')?{T:{route_id:'R',block_id:'01-12',service_id:'S',start:85800,end:87000,distance_km:.3,profile:'c'.repeat(24),matcher:1}}:path.includes('/matchers/')?{...geometry,segments:[[0,1],[1,2]],cells:{'18000:-30000':[0,1]}}:geometry);};
 for(const profileAvailable of [true,false]){second=false;absent=false;
 const mf=new Miniflare(convertV4MiniflareOptions({workers:[
  {name:'collector',modules:[{type:'ESModule',path:resolve(directory,'fixture-hybrid.js'),contents:collector}],modulesRoot:directory,compatibilityDate:'2026-12-01',d1Databases:{DB:'hybrid-runtime'},bindings:{PROD_API_KEY:'fixture-only'},serviceBindings:{SLICES:'collector',FIXTURES:async()=>Response.json(doc())},outboundService:request=>!profileAvailable&&new URL(request.url).pathname.includes('/profiles/')?Response.error():assets(request)},
  {name:'api',modules:[{type:'ESModule',path:resolve(directory,'worker.js'),contents:await readFile(resolve(directory,'worker.js'),'utf8')}],modulesRoot:directory,compatibilityDate:'2026-12-01',d1Databases:{DB:'hybrid-runtime'},serviceBindings:{COLLECTOR:'collector'}}
 ]}));
 try{
  const db=await mf.getD1Database('DB','api');await db.exec((await readFile(resolve(directory,'schema.sql'),'utf8')).replaceAll('\n',' '));
  await db.prepare("INSERT INTO rt_meta(id,payload,updated_at) VALUES ('collection',?,?)").bind(JSON.stringify({last_check:now}),now).run();
  const c=await mf.getWorker('collector'),api=await mf.getWorker('api'),schedule={sha256:sha,hybrid:{path:'/data/runtime-hybrid/hybrid/',trip_buckets:4096},calendar:[],exceptions:[{service_id:'S',date:date.replaceAll('-',''),exception_type:'1'}]};
  const collect=async()=>{await c.fetch('https://collector.internal/capture?kind=vp',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({schedule_sha256:sha,schedule})});const response=await c.fetch('https://collector.internal/vehicles?partition='+shard('0042'),{method:'POST'});assert.equal(response.status,200);};
  await collect();second=true;await collect();
  const response=await api.fetch('https://api.test/vehicles'),body=await response.text();assert.ok(!body.includes('fixture-only'));const p=JSON.parse(body),v=p.shards.flatMap(d=>Object.values(d.vehicles))[0];
  assert.equal(v.activity.outings.length,1);const o=v.activity.outings[0],t=outingTotals(o);assert.ok(Math.abs(t.shape_km-.06)<.00001);assert.equal(t.gps_km,0);assert.equal(t.revenue_s,60);assert.ok(Math.abs(t.revenue_km-.06)<.00001);assert.equal(Object.values(o.trips)[0].block_id,'01-12');assert.equal(p.meta.vp.schedule,undefined);
  assert.equal(o.visits.length,1);assert.equal(o.visits[0].paths.length,1);assert.ok(Math.abs(o.visits[0].last_progress_km-.08)<.00001);
  const profileId='v1:'+sha+':'+ 'c'.repeat(24);
  if(profileAvailable){const profileResponse=await api.fetch('https://api.test/profile?id='+profileId);assert.equal(profileResponse.status,200);assert.equal((await profileResponse.json()).distance_km,.3);}
  assert.equal((await db.prepare('SELECT count(*) AS n FROM rt_profiles').first()).n,profileAvailable?1:0);
  assert.equal((await api.fetch('https://api.test/profile?id=bad')).status,400);
  assert.equal((await api.fetch('https://api.test/profile?id='+profileId,{method:'POST'})).status,405);
  const stored=JSON.parse((await db.prepare('SELECT payload FROM rt_vehicles WHERE bucket=?').bind(shard('0042')).first()).payload),state=stored.vehicles['0042'];
  stored.snapshot_at=now-60;state.present=false;state.last_seen_at=now-960;state.activity.healthy_absence_s=840;state.activity.outings[0].start_at=now-1020;state.activity.outings[0].last_seen_at=now-960;
  await db.prepare('UPDATE rt_vehicles SET payload=? WHERE bucket=?').bind(JSON.stringify(stored),shard('0042')).run();
  absent=true;await collect();const archived=await (await api.fetch('https://api.test/vehicles?date='+localDate(now-960))).json();
  assert.equal(archived.archived.length,1);assert.equal(archived.archived[0].outing.end_at,now-960);assert.equal(archived.archived[0].vehicle_id,'0042');
  assert.equal(archived.shards.flatMap(d=>Object.values(d.vehicles))[0].activity.outings.length,0);assert.equal((await db.prepare('SELECT count(*) AS n FROM rt_outings').first()).n,1);
  assert.equal((await api.fetch('https://api.test/vehicles?date=2026-02-31')).status,400);
  assert.equal((await api.fetch('https://api.test/vehicles?start=2026-12-09&end=2026-12-08')).status,400);
  assert.equal((await api.fetch('https://api.test/vehicles?start=2026-12-08')).status,400);
  const range=await (await api.fetch('https://api.test/vehicles?start='+localDate(now-960)+'&end='+localDate(now))).json();assert.equal(range.archived.length,1);assert.equal(range.report_start,localDate(now-960));assert.equal(range.report_end,localDate(now));
  const outside=await (await api.fetch('https://api.test/vehicles?start=2000-01-01&end=2000-01-02')).json();assert.equal(outside.archived.length,0);
  const inserts=Array.from({length:501},(_,i)=>db.prepare('INSERT INTO rt_outings(outing_id,vehicle_id,start_date,end_date,payload) VALUES (?,?,?,?,?)').bind('page'+String(i).padStart(4,'0'),'4001',date,date,JSON.stringify({vehicle_id:'4001',outing:{outing_id:'page'+String(i).padStart(4,'0')}})));
  for(let offset=0;offset<inserts.length;offset+=50)await db.batch(inserts.slice(offset,offset+50));
  const page1=await (await api.fetch('https://api.test/vehicles?vehicle=4001')).json();assert.equal(page1.archived.length,500);assert.ok(page1.next_cursor);
  const page2=await (await api.fetch('https://api.test/vehicles?vehicle=4001&cursor='+encodeURIComponent(page1.next_cursor))).json();assert.equal(page2.archived.length,1);assert.equal(page2.next_cursor,null);assert.equal(page2.shards.length,0);
  assert.equal(new Set([...page1.archived,...page2.archived].map(r=>r.outing.outing_id)).size,501);
  assert.equal((await (await api.fetch('https://api.test/vehicles?vehicle=0042')).json()).archived.length,1);
  assert.equal((await api.fetch('https://api.test/vehicles?cursor=bad')).status,400);

 }finally{await mf.dispose();}
 }
});
test('A failed half-bucket commits neither active state nor archives; retry preserves history atomically',async()=>{
 const bundle=(await build({entryPoints:[resolve(directory,'collector.js')],bundle:true,write:false,format:'esm',target:'es2022'})).outputFiles[0].text;
 const faulty="let calls=0;export default {fetch(request,env){if(++calls===2)return new Response('CPU termination fixture',{status:503});return env.REAL.fetch(request);}}";
 const mf=new Miniflare(convertV4MiniflareOptions({workers:[
  {name:'collector',modules:[{type:'ESModule',path:resolve(directory,'fixture-atomic.js'),contents:bundle}],modulesRoot:directory,compatibilityDate:'2026-12-01',d1Databases:{DB:'atomic-runtime'},serviceBindings:{SLICES:'faults'}},
  {name:'faults',modules:[{type:'ESModule',path:resolve(directory,'fixture-faults.js'),contents:faulty}],modulesRoot:directory,compatibilityDate:'2026-12-01',serviceBindings:{REAL:'collector'}}
 ]}));
 try{
  const db=await mf.getD1Database('DB','collector');await db.exec((await readFile(resolve(directory,'schema.sql'),'utf8')).replaceAll('\n',' '));
  const now=Math.floor(Date.now()/1000),ids=Array.from({length:100},(_,i)=>'BUS'+i).filter(id=>shard(id)===0).slice(0,2);
  assert.equal(ids.length,2);
  const {applyVehicleSnapshot}=await import('./vehicles.mjs');
  const old=applyVehicleSnapshot(null,ids.map(vehicle_id=>({vehicle_id,timestamp:now-960,lat:45,lon:-75})),{timestamp:now-960,received_at:now-960},now-960).document;
  old.snapshot_at=now-60;old.received_at=now-60;
  for(const state of Object.values(old.vehicles)){state.present=false;state.activity.healthy_absence_s=840;}
  const original=JSON.stringify(old);
  await db.prepare('INSERT INTO rt_vehicles(bucket,payload,updated_at) VALUES (0,?,?)').bind(original,now-60).run();
  await db.prepare("INSERT INTO rt_meta(id,payload,updated_at) VALUES ('feed:vp',?,?)").bind(JSON.stringify({kind:'vp',timestamp:now,received_at:now,records:[]}),now).run();
  const collector=await mf.getWorker('collector');
  const invoke=()=>collector.fetch('https://collector.internal/vehicles?partition=0',{method:'POST'});
  assert.equal((await invoke()).status,503);
  assert.equal((await db.prepare('SELECT payload FROM rt_vehicles WHERE bucket=0').first()).payload,original);
  assert.equal((await db.prepare('SELECT count(*) AS n FROM rt_outings').first()).n,0);
  assert.equal((await invoke()).status,200);
  assert.equal((await db.prepare('SELECT count(*) AS n FROM rt_outings').first()).n,2);
  const next=JSON.parse((await db.prepare('SELECT payload FROM rt_vehicles WHERE bucket=0').first()).payload);
  assert.ok(Object.values(next.vehicles).every(v=>v.activity.outings.length===0));
  const accounting=await db.prepare("SELECT json_group_object(i.value,json(json_extract(v.payload,'$.vehicles.'||json_quote(i.value)))) AS vehicles FROM rt_vehicles v,json_each(?) i WHERE v.bucket=? AND json_type(v.payload,'$.vehicles.'||json_quote(i.value)) IS NOT NULL").bind(JSON.stringify(ids),0).all();
  assert.ok(accounting.meta.rows_read<=4,'Direct lookup read accounting must stay within the projected Free budget');
 }finally{await mf.dispose();}
});
test('Hot-state processing restores every historical field and sample exactly without extra history rows',async()=>{
 const {applyVehicleSnapshot}=await import('./vehicles.mjs');
 const {hotVehicleSQL,restoredBucketSQL}=await import('./history-storage.mjs');
 const referenceEntry=`import collector from './collector.js';import {applyVehicleSnapshot} from './vehicles.mjs';export default {async fetch(request,env){if(new URL(request.url).pathname==='/reference'){const b=await request.json();return Response.json(applyVehicleSnapshot(b.previous,b.records,b.feed,b.now).document);}return collector.fetch(request,env);}}`;
 const code=(await build({stdin:{contents:referenceEntry,resolveDir:directory,sourcefile:'reference-entry.js'},bundle:true,write:false,format:'esm',target:'es2022'})).outputFiles[0].text;
 const mf=new Miniflare(convertV4MiniflareOptions({workers:[{name:'collector',modules:[{type:'ESModule',path:resolve(directory,'fixture-hot.js'),contents:code}],modulesRoot:directory,compatibilityDate:'2026-12-01',d1Databases:{DB:'hot-runtime'},serviceBindings:{SLICES:'collector'}}]}));
 try{
  const db=await mf.getD1Database('DB','collector');await db.exec((await readFile(resolve(directory,'schema.sql'),'utf8')).replaceAll('\n',' '));
  const now=Math.floor(Date.now()/1000),id='BUS',part=shard(id),record={vehicle_id:id,trip_id:'T',start_date:'20261209',timestamp:now-61,lat:45,lon:-75};
  const original=applyVehicleSnapshot(null,[record],{timestamp:now-61,received_at:now-61},now-61).document,o=original.vehicles[id].activity.outings[0],current=o.visits[0];
  o.visits=Array.from({length:29},(_,i)=>({...structuredClone(current),visit_id:'older:'+i,key:'older:'+i,trip_id:'OLD'+i,end_at:now-200+i,paths:[{method:'gps',points:Array.from({length:25},(_,j)=>[now-1000+i*25+j,45+j*.00001,-75+j*.00001])}]}));o.visits.push(current);
  o.trail=Array.from({length:96},(_,i)=>[now-61-(95-i)*60,45+i*.00001,-75,i%17===0?'gap':'gps',{from:[now-121-(95-i)*60,45,-75]}]);
  o.prior_trace={trips:{legacy:{trip_id:'LEGACY'}},trail:[[now-10000,45,-75,'start']],trail_truncated:true};o.prior_trip_history=[{trip_id:'LEGACY',scheduled_km:null,paths:[]}];
  const hotResult=await db.prepare('INSERT INTO rt_vehicles(bucket,payload,updated_at) VALUES (?,?,?)').bind(part,JSON.stringify(original),now-61).run();
  const projected=await db.prepare(`SELECT ${hotVehicleSQL("json_extract(payload,'$.vehicles.BUS')",'1')} AS hot FROM rt_vehicles WHERE bucket=?`).bind(part).all();
  assert.ok(projected.results[0].hot.length<JSON.stringify(original.vehicles[id]).length/4);
  const hot={...original,vehicles:{[id]:JSON.parse(projected.results[0].hot)}};
  const newRecord={...record,timestamp:now-1,lat:45.001},feed={kind:'vp',timestamp:now-1,received_at:now,records:[newRecord]};
  const delta=applyVehicleSnapshot(hot,[newRecord],feed,now).document;
  const restored=await db.prepare(`SELECT ${restoredBucketSQL()} AS payload,?3 AS time`).bind(part,JSON.stringify(delta),now).all();
  assert.deepEqual(JSON.parse(restored.results[0].payload),JSON.parse(JSON.stringify(applyVehicleSnapshot(original,[newRecord],feed,now).document)));
  assert.ok(restored.meta.rows_read<12,'Native history restoration must not scan each historical sample or visit');
  console.info('Synthetic history projection',JSON.stringify({full_bytes:JSON.stringify(original.vehicles[id]).length,processing_bytes:projected.results[0].hot.length,projection_rows_read:projected.meta.rows_read,restoration_rows_read:restored.meta.rows_read}));
  const worker=await mf.getWorker('collector');
  for(const mode of ['same','new-trip','duplicate','outage','legacy']){
   const before=structuredClone(original);if(mode==='legacy')delete before.vehicles[id].activity.outings[0].visits;
   const next={...newRecord,...(mode==='new-trip'?{trip_id:'OTHER'}:{}),...(mode==='duplicate'?{timestamp:record.timestamp}:{})};
   const source={...feed,records:[next],...(mode==='outage'?{last_failure_at:now-10}:{})};
   await db.prepare('UPDATE rt_vehicles SET payload=? WHERE bucket=?').bind(JSON.stringify(before),part).run();
   await db.prepare("INSERT INTO rt_meta(id,payload,updated_at) VALUES ('feed:vp',?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload,updated_at=excluded.updated_at").bind(JSON.stringify(source),now).run();
   const response=await worker.fetch('https://collector.internal/vehicles?partition='+part,{method:'POST'});assert.equal(response.status,200,mode);
   const actual=JSON.parse((await db.prepare('SELECT payload FROM rt_vehicles WHERE bucket=?').bind(part).first()).payload);
   const reference=await (await worker.fetch('https://collector.internal/reference',{method:'POST',body:JSON.stringify({previous:before,records:[next],feed:source,now})})).json();
   assert.deepEqual(actual,reference,mode);
   assert.ok(!JSON.stringify(actual).includes('__history_delta'));assert.ok(!JSON.stringify(actual).includes('__trail_delta'));
  }
  const budgetIds=Array.from({length:3000},(_,i)=>'SYNTH'+i).filter(id=>shard(id)===part).slice(0,32),budgetDoc={...original,vehicles:Object.fromEntries(budgetIds.map(id=>[id,{...structuredClone(original.vehicles.BUS),vehicle_id:id}]))};
  await db.prepare('UPDATE rt_vehicles SET payload=? WHERE bucket=?').bind(JSON.stringify(budgetDoc),part).run();
  const parent=await db.prepare("SELECT json_remove(payload,'$.vehicles') AS metadata,(SELECT json_group_array(key) FROM json_each(v.payload,'$.vehicles')) AS ids FROM rt_vehicles v WHERE bucket=?").bind(part).all();
  let processingReads=0;const hotVehicles={};
  for(const selected of [budgetIds.slice(0,16),budgetIds.slice(16)]){
   const slice=await db.prepare(`WITH source(payload) AS MATERIALIZED (SELECT jsonb(payload) FROM rt_vehicles WHERE bucket=?2) SELECT json_group_object(i.value,json(${hotVehicleSQL("json_extract(v.payload,'$.vehicles.'||json_quote(i.value))",'1')})) AS vehicles FROM source v,json_each(?1) i WHERE json_type(v.payload,'$.vehicles.'||json_quote(i.value)) IS NOT NULL`).bind(JSON.stringify(selected),part).all();
   processingReads+=slice.meta.rows_read;Object.assign(hotVehicles,JSON.parse(slice.results[0].vehicles));
  }
  const assembled={...budgetDoc,vehicles:hotVehicles};
  const budgetRestore=await db.prepare(`SELECT ${restoredBucketSQL(true,budgetIds)} AS payload,?3 AS time`).bind(part,JSON.stringify(assembled),now).all();
  assert.deepEqual(JSON.parse(budgetRestore.results[0].payload),budgetDoc);
  const minuteReads=parent.meta.rows_read+processingReads+budgetRestore.meta.rows_read,projectedDaily=Math.ceil(535/32)*minuteReads*1440;
  console.info('Synthetic D1 core budget',JSON.stringify({vehicles:32,parent:parent.meta.rows_read,processing:processingReads,restore:budgetRestore.meta.rows_read,rows_read:minuteReads,projected_535_vehicles_per_day:projectedDaily}));
  assert.ok(projectedDaily<3500000,'Core vehicle processing must leave D1 read headroom for trip records and portal traffic');
  const inactiveIds=Array.from({length:3000},(_,i)=>'PAST'+i).filter(id=>shard(id)===part).slice(0,80),mixed=structuredClone(budgetDoc);
  for(const id of inactiveIds){const v=structuredClone(original.vehicles.BUS);v.vehicle_id=id;v.present=false;v.absent_since=now-30;v.activity.outings=[];v.activity.last_observation=null;v.activity.healthy_absence_s=900;v.custom_null=null;mixed.vehicles[id]=v;}
  await db.prepare('UPDATE rt_vehicles SET payload=? WHERE bucket=?').bind(JSON.stringify(mixed),part).run();
  const activeParent=await db.prepare("SELECT json_remove(payload,'$.vehicles') AS metadata,(SELECT json_group_array(key) FROM json_each(v.payload,'$.vehicles') WHERE json_extract(value,'$.present')=1 OR coalesce(json_array_length(value,'$.activity.outings'),0)>0) AS ids FROM rt_vehicles v WHERE bucket=?").bind(part).all();
  assert.equal(JSON.parse(activeParent.results[0].ids).length,32);
  const preserved=await db.prepare(`SELECT ${restoredBucketSQL(true,budgetIds)} AS payload,?3 AS time`).bind(part,JSON.stringify(assembled),now).all();
  assert.deepEqual(JSON.parse(preserved.results[0].payload),mixed);
  const mixedReads=activeParent.meta.rows_read+processingReads+preserved.meta.rows_read,day900=Math.ceil(minuteReads/32*360+(mixedReads-minuteReads)/80*540)*1440;
  console.info('Synthetic retained fleet budget',JSON.stringify({retained:900,active:360,projected_vehicle_rows_read_per_day:day900}));assert.ok(day900<3500000);
  const closing=structuredClone(original),state=closing.vehicles[id],out=state.activity.outings[0];
  closing.snapshot_at=now-61;closing.received_at=now-61;state.present=false;state.last_seen_at=now-960;state.activity.healthy_absence_s=840;out.start_at=now-10000;out.last_seen_at=now-960;
  const absent={kind:'vp',timestamp:now-1,received_at:now,records:[]};
  await db.prepare('UPDATE rt_vehicles SET payload=? WHERE bucket=?').bind(JSON.stringify(closing),part).run();
  await db.prepare("UPDATE rt_meta SET payload=? WHERE id='feed:vp'").bind(JSON.stringify(absent)).run();
  assert.equal((await worker.fetch('https://collector.internal/vehicles?partition='+part,{method:'POST'})).status,200);
  const archive=JSON.parse((await db.prepare('SELECT payload FROM rt_outings WHERE outing_id=?').bind(out.outing_id).first()).payload).outing;
  const fullClosed=await (await worker.fetch('https://collector.internal/reference',{method:'POST',body:JSON.stringify({previous:closing,records:[],feed:absent,now})})).json();
  const expectedClosed=fullClosed.vehicles[id].activity.outings[0],{trail:oldTrail,trail_truncated:oldFlag,...expectedFields}=expectedClosed,{trail:compactTrail,trail_truncated:compactFlag,...actualFields}=archive;
  assert.deepEqual(actualFields,expectedFields);assert.equal(archive.visits.length,30);assert.ok(compactTrail.length<=24);assert.equal(compactTrail[0][0],oldTrail[0][0]);assert.equal(compactTrail.at(-1)[0],oldTrail.at(-1)[0]);assert.equal(compactFlag,true);
  // An oversized restored record must fail atomically, rather than dropping its history.
  const oversized=structuredClone(original);oversized.vehicles[id].activity.outings[0].visits[0].retained_note='x'.repeat(1820000);
  const oldPayload=JSON.stringify(oversized);
  await db.prepare('UPDATE rt_vehicles SET payload=? WHERE bucket=?').bind(oldPayload,part).run();
  await db.prepare("UPDATE rt_meta SET payload=? WHERE id='feed:vp'").bind(JSON.stringify(feed)).run();
  assert.equal((await worker.fetch('https://collector.internal/vehicles?partition='+part,{method:'POST'})).status,503);
  assert.equal((await db.prepare('SELECT payload FROM rt_vehicles WHERE bucket=?').bind(part).first()).payload,oldPayload);
 }finally{await mf.dispose();}
});
