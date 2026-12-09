import {ABSENCE_SECONDS,MAX_PAIR_SECONDS,located,gpsDistance,routeProgress,localDate,splitDays} from '../web/outing-math.mjs';
import {visitFor,updateVisit,visitKey} from './trip-history.mjs';
const fresh=(r,feed)=>located(r)&&r.timestamp>0&&r.timestamp<=feed.timestamp&&feed.received_at-r.timestamp<=120;
const emptyDay=()=>({shape_km:0,gps_km:0,revenue_km:0,observed_s:0,revenue_s:0,pairs:0});
function copyOuting(o){return {...o,days:Object.fromEntries(Object.entries(o.days).map(([k,v])=>[k,{...v}])),trips:{...o.trips},breakdown:Object.fromEntries(Object.entries(o.breakdown).map(([k,v])=>[k,{...v}])),trail:[...o.trail],gaps:[...o.gaps],visits:o.visits?.map((v,i)=>{
 // Only the current visit's final path can be extended. Older paths are immutable.
 if(i!==o.visits.length-1)return {...v};
 const paths=[...v.paths],last=paths.at(-1);if(last)paths[paths.length-1]={...last,...(last.points?{points:[...last.points]}:{})};return {...v,paths};
})};}
function addGap(o,a,b,reason){o.gap_count++;o.gaps.push({start:a,end:b,reason});if(o.gaps.length>24){o.gaps.shift();o.gap_details_truncated=true;}}
function addPair(o,old,r,context,progress){
 const dt=r.timestamp-old.timestamp,chord=gpsDistance(old,r);
 if(dt>MAX_PAIR_SECONDS||o.block_next_interval||chord*1000/dt>60){
  addGap(o,old.timestamp,r.timestamp,o.block_next_interval?'Feed continuity uncertain':dt>MAX_PAIR_SECONDS?'More than 3 minutes between GPS measurements':'Implausible GPS jump');
  o.block_next_interval=false;return {method:'gap',km:0,seconds:0,revenue:false};
 }
 let method='gps',km=chord>=.015?chord:0,revenue=false;
 if(context?.key&&old.progress?.key===context.key&&progress){
  const delta=progress.km-old.progress.km;
  if(delta>=-.03&&Math.max(0,delta)*1000/dt<=60){
   method='shape';km=delta>=.015?delta:0;
   // Terminal waiting stays outside passenger-trip hours. Interior dwell is included.
   revenue=delta>=.015||(old.progress.km>.02&&progress.km<progress.total-.02);
  }
 }
 for(const part of splitDays(old.timestamp,r.timestamp)){
  const fraction=part.seconds/dt,day=o.days[part.date]??=emptyDay();
  day[method==='shape'?'shape_km':'gps_km']+=km*fraction;day.revenue_km+=revenue?km*fraction:0;
  day.observed_s+=part.seconds;day.revenue_s+=revenue?part.seconds:0;day.pairs+=fraction;
 }
 const key=JSON.stringify([context?.key||'',method,revenue]);
 if(o.breakdown[key]||Object.keys(o.breakdown).length<128){
  const b=o.breakdown[key]??={trip_id:context?.trip_id||r.trip_id||'',route_id:context?.route_id||r.route_id||'',block_id:context?.block_id||'',method,revenue,km:0,seconds:0};
  b.km+=km;b.seconds+=dt;
 }else o.detail_truncated=true;
 return {method,km,seconds:dt,revenue};
}
export function updateActivity(state,record,feed,previousSnapshot,context=null,cutoff=''){
 const prior=state.activity;
 const activity=prior?{...prior,outings:[...prior.outings]}:{version:1,started_at:feed.timestamp,outings:[],last_observation:null,healthy_absence_s:0};
 let index=activity.outings.length-1,open=index>=0&&!activity.outings[index].end_at?copyOuting(activity.outings[index]):null;
 if(open)activity.outings[index]=open;
 const step=previousSnapshot?feed.timestamp-previousSnapshot:0,continuous=step>0&&step<=120&&!feed.continuity_interrupted;
 if(open&&prior&&!continuous){open.continuity_uncertain=true;open.block_next_interval=true;activity.healthy_absence_s=0;}
 if(!record){
  activity.healthy_absence_s=continuous?(state.present?step:activity.healthy_absence_s+step):0;
  if(open&&activity.healthy_absence_s>=ABSENCE_SECONDS){open.end_at=state.last_seen_at;open.closed_at=feed.timestamp;open.end_reason='15-minute healthy-feed absence';activity.last_observation=null;}
 }else{
  if(open&&!state.present&&continuous&&activity.healthy_absence_s+step>=ABSENCE_SECONDS){open.end_at=state.last_seen_at;open.closed_at=feed.timestamp;open.end_reason='15-minute healthy-feed absence';activity.last_observation=null;open=null;}
  activity.healthy_absence_s=0;
  if(!open){
   const start=fresh(record,feed)?Math.min(record.timestamp,feed.timestamp):feed.timestamp;
   open={outing_id:state.vehicle_id+':'+feed.timestamp,start_at:start,last_seen_at:feed.timestamp,end_at:null,
    start_position:fresh(record,feed)?{lat:record.lat,lon:record.lon,timestamp:record.timestamp}:null,last_position:null,
    days:{},trips:{},breakdown:{},trail:[],gaps:[],gap_count:0,initial_partial:!prior?.has_started,continuity_uncertain:false};
   activity.has_started=true;
   activity.outings.push(open);activity.last_observation=null;
  }
  open.last_seen_at=feed.timestamp;
  if(fresh(record,feed)&&(!activity.last_observation||record.timestamp>activity.last_observation.timestamp)){
   const old=activity.last_observation,previous=context&&old?.progress?.key===context.key?old.progress:null;
   const progress=context?.profile?routeProgress(context.profile,record,previous):null;
   if(progress&&previous&&progress.km<previous.km&&previous.km-progress.km<=.03)progress.km=previous.km;
   const visit=visitFor(open,record,context);
   const result=old?addPair(open,old,record,context,progress):{method:'start',km:0,seconds:0,revenue:false};
   const method=result.method;updateVisit(visit,old,record,result,context,progress);
   if(context){
    if(open.trips[context.key]||Object.keys(open.trips).length<128)open.trips[context.key]={trip_id:context.trip_id,service_date:context.service_date,route_id:context.route_id,block_id:context.block_id,distance_km:context.scheduled_km};else open.detail_truncated=true;
   }
   const point={lat:record.lat,lon:record.lon,timestamp:record.timestamp};open.last_position=point;
   if(!old&&record.timestamp<open.start_at){open.start_at=record.timestamp;if(!open.start_position)open.start_position=point;}
   if(!open.start_position)open.start_location_missing=true;
   const trace=old&&['shape','gps'].includes(method)?{from:[old.timestamp,old.lat,old.lon],...(method==='shape'?{profile_key:context?.profile_key,from_km:old.progress.km,to_km:progress.km}:{})}:null;
   open.trail.push([record.timestamp,record.lat,record.lon,method,trace]);if(open.trail.length>96){open.trail.shift();open.trail_truncated=true;}
   activity.last_observation={...point,visit_key:visitKey(record),progress:progress?{...progress,key:context.key}:null};
   // A resumed feed starts a new measurement baseline; never bridge the outage.
   open.block_next_interval=false;
  }
 }
 activity.outings=activity.outings.filter(o=>!cutoff||localDate(o.end_at??o.last_seen_at)>=cutoff);
 if(!open||open.end_at)activity.healthy_absence_s=Math.min(ABSENCE_SECONDS,activity.healthy_absence_s);
 for(const outing of activity.outings)if(outing.end_at)for(const visit of outing.visits||[])if(!visit.end_at){visit.end_at=visit.last_at;visit.end_reason='Outing ended after inferred absence';}
 if(activity.outings.length>64){activity.outings=activity.outings.slice(-64);activity.history_truncated=true;}
 return activity;
}
