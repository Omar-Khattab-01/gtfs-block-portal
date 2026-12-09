import {vehicleHistory} from './vehicle-data.mjs';
import {tripHistory,legacyTrace} from './history-model.mjs';
import {outingTotals} from './outing-math.mjs';
import {elapsed,visibility} from './vehicle-status.mjs';
import {drawTrace} from './trace.mjs';
const $=id=>document.getElementById(id),esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const time=t=>t==null?'Unavailable':new Date(t*1000).toLocaleString(undefined,{timeZone:'America/Toronto',year:'numeric',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit'});
const km=n=>n==null?'Unavailable':n.toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:2});
export function retainedOutings(payload,id){
 const byId=new Map();let vehicle=null;
 for(const shard of payload.shards||[]){const v=Object.values(shard.vehicles||{}).find(v=>v.vehicle_id===id);if(v){vehicle={...v,...visibility(v,shard.snapshot_at,payload.meta?.vp,Math.floor(Date.now()/1000))};for(const o of v.activity?.outings||[])byId.set(o.outing_id,o);}}
 for(const record of payload.archived||[])if(record.vehicle_id===id){vehicle??={vehicle_id:id,vehicle_label:record.vehicle_label,status:'unknown',label:'Historical record'};byId.set(record.outing.outing_id,record.outing);}
 return {vehicle:vehicle||{vehicle_id:id,vehicle_label:'',status:'unknown',label:'No retained observations'},outings:[...byId.values()].sort((a,b)=>b.start_at-a.start_at)};
}
export function tripProgress(visit){
 return visit.scheduled_km>0&&Number.isFinite(visit.last_progress_km)?Math.max(0,Math.min(100,100*visit.last_progress_km/visit.scheduled_km)):null;
}
export function historyExportRows(outings,vehicle){
 return outings.flatMap(o=>tripHistory(o).map(v=>({vehicle_id:vehicle.vehicle_id,vehicle_label:vehicle.vehicle_label,activity_period_id:o.outing_id,visit_id:v.visit_id,trip_id:v.trip_id,block_id:v.block_id,route_id:v.route_id,service_date:v.service_date,first_observed_ottawa:v.first_at?time(v.first_at):null,last_observed_ottawa:v.last_at?time(v.last_at):null,scheduled_trip_km:v.scheduled_km,estimated_observed_km:v.observed_s>0?v.shape_km+v.gps_km:null,estimated_route_km:v.observed_s>0?v.shape_km:null,estimated_gps_fallback_km:v.observed_s>0?v.gps_km:null,estimated_revenue_km:v.observed_s>0?v.revenue_km:null,observed_s:v.observed_s>0?v.observed_s:null,estimated_revenue_s:v.observed_s>0?v.revenue_s:null,last_matched_km:v.last_progress_km??null,last_matched_position_percent:tripProgress(v),progress_details_missing:Boolean(v.legacy),completion:'Not certified by this report'})));
}
export class VehicleHistory{
 constructor(data){this.data=data;this.generation=0;this.maps=new Map();this.timer=null;this.abort=null;this.rows=[];}
 initialize(){
  $('vehicle-history-dialog').addEventListener('close',()=>{this.generation++;this.abort?.abort();clearTimeout(this.timer);this.destroyMaps();});
  $('vehicle-history-content').addEventListener('toggle',event=>{const detail=event.target;if(detail.matches?.('details[data-trip-row]')&&detail.open)this.expand(Number(detail.dataset.tripRow));},true);
  $('vehicle-history-export').addEventListener('click',()=>this.export().catch(error=>$('vehicle-history-content').insertAdjacentHTML('afterbegin',`<p class="notice">${esc(error.message)}</p>`)));
 }
 destroyMaps(){for(const map of this.maps.values())map.remove();this.maps.clear();}
 async open(id){
  this.id=id;this.generation++;this.abort?.abort();this.destroyMaps();clearTimeout(this.timer);
  $('vehicle-history-title').textContent='Vehicle '+id;$('vehicle-history-content').innerHTML='<p role="status">Loading all retained trips…</p>';
  if(!$('vehicle-history-dialog').open)$('vehicle-history-dialog').showModal();await this.refresh();
 }
 async refresh(){
  const generation=this.generation;this.abort=new AbortController();
  try{
   const payload=await vehicleHistory({vehicle:this.id,signal:this.abort.signal});
   if(generation!==this.generation||!$('vehicle-history-dialog').open)return;
   const expanded=new Set([...$('vehicle-history-content').querySelectorAll('details[open]')].map(d=>d.dataset.visit)),scroll=$('vehicle-history-dialog').scrollTop;
   this.payload=payload;const result=retainedOutings(payload,this.id);this.vehicle=result.vehicle;this.outings=result.outings;this.destroyMaps();this.rows=[];
   $('vehicle-history-title').textContent='Vehicle '+(this.vehicle.vehicle_label||this.id);
   const total=this.outings.reduce((a,o)=>{const t=outingTotals(o);for(const k of Object.keys(a))a[k]+=t[k]||0;return a;},{total_km:0,revenue_km:0,observed_s:0,revenue_s:0,missing_s:0,pairs:0});
   $('vehicle-history-content').innerHTML=`<p class="scope-note">All retained history across dates · up to seven dates by activity-period end · ${this.outings.length} activity periods · ${esc(this.vehicle.label)}. Earlier travel before collection began is unavailable. A trip assignment or a last position near the terminus does not certify full-trip completion.</p><div class="history-totals"><span>Estimated distance <strong>${km(total.pairs>0?total.total_km:null)} km</strong></span><span>Estimated revenue <strong>${km(total.pairs>0?total.revenue_km:null)} km · ${elapsed(total.pairs>0?total.revenue_s:null)}</strong></span><span>Unmeasured time <strong>${elapsed(total.missing_s)}</strong></span></div><p class="scope-note">Expand a trip to see its last matched position, observed distance and captured route sections. Blue follows only matched GTFS sections; orange joins accepted GPS measurements. Missing intervals and the unobserved remainder of a trip are not drawn. The history refreshes every minute.</p>${this.outings.map(o=>{
    const visits=tripHistory(o);
    return `<section class="history-outing"><h3>Bus activity period · ${time(o.start_at)}</h3><p class="scope-note">${o.end_at?'Last seen at end '+time(o.end_at):'Last seen '+time(o.last_seen_at)}${o.continuity_uncertain?' · Continuity uncertain':''}. ${o.initial_partial?'Initial capture was partial.':''}</p>${visits.map(v=>{
     const i=this.rows.push({outing:o,visit:v})-1,percent=tripProgress(v),ended=v.end_at||o.end_at;
     const state=v.legacy?'Earlier observations · detailed progress unavailable':percent!=null&&percent>=99?'End position observed':ended?'Last observation · completion unconfirmed':'Observed trip';
     return `<details class="trip-history" data-trip-row="${i}" data-visit="${esc(v.visit_id)}"><summary><span><strong>${v.trip_id?'Trip '+esc(v.trip_id):'Unassigned movement'}</strong><small>Route ${esc(this.route(v.route_id))} · Block ${esc(v.block_id||'unassigned')} · Service ${esc(v.service_date||'unknown')}</small></span><span>${v.first_at?time(v.first_at):'Earlier observation times not retained'}<small>${v.last_at?time(v.last_at):'Within this activity period'}</small></span><span class="numeric">${km(v.observed_s>0?v.shape_km+v.gps_km:null)} km<small>Estimated observed distance</small></span><span>${state}<small>${percent==null?'Last matched position unavailable':percent.toFixed(1)+'% along the trip at last match'}</small></span></summary><div class="trip-progress-detail" id="trip-history-${i}"></div></details>`;
    }).join('')||'<p>No identifiable trip has been captured in this activity period.</p>'}${o.detail_truncated?'<p class="notice">Earlier trip/method detail was bounded in the original record. This history is partial.</p>':''}</section>`;
   }).join('')||'<p>No retained activity periods for this vehicle.</p>'}`;
   for(const d of $('vehicle-history-content').querySelectorAll('details'))if(expanded.has(d.dataset.visit))d.open=true;
   $('vehicle-history-dialog').scrollTop=scroll;
  }catch(error){if(generation===this.generation&&error.name!=='AbortError')$('vehicle-history-content').insertAdjacentHTML('afterbegin',`<p class="notice">${esc(error.message)}</p>`);}
  if(generation===this.generation&&$('vehicle-history-dialog').open)this.timer=setTimeout(()=>this.refresh(),60000);
 }
 route(id){return this.data.manifest?.meta.routes.find(r=>r.route_id===id)?.route_short_name||id||'unknown';}
 async expand(index){
  if(this.maps.has(index))return;const item=this.rows[index];if(!item)return;
  const generation=this.generation,{outing,visit}=item,element=$('trip-history-'+index);
  if(!element||element.dataset.loading)return;element.dataset.loading='true';
  let paths=visit.paths||[],reconstructed=false;
  if(visit.legacy){const legacy=await legacyTrace(outing.prior_trace||outing,this.data);if(tripHistory(outing).filter(v=>v.legacy).length===1&&legacy.reconstructed){paths=legacy.paths;reconstructed=true;}}
  if(generation!==this.generation||!$('vehicle-history-dialog').open||$('trip-history-'+index)!==element)return;
  const percent=tripProgress(visit),span=visit.first_at&&visit.last_at?Math.max(0,visit.last_at-visit.first_at):null,missing=span==null?null:Math.max(0,span-visit.observed_s);
  element.innerHTML=`<div class="trip-progress-facts"><span>Scheduled reference <strong>${km(visit.scheduled_km)} km</strong></span><span>Estimated observed <strong>${km(visit.observed_s>0?visit.shape_km+visit.gps_km:null)} km</strong></span><span>Estimated revenue <strong>${km(visit.observed_s>0?visit.revenue_km:null)} km · ${elapsed(visit.observed_s>0?visit.revenue_s:null)}</strong></span><span>Unmeasured in observed span <strong>${elapsed(missing)}</strong></span></div>${percent==null?'<p>Last matched position is unavailable for this record.</p>':`<label class="trip-progress-label">Last matched position: ${km(visit.last_progress_km)} / ${km(visit.scheduled_km)} km · ${percent.toFixed(1)}%<progress max="100" value="${percent}"></progress></label><p class="scope-note">Position estimate at ${time(visit.last_progress_at||visit.last_at)}. This is position along the trip, not the percentage of its distance we fully observed.</p>`}<p class="scope-note">${visit.observed_s>0?`${km(visit.shape_km)} km from matched route progress; ${km(visit.gps_km)} km from GPS fallback.`:'Distance and observed hours require two accepted measurements.'} ${visit.legacy?'Older aggregate observations were retained, but detailed per-trip sample timing was not. ':''}${reconstructed?'The displayed route sections were reconstructed from the retained GPS samples using the exact matching static feed. ':''}No scheduled remainder is drawn.</p><div class="journey-map" id="trip-history-map-${index}" aria-label="Captured progress for trip ${esc(visit.trip_id||'unassigned')}"></div><p class="scope-note" id="trip-map-note-${index}"></p>`;
  const map=L.map($('trip-history-map-'+index),{scrollWheelZoom:false}).setView([45.42,-75.7],11);this.maps.set(index,map);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors'}).addTo(map);
  const active=()=>generation===this.generation&&this.maps.get(index)===map&&$('trip-history-'+index)===element;
  const result=await drawTrace(map,paths,{active});if(!active())return;
  const bounds=[...result.bounds];for(const [label,p] of [['First reported GPS',visit.first_position],['Last reported GPS',visit.last_position]])if(p){const point=[p[1],p[2]];bounds.push(point);L.circleMarker(point,{radius:5,color:'#a51d29'}).addTo(map).bindPopup(`${label}: ${time(p[0])}`);}
  $('trip-map-note-'+index).textContent=result.unavailable?'Some matched route geometry is unavailable; those sections are left undrawn.':!bounds.length?'No retained trace can be drawn for this trip.':'Only captured sections are shown. Blue: GTFS route sections. Orange: GPS fallback. Gaps remain disconnected.';
  if(bounds.length)map.fitBounds(bounds,{padding:[24,24],maxZoom:15});map.invalidateSize();
 }
 async export(){
  if(!this.outings)return;const rows=historyExportRows(this.outings,this.vehicle);if(!rows.length)return;
  const {excelBytes}=await import('./export.mjs'),bytes=excelBytes(rows,Object.keys(rows[0]),'Vehicle trip history'),url=URL.createObjectURL(new Blob([bytes],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'})),a=document.createElement('a');a.href=url;a.download=`vehicle-${this.id}-trip-history.xlsx`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
 }
}
