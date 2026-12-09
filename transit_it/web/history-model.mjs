import {routeProgress} from './outing-math.mjs';
import {capturedTrace,loadProfile} from './trace.mjs';
export function legacyTripRows(outing){
 const refs=new Map(Object.entries(outing.trips||{}).map(([key,t])=>[key,{...t,key,shape_km:0,gps_km:0,revenue_km:0,observed_s:0,revenue_s:0}]));
 for(const [key,b] of Object.entries(outing.breakdown||{})){
  let refKey;try{refKey=JSON.parse(key)[0];}catch{refKey='';}
  if(!refs.has(refKey)){if(!b.trip_id)continue;refKey='unmatched:'+b.trip_id;if(!refs.has(refKey))refs.set(refKey,{key:refKey,trip_id:b.trip_id,route_id:b.route_id,block_id:b.block_id,distance_km:null,shape_km:0,gps_km:0,revenue_km:0,observed_s:0,revenue_s:0});}
  const ref=refs.get(refKey);ref[b.method==='shape'?'shape_km':'gps_km']+=b.km;ref.observed_s+=b.seconds;if(b.revenue){ref.revenue_km+=b.km;ref.revenue_s+=b.seconds;}
 }
 return [...refs.values()].map(ref=>({visit_id:outing.outing_id+':legacy:'+ref.key,key:ref.key,context_key:ref.key,trip_id:ref.trip_id,route_id:ref.route_id,block_id:ref.block_id,service_date:ref.service_date,scheduled_km:ref.distance_km,first_at:null,last_at:null,end_at:outing.end_at,legacy:true,paths:[],shape_km:ref.shape_km,gps_km:ref.gps_km,revenue_km:ref.revenue_km,observed_s:ref.observed_s,revenue_s:ref.revenue_s}));
}
export function tripHistory(outing){
 return Array.isArray(outing.visits)?[...(outing.prior_trip_history||[]),...outing.visits]:legacyTripRows(outing);
}
function bucket(id,count=256){count=count===4096?4096:256;let h=2166136261;for(let i=0;i<id.length;i++)h=Math.imul(h^id.charCodeAt(i),16777619);return ((h>>>0)%count).toString(16).padStart(count===4096?3:2,'0');}
const indexes=new Map();
export async function legacyTrace(outing,data,{profileLoader=loadProfile,indexLoader=async path=>{const r=await fetch(path);if(!r.ok)throw Error();return r.json();}}={}){
 const basic=capturedTrace(outing.trail),refs=Object.entries(outing.trips||{});
 if(!basic.unavailable)return basic;
 if(refs.length!==1)return basic;
 let identity;try{identity=JSON.parse(refs[0][0]);}catch{return basic;}
 const manifest=data?.manifest,base=manifest?.hybrid?.path;
 if(identity[0]!==manifest?.meta?.sha256||!/^\/data\/[A-Za-z0-9-]+\/hybrid\/$/.test(base||''))return basic;
 try{
  const path=base+'trips/'+bucket(refs[0][1].trip_id,manifest.hybrid.trip_buckets)+'.json';
  if(!indexes.has(path))indexes.set(path,indexLoader(path).catch(e=>{indexes.delete(path);throw e;}));
  const trip=(await indexes.get(path))[refs[0][1].trip_id];if(!trip?.profile||trip.route_id!==refs[0][1].route_id||trip.start!==identity[3])return basic;
  const key='v1:'+identity[0]+':'+trip.profile,profile=await profileLoader(key),paths=[];let prior=null,first=null,last=null,unavailable=0;
  for(const p of outing.trail||[]){
   const r={timestamp:p[0],lat:p[1],lon:p[2]},progress=routeProgress(profile,r,prior?.progress);
   if(progress){first??=progress.km;last=progress.km;}
   if(prior&&p[3]==='shape'){
    if(progress&&prior.progress&&p[0]-prior.r.timestamp>0&&p[0]-prior.r.timestamp<=180&&progress.km>=prior.progress.km&&1000*(progress.km-prior.progress.km)/(p[0]-prior.r.timestamp)<=60)paths.push({method:'shape',profile_key:key,from_km:prior.progress.km,to_km:progress.km,start:prior.r.timestamp,end:p[0]});else unavailable++;
   }else if(prior&&p[3]==='gps'&&p[0]-prior.r.timestamp>0&&p[0]-prior.r.timestamp<=180)paths.push({method:'gps',points:[[prior.r.timestamp,prior.r.lat,prior.r.lon],p.slice(0,3)]});
   prior={r,progress};
  }
  return {paths,unavailable,reconstructed:true,first_progress_km:first,last_progress_km:last,profile_key:key};
 }catch{return basic;}
}
export async function outingTrace(outing,data){
 const modern=(outing.visits||[]).flatMap(v=>v.paths||[]),recent=await legacyTrace(outing.prior_trace||outing,data);
 const paths=[...modern];
 for(const p of [...recent.paths,...(outing.prior_trace?capturedTrace(outing.trail).paths:[])]){
  const covered=paths.some(m=>m.method===p.method&&(p.method==='shape'?m.profile_key===p.profile_key&&m.start<=p.start&&m.end>=p.end:m.points[0][0]<=p.points[0][0]&&m.points.at(-1)[0]>=p.points.at(-1)[0]));
  if(!covered)paths.push(p);
 }return {...recent,paths};
}
