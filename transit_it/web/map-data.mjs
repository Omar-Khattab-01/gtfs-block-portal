// Display distances use the same validated schedule values as the totals, never map geometry.
export function segments(stops,units,distanceKm){
 const factor=units==='meters'?0.001:units==='kilometers'?1:null;
 const value=s=>s?.shape_dist_traveled==null||String(s.shape_dist_traveled).trim()===''?null:Number(s.shape_dist_traveled);
 return stops.map((s,i)=>{
  if(!i||distanceKm==null||factor==null)return null;
  const a=value(stops[i-1]),b=value(s);
  return a!=null&&b!=null&&Number.isFinite(a)&&Number.isFinite(b)&&a>=0&&b>=a?(b-a)*factor:null;
 });
}
export const located=s=>typeof s.stop_lat==='number'&&typeof s.stop_lon==='number'&&Number.isFinite(s.stop_lat)&&Number.isFinite(s.stop_lon)&&Math.abs(s.stop_lat)<=90&&Math.abs(s.stop_lon)<=180;
export function stopPaths(stops){
 const paths=[];let current=[];
 for(const s of stops){if(located(s))current.push([s.stop_lat,s.stop_lon]);else{if(current.length>1)paths.push(current);current=[];}}
 if(current.length>1)paths.push(current);return paths;
}
