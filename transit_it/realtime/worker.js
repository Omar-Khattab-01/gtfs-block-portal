// Cache public report bodies, never collector requests or authenticated responses.
// Both dispatcher stamps participate: a completed second half invalidates a
// report cached after the first half. Each region maintains its own cache.
export async function reportCache(request,env,ctx,selection,cache=globalThis.caches?.default){
 if(!cache||!ctx?.waitUntil||request.headers.has('Authorization')||request.headers.has('Cookie'))return null;
 try{
  const version=await env.DB.prepare("SELECT group_concat(id||':'||updated_at,'|') AS stamp,count(*) AS n FROM (SELECT id,updated_at FROM rt_meta WHERE id IN ('collection','vehicle_collection') ORDER BY id)").first();
  if(version?.n!==2)return null;
  const url=new URL('/__report-cache/v1',request.url);
  for(const key of ['date','start','end','vehicle','cursor'])url.searchParams.set(key,selection[key]||'');
  url.searchParams.set('version',version.stamp);
  const key=new Request(url),hit=await cache.match(key);
  return {key,cache,ctx,hit:hit?withHeaders(hit,'hit'):null};
 }catch{return null;}
}
function withHeaders(response,result){const headers=new Headers(response.headers);headers.set('Cache-Control','public, max-age=15');headers.set('X-Report-Cache',result);return new Response(response.body,{status:response.status,headers});}
export function storeReport(cacheState,response){
 if(!cacheState||!response.ok)return response;
 const copy=response.clone(),headers=new Headers(copy.headers);headers.set('Cache-Control','public, max-age=60');
 cacheState.ctx.waitUntil(cacheState.cache.put(cacheState.key,new Response(copy.body,{status:copy.status,headers})).catch(()=>{}));
 return withHeaders(response,'miss');
}

