export async function onRequest({request,env}){
 const headers={'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
 const json=(body,status)=>new Response(JSON.stringify(body),{status,headers});
 if(request.method!=='GET')return json({error:'Method not allowed'},405);
 const date=new URL(request.url).searchParams.get('date')||'';
 if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date+'T12:00:00Z'))||new Date(date+'T12:00:00Z').toISOString().slice(0,10)!==date)return json({error:'Choose a valid service date'},400);
 if(!env.LIVE_WORKER_URL)return json({configured:false,error:'Live tracking awaits the OC Transpo connection'},503);
 try{
  const u=new URL(env.LIVE_WORKER_URL);if(u.origin!=='https://route-block-live.okhattabom.workers.dev')return json({error:'Invalid live connection'},503);
  u.pathname='/live';u.search=new URLSearchParams({date}).toString();
  const r=await fetch(u,{redirect:'manual',signal:AbortSignal.timeout(15000)});
  if(!r.ok)return json({error:r.status===503?'Live tracking is not connected yet':'Live observations are temporarily unavailable',configured:false},503);
  return new Response(r.body,{headers:{...headers,'Cache-Control':'public, max-age=15'}});
 }catch{return json({error:'Live observations are temporarily unavailable'},503);}
}
