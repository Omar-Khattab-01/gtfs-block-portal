const headers={'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers});
function hookURL(value){
 try{const u=new URL(value);return u.protocol==='https:'&&u.hostname==='api.cloudflare.com'&&u.pathname.includes('/pages/webhooks/deploy_hooks/')?u:null;}catch{return null;}
}
async function equalSecret(a,b){
 const encoder=new TextEncoder(),[ha,hb]=await Promise.all([crypto.subtle.digest('SHA-256',encoder.encode(a)),crypto.subtle.digest('SHA-256',encoder.encode(b))]);
 const aa=new Uint8Array(ha),bb=new Uint8Array(hb);let diff=0;for(let i=0;i<aa.length;i++)diff|=aa[i]^bb[i];return diff===0;
}
export async function onRequest({request,env}){
 const hook=hookURL(env.CLOUDFLARE_DEPLOY_HOOK),configured=Boolean(hook&&env.PORTAL_REFRESH_KEY?.length>=32);
 if(request.method==='GET')return json({configured,daily_enabled:configured&&env.DAILY_REFRESH_ENABLED==='yes',message:configured?'Owner refresh connected':'Owner refresh awaits Cloudflare setup.'});
 if(request.method!=='POST')return json({error:'Method not allowed'},405);
 if(request.headers.get('Origin')!==new URL(request.url).origin||request.headers.get('X-Portal-Request')!=='1')return json({error:'Use Fetch now from the portal'},403);
 if(!configured)return json({error:'Owner refresh is not connected yet. Add the deployment hook and owner key in Cloudflare.'},503);
 const auth=request.headers.get('Authorization')||'',key=auth.startsWith('Bearer ')?auth.slice(7):'';
 if(key.length<32||key.length>256||!await equalSecret(key,env.PORTAL_REFRESH_KEY))return json({error:'Owner refresh key was not accepted'},401);
 try{
  const upstream=await fetch(hook.toString(),{method:'POST',redirect:'manual',signal:AbortSignal.timeout(20000)});
  if(!upstream.ok)return json({error:`Cloudflare rejected the refresh (${upstream.status}). Check the deployment hook.`},502);
  return json({accepted:true,message:'Refresh build requested. The previous snapshot remains available until the build succeeds.'},202);
 }catch{return json({error:'Cloudflare could not start the refresh. The existing snapshot is unchanged.'},502);}
}