const headers={'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers});
const validDate=value=>/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+'T12:00:00Z'))&&new Date(value+'T12:00:00Z').toISOString().slice(0,10)===value;
const calendar=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Toronto',year:'numeric',month:'2-digit',day:'2-digit'});
export function calendarBoundary(date){
 let lo=Date.parse(date+'T12:00:00Z')/1000-18*3600,hi=lo+36*3600;
 while(hi-lo>1){const mid=Math.floor((lo+hi)/2);if(calendar.format(new Date(mid*1000))<date)lo=mid;else hi=mid;}
 return hi;
}
// Read metadata without transferring and parsing the entire feed on every page poll.
const metadataSQL="SELECT id, CASE WHEN id LIKE 'feed:%' THEN json_remove(json_set(payload,'$.count',coalesce(json_extract(payload,'$.count'),json_array_length(payload,'$.records'),0),'$.undated',coalesce(json_extract(payload,'$.undated'),(SELECT count(*) FROM json_each(rt_meta.payload,'$.records') WHERE length(json_extract(value,'$.start_date'))<>8)),'$.unidentified',coalesce(json_extract(payload,'$.unidentified'),(SELECT count(*) FROM json_each(rt_meta.payload,'$.records') WHERE json_extract(value,'$.vehicle_id')=''))),'$.records','$.vehicle_buckets','$.schedule') ELSE payload END AS payload FROM rt_meta";
export async function collect(env,now){
 if(!env.DB||!env.COLLECTOR)return;
 const lock=await env.DB.prepare('UPDATE rt_lock SET until_at=? WHERE id=1 AND until_at<? RETURNING id').bind(now+180,now).first();if(!lock)return;
 try{
  let schedule_sha256=null,schedule_error=null,schedule=null;
  try{
   const manifestResponse=await fetch('https://route-block-distance.pages.dev/data/manifest.json',{cache:'no-store',redirect:'manual',signal:AbortSignal.timeout(15000)});
   if(!manifestResponse.ok)throw Error();
   const manifest=await manifestResponse.json();if(!/^[a-f0-9]{64}$/.test(manifest.meta?.sha256||''))throw Error();
   schedule_sha256=manifest.meta.sha256;
   schedule={sha256:schedule_sha256,hybrid:manifest.hybrid,calendar:manifest.calendar,exceptions:manifest.exceptions};
  }catch{schedule_error='Schedule manifest unavailable; trip joins paused. Vehicle visibility continues.';}
  const results=[];
  for(const kind of ['vp','tu']){
   try{const r=await env.COLLECTOR.fetch('https://collector.internal/capture?kind='+kind,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({schedule_sha256,schedule:kind==='vp'?schedule:null})});if(!r.ok)throw Error();results.push(await r.json());}
   catch{
    results.push({ok:false,kind,error:'Capture invocation failed; previous observations retained'});
    try{await env.DB.prepare("UPDATE rt_meta SET payload=json_set(payload,'$.error','Capture invocation failed','$.failed_at',?,'$.last_failure_at',?) WHERE id=?").bind(now,now,'feed:'+kind).run();}catch{console.error('Capture failure marker could not be persisted');}
   }
  }
  const jobs=[...Array.from({length:4},(_,partition)=>({path:'merge',partition})),...Array.from({length:8},(_,partition)=>({path:'vehicles',partition}))],merged=[];
  // Bound simultaneous static-asset requests and split geometry CPU across vehicle buckets.
  for(let i=0;i<jobs.length;i+=2){if(i)await pause(2000);merged.push(...await Promise.all(jobs.slice(i,i+2).map(async({path,partition})=>{
   try{const r=await env.COLLECTOR.fetch('https://collector.internal/'+path+'?partition='+partition,{method:'POST'});if(!r.ok)throw Error();return {...await r.json(),kind:path};}
   catch{
    // Persist a boundary even when the child was terminated before its catch ran.
    // A later successful invocation must not credit movement across this failure.
    if(path==='vehicles')try{await env.DB.prepare("UPDATE rt_vehicles SET payload=json_set(payload,'$.collection_failed_at',?) WHERE bucket=?").bind(now,partition).run();}catch{console.error('Vehicle failure marker could not be persisted');}
    return {ok:false,kind:path,partition,error:'Partition invocation failed; previous observations retained'};
   }
  })));}
  const status={dispatch_version:2,last_check:now,first_check:now,feeds:results,partitions:merged,schedule_error,partial:results.some(r=>!r.ok)||merged.some(r=>!r.ok)};
  const previous=await env.DB.prepare("SELECT payload FROM rt_meta WHERE id='collection'").first();if(previous)status.first_check=JSON.parse(previous.payload).first_check;
  await env.DB.prepare("INSERT INTO rt_meta(id,payload,updated_at) VALUES ('collection',?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload,updated_at=excluded.updated_at").bind(JSON.stringify(status),now).run();
  // Retain seven service days; each day uses at most 16 rows rather than one write per vehicle.
  const today=calendar.format(new Date(now*1000));
  const cutoff=new Date(Date.parse(today+'T12:00:00Z')-6*86400000).toISOString().slice(0,10);
  const retention=await env.DB.prepare("SELECT payload FROM rt_meta WHERE id='vehicle_retention'").first();
  if(!retention||JSON.parse(retention.payload).day!==today){
   const boundary=calendarBoundary(cutoff),cleanup=[];
   // Inactive records need no per-minute calculation; trim their date labels and
   // expire them once per Ottawa day, with the same seven-date cutoff.
   for(let bucket=0;bucket<16;bucket++)cleanup.push(env.DB.prepare("UPDATE rt_vehicles SET payload=json_set(payload,'$.vehicles',json((SELECT json_group_object(j.key,json(CASE WHEN json_type(j.value,'$.seen_dates')='array' THEN json_set(j.value,'$.seen_dates',json((SELECT json_group_array(value) FROM json_each(j.value,'$.seen_dates') WHERE value>=?1))) ELSE j.value END)) FROM json_each(rt_vehicles.payload,'$.vehicles') j WHERE coalesce(json_type(j.value,'$.last_seen_at'),'missing') NOT IN ('integer','real') OR json_extract(j.value,'$.last_seen_at')>=?2))) WHERE bucket=?3").bind(cutoff,boundary,bucket));
   cleanup.push(env.DB.prepare("INSERT INTO rt_meta(id,payload,updated_at) VALUES ('vehicle_retention',?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload,updated_at=excluded.updated_at").bind(JSON.stringify({day:today,cutoff}),now));
   await env.DB.batch(cleanup);
  }
  await env.DB.prepare('DELETE FROM rt_state WHERE service_date<?').bind(cutoff).run();
  await env.DB.prepare('DELETE FROM rt_outings WHERE end_date<?').bind(cutoff).run();
  await env.DB.prepare('DELETE FROM rt_profiles WHERE updated_at<?').bind(now-8*86400).run();
 }finally{await env.DB.prepare('UPDATE rt_lock SET until_at=0 WHERE id=1').run();}
}
// A separate private Cron invocation owns buckets 8–15. This keeps the entire
// service-binding tree below 32 invocations and gives each half-bucket its CPU limit.
export async function waitForVehicleCapture(env,now,pause=()=>new Promise(resolve=>setTimeout(resolve,2000))){
 // Cloudflare's two minute triggers can arrive several seconds apart. Waiting
 // uses wall time, not CPU, and remains within the 50-query invocation budget.
 for(let attempt=0;attempt<25;attempt++){
  const row=await env.DB.prepare("SELECT json_extract(payload,'$.received_at') AS received_at FROM rt_meta WHERE id='feed:vp'").first();
  if(row?.received_at>=Math.floor(now/60)*60)return true;
  await pause();
 }
 return false;
}
export async function collectRemainingVehicles(env,now){
 if(!env.DB||!env.COLLECTOR)return;
 const lock=await env.DB.prepare('UPDATE rt_lock SET until_at=? WHERE id=2 AND until_at<? RETURNING id').bind(now+180,now).first();if(!lock)return;
 try{
  const prior=await env.DB.prepare("SELECT payload FROM rt_meta WHERE id='collection'").first();
  if(!prior||JSON.parse(prior.payload).dispatch_version!==2)return; // wait for safe cutover
  const ready=await waitForVehicleCapture(env,now);
  // Keep the two schedulers from sending the entire fleet to D1 in one burst.
  // Waiting consumes wall time only and does not replay any missed positions.
  if(ready)await pause(14000);
  const partitions=[];
  for(let part=8;part<16;part+=2){if(part>8)await pause(2000);partitions.push(...await Promise.all([part,part+1].map(async partition=>{
   try{if(!ready)throw Error();const response=await env.COLLECTOR.fetch('https://collector.internal/vehicles?partition='+partition,{method:'POST'});if(!response.ok)throw Error();return {...await response.json(),kind:'vehicles'};}
   catch{try{await env.DB.prepare("UPDATE rt_vehicles SET payload=json_set(payload,'$.collection_failed_at',?) WHERE bucket=?").bind(now,partition).run();}catch{console.error('Vehicle failure marker could not be persisted');}return {ok:false,kind:'vehicles',partition,error:'Partition invocation failed; previous observations retained'};}
  })));}
  await env.DB.prepare("INSERT INTO rt_meta(id,payload,updated_at) VALUES ('vehicle_collection',?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload,updated_at=excluded.updated_at").bind(JSON.stringify({last_check:now,partitions,partial:partitions.some(p=>!p.ok)}),now).run();
 }finally{await env.DB.prepare('UPDATE rt_lock SET until_at=0 WHERE id=2').run();}
}
export default {
 async scheduled(event,env,ctx){await collect(env,Math.floor(event.scheduledTime/1000));},
 async fetch(request,env,ctx){
  if(request.method!=='GET')return json({error:'Method not allowed'},405);
  const u=new URL(request.url);if(!['/live','/vehicles','/profile'].includes(u.pathname))return json({service:'Route and Block Distance live observations',poll_seconds:60});
  if(!env.DB)return json({error:'Live tracking is not connected yet',configured:false},503);
  if(u.pathname==='/profile'){
   const id=u.searchParams.get('id')||'';if(!/^v1:[a-f0-9]{64}:[a-f0-9]{24}$/.test(id))return json({error:'Invalid route profile'},400);
   try{
    const row=await env.DB.prepare('SELECT payload FROM rt_profiles WHERE id=?').bind(id).first();
    if(row)return new Response(row.payload,{headers:{...headers,'Cache-Control':'public, max-age=86400'}});
    // Legacy samples can use today's geometry only when its exact feed fingerprint matches.
    const manifestResponse=await fetch('https://route-block-distance.pages.dev/data/manifest.json',{redirect:'manual',signal:AbortSignal.timeout(5000)});if(!manifestResponse.ok)return json({error:'Route geometry unavailable'},404);
    const manifest=await manifestResponse.json(),[,sha,profile]=id.split(':'),base=manifest.hybrid?.path;
    if(manifest.meta?.sha256!==sha||!/^\/data\/[A-Za-z0-9-]+\/hybrid\/$/.test(base||''))return json({error:'Historical geometry was not retained'},404);
    const response=await fetch('https://route-block-distance.pages.dev'+base+'profiles/'+profile+'.json',{redirect:'manual',signal:AbortSignal.timeout(5000)});
    if(!response.ok)return json({error:'Route geometry unavailable'},404);
    return new Response(response.body,{headers:{...headers,'Cache-Control':'public, max-age=86400'}});
   }catch{return json({error:'Route geometry unavailable'},503);}
  }
  if(u.pathname==='/vehicles'){
   const date=u.searchParams.get('date')||'';if(date&&!validDate(date))return json({error:'Choose a valid report date'},400);
   const start=u.searchParams.get('start')||date,end=u.searchParams.get('end')||date;
   if((start||end)&&(!validDate(start)||!validDate(end)||start>end||date&&(start!==date||end!==date)))return json({error:'Choose a valid reporting period'},400);
   const vehicle=u.searchParams.get('vehicle')||'',cursor=u.searchParams.get('cursor')||'';let boundary=null;
   if(vehicle.length>200||/[\x00-\x1f]/.test(vehicle))return json({error:'Invalid vehicle ID'},400);
   if(cursor){try{boundary=JSON.parse(cursor);if(!Array.isArray(boundary)||boundary.length!==2||!validDate(boundary[0])||typeof boundary[1]!=='string'||boundary[1].length>400)throw Error();}catch{return json({error:'Invalid history cursor'},400);}}
   try{
    const cached=await reportCache(request,env,ctx,{date,start,end,vehicle,cursor});if(cached?.hit)return cached.hit;
    const clauses=[],args=[];
    if(start){clauses.push('start_date<=? AND end_date>=?');args.push(end,start);}
    if(vehicle){clauses.push('vehicle_id=?');args.push(vehicle);}
    if(boundary){clauses.push('(end_date<? OR (end_date=? AND outing_id<?))');args.push(boundary[0],boundary[0],boundary[1]);}
    const archiveQuery=env.DB.prepare('SELECT payload,end_date,outing_id FROM rt_outings'+(clauses.length?' WHERE '+clauses.join(' AND '):'')+' ORDER BY end_date DESC,outing_id DESC LIMIT 501').bind(...args);
    let stateQuery=env.DB.prepare('SELECT payload FROM rt_vehicles ORDER BY bucket');
    if(vehicle){let h=2166136261;for(let i=0;i<vehicle.length;i++)h=Math.imul(h^vehicle.charCodeAt(i),16777619);stateQuery=env.DB.prepare('SELECT payload FROM rt_vehicles WHERE bucket=?').bind((h>>>0)%16);}
    const [state,metadata,archive]=await Promise.all([cursor?{results:[]}:stateQuery.all(),cursor?{results:[]}:env.DB.prepare(metadataSQL+" WHERE id IN ('feed:vp','vehicle_tracking','outing_tracking','collection','vehicle_collection')").all(),archiveQuery.all()]);
    const meta={};for(const r of metadata.results){const data=JSON.parse(r.payload);meta[r.id==='feed:vp'?'vp':r.id]=data;}
    const last=archive.results[499],next=archive.results.length>500?JSON.stringify([last.end_date,last.outing_id]):null;
    return storeReport(cached,new Response('{"configured":true,"server_time":'+Math.floor(Date.now()/1000)+',"meta":'+JSON.stringify(meta)+',"history_limited":false,"next_cursor":'+JSON.stringify(next)+',"report_date":'+JSON.stringify(date)+',"report_start":'+JSON.stringify(start)+',"report_end":'+JSON.stringify(end)+',"archived":['+archive.results.slice(0,500).map(row=>row.payload).join(',')+'],"shards":['+state.results.map(row=>row.payload).join(',')+']}',{headers:{...headers,'Cache-Control':'public, max-age=15'}}));
   }catch{return json({error:'Vehicle visibility is temporarily unavailable'},503);}
  }
  const date=u.searchParams.get('date')||new Intl.DateTimeFormat('en-CA',{timeZone:'America/Toronto',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  if(!validDate(date))return json({error:'Choose a valid service date'},400);
  try{
   const [state,metadata]=await Promise.all([env.DB.prepare('SELECT payload FROM rt_state WHERE service_date=? ORDER BY bucket').bind(date).all(),env.DB.prepare(metadataSQL).all()]);
   const meta={};for(const r of metadata.results)meta[r.id.startsWith('feed:')?r.id.slice(5):r.id]=JSON.parse(r.payload);
   const body='{"configured":true,"date":'+JSON.stringify(date)+',"server_time":'+Math.floor(Date.now()/1000)+',"meta":'+JSON.stringify(meta)+',"shards":['+state.results.map(row=>row.payload).join(',')+']}';
   return new Response(body,{headers:{...headers,'Cache-Control':'public, max-age=15'}});
  }catch{return json({error:'Live observations are temporarily unavailable'},503);}
 }
};
