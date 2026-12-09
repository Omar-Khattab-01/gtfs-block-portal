const headers={'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers});
const validDate=value=>/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+'T12:00:00Z'))&&new Date(value+'T12:00:00Z').toISOString().slice(0,10)===value;
async function collect(env,now){
 if(!env.DB||!env.COLLECTOR)return;
 const lock=await env.DB.prepare('UPDATE rt_lock SET until_at=? WHERE id=1 AND until_at<? RETURNING id').bind(now+55,now).first();if(!lock)return;
 try{
  const manifestResponse=await fetch('https://route-block-distance.pages.dev/data/manifest.json',{cache:'no-store',redirect:'manual',signal:AbortSignal.timeout(15000)});
  if(!manifestResponse.ok)throw Error('Schedule manifest unavailable');
  const manifest=await manifestResponse.json(),schedule_sha256=manifest.meta?.sha256;
  if(!/^[a-f0-9]{64}$/.test(schedule_sha256||''))throw Error('Schedule fingerprint unavailable');
  const results=[];
  for(const kind of ['vp','tu']){const r=await env.COLLECTOR.fetch('https://collector.internal/capture?kind='+kind,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({schedule_sha256})});results.push(await r.json());}
  const merged=await Promise.all([0,1,2,3].map(async partition=>{
   const r=await env.COLLECTOR.fetch('https://collector.internal/merge?partition='+partition,{method:'POST'});if(!r.ok)throw Error('History update failed');return r.json();
  }));
  const status={last_check:now,first_check:now,feeds:results,partitions:merged};
  const previous=await env.DB.prepare("SELECT payload FROM rt_meta WHERE id='collection'").first();if(previous)status.first_check=JSON.parse(previous.payload).first_check;
  await env.DB.prepare("INSERT INTO rt_meta(id,payload,updated_at) VALUES ('collection',?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload,updated_at=excluded.updated_at").bind(JSON.stringify(status),now).run();
  // Retain seven service days; each day uses at most 16 rows rather than one write per vehicle.
  const today=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Toronto',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(now*1000));
  const cutoff=new Date(Date.parse(today+'T12:00:00Z')-6*86400000).toISOString().slice(0,10);
  await env.DB.prepare('DELETE FROM rt_state WHERE service_date<?').bind(cutoff).run();
 }finally{await env.DB.prepare('UPDATE rt_lock SET until_at=0 WHERE id=1').run();}
}
export default {
 async scheduled(event,env,ctx){await collect(env,Math.floor(event.scheduledTime/1000));},
 async fetch(request,env,ctx){
  if(request.method!=='GET')return json({error:'Method not allowed'},405);
  const u=new URL(request.url);if(u.pathname!=='/live')return json({service:'Route and Block Distance live observations',poll_seconds:60});
  if(!env.DB)return json({error:'Live tracking is not connected yet',configured:false},503);
  const date=u.searchParams.get('date')||new Intl.DateTimeFormat('en-CA',{timeZone:'America/Toronto',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  if(!validDate(date))return json({error:'Choose a valid service date'},400);
  try{
   const [state,metadata]=await Promise.all([env.DB.prepare('SELECT payload FROM rt_state WHERE service_date=? ORDER BY bucket').bind(date).all(),env.DB.prepare('SELECT id,payload FROM rt_meta').all()]);
   const meta={};for(const r of metadata.results){const data=JSON.parse(r.payload);if(r.id.startsWith('feed:')){const {records,...rest}=data;meta[r.id.slice(5)]={...rest,count:records.length,undated:records.filter(r=>!/^\d{8}$/.test(r.start_date)).length};}else meta[r.id]=data;}
   if(ctx&&(!meta.collection?.last_check||Math.floor(Date.now()/1000)-meta.collection.last_check>65))ctx.waitUntil(collect(env,Math.floor(Date.now()/1000)).catch(()=>{}));
   const body='{"configured":true,"date":'+JSON.stringify(date)+',"server_time":'+Math.floor(Date.now()/1000)+',"meta":'+JSON.stringify(meta)+',"shards":['+state.results.map(row=>row.payload).join(',')+']}';
   return new Response(body,{headers:{...headers,'Cache-Control':'public, max-age=15'}});
  }catch{return json({error:'Live observations are temporarily unavailable'},503);}
 }
};
