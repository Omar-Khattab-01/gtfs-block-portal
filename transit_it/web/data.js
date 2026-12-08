import {activeServices,orderedTrips,blockSummary,queryTrips,csvText} from './analytics.mjs';
async function getJSON(path,gzip=false){
 const r=await fetch(path,{cache:gzip?'force-cache':'no-store'});if(!r.ok)throw Error(`Unable to load feed data (${r.status}). Try reloading the portal.`);
 if(!gzip)return r.json();
 if(typeof DecompressionStream==='undefined')throw Error('This portal needs a current browser with gzip stream support.');
 return new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).json();
}
export class PortalData{
 constructor(){this.manifest=null;this.services=new Map();this.details=new Map();this.byId=new Map();}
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
   const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(p.id))),bucket=(hash[0]%128).toString(16).padStart(2,'0');
   if(!this.details.has(bucket))this.details.set(bucket,getJSON(`${this.manifest.stop_path}${bucket}.json.gz`,true));
   let group;try{group=await this.details.get(bucket);}catch(e){this.details.delete(bucket);throw e;}
   const rows=(group[p.id]||[]).map(values=>Object.fromEntries(this.manifest.stop_fields.map((f,i)=>[f,values[i]])));
   // Bound the large drilldown cache; one shard is sufficient for each click.
   for(const key of this.details.keys())if(key!==bucket)this.details.delete(key);
   return {trip,stop_times:rows};
  }
  throw Error('Unsupported data request');
 }
 async export(params){
  const p=new URLSearchParams(params);p.set('limit','0');
  const result=await this.request(`/api/query?${p}`),view=p.get('view');
  const fields=view==='blocks'?['block_id','routes','trips','distance_km','distance_missing','running_s','duration_missing','span_s','gaps_s','overlap_s','start','end','service_ids','flagged']:
   ['trip_id','block_id','service_id','route_id','route_label','trip_headsign','first_stop_name','last_stop_name','distance_km','raw_distance','duration_s','start','end','stop_count','issues'];
  const rows=result.rows.map(row=>({...row,service_date:result.date,distance_units_assumption:this.manifest.meta.units,feed_sha256:this.manifest.meta.sha256}));
  const text=csvText(rows,['service_date','distance_units_assumption','feed_sha256',...fields]);
  const url=URL.createObjectURL(new Blob([text],{type:'text/csv;charset=utf-8'})),a=document.createElement('a');a.href=url;a.download=`transit-it-${view}-${result.date}.csv`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
 }
}
