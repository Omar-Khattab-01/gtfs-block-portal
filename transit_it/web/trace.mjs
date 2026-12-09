// Render only the observed portion of a calibrated GTFS profile.
export function clipProfile(profile,from,to){
 const points=profile?.points;
 if(!Array.isArray(points)||points.length<2||!Number.isFinite(from)||!Number.isFinite(to)||to<=from)return [];
 if(points.some((p,i)=>p.length<3||!p.every(Number.isFinite)||i&&p[2]<points[i-1][2]))return [];
 if(from<points[0][2]-.001||to>points.at(-1)[2]+.001)return [];
 from=Math.max(points[0][2],from);to=Math.min(points.at(-1)[2],to);
 const at=km=>{for(let i=1;i<points.length;i++){const a=points[i-1],b=points[i];if(a[2]<=km&&km<=b[2]&&b[2]>a[2]){const f=(km-a[2])/(b[2]-a[2]);return [a[0]+f*(b[0]-a[0]),a[1]+f*(b[1]-a[1])];}}return null;};
 const a=at(from),b=at(to);if(!a||!b)return [];
 return [a,...points.filter(p=>p[2]>from&&p[2]<to).map(p=>p.slice(0,2)),b];
}
export const vehicleMatches=(vehicle,query)=>!query||String(vehicle.vehicle_label||vehicle.vehicle_id).toLocaleLowerCase().startsWith(query.trim().toLocaleLowerCase());
export function capturedTrace(trail){
 const paths=[];let unavailable=0;
 for(let i=0;i<(trail||[]).length;i++){
  const p=trail[i],meta=p[4];
  if(p[3]==='gap'||p[3]==='start')continue;
  if(meta?.from){
   if(p[3]==='shape'&&meta.profile_key)paths.push({method:'shape',profile_key:meta.profile_key,from_km:meta.from_km,to_km:meta.to_km,start:meta.from[0],end:p[0]});
   else if(p[3]==='gps')paths.push({method:'gps',points:[meta.from,p.slice(0,3)]});
  }else if(i&&p[3]==='gps'&&p[0]-trail[i-1][0]>0&&p[0]-trail[i-1][0]<=180)paths.push({method:'gps',points:[trail[i-1].slice(0,3),p.slice(0,3)]});
  else if(p[3]==='shape')unavailable++;
 }return {paths,unavailable};
}
const profileCache=new Map();
export async function loadProfile(key){
 if(!/^v1:[a-f0-9]{64}:[a-f0-9]{24}$/.test(key||''))throw Error('Route profile is unavailable');
 if(!profileCache.has(key))profileCache.set(key,fetch('/api/route-profile?id='+encodeURIComponent(key)).then(async r=>{if(!r.ok)throw Error('Stored route geometry is unavailable');return r.json();}).catch(e=>{profileCache.delete(key);throw e;}));
 while(profileCache.size>96)profileCache.delete(profileCache.keys().next().value);
 return profileCache.get(key);
}
export async function drawTrace(map,paths,{profileLoader=loadProfile,active=()=>true}={}){
 let unavailable=0;const bounds=[];
 for(const path of paths||[]){
  if(!active())return {unavailable,bounds};let points=[];
  if(path.method==='shape'){
   try{points=clipProfile(await profileLoader(path.profile_key),path.from_km,path.to_km);if(!points.length&&path.to_km>path.from_km)unavailable++;}catch{unavailable++;}
  }else if(path.method==='gps'){
   // A path is a chain of accepted consecutive measurements, never a gap bridge.
   points=(path.points||[]).map(p=>[p[1],p[2]]);
  }
  if(!active())return {unavailable,bounds};
  if(points.length>1){L.polyline(points,{color:path.method==='shape'?'#146db5':'#b66c16',weight:3}).addTo(map);bounds.push(...points);}
 }return {unavailable,bounds};
}
