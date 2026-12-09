export async function onRequest({request,env}){
 const headers={'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
 const json=(body,status)=>new Response(JSON.stringify(body),{status,headers});
 if(request.method!=='GET')return json({error:'Method not allowed'},405);
 if(env.LIVE_WORKER_URL!=='https://route-block-live.okhattabom.workers.dev')return json({error:'Vehicle tracking is not connected yet'},503);
 try{
  const response=await fetch(env.LIVE_WORKER_URL+'/vehicles',{redirect:'manual',signal:AbortSignal.timeout(15000)});
  if(!response.ok)return json({error:'Vehicle visibility is temporarily unavailable'},503);
  return new Response(response.body,{headers:{...headers,'Cache-Control':'public, max-age=15'}});
 }catch{return json({error:'Vehicle visibility is temporarily unavailable'},503);}
}
