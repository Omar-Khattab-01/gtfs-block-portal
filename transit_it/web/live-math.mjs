const radians=Math.PI/180,scale=111194.9266;
const finite=v=>typeof v==='number'&&Number.isFinite(v);
export function serviceSeconds(date,now=Date.now()){
 const p=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'America/Toronto',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(new Date(now)).filter(p=>p.type!=='literal').map(p=>[p.type,p.value]));
 return (Date.parse(`${p.year}-${p.month}-${p.day}T12:00:00Z`)-Date.parse(date+'T12:00:00Z'))/1000+Number(p.hour)*3600+Number(p.minute)*60+Number(p.second);
}
export function instanceMatches(state,trip,date,sha){
 if(state.schedule_sha256!==sha||state.trip_id!==trip.trip_id||state.start_date!==date.replaceAll('-',''))return false;
 const r=state.last||state.update;
 if(r?.route_id&&r.route_id!==trip.route_id)return false;
 if(state.start_time){const m=/^(\d{1,3}):([0-5]\d):([0-5]\d)$/.exec(state.start_time);if(!m||Number(m[1])*3600+Number(m[2])*60+Number(m[3])!==trip.start)return false;}
 return !trip.frequency_template;
}
export function scheduledProgress(trip,serviceClock,units){
 const rows=trip.stop_progress,factor=units==='meters'?0.001:units==='kilometers'?1:null;
 if(!rows?.length||trip.distance_km==null||trip.duration_s==null||factor==null)return null;
 if(serviceClock<=trip.start)return 0;if(serviceClock>=trip.end)return trip.distance_km;
 const first=rows[0][1];
 for(let i=1;i<rows.length;i++){
  const a=rows[i-1],b=rows[i],start=a[4]??a[3],end=b[3]??b[4];
  if(start==null||end==null||end<start)continue;
  if(serviceClock>=start&&serviceClock<=end)return ((a[1]+(b[1]-a[1])*(end===start?1:(serviceClock-start)/(end-start)))-first)*factor;
  const departure=b[4]??b[3];if(serviceClock>=end&&departure!=null&&serviceClock<=departure)return (b[1]-first)*factor;
 }
 return null;
}
function projections(point,path){
 const cos=Math.cos(point[0]*radians),candidates=[];let along=0;
 for(let i=1;i<path.length;i++){
  const a=path[i-1],b=path[i],dx=(b[1]-a[1])*scale*cos,dy=(b[0]-a[0])*scale,length=Math.hypot(dx,dy);
  if(!length)continue;
  const x=(point[1]-a[1])*scale*cos,y=(point[0]-a[0])*scale,u=Math.max(0,Math.min(1,(x*dx+y*dy)/(length*length)));
  candidates.push({along:along+u*length,distance:Math.hypot(x-u*dx,y-u*dy)});along+=length;
 }
 return candidates;
}
export function calibratePath(entry,units){
 if(entry.trip.distance_km==null||entry.shape.length<2)return null;
 const factor=units==='meters'?0.001:units==='kilometers'?1:null;if(factor==null)return null;
 const anchors=[];let previous=-1;
 for(let i=0;i<entry.stops.length;i++){
  const s=entry.stops[i];if(!finite(s.stop_lat)||!finite(s.stop_lon)||s.shape_dist_traveled==null||String(s.shape_dist_traveled).trim()==='')continue;
  const candidates=projections([s.stop_lat,s.stop_lon],entry.shape).filter(c=>c.along>=previous-10).sort((a,b)=>a.distance-b.distance||a.along-b.along),best=candidates[0];
  if(!best||best.distance>250)continue;
  previous=Math.max(previous,best.along);anchors.push({along:previous,km:Number(s.shape_dist_traveled)*factor,index:i});
 }
 if(anchors.length<2||anchors[0].index!==0||anchors.at(-1).index!==entry.stops.length-1)return null;
 return {shape:entry.shape,anchors,first:anchors[0].km,total:entry.trip.distance_km};
}
export function positionProgress(calibration,record){
 if(!calibration||!finite(record.lat)||!finite(record.lon))return {km:null,reason:'Route progress unavailable'};
 const candidates=projections([record.lat,record.lon],calibration.shape).sort((a,b)=>a.distance-b.distance),best=candidates[0];
 if(!best||best.distance>150)return {km:null,reason:'Away from scheduled shape'};
 if(candidates.some(c=>c.distance<=best.distance+15&&Math.abs(c.along-best.along)>300))return {km:null,reason:'Ambiguous route position'};
 const {anchors,first,total}=calibration;
 if(best.along<anchors[0].along||best.along>anchors.at(-1).along){const endpoint=best.along<anchors[0].along?anchors[0]:anchors.at(-1);if(Math.abs(best.along-endpoint.along)>100)return {km:null,reason:'Outside scheduled stop span'};return {km:endpoint.km-first,reason:'GPS estimate'};}
 for(let i=1;i<anchors.length;i++){const a=anchors[i-1],b=anchors[i];if(a.along<=best.along&&best.along<=b.along){const fraction=b.along===a.along?0:(best.along-a.along)/(b.along-a.along);return {km:Math.max(0,Math.min(total,a.km+(b.km-a.km)*fraction-first)),reason:'GPS estimate'};}}
 return {km:null,reason:'Route progress unavailable'};
}
export function rangeDistance(state,trip,units){
 if(!state.ranges?.length||trip.distance_km==null||!trip.stop_progress?.length)return null;
 const rows=trip.stop_progress,factor=units==='meters'?0.001:units==='kilometers'?1:null;if(factor==null)return null;
 const valid=boundary=>rows.some(r=>r[0]===Math.ceil(boundary));
 const intervals=state.ranges.filter(([a,b])=>valid(a)&&valid(b)).map(([a,b])=>[Math.max(0,rows.findLastIndex(r=>r[0]<=a)),rows.findLastIndex(r=>r[0]<=b)]).filter(([a,b])=>b>a).sort((a,b)=>a[0]-b[0]);
 if(!intervals.length)return null;
 let sum=0,start=intervals[0][0],end=intervals[0][1];
 for(const [a,b] of intervals.slice(1)){if(a<=end)end=Math.max(end,b);else{sum+=(rows[end][1]-rows[start][1])*factor;start=a;end=b;}}
 return Math.min(trip.distance_km,sum+(rows[end][1]-rows[start][1])*factor);
}
