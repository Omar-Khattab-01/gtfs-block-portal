import {legacyTripRows} from '../web/history-model.mjs';
// Visits retain trip identity even when a route lookup is temporarily unavailable.
export const visitKey=r=>JSON.stringify([r.trip_id||'',r.start_date||'',r.start_time||'']);
export function visitFor(outing,r,context){
 if(!Array.isArray(outing.visits)){
  outing.prior_trip_history=legacyTripRows(outing);
  if(outing.prior_trip_history.length)outing.prior_trace={trips:{...outing.trips},trail:[...outing.trail],trail_truncated:outing.trail_truncated};
  outing.visits=[];
 }
 const key=visitKey(r);let visit=outing.visits.at(-1);
 if(!visit||visit.key!==key){
  if(visit&&!visit.end_at){visit.end_at=visit.last_at;visit.end_reason='Trip assignment changed';}
  visit={visit_id:outing.outing_id+':trip:'+(outing.visits.length+(outing.__history_prefix_count||0)),key,trip_id:r.trip_id||'',service_date:context?.service_date||r.start_date||'',start_time:r.start_time||'',route_id:context?.route_id||r.route_id||'',block_id:context?.block_id||'',scheduled_km:context?.scheduled_km??null,first_at:r.timestamp,last_at:r.timestamp,end_at:null,
   first_position:[r.timestamp,r.lat,r.lon],last_position:[r.timestamp,r.lat,r.lon],paths:[],observed_s:0,revenue_s:0,shape_km:0,gps_km:0,revenue_km:0,gap_count:0};
  outing.visits.push(visit);
 }
 if(context){visit.context_key=context.key;visit.route_id=context.route_id;visit.block_id=context.block_id;visit.service_date=context.service_date;visit.scheduled_km=context.scheduled_km;}
 visit.last_at=r.timestamp;visit.last_position=[r.timestamp,r.lat,r.lon];return visit;
}
export function updateVisit(visit,old,r,result,context,progress){
 if(progress){visit.first_progress_km??=progress.km;visit.last_progress_km=progress.km;visit.last_progress_at=r.timestamp;visit.profile_key=context?.profile_key||visit.profile_key;}
 if(!old||old.visit_key!==visit.key)return;
 if(result.method==='gap'){visit.gap_count++;return;}
 visit.observed_s+=result.seconds;visit.revenue_s+=result.revenue?result.seconds:0;
 visit[result.method==='shape'?'shape_km':'gps_km']+=result.km;visit.revenue_km+=result.revenue?result.km:0;
 const last=visit.paths.at(-1);
 if(result.method==='shape'&&context?.profile_key&&old.progress&&progress){
  if(last?.method==='shape'&&last.profile_key===context.profile_key&&last.end===old.timestamp&&Math.abs(last.to_km-old.progress.km)<.001){last.to_km=progress.km;last.end=r.timestamp;}
  else visit.paths.push({method:'shape',profile_key:context.profile_key,from_km:old.progress.km,to_km:progress.km,start:old.timestamp,end:r.timestamp});
 }else if(result.method==='gps'){
  if(last?.method==='gps'&&last.points.at(-1)[0]===old.timestamp&&last.points.length<1024)last.points.push([r.timestamp,r.lat,r.lon]);
  else visit.paths.push({method:'gps',points:[[old.timestamp,old.lat,old.lon],[r.timestamp,r.lat,r.lon]]});
 }
}
