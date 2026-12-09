import {decodeProtobuf} from './protobuf.mjs';
import {normalizeFeed,serviceDate,instanceKey,shard,mergeObservation} from './feed.mjs';
import {applyVehicleSnapshot,sourceIsFresh} from './vehicles.mjs';
import {routeContext} from './route-context.mjs';
import {hotVehicleSQL,restoredBucketSQL,archiveInsertSQL} from './history-storage.mjs';
import {failureReason} from './failure.mjs';
const URLs={vp:'https://nextrip-public-api.azure-api.net/octranspo/gtfs-rt-vp/beta/v1/VehiclePositions',tu:'https://nextrip-public-api.azure-api.net/octranspo/gtfs-rt-tp/beta/v1/TripUpdates'};
const json=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
const dayFormatter=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Toronto',year:'numeric',month:'2-digit',day:'2-digit'});
const day=timestamp=>dayFormatter.format(new Date(timestamp*1000));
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
  // D1 extracts one bucket for vehicle jobs, instead of parsing the entire fleet
  // sixteen times. This changes storage layout only, not which records are kept.
  const records=feed.records;
  feed.count=records.length;feed.undated=records.filter(r=>!/^\d{8}$/.test(r.start_date)).length;
  feed.unidentified=records.filter(r=>!r.vehicle_id).length;
  if(kind==='vp'){feed.vehicle_buckets=Array.from({length:16},()=>[]);for(const r of records)feed.vehicle_buckets[shard(r.vehicle_id)].push(r);delete feed.records;}
  const previous=await env.DB.prepare("SELECT json_object('timestamp',json_extract(payload,'$.timestamp'),'failed_at',json_extract(payload,'$.failed_at'),'last_failure_at',json_extract(payload,'$.last_failure_at')) AS payload FROM rt_meta WHERE id=?").bind('feed:'+kind).first();
  const old=previous?JSON.parse(previous.payload):null;
  if(old?.timestamp>feed.timestamp)throw Error('Realtime feed timestamp moved backward');
  feed.schedule_sha256=scheduleHash;
  feed.last_failure_at=old?.failed_at??old?.last_failure_at??null;
  if(kind==='vp')feed.schedule=schedule;
  feed.error=feed.stale?'Realtime feed is stale or future-dated':null;
  if(feed.stale){feed.failed_at=now;feed.last_failure_at=now;}
  await meta(env.DB,'feed:'+kind,feed,now);
  return {ok:!feed.stale,kind,timestamp:feed.timestamp,records:records.length};
 }catch(error){
  await env.DB.prepare("INSERT INTO rt_meta(id,payload,updated_at) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET payload=json_set(rt_meta.payload,'$.error',?,'$.failed_at',?,'$.last_failure_at',?),updated_at=excluded.updated_at").bind('feed:'+kind,JSON.stringify({kind,records:[],timestamp:null,error:error.message,failed_at:now,last_failure_at:now}),now,error.message,now,now).run();
  return {ok:false,kind,error:error.message};
 }
}
async function merge(env,partition,now){
 const feedRows=await env.DB.prepare("SELECT payload FROM rt_meta WHERE id IN ('feed:vp','feed:tu')").all();
 const feeds=feedRows.results.map(r=>JSON.parse(r.payload)).filter(f=>sourceIsFresh(f,now)&&/^[a-f0-9]{64}$/.test(f.schedule_sha256||''));
 const selected=[],earliest=day(now-2*86400),latest=day(now+86400);
 for(const f of feeds)for(const source of f.records||f.vehicle_buckets?.flat()||[]){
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
export async function vehicleSlice(request,env){
 const {partition,ids,records,feed,previous:metadata,now}=await request.json();
 if(!Number.isInteger(partition)||partition<0||partition>=16||!Array.isArray(ids)||!Array.isArray(records)||ids.length>2048||!sourceIsFresh(feed,now))return json({error:'Invalid slice'},400);
 // Direct lookup avoids scanning every stored vehicle for ordinary GTFS IDs.
 // Unusual keys use equality over json_each, preserving quotes and punctuation.
 const ordinary=ids.every(id=>typeof id==='string'&&/^[A-Za-z0-9_-]+$/.test(id));
 const state="json_extract(v.payload,'$.vehicles.'||json_quote(i.value))";
 // A nearly completed absence can close an outing, which still needs its full
 // sample trail for the established 24-point archive compaction.
 const elapsed=Number(feed.timestamp)-Number(metadata?.snapshot_at??feed.timestamp),step=Number.isFinite(elapsed)?Math.max(0,elapsed):900;
 const strip=`(coalesce(json_extract(${state},'$.activity.healthy_absence_s'),0)+${step}<900 OR json_extract(${state},'$.present')=1 AND json_extract(?3,'$.'||json_quote(i.value))=1)`;
 const hot=hotVehicleSQL(state,strip);
 const selected=ordinary
  ?await env.DB.prepare(`WITH source(payload) AS MATERIALIZED (SELECT jsonb(payload) FROM rt_vehicles WHERE bucket=?2) SELECT json_group_object(i.value,json(${hot})) AS vehicles FROM source v,json_each(?1) i WHERE json_type(v.payload,'$.vehicles.'||json_quote(i.value)) IS NOT NULL`).bind(JSON.stringify(ids),partition,JSON.stringify(Object.fromEntries(records.map(r=>[r.vehicle_id,1])))).first()
  :await env.DB.prepare("SELECT json_group_object(j.key,json(j.value)) AS vehicles FROM rt_vehicles v,json_each(v.payload,'$.vehicles') j WHERE v.bucket=? AND j.key IN (SELECT value FROM json_each(?))").bind(partition,JSON.stringify(ids)).first();
 const previous=metadata?{...metadata,vehicles:JSON.parse(selected?.vehicles||'{}')}:null;
 const contexts=new Map(),budget={remaining:36,fetch:env.ROUTE_ASSETS?env.ROUTE_ASSETS.fetch.bind(env.ROUTE_ASSETS):(...args)=>fetch(...args),
   ensureProfile:async(id,path)=>{
    const usedAfter=Math.floor(now/86400)*86400;
    const existing=await env.DB.prepare('SELECT updated_at FROM rt_profiles WHERE id=?').bind(id).first();
    if(existing){if(existing.updated_at<usedAfter){if(budget.remaining--<=0)return false;await env.DB.prepare('UPDATE rt_profiles SET updated_at=? WHERE id=? AND updated_at<?').bind(now,id,usedAfter).run();}return true;}
    if(budget.remaining<2)return false;budget.remaining-=2; // fetch plus D1 insert
    let raw;try{const response=await budget.fetch('https://route-block-distance.pages.dev'+path,{redirect:'manual',signal:AbortSignal.timeout(5000),cf:{cacheTtl:86400}});if(!response.ok)return false;raw=await response.text();}catch{return false;}
    if(raw.length>1800000)return false;
    await env.DB.prepare('INSERT OR IGNORE INTO rt_profiles(id,payload,updated_at) VALUES (?,?,?)').bind(id,raw,now).run();
    return true;
   },
   readProfile:async id=>{const row=await env.DB.prepare('SELECT payload FROM rt_profiles WHERE id=?').bind(id).first();return row?JSON.parse(row.payload):null;},
   saveProfile:async(id,profile)=>{await env.DB.prepare('INSERT INTO rt_profiles(id,payload,updated_at) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET updated_at=excluded.updated_at WHERE rt_profiles.updated_at<?').bind(id,JSON.stringify(profile),now,Math.floor(now/86400)*86400).run();}};
  for(const r of records){if(r.timestamp>0&&now-r.timestamp<=120&&r.timestamp-now<=30&&r.timestamp>(previous?.vehicles?.[r.vehicle_id]?.activity?.last_observation?.timestamp||0)){const context=await routeContext(r,feed.schedule,budget);if(context)contexts.set(r.vehicle_id,context);}}
 const result=applyVehicleSnapshot(previous,records,feed,now,contexts),archives=[];
 if(!result.changed)throw Error('Slice snapshot is not newer');
  // Closed summaries are written once, atomically with removing them from the active bucket.
  // This bounds the per-minute state size without discarding historical outing rows.
  for(const state of Object.values(result.document.vehicles))if(state.activity){
   for(const outing of state.activity.outings.filter(o=>o.end_at)){
    if(outing.__trail_delta)throw Error('A closing activity period requires its full sample trail');
    if(outing.trail.length>24){const original=outing.trail;outing.trail=original.filter((p,i)=>i===0||i===original.length-1||i%Math.ceil(original.length/22)===0).map((p,i,rows)=>{if(i===0)return p;const from=original.indexOf(rows[i-1]),to=original.indexOf(p);return original.slice(from+1,to+1).some(v=>v[3]==='gap')?[p[0],p[1],p[2],'gap']:p;});outing.trail_truncated=true;}
    const payload=JSON.stringify({vehicle_id:state.vehicle_id,vehicle_label:state.vehicle_label,outing});
    archives.push([outing.outing_id,state.vehicle_id,day(outing.start_at),day(outing.end_at),payload]);
    state.activity.last_closed_at=outing.end_at;
   }
   state.activity.outings=state.activity.outings.filter(o=>!o.end_at);
  }
 // Only the coordinator writes state and archives, in one atomic D1 batch.
 return new Response(JSON.stringify(result.document.vehicles)+'\n'+JSON.stringify(archives),{headers:{'Content-Type':'application/x-ndjson','Cache-Control':'no-store'}});
}
async function mergeVehicles(env,partition,now){
 if(!env.SLICES)throw Error('Private slice processor is not configured');
 const row=await env.DB.prepare("SELECT json_remove(payload,'$.records','$.vehicle_buckets') AS metadata,json_extract(payload,?) AS records,CASE WHEN json_type(payload,'$.vehicle_buckets') IS NULL THEN json_extract(payload,'$.records') END AS legacy_records FROM rt_meta WHERE id='feed:vp'").bind('$.vehicle_buckets['+partition+']').first();
 const feed=row?{...JSON.parse(row.metadata),records:JSON.parse(row.records||row.legacy_records||'[]')}:null;
 if(!sourceIsFresh(feed,now))return {ok:true,partition,buckets:0,unavailable:true};
 const existing=await env.DB.prepare("SELECT json_remove(payload,'$.vehicles') AS metadata,(SELECT json_group_array(key) FROM json_each(v.payload,'$.vehicles') WHERE json_extract(value,'$.present')=1 OR coalesce(json_array_length(value,'$.activity.outings'),0)>0) AS ids FROM rt_vehicles v WHERE bucket=?").bind(partition).first();
 const previous=existing?JSON.parse(existing.metadata):null;
 if(previous?.snapshot_at>=feed.timestamp)return {ok:true,partition,buckets:0};
 const latest=new Map();for(const r of feed.records)if(r.vehicle_id&&shard(r.vehicle_id)===partition&&(!latest.has(r.vehicle_id)||(r.timestamp||0)>(latest.get(r.vehicle_id).timestamp||0)))latest.set(r.vehicle_id,r);
 let allIds=[...new Set([...JSON.parse(existing?.ids||'[]'),...latest.keys()])].sort();
 const ordinary=allIds.every(id=>/^[A-Za-z0-9_-]+$/.test(id));
 if(!ordinary){const all=await env.DB.prepare("SELECT json_group_array(key) AS ids FROM rt_vehicles v,json_each(v.payload,'$.vehicles') WHERE bucket=?").bind(partition).first();allIds=[...new Set([...JSON.parse(all?.ids||'[]'),...latest.keys()])].sort();}
 const middle=Math.ceil(allIds.length/2),groups=[allIds.slice(0,middle),allIds.slice(middle)];
 const {records:unused,...metadata}=feed;
 const parts=await Promise.all(groups.map(async ids=>{
  const response=await env.SLICES.fetch('https://slices.internal/slice',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({partition,ids,records:ids.flatMap(id=>latest.has(id)?[latest.get(id)]:[]),feed:metadata,previous,now})});
  if(!response.ok)throw Error('Vehicle slice failed');
  const text=await response.text(),separator=text.indexOf('\n');if(separator<0)throw Error('Invalid slice response');
  return {vehicles:text.slice(0,separator),archives:JSON.parse(text.slice(separator+1))};
 }));
 const vehicleJSON=parts.map(p=>p.vehicles.slice(1,-1)).filter(Boolean).join(',');
 const payload='{"snapshot_at":'+feed.timestamp+',"received_at":'+feed.received_at+',"vehicles":{'+vehicleJSON+'}}';
 if(new TextEncoder().encode(payload).length>1800000)throw Error('Vehicle history shard is full');
 const statements=parts.flatMap(p=>p.archives).map(args=>env.DB.prepare(archiveInsertSQL(ordinary)).bind(...args,partition));
 statements.push(env.DB.prepare(`INSERT INTO rt_vehicles(bucket,payload,updated_at) VALUES (?1,${restoredBucketSQL(ordinary,ordinary?allIds:null)},?3) ON CONFLICT(bucket) DO UPDATE SET payload=excluded.payload,updated_at=excluded.updated_at`).bind(partition,payload,now));
 await env.DB.batch(statements);
 await env.DB.prepare("INSERT OR IGNORE INTO rt_meta(id,payload,updated_at) VALUES ('vehicle_tracking',?,?)").bind(JSON.stringify({started_at:now}),now).run();
 if(partition===0)await env.DB.prepare("INSERT OR IGNORE INTO rt_meta(id,payload,updated_at) VALUES ('outing_tracking',?,?)").bind(JSON.stringify({started_at:now,absence_seconds:900,max_pair_seconds:180}),now).run();
 return {ok:true,partition,buckets:1,slices:2};
}

export default {
 async fetch(request,env){
  if(!env.DB)return json({error:'History database is not configured'},503);
  if(request.method!=='POST')return json({error:'Private collector'},405);
  const u=new URL(request.url),now=Math.floor(Date.now()/1000);
  try{
   if(u.pathname==='/slice')return await vehicleSlice(request,env);
   if(u.pathname==='/capture'&&['vp','tu'].includes(u.searchParams.get('kind'))){const body=await request.json();if(body.schedule_sha256!=null&&!/^[a-f0-9]{64}$/.test(body.schedule_sha256))return json({error:'Invalid schedule version'},400);return json(await capture(env,u.searchParams.get('kind'),now,body.schedule_sha256??null,body.schedule));}
   const part=Number(u.searchParams.get('partition'));
   if(u.pathname==='/merge'&&Number.isInteger(part)&&part>=0&&part<4)return json(await merge(env,part,now));
   if(u.pathname==='/vehicles'&&Number.isInteger(part)&&part>=0&&part<16)return json(await mergeVehicles(env,part,now));
   return json({error:'Not found'},404);
  }catch(error){console.error('Private collection failed:',failureReason(error));return json({error:'Realtime collection failed; previous observations retained'},503);}
 }
};
