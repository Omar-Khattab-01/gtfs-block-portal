import {updateActivity} from './outings.mjs';
const formatter=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Toronto',year:'numeric',month:'2-digit',day:'2-digit'});
export const calendarDate=timestamp=>formatter.format(new Date(timestamp*1000));
export function sourceIsFresh(feed,now){return Boolean(feed&&!feed.error&&!feed.stale&&feed.timestamp>0&&feed.received_at>0&&now-feed.timestamp<=120&&feed.timestamp-now<=30&&now-feed.received_at<=120&&feed.received_at-now<=30);}

// Presence follows publication snapshots, independently of GPS age, trips and service dates.
export function applyVehicleSnapshot(previous,records,feed,now,contexts=new Map()){
 if(!sourceIsFresh(feed,now)||previous?.snapshot_at>=feed.timestamp)return {document:previous,changed:false};
 feed={...feed,continuity_interrupted:Boolean(previous&&(feed.last_failure_at>previous.received_at||previous.collection_failed_at>=previous.received_at))};
 const today=calendarDate(feed.timestamp),cutoff=new Date(Date.parse(calendarDate(now)+'T12:00:00Z')-6*86400000).toISOString().slice(0,10);
 const vehicles=Object.create(null),latest=new Map();
 for(const record of records){
  if(!record.vehicle_id)continue;
  const old=latest.get(record.vehicle_id);
  if(!old||(record.timestamp||0)>(old.timestamp||0))latest.set(record.vehicle_id,record);
 }
 for(const [id,state] of Object.entries(previous?.vehicles||{})){
  if(calendarDate(state.last_seen_at)<cutoff)continue;
  vehicles[id]={...state,seen_dates:(state.seen_dates||[]).filter(d=>d>=cutoff)};
  if(!latest.has(id))vehicles[id]={...vehicles[id],present:false,absent_since:state.absent_since??feed.timestamp,activity:updateActivity(state,null,feed,previous?.snapshot_at,null,cutoff)};
 }
 for(const [id,record] of latest){
  const old=Object.hasOwn(vehicles,id)?vehicles[id]:null;
  vehicles[id]={vehicle_id:id,vehicle_label:record.vehicle_label||old?.vehicle_label||'',first_seen_at:old?.first_seen_at??feed.timestamp,
   last_seen_at:feed.timestamp,last_received_at:feed.received_at,present:true,absent_since:null,
   seen_dates:[...new Set([...(old?.seen_dates||[]),today])].sort(),last:record,
   activity:updateActivity(old||{vehicle_id:id,present:false},record,feed,previous?.snapshot_at,contexts.get(id),cutoff)};
 }
 return {document:{snapshot_at:feed.timestamp,received_at:feed.received_at,vehicles},changed:true};
}
