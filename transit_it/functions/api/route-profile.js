export async function onRequest({request,env}){
 const headers={'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'},reply=(body,status)=>new Response(JSON.stringify(body),{status,headers});
 if(request.method!=='GET')return reply({error:'Method not allowed'},405);
 const id=new URL(request.url).searchParams.get('id')||'';
 if(!/^v1:[a-f0-9]{64}:[a-f0-9]{24}$/.test(id))return reply({error:'Invalid route profile'},400);
 if(env.LIVE_WORKER_URL!=='https://route-block-live.okhattabom.workers.dev')return reply({error:'Live tracking unavailable'},503);
 try{const response=await fetch(env.LIVE_WORKER_URL+'/profile?id='+encodeURIComponent(id),{redirect:'manual',signal:AbortSignal.timeout(15000)});return new Response(response.body,{status:response.status,headers:{...headers,'Cache-Control':response.ok?'public, max-age=86400':'no-store'}});}catch{return reply({error:'Route geometry unavailable'},503);}
}
