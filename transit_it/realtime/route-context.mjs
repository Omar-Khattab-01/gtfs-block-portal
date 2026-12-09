import {activeServices} from '../web/analytics.mjs';
import {serviceDate} from './feed.mjs';
const cache=new Map(),weights=new Map(),tripMetadata=new Map(),active=new Map(),stored=new Set();let cacheBytes=0;
function remember(path,value){
 const weight=value.points?value.points.length*96+(value.segments?.length||0)*48+Object.values(value.cells||{}).reduce((n,a)=>n+80+a.length*8,0):Object.keys(value).length*512;
 cacheBytes-=weights.get(path)||0;cache.delete(path);weights.delete(path);
 if(weight>16*1024*1024)return;
 cache.set(path,value);weights.set(path,weight);cacheBytes+=weight;
 while(cache.size>1024||cacheBytes>16*1024*1024){const key=cache.keys().next().value;cacheBytes-=weights.get(key);weights.delete(key);cache.delete(key);}
}
export function tripBucket(value,count=256){count=count===4096?4096:256;let h=2166136261;for(let i=0;i<value.length;i++)h=Math.imul(h^value.charCodeAt(i),16777619);return ((h>>>0)%count).toString(16).padStart(count===4096?3:2,'0');}
export function matcherCell(record){const x=Math.floor(record.lat*400),y=Math.floor(record.lon*400);return {key:x+':'+y,pack:(((x*31)^y)&15).toString(16)};}
async function asset(path,budget){
 if(cache.has(path)){const value=cache.get(path);cache.delete(path);cache.set(path,value);return value;}
 if(budget.failed||budget.remaining--<=0)return null;
 try{
  const response=await (budget.fetch||fetch)('https://route-block-distance.pages.dev'+path,{redirect:'manual',signal:AbortSignal.timeout(5000),cf:{cacheTtl:86400}});
  if(!response.ok)throw Error();const data=await response.json();remember(path,data);return data;
 }catch{budget.failed=true;return null;}
}
export async function routeContext(record,schedule,budget={remaining:36}){
 const date=serviceDate(record.start_date),base=schedule?.hybrid?.path;
 if(!record.trip_id||record.relationship!=='SCHEDULED'||!date||!/^\/data\/[A-Za-z0-9-]+\/hybrid\/$/.test(base||'')||!/^[a-f0-9]{64}$/.test(schedule?.sha256||''))return null;
 const key=base+date;
 if(!active.has(key)){active.set(key,activeServices(schedule.calendar||[],schedule.exceptions||[],date));while(active.size>32)active.delete(active.keys().next().value);}
 const tripKey=schedule.sha256+base+record.trip_id;let trip=tripMetadata.get(tripKey);
 if(trip){tripMetadata.delete(tripKey);tripMetadata.set(tripKey,trip);}
 else{const index=await asset(base+'trips/'+tripBucket(record.trip_id,schedule.hybrid.trip_buckets)+'.json',budget);trip=index?.[record.trip_id];if(trip){tripMetadata.set(tripKey,trip);while(tripMetadata.size>2048)tripMetadata.delete(tripMetadata.keys().next().value);}}
 if(!trip||trip.frequency_template||!active.get(key).has(trip.service_id)||record.route_id&&record.route_id!==trip.route_id)return null;
 if(record.start_time){const m=/^(\d{1,3}):([0-5]\d):([0-5]\d)$/.exec(record.start_time);if(!m||Number(m[1])*3600+Number(m[2])*60+Number(m[3])!==trip.start)return null;}
 let profile=null,profile_key=null;
 if(/^[a-f0-9]{24}$/.test(trip.profile||'')){
  profile_key='v1:'+schedule.sha256+':'+trip.profile;
  const path=base+'profiles/'+trip.profile+'.json';
  if(trip.matcher===1&&Number.isFinite(record.lat)&&Number.isFinite(record.lon)&&Math.abs(record.lat)<80){
   const cell=matcherCell(record),pack=await asset(base+'matchers/'+trip.profile+'/'+cell.pack+'.json',budget);
   if(pack&&pack.distance_km===trip.distance_km&&Array.isArray(pack.cells?.[cell.key]))profile={distance_km:pack.distance_km,segments:pack.cells[cell.key].map(i=>pack.segments[i].map(index=>pack.points[index]))};
   // Retain the full display geometry as raw JSON once per UTC day. The hot
   // matching path never needs to parse that full geometry into JS objects.
   const dayKey=profile_key+':'+Math.floor(Date.now()/86400000);
   if(profile&&budget.ensureProfile&&!stored.has(dayKey)&&budget.remaining>0){
    budget.remaining--;if(await budget.ensureProfile(profile_key,path)){stored.add(dayKey);while(stored.size>1024)stored.delete(stored.values().next().value);}
   }
  }
  else if(cache.has(path))profile=cache.get(path);
  else{
   if(budget.readProfile&&budget.remaining>0){budget.remaining--;profile=await budget.readProfile(profile_key);}
   if(profile)remember(path,profile);else profile=await asset(path,budget);
  }
  if(profile&&(!(Array.isArray(profile.points)&&profile.points.length>=2||Array.isArray(profile.segments))||!Number.isFinite(profile.distance_km)||trip.distance_km==null||Math.abs(profile.distance_km-trip.distance_km)>.05))profile=null;
  const dayKey=profile_key+':'+Math.floor(Date.now()/86400000);
  if(profile&&trip.matcher!==1&&budget.saveProfile&&!stored.has(dayKey)&&budget.remaining>0){budget.remaining--;await budget.saveProfile(profile_key,profile);stored.add(dayKey);while(stored.size>1024)stored.delete(stored.values().next().value);}
 }
 return {key:JSON.stringify([schedule.sha256,date,record.trip_id,trip.start]),trip_id:record.trip_id,service_date:date,route_id:trip.route_id,block_id:trip.block_id,scheduled_km:trip.distance_km,profile_key,profile};
}
