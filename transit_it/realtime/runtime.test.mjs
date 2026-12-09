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
const directory=new URL('.',import.meta.url).pathname,sha='a'.repeat(64);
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
 const response=()=>stage===3?new Response('Unavailable',{status:503}):Response.json({header:{gtfs_realtime_version:'2.0',timestamp:now-90+stage*30},entity:stage===1?[]:[{id:'bus',vehicle:{vehicle:{id:'BUS',label:'6723'},timestamp:now-90+stage*30,position:{latitude:45,longitude:-75},...(stage===2?{trip:{trip_id:'new-trip'}}:{})}}]});
 const mf=new Miniflare(convertV4MiniflareOptions({workers:[
  {name:'collector',modules:[{type:'ESModule',path:resolve(directory,'fixture-presence.js'),contents:collector}],modulesRoot:directory,compatibilityDate:'2026-12-01',d1Databases:{DB:'presence-runtime'},bindings:{PROD_API_KEY:'fixture-only'},serviceBindings:{FIXTURES:async()=>response()}},
  {name:'api',modules:[{type:'ESModule',path:resolve(directory,'worker.js'),contents:await readFile(resolve(directory,'worker.js'),'utf8')}],modulesRoot:directory,compatibilityDate:'2026-12-01',d1Databases:{DB:'presence-runtime'},serviceBindings:{COLLECTOR:'collector'}}
 ]}));
 try{
  const db=await mf.getD1Database('DB','api');await db.exec((await readFile(resolve(directory,'schema.sql'),'utf8')).replaceAll('\n',' '));
  await db.prepare("INSERT INTO rt_meta(id,payload,updated_at) VALUES ('collection',?,?)").bind(JSON.stringify({last_check:now}),now).run();
  const privateWorker=await mf.getWorker('collector'),api=await mf.getWorker('api'),part=Math.floor(shard('BUS')/4);
  const collect=async()=>{await privateWorker.fetch('https://collector.internal/capture?kind=vp',{method:'POST',headers:{'Content-Type':'application/json'},body:'{"schedule_sha256":null}'});return privateWorker.fetch('https://collector.internal/vehicles?partition='+part,{method:'POST'});};
  const read=async()=>{const r=await api.fetch('https://api.test/vehicles');assert.equal(r.status,200);const text=await r.text();assert.ok(!text.includes('fixture-only'));return JSON.parse(text);};
  const vehicle=p=>p.shards.flatMap(d=>Object.values(d.vehicles)).find(v=>v.vehicle_id==='BUS');
  assert.equal((await collect()).status,200);let p=await read();assert.equal(vehicle(p).present,true);assert.equal(vehicle(p).last.trip_id,'');assert.equal(vehicle(p).vehicle_label,'6723');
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
  {name:'collector',modules:[{type:'ESModule',path:resolve(directory,'fixture-collector.js'),contents:collector}],modulesRoot:directory,compatibilityDate:'2026-12-01',d1Databases:{DB:'live-runtime'},bindings:{PROD_API_KEY:'fixture-only'},serviceBindings:{FIXTURES:async request=>new Response(JSON.stringify(doc()),{headers:{'Content-Type':'application/json'}})}},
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
  {name:'collector',modules:[{type:'ESModule',path:resolve(directory,'fixture-dispatcher.js'),contents:collector}],modulesRoot:directory,compatibilityDate:'2026-12-01',d1Databases:{DB:'dispatcher-runtime'},bindings:{PROD_API_KEY:'fixture-only'},serviceBindings:{FIXTURES:async()=>Response.json(doc)}},
  {name:'api',modules:[{type:'ESModule',path:resolve(directory,'worker.js'),contents:worker}],modulesRoot:directory,compatibilityDate:'2026-12-01',d1Databases:{DB:'dispatcher-runtime'},serviceBindings:{COLLECTOR:'collector',SCHEDULE:async()=>new Response('Unavailable',{status:503})}}
 ]}));
 try{
  const db=await mf.getD1Database('DB','api');await db.exec((await readFile(resolve(directory,'schema.sql'),'utf8')).replaceAll('\n',' '));
  const api=await mf.getWorker('api');await api.fetch('https://api.test/vehicles');
  let collected;for(let n=0;n<100;n++){collected=await db.prepare("SELECT payload FROM rt_meta WHERE id='collection'").first();if(collected)break;await new Promise(resolve=>setTimeout(resolve,30));}
  assert.ok(collected,'Background dispatcher completed');const status=JSON.parse(collected.payload);assert.match(status.schedule_error,/Vehicle visibility continues/);assert.equal(status.partitions.length,8);
  const p=await (await api.fetch('https://api.test/vehicles')).json();const records=p.shards.flatMap(d=>Object.values(d.vehicles));assert.equal(records.length,1);assert.equal(records[0].vehicle_id,'UNASSIGNED');assert.equal(records[0].present,true);
 }finally{await mf.dispose();}
});
