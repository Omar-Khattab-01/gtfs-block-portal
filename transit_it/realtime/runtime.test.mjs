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
  const api=await mf.getWorker('api');
  await api.scheduled({scheduledTime:Date.now(),cron:'* * * * *'});
  await (await mf.getWorker('secondary')).scheduled({scheduledTime:Date.now(),cron:'* * * * *'});
  let collected;for(let n=0;n<100;n++){collected=await db.prepare("SELECT payload FROM rt_meta WHERE id='collection'").first();if(collected)break;await new Promise(resolve=>setTimeout(resolve,30));}
  assert.ok(collected,'Scheduled dispatcher completed');const status=JSON.parse(collected.payload);assert.match(status.schedule_error,/Vehicle visibility continues/);assert.equal(status.partitions.length,12);
  const p=await (await api.fetch('https://api.test/vehicles')).json();const records=p.shards.flatMap(d=>Object.values(d.vehicles));assert.equal(records.length,1);assert.equal(records[0].vehicle_id,'UNASSIGNED');assert.equal(records[0].present,true);
 }finally{await mf.dispose();}
});
test('Hybrid route assets produce persisted vehicle outing revenue estimates through the real Workers/D1 API',async()=>{
 const bundle=await build({entryPoints:[resolve(directory,'collector.js')],bundle:true,write:false,format:'esm',target:'es2022'});
 const collector=bundle.outputFiles[0].text.replace('await fetch(url,','await env.FIXTURES.fetch(url,');
 const now=Math.floor(Date.now()/1000),date=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Toronto',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());let second=false,absent=false;
 const doc=()=>({header:{gtfs_realtime_version:'2.0',timestamp:absent?now:now-(second?30:90)},entity:absent?[]:[{id:'v',vehicle:{vehicle:{id:'0042'},trip:{trip_id:'T',route_id:'R',start_date:date.replaceAll('-',''),start_time:'23:50:00'},timestamp:now-(second?30:90),position:{latitude:second?45.0008:45.0002,longitude:-75}}}]});
 const geometry={distance_km:.3,points:[[45,-75,0],[45.001,-75,.1],[45.001,-74.998,.3]]};
 const assets=async request=>{const path=new URL(request.url).pathname;return Response.json(path.includes('/trips/')?{T:{route_id:'R',block_id:'01-12',service_id:'S',start:85800,end:87000,distance_km:.3,profile:'c'.repeat(24),matcher:1}}:path.includes('/matchers/')?{...geometry,segments:[[0,1],[1,2]],cells:{'18000:-30000':[0,1]}}:geometry);};
 const mf=new Miniflare(convertV4MiniflareOptions({workers:[
  {name:'collector',modules:[{type:'ESModule',path:resolve(directory,'fixture-hybrid.js'),contents:collector}],modulesRoot:directory,compatibilityDate:'2026-12-01',d1Databases:{DB:'hybrid-runtime'},bindings:{PROD_API_KEY:'fixture-only'},serviceBindings:{SLICES:'collector',FIXTURES:async()=>Response.json(doc()),ROUTE_ASSETS:assets}},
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
  const profileId='v1:'+sha+':'+ 'c'.repeat(24),profileResponse=await api.fetch('https://api.test/profile?id='+profileId);
  assert.equal(profileResponse.status,200);assert.equal((await profileResponse.json()).distance_km,.3);
  assert.equal((await db.prepare('SELECT count(*) AS n FROM rt_profiles').first()).n,1);
  assert.equal((await api.fetch('https://api.test/profile?id=bad')).status,400);
  assert.equal((await api.fetch('https://api.test/profile?id='+profileId,{method:'POST'})).status,405);
  const stored=JSON.parse((await db.prepare('SELECT payload FROM rt_vehicles WHERE bucket=?').bind(shard('0042')).first()).payload),state=stored.vehicles['0042'];
  stored.snapshot_at=now-60;state.present=false;state.last_seen_at=now-960;state.activity.healthy_absence_s=840;state.activity.outings[0].start_at=now-1020;state.activity.outings[0].last_seen_at=now-960;
  await db.prepare('UPDATE rt_vehicles SET payload=? WHERE bucket=?').bind(JSON.stringify(stored),shard('0042')).run();
  absent=true;await collect();const archived=await (await api.fetch('https://api.test/vehicles?date='+localDate(now-960))).json();
  assert.equal(archived.archived.length,1);assert.equal(archived.archived[0].outing.end_at,now-960);assert.equal(archived.archived[0].vehicle_id,'0042');
  assert.equal(archived.shards.flatMap(d=>Object.values(d.vehicles))[0].activity.outings.length,0);assert.equal((await db.prepare('SELECT count(*) AS n FROM rt_outings').first()).n,1);
  assert.equal((await api.fetch('https://api.test/vehicles?date=2026-02-31')).status,400);
  const inserts=Array.from({length:501},(_,i)=>db.prepare('INSERT INTO rt_outings(outing_id,vehicle_id,start_date,end_date,payload) VALUES (?,?,?,?,?)').bind('page'+String(i).padStart(4,'0'),'4001',date,date,JSON.stringify({vehicle_id:'4001',outing:{outing_id:'page'+String(i).padStart(4,'0')}})));
  for(let offset=0;offset<inserts.length;offset+=50)await db.batch(inserts.slice(offset,offset+50));
  const page1=await (await api.fetch('https://api.test/vehicles?vehicle=4001')).json();assert.equal(page1.archived.length,500);assert.ok(page1.next_cursor);
  const page2=await (await api.fetch('https://api.test/vehicles?vehicle=4001&cursor='+encodeURIComponent(page1.next_cursor))).json();assert.equal(page2.archived.length,1);assert.equal(page2.next_cursor,null);assert.equal(page2.shards.length,0);
  assert.equal(new Set([...page1.archived,...page2.archived].map(r=>r.outing.outing_id)).size,501);
  assert.equal((await (await api.fetch('https://api.test/vehicles?vehicle=0042')).json()).archived.length,1);
  assert.equal((await api.fetch('https://api.test/vehicles?cursor=bad')).status,400);

 }finally{await mf.dispose();}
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
