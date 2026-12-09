import {decodeProtobuf} from './protobuf.mjs';
import {normalizeFeed,serviceDate,instanceKey,shard,mergeObservation} from './feed.mjs';
import {applyVehicleSnapshot,sourceIsFresh} from './vehicles.mjs';
import {routeContext} from './route-context.mjs';
const URLs={vp:'https://nextrip-public-api.azure-api.net/octranspo/gtfs-rt-vp/beta/v1/VehiclePositions',tu:'https://nextrip-public-api.azure-api.net/octranspo/gtfs-rt-tp/beta/v1/TripUpdates'};
const json=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
const day=timestamp=>new Intl.DateTimeFormat('en-CA',{timeZone:'America/Toronto',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(timestamp*1000));
const fresh=(r,now)=>r.timestamp!=null&&now-r.timestamp<=120&&r.timestamp-now<=30;
async function meta(db,id,payload,now){await db.prepare('INSERT INTO rt_meta(id,payload,updated_at) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload,updated_at=excluded.updated_at').bind(id,JSON.stringify(payload),now).run();}
async function capture(env,kind,now,scheduleHash,schedule=null){
 if(!env.PROD_API_KEY)throw Error('OC Transpo subscription key is not configured');
 const endpoint=env[kind==='vp'?'VP_URL':'TU_URL']||URLs[kind],url=new URL(endpoint);
 if(url.origin!=='https://nextrip-public-api.azure-api.net'||!url.pathname.startsWith('/octranspo/gtfs-rt-'))throw Error('Unsupported realtime endpoint');
 try{
  const response=await fetch(url,{headers:{'Ocp-Apim-Subscription-Key':env.PROD_API_KEY,Accept:'application/x-protobuf'},redirect:'manual',signal:AbortSignal.timeout(15000),cf:{cacheTtl:0}});
  if(!response.ok)throw Error(`OC Transpo returned HTTP ${response.status}`);
  const reader=response.body.getReader(),chunks=[];let size=0;
  for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>12*1024*1024){await reader.cancel();throw Error('Realtime response exceeds size limit');}chunks.push(value);}
  const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
  const head=new TextDecoder().decode(bytes.subarray(0,50)).trimStart();
  const doc=head.startsWith('{')?JSON.parse(new TextDecoder().decode(bytes)):decodeProtobuf(bytes);
  const feed=normalizeFeed(doc,kind,now);
  const previous=await env.DB.prepare('SELECT payload FROM rt_meta WHERE id=?').bind('feed:'+kind).first();
  const old=previous?JSON.parse(previous.payload):null;
  if(old?.timestamp>feed.timestamp)throw Error('Realtime feed timestamp moved backward');
  feed.schedule_sha256=scheduleHash;
  feed.last_failure_at=old?.failed_at??old?.last_failure_at??null;
  if(kind==='vp')feed.schedule=schedule;
  feed.error=feed.stale?'Realtime feed is stale or future-dated':null;
  if(feed.stale){feed.failed_at=now;feed.last_failure_at=now;}
  await meta(env.DB,'feed:'+kind,feed,now);
  return {ok:!feed.stale,kind,timestamp:feed.timestamp,records:feed.records.length};
 }catch(error){
  const prior=await env.DB.prepare('SELECT payload FROM rt_meta WHERE id=?').bind('feed:'+kind).first();
  const last=prior?JSON.parse(prior.payload):{kind,records:[],timestamp:null};
  await meta(env.DB,'feed:'+kind,{...last,error:error.message,failed_at:now},now);return {ok:false,error:error.message};
 }
}
async function merge(env,partition,now){
 const feedRows=await env.DB.prepare("SELECT payload FROM rt_meta WHERE id IN ('feed:vp','feed:tu')").all();
 const feeds=feedRows.results.map(r=>JSON.parse(r.payload)).filter(f=>sourceIsFresh(f,now)&&/^[a-f0-9]{64}$/.test(f.schedule_sha256||''));
 const selected=[],earliest=day(now-2*86400),latest=day(now+86400);
 for(const f of feeds)for(const source of f.records){
  const r={...source,schedule_sha256:f.schedule_sha256};
  const date=serviceDate(r.start_date),key=instanceKey(r);
  if(!date||!r.trip_id||!fresh(r,now)||Math.floor(shard(key)/4)!==partition)continue;
  if(date<earliest||date>latest)continue;
  selected.push({kind:f.kind,r,date,key,bucket:shard(key)});
 }
 const buckets=[partition*4,partition*4+1,partition*4+2,partition*4+3];
 const dates=[...new Set(selected.map(r=>r.date))];if(!dates.length)return {ok:true,partition,buckets:0};
 const existing=await env.DB.prepare('SELECT service_date,bucket,payload FROM rt_state WHERE service_date IN ('+dates.map(()=>'?').join(',')+') AND bucket IN (?,?,?,?)').bind(...dates,...buckets).all();
 const documents=new Map(existing.results.map(row=>[row.service_date+':'+row.bucket,{date:row.service_date,bucket:row.bucket,trips:JSON.parse(row.payload)}]));
 const changed=new Set();
 for(const {kind,r,date,key,bucket} of selected){
  const id=date+':'+bucket;if(!documents.has(id))documents.set(id,{date,bucket,trips:{}});
  const document=documents.get(id);let state=document.trips[key];
  if(kind==='vp'){
   if(r.relationship!=='SCHEDULED')continue;
   if(state?.last?.timestamp>=r.timestamp)continue;
   state=mergeObservation(state,r,now);
  }else{
   if(state?.update?.timestamp>=r.timestamp)continue;
   state=state||{trip_id:r.trip_id,start_date:r.start_date,start_time:r.start_time,first_seen_at:now,ranges:[],observations:0,observed_s:0,odometer_m:null,gaps:0,vehicle_changes:0,schedule_sha256:r.schedule_sha256};
   state.update=r;
  }
  document.trips[key]=state;changed.add(id);
 }
 const statements=[];
 for(const id of changed){const d=documents.get(id),payload=JSON.stringify(d.trips);if(new TextEncoder().encode(payload).length>1800000)throw Error('Realtime history shard is full');statements.push(env.DB.prepare('INSERT INTO rt_state(service_date,bucket,payload,updated_at) VALUES (?,?,?,?) ON CONFLICT(service_date,bucket) DO UPDATE SET payload=excluded.payload,updated_at=excluded.updated_at').bind(d.date,d.bucket,payload,now));}
 if(statements.length)await env.DB.batch(statements);
 return {ok:true,partition,buckets:statements.length};
}
async function mergeVehicles(env,partition,now){
 const row=await env.DB.prepare("SELECT payload FROM rt_meta WHERE id='feed:vp'").first();
 const feed=row?JSON.parse(row.payload):null;
 if(!sourceIsFresh(feed,now))return {ok:true,partition,buckets:0,unavailable:true};
 const buckets=[partition];
 const existing=await env.DB.prepare('SELECT bucket,payload FROM rt_vehicles WHERE bucket=?').bind(partition).all();
 const documents=new Map(existing.results.map(r=>[r.bucket,JSON.parse(r.payload)])),statements=[];
 for(const bucket of buckets){
  const latest=new Map();for(const r of feed.records)if(r.vehicle_id&&shard(r.vehicle_id)===bucket&&(!latest.has(r.vehicle_id)||(r.timestamp||0)>(latest.get(r.vehicle_id).timestamp||0)))latest.set(r.vehicle_id,r);
  const records=[...latest.values()];
  const previous=documents.get(bucket);if(previous?.snapshot_at>=feed.timestamp)continue;
  const contexts=new Map(),budget={remaining:36,fetch:env.ROUTE_ASSETS?env.ROUTE_ASSETS.fetch.bind(env.ROUTE_ASSETS):fetch,
   readProfile:async id=>{const row=await env.DB.prepare('SELECT payload FROM rt_profiles WHERE id=?').bind(id).first();return row?JSON.parse(row.payload):null;},
   saveProfile:async(id,profile)=>{await env.DB.prepare('INSERT INTO rt_profiles(id,payload,updated_at) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET updated_at=excluded.updated_at WHERE rt_profiles.updated_at<?').bind(id,JSON.stringify(profile),now,Math.floor(now/86400)*86400).run();}};
  for(const r of records){if(r.timestamp>0&&now-r.timestamp<=120&&r.timestamp-now<=30){const context=await routeContext(r,feed.schedule,budget);if(context)contexts.set(r.vehicle_id,context);}}
  const result=applyVehicleSnapshot(previous,records,feed,now,contexts);if(!result.changed)continue;
  // Closed summaries are written once, atomically with removing them from the active bucket.
  // This bounds the per-minute state size without discarding historical outing rows.
  for(const state of Object.values(result.document.vehicles))if(state.activity){
   for(const outing of state.activity.outings.filter(o=>o.end_at)){
    if(outing.trail.length>24){const original=outing.trail;outing.trail=original.filter((p,i)=>i===0||i===original.length-1||i%Math.ceil(original.length/22)===0).map((p,i,rows)=>{if(i===0)return p;const from=original.indexOf(rows[i-1]),to=original.indexOf(p);return original.slice(from+1,to+1).some(v=>v[3]==='gap')?[p[0],p[1],p[2],'gap']:p;});outing.trail_truncated=true;}
    const payload=JSON.stringify({vehicle_id:state.vehicle_id,vehicle_label:state.vehicle_label,outing});
    statements.push(env.DB.prepare('INSERT OR IGNORE INTO rt_outings(outing_id,vehicle_id,start_date,end_date,payload) VALUES (?,?,?,?,?)').bind(outing.outing_id,state.vehicle_id,day(outing.start_at),day(outing.end_at),payload));
    state.activity.last_closed_at=outing.end_at;
   }
   state.activity.outings=state.activity.outings.filter(o=>!o.end_at);
  }
  const payload=JSON.stringify(result.document);if(new TextEncoder().encode(payload).length>1800000)throw Error('Vehicle history shard is full');
  statements.push(env.DB.prepare('INSERT INTO rt_vehicles(bucket,payload,updated_at) VALUES (?,?,?) ON CONFLICT(bucket) DO UPDATE SET payload=excluded.payload,updated_at=excluded.updated_at').bind(bucket,payload,now));
 }
 if(statements.length)await env.DB.batch(statements);
 // Idempotent metadata records when this feature started; never backfill from trip aggregates.
 await env.DB.prepare("INSERT OR IGNORE INTO rt_meta(id,payload,updated_at) VALUES ('vehicle_tracking',?,?)").bind(JSON.stringify({started_at:now}),now).run();
 if(partition===0)await env.DB.prepare("INSERT OR IGNORE INTO rt_meta(id,payload,updated_at) VALUES ('outing_tracking',?,?)").bind(JSON.stringify({started_at:now,absence_seconds:900,max_pair_seconds:180}),now).run();
 return {ok:true,partition,buckets:statements.length};
}
export default {
 async fetch(request,env){
  if(!env.DB)return json({error:'History database is not configured'},503);
  if(request.method!=='POST')return json({error:'Private collector'},405);
  const u=new URL(request.url),now=Math.floor(Date.now()/1000);
  try{
   if(u.pathname==='/capture'&&['vp','tu'].includes(u.searchParams.get('kind'))){const body=await request.json();if(body.schedule_sha256!=null&&!/^[a-f0-9]{64}$/.test(body.schedule_sha256))return json({error:'Invalid schedule version'},400);return json(await capture(env,u.searchParams.get('kind'),now,body.schedule_sha256??null,body.schedule));}
   const part=Number(u.searchParams.get('partition'));
   if(u.pathname==='/merge'&&Number.isInteger(part)&&part>=0&&part<4)return json(await merge(env,part,now));
   if(u.pathname==='/vehicles'&&Number.isInteger(part)&&part>=0&&part<16)return json(await mergeVehicles(env,part,now));
   return json({error:'Not found'},404);
  }catch{return json({error:'Realtime collection failed; previous observations retained'},503);}
 }
};
