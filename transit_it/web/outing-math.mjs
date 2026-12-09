// Shared by collection, the UI and exports so daily allocation uses the same rules.
const dates=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Toronto',year:'numeric',month:'2-digit',day:'2-digit'});
const dateCache=new Map();
export function localDate(t){
 const minute=Math.floor(t/60);let cached=dateCache.get(minute);
 if(!cached){
  const first=dates.format(new Date(minute*60000)),last=dates.format(new Date(minute*60000+59999));
  cached={date:first,stable:first===last};dateCache.set(minute,cached);
  if(dateCache.size>2048)dateCache.delete(dateCache.keys().next().value);
 }
 // Check both ends of the minute, so an unusual timezone transition still uses
 // the exact timestamp. Common snapshot dates need no repeated ICU formatting.
 return cached.stable?cached.date:dates.format(new Date(t*1000));
}
export const ABSENCE_SECONDS=900,MAX_PAIR_SECONDS=180;
export function splitDays(start,end){
 const rows=[];let cursor=start;
 while(cursor<end){const date=localDate(cursor);let next=end;
  if(localDate(end-0.001)!==date){let lo=cursor,hi=Math.min(end,cursor+36*3600);while(hi-lo>0.001){const mid=(lo+hi)/2;if(localDate(mid)===date)lo=mid;else hi=mid;}next=Math.round(hi);}
  if(next<=cursor)break;rows.push({date,start:cursor,end:next,seconds:next-cursor});cursor=next;
 }return rows;
}
const finite=v=>typeof v==='number'&&Number.isFinite(v);
export const located=r=>finite(r?.lat)&&finite(r?.lon)&&Math.abs(r.lat)<=90&&Math.abs(r.lon)<=180;
export function gpsDistance(a,b){
 const rad=Math.PI/180,da=(b.lat-a.lat)*rad,dl=(b.lon-a.lon)*rad;
 const h=Math.sin(da/2)**2+Math.cos(a.lat*rad)*Math.cos(b.lat*rad)*Math.sin(dl/2)**2;
 return 6371*2*Math.atan2(Math.sqrt(Math.min(1,h)),Math.sqrt(Math.max(0,1-h)));
}
// Sequential matching avoids choosing a later branch of a loop solely because it is nearby.
export function routeProgress(profile,r,previous=null){
 if(!located(r)||!(profile?.points?.length||profile?.segments?.length))return null;
 const cos=Math.cos(r.lat*Math.PI/180),scale=111194.9266,dt=previous?r.timestamp-previous.timestamp:null;
 let best=null;const candidates=[],radius=115/scale,lonRadius=radius/Math.max(Math.abs(cos),1e-12);
 const segments=profile.segments,length=segments?segments.length:profile.points.length-1;
 for(let i=0;i<length;i++){
  const a=segments?segments[i][0]:profile.points[i],b=segments?segments[i][1]:profile.points[i+1];
  // A match must be within 100 m; ambiguity checks reach at most 15 m further.
  // Bounding boxes discard distant segments without changing accepted matches.
  if(r.lat<Math.min(a[0],b[0])-radius||r.lat>Math.max(a[0],b[0])+radius||r.lon<Math.min(a[1],b[1])-lonRadius||r.lon>Math.max(a[1],b[1])+lonRadius)continue;
  const dx=(b[1]-a[1])*scale*cos,dy=(b[0]-a[0])*scale,l2=dx*dx+dy*dy;if(!l2)continue;
  const x=(r.lon-a[1])*scale*cos,y=(r.lat-a[0])*scale,u=Math.max(0,Math.min(1,(x*dx+y*dy)/l2));
  const km=a[2]+u*(b[2]-a[2]);
  if(previous&&dt>0&&dt<=MAX_PAIR_SECONDS&&(km<previous.km-.05||km>previous.km+dt*.06+.1))continue;
  const p={km,error:Math.hypot(x-u*dx,y-u*dy)};if(!best||p.error<best.error)best=p;candidates.push(p);
 }
 if(!best||best.error>100||candidates.some(p=>p.error<=best.error+15&&Math.abs(p.km-best.km)>.3))return null;
 return {km:best.km,total:profile.distance_km,timestamp:r.timestamp};
}
export function outingTotals(outing,date=''){
 const selected=day=>typeof date==='object'?(!date.start||day>=date.start)&&(!date.end||day<=date.end):!date||day===date;
 const span=splitDays(outing.start_at,outing.end_at??outing.last_seen_at).filter(p=>selected(p.date)).reduce((n,p)=>n+p.seconds,0);
 const sums={shape_km:0,gps_km:0,revenue_km:0,observed_s:0,revenue_s:0,pairs:0};
 for(const [day,values] of Object.entries(outing.days||{}))if(selected(day))for(const key of Object.keys(sums))sums[key]+=values[key]||0;
 return {...sums,total_km:sums.shape_km+sums.gps_km,unclassified_km:Math.max(0,sums.shape_km+sums.gps_km-sums.revenue_km),other_s:Math.max(0,sums.observed_s-sums.revenue_s),span_s:span,missing_s:Math.max(0,span-sums.observed_s)};
}
