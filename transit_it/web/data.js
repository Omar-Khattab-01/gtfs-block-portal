import {activeServices,orderedTrips,blockSummary,queryTrips} from './analytics.mjs';
async function getJSON(path,gzip=false){
 const r=await fetch(path,{cache:gzip?'force-cache':'no-store'});if(!r.ok)throw Error(`Unable to load feed data (${r.status}). Try reloading the portal.`);
 if(!gzip)return r.json();
 if(typeof DecompressionStream==='undefined')throw Error('This portal needs a current browser with gzip stream support.');
 return new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).json();
}
export class PortalData{
 constructor(){this.manifest=null;this.services=new Map();this.details=new Map();this.byId=new Map();this.mapStops=null;this.shapeGroups=new Map();}
 async initialize(){this.manifest=await getJSON('/data/manifest.json');return this.manifest;}
 async day(date){
  const active=activeServices(this.manifest.calendar,this.manifest.exceptions,date);
  const groups=await Promise.all([...active].filter(id=>this.manifest.services[id]).map(async id=>{
   if(!this.services.has(id))this.services.set(id,getJSON(this.manifest.services[id].path,true));
   try{return await this.services.get(id);}catch(e){this.services.delete(id);throw e;}
  }));
  const trips=groups.flat();for(const t of trips)this.byId.set(t.trip_id,t);return {active,trips};
 }
 async request(path){
  if(!this.manifest)await this.initialize();
  const u=new URL(path,location.origin),p=Object.fromEntries(u.searchParams),date=p.date;
  if(u.pathname==='/api/meta')return this.manifest.meta;
  if(u.pathname==='/api/query'){
   const {active,trips}=await this.day(date),result=queryTrips(trips,{...p,offset:Number(p.offset)||0,limit:p.limit==='0'?0:Number(p.limit)||75});
   return {...result,date,view:p.view||'blocks',active_services:[...active].sort(),exceptions:this.manifest.exceptions.filter(r=>r.date===date.replaceAll('-','')),
     outside_coverage:date<this.manifest.meta.coverage_start||date>this.manifest.meta.coverage_end};
  }
  if(u.pathname==='/api/block'){
   const {trips}=await this.day(date),selected=orderedTrips(trips.filter(t=>t.block_id===p.id&&p.id&&!t.frequency_template));
   return {summary:blockSummary(p.id,selected),trips:selected};
  }
  if(u.pathname==='/api/trip'){
   const trip=this.byId.get(p.id);if(!trip)throw Error('Trip is not active in the selected service view.');
   const rows=await this.stopTimes(p.id);
   return {trip,stop_times:rows};
  }
  throw Error('Unsupported data request');
 }

 async stopTimes(id){
  const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(id))),bucket=(hash[0]%128).toString(16).padStart(2,'0');
  if(!this.details.has(bucket))this.details.set(bucket,getJSON(`${this.manifest.stop_path}${bucket}.json.gz`,true));
  let group;try{group=await this.details.get(bucket);}catch(e){this.details.delete(bucket);throw e;}
  // Cache a bounded set of shared shards for block drilldowns and quick trip switching.
  while(this.details.size>24)this.details.delete(this.details.keys().next().value);
  return (group[id]||[]).map(values=>Object.fromEntries(this.manifest.stop_fields.map((f,i)=>[f,values[i]])));
 }
 async mapTrip(trip,stopTimes=null){
  const maps=this.manifest.maps;
  if(!maps)throw Error('Map coordinates are not available in this snapshot.');
  if(!this.mapStops)this.mapStops=getJSON(maps.stops,true).catch(e=>{this.mapStops=null;throw e;});
  const clock=s=>s==null?'':`${String(Math.floor(s/3600)).padStart(2,'0')}:${String(Math.floor(s/60)%60).padStart(2,'0')}:${String(s%60).padStart(2,'0')}`;
  const compact=trip.stop_progress?.map(r=>({stop_sequence:r[0],shape_dist_traveled:r[1],stop_id:r[2],arrival_time:clock(r[3]),departure_time:clock(r[4])}));
  const [stops,rows]=await Promise.all([this.mapStops,stopTimes||compact||this.stopTimes(trip.trip_id)]);
  let shape=[];
  if(trip.shape_id){
   const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(trip.shape_id))),bucket=(hash[0]%maps.shape_buckets).toString(16).padStart(2,'0');
   if(!this.shapeGroups.has(bucket))this.shapeGroups.set(bucket,getJSON(`${maps.shapes}${bucket}.json.gz`,true));
   try{shape=(await this.shapeGroups.get(bucket))[trip.shape_id]||[];}catch(e){this.shapeGroups.delete(bucket);throw e;}
  }
  while(this.shapeGroups.size>16)this.shapeGroups.delete(this.shapeGroups.keys().next().value);
  return {trip,shape,stops:rows.map(row=>({...row,stop_name:stops[row.stop_id]?.[0]||row.stop_id,stop_lat:stops[row.stop_id]?.[1]??null,stop_lon:stops[row.stop_id]?.[2]??null}))};
 }
 async export(params){
  const p=new URLSearchParams(params);p.set('limit','0');
  const result=await this.request(`/api/query?${p}`),view=p.get('view');
  const fields=view==='blocks'?['block_id','routes','trips','distance_km','distance_missing','running_s','duration_missing','span_s','gaps_s','overlap_s','start','end','service_ids']:
   ['trip_id','block_id','service_id','route_id','route_label','trip_headsign','first_stop_name','last_stop_name','distance_km','raw_distance','duration_s','start','end','stop_count'];
  const rows=result.rows.map(row=>({...row,service_date:result.date,distance_units_assumption:this.manifest.meta.units}));
  const {excelBytes}=await import('./export.mjs');
  const bytes=excelBytes(rows,['service_date','distance_units_assumption',...fields]);
  const url=URL.createObjectURL(new Blob([bytes],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'})),a=document.createElement('a');a.href=url;a.download=`route-block-distance-${view}-${result.date}.xlsx`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
 }
}
