const headers={'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers});
const validDate=value=>/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+'T12:00:00Z'))&&new Date(value+'T12:00:00Z').toISOString().slice(0,10)===value;
async function collect(env,now){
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
  for(const kind of ['vp','tu']){const r=await env.COLLECTOR.fetch('https://collector.internal/capture?kind='+kind,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({schedule_sha256,schedule:kind==='vp'?schedule:null})});results.push(await r.json());}
  const jobs=[...Array.from({length:4},(_,partition)=>({path:'merge',partition})),...Array.from({length:16},(_,partition)=>({path:'vehicles',partition}))],merged=[];
  // Bound simultaneous static-asset requests and split geometry CPU across vehicle buckets.
  for(let i=0;i<jobs.length;i+=2)merged.push(...await Promise.all(jobs.slice(i,i+2).map(async({path,partition})=>{
   const r=await env.COLLECTOR.fetch('https://collector.internal/'+path+'?partition='+partition,{method:'POST'});if(!r.ok)throw Error('History update failed');return {...await r.json(),kind:path};
  })));
  const status={last_check:now,first_check:now,feeds:results,partitions:merged,schedule_error};
  const previous=await env.DB.prepare("SELECT payload FROM rt_meta WHERE id='collection'").first();if(previous)status.first_check=JSON.parse(previous.payload).first_check;
  await env.DB.prepare("INSERT INTO rt_meta(id,payload,updated_at) VALUES ('collection',?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload,updated_at=excluded.updated_at").bind(JSON.stringify(status),now).run();
  // Retain seven service days; each day uses at most 16 rows rather than one write per vehicle.
  const today=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Toronto',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(now*1000));
  const cutoff=new Date(Date.parse(today+'T12:00:00Z')-6*86400000).toISOString().slice(0,10);
  await env.DB.prepare('DELETE FROM rt_state WHERE service_date<?').bind(cutoff).run();
  await env.DB.prepare('DELETE FROM rt_outings WHERE end_date<?').bind(cutoff).run();
  await env.DB.prepare('DELETE FROM rt_profiles WHERE updated_at<?').bind(now-8*86400).run();
 }finally{await env.DB.prepare('UPDATE rt_lock SET until_at=0 WHERE id=1').run();}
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
   const vehicle=u.searchParams.get('vehicle')||'',cursor=u.searchParams.get('cursor')||'';let boundary=null;
   if(vehicle.length>200||/[\x00-\x1f]/.test(vehicle))return json({error:'Invalid vehicle ID'},400);
   if(cursor){try{boundary=JSON.parse(cursor);if(!Array.isArray(boundary)||boundary.length!==2||!validDate(boundary[0])||typeof boundary[1]!=='string'||boundary[1].length>400)throw Error();}catch{return json({error:'Invalid history cursor'},400);}}
   try{
    const clauses=[],args=[];
    if(date){clauses.push('start_date<=? AND end_date>=?');args.push(date,date);}
    if(vehicle){clauses.push('vehicle_id=?');args.push(vehicle);}
    if(boundary){clauses.push('(end_date<? OR (end_date=? AND outing_id<?))');args.push(boundary[0],boundary[0],boundary[1]);}
    const archiveQuery=env.DB.prepare('SELECT payload,end_date,outing_id FROM rt_outings'+(clauses.length?' WHERE '+clauses.join(' AND '):'')+' ORDER BY end_date DESC,outing_id DESC LIMIT 501').bind(...args);
    let stateQuery=env.DB.prepare('SELECT payload FROM rt_vehicles ORDER BY bucket');
    if(vehicle){let h=2166136261;for(let i=0;i<vehicle.length;i++)h=Math.imul(h^vehicle.charCodeAt(i),16777619);stateQuery=env.DB.prepare('SELECT payload FROM rt_vehicles WHERE bucket=?').bind((h>>>0)%16);}
    const [state,metadata,archive]=await Promise.all([cursor?{results:[]}:stateQuery.all(),cursor?{results:[]}:env.DB.prepare("SELECT id,payload FROM rt_meta WHERE id IN ('feed:vp','vehicle_tracking','outing_tracking','collection')").all(),archiveQuery.all()]);
    const meta={};for(const r of metadata.results){const data=JSON.parse(r.payload);if(r.id==='feed:vp'){const {records,schedule,...rest}=data;meta.vp={...rest,count:records.length,unidentified:records.filter(r=>!r.vehicle_id).length};}else meta[r.id]=data;}
    if(!cursor&&ctx&&(!meta.collection?.last_check||Math.floor(Date.now()/1000)-meta.collection.last_check>65))ctx.waitUntil(collect(env,Math.floor(Date.now()/1000)).catch(()=>{}));
    const last=archive.results[499],next=archive.results.length>500?JSON.stringify([last.end_date,last.outing_id]):null;
    return new Response('{"configured":true,"server_time":'+Math.floor(Date.now()/1000)+',"meta":'+JSON.stringify(meta)+',"history_limited":false,"next_cursor":'+JSON.stringify(next)+',"report_date":'+JSON.stringify(date)+',"archived":['+archive.results.slice(0,500).map(row=>row.payload).join(',')+'],"shards":['+state.results.map(row=>row.payload).join(',')+']}',{headers:{...headers,'Cache-Control':'public, max-age=15'}});
   }catch{return json({error:'Vehicle visibility is temporarily unavailable'},503);}
  }
  const date=u.searchParams.get('date')||new Intl.DateTimeFormat('en-CA',{timeZone:'America/Toronto',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  if(!validDate(date))return json({error:'Choose a valid service date'},400);
  try{
   const [state,metadata]=await Promise.all([env.DB.prepare('SELECT payload FROM rt_state WHERE service_date=? ORDER BY bucket').bind(date).all(),env.DB.prepare('SELECT id,payload FROM rt_meta').all()]);
   const meta={};for(const r of metadata.results){const data=JSON.parse(r.payload);if(r.id.startsWith('feed:')){const {records,schedule,...rest}=data;meta[r.id.slice(5)]={...rest,count:records.length,undated:records.filter(r=>!/^\d{8}$/.test(r.start_date)).length};}else meta[r.id]=data;}
   if(ctx&&(!meta.collection?.last_check||Math.floor(Date.now()/1000)-meta.collection.last_check>65))ctx.waitUntil(collect(env,Math.floor(Date.now()/1000)).catch(()=>{}));
   const body='{"configured":true,"date":'+JSON.stringify(date)+',"server_time":'+Math.floor(Date.now()/1000)+',"meta":'+JSON.stringify(meta)+',"shards":['+state.results.map(row=>row.payload).join(',')+']}';
   return new Response(body,{headers:{...headers,'Cache-Control':'public, max-age=15'}});
  }catch{return json({error:'Live observations are temporarily unavailable'},503);}
 }
};
