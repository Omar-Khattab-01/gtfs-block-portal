import {outingTotals,localDate,splitDays} from './outing-math.mjs';
import {elapsed} from './vehicle-status.mjs';
import {vehicleMatches,drawTrace} from './trace.mjs';
import {outingTrace} from './history-model.mjs';
const $=id=>document.getElementById(id),esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const time=t=>t==null?'—':new Date(t*1000).toLocaleString(undefined,{timeZone:'America/Toronto',year:'numeric',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit'});
const km=(n,available=true)=>available?n.toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:2}):'—';
const coords=p=>p?`${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}`:'Location unavailable';
const status=(o,v)=>o.end_at?'Ended':v.status==='unknown'?'Feed unavailable':v.status==='absent'?'Not currently in feed':'In feed';
export function outingRows(vehicles,{date='',search='',state='all'}={}){
 const rows=[];search=search.toLowerCase();
 for(const vehicle of vehicles){
  if(state!=='all'&&vehicle.status!==state)continue;
  for(const outing of vehicle.activity?.outings||[]){
   const end=outing.end_at??outing.last_seen_at;
   if(date&&(localDate(outing.start_at)>date||localDate(end)<date))continue;
   const trips=Object.values(outing.trips||{});
   if(!vehicleMatches(vehicle,search))continue;
   rows.push({vehicle,outing,totals:outingTotals(outing,date)});
  }
 }return rows.sort((a,b)=>b.outing.start_at-a.outing.start_at||a.vehicle.vehicle_id.localeCompare(b.vehicle.vehicle_id,undefined,{numeric:true}));
}
export function vehicleTotals(rows){
 const groups=new Map();
 for(const row of rows){let g=groups.get(row.vehicle.vehicle_id);if(!g){g={vehicle:row.vehicle,outings:0,totals:{total_km:0,shape_km:0,gps_km:0,revenue_km:0,unclassified_km:0,observed_s:0,revenue_s:0,other_s:0,missing_s:0,span_s:0,pairs:0}};groups.set(row.vehicle.vehicle_id,g);}g.outings++;for(const key of Object.keys(g.totals))g.totals[key]+=row.totals[key]||0;}
 return [...groups.values()].sort((a,b)=>b.totals.total_km-a.totals.total_km||a.vehicle.vehicle_id.localeCompare(b.vehicle.vehicle_id,undefined,{numeric:true}));
}
export class OutingReport{
 constructor(vehicles,payload,data,openVehicle){this.vehicles=vehicles;this.payload=payload;this.data=data;this.openVehicle=openVehicle;this.map=null;this.mapGeneration=0;}
 initialize(){
  $('outings-results').addEventListener('click',e=>{const vehicle=e.target.closest('[data-history-vehicle]');if(vehicle){this.openVehicle(vehicle.dataset.historyVehicle);return;}const b=e.target.closest('[data-outing-index]');if(b)this.open(this.rows()[Number(b.dataset.outingIndex)]);});
  $('outings-export').addEventListener('click',e=>{e.preventDefault();this.export().catch(error=>{document.getElementById('vehicles-message').textContent=error.message;document.getElementById('vehicles-message').hidden=false;});});
  $('outing-dialog').addEventListener('close',()=>{this.mapGeneration++;this.map?.remove();this.map=null;});
 }
 rows(){if(this.payload()?.report_date!=null&&this.payload().report_date!==$('vehicles-date').value)return [];return outingRows(this.vehicles(),{date:$('vehicles-date').value,search:$('vehicles-search').value.trim(),state:$('vehicles-state').value});}
 render(){
  const view=$('vehicles-report').value,presence=view==='presence';
  $('presence-panel').hidden=!presence;$('presence-metrics').hidden=!presence;$('outings-panel').hidden=presence;$('outing-metrics').hidden=presence;
  if(presence)return;
  const rows=this.rows(),groups=vehicleTotals(rows),total=groups.reduce((a,g)=>{for(const k of Object.keys(a))a[k]+=g.totals[k];return a;},{total_km:0,revenue_km:0,revenue_s:0,missing_s:0,pairs:0});
  $('outings-km').textContent=km(total.total_km,total.pairs>0);$('outings-revenue-km').textContent=km(total.revenue_km,total.pairs>0);
  $('outings-revenue-hours').textContent=total.pairs?elapsed(total.revenue_s):'—';$('outings-missing').textContent=elapsed(total.missing_s);
  const meta=this.payload()?.meta?.outing_tracking;
  $('outings-started').textContent=meta?`Activity distance collection started ${time(meta.started_at)}. Earlier visibility records cannot reconstruct mileage.`:'Waiting for the first outing collection.';
  $('outings-count').textContent=`${groups.length.toLocaleString()} distinct vehicles · ${rows.length.toLocaleString()} activity periods · ${$('vehicles-date').value||'all retained dates'}${$('vehicles-date').value?' · figures allocated to this date; overnight activity periods remain together':''}`;
  $('outings-table-title').textContent=view==='totals'?'Accumulated mileage by vehicle':'Bus activity periods';
  const list=view==='totals'?groups:rows;
  $('outings-results').dataset.report=view;
  const numeric=label=>`<th scope="col" class="numeric">${label}</th>`;
  $('outings-results').tHead.innerHTML='<tr><th scope="col">Vehicle</th>'+ (view==='totals'?'<th scope="col">Periods / feed status</th>':'<th scope="col">First / last seen · Ottawa</th><th scope="col">Activity status</th>')+numeric('Est. total · km')+numeric('Est. revenue · km')+numeric('Observed time')+numeric('Est. revenue time')+numeric('Unmeasured time')+(view==='totals'?'<th scope="col">Last seen in feed</th>':'<th scope="col">Start / last location</th><th scope="col">Details</th>')+'</tr>';
  $('outings-results').tBodies[0].innerHTML=list.map((r,i)=>{
   const t=r.totals,v=r.vehicle,o=r.outing;
   const name=esc(v.vehicle_label||v.vehicle_id),stats=`<td class="numeric">${km(t.total_km,t.pairs>0)}<span class="cell-secondary">${t.pairs?`${km(t.shape_km)} route / ${km(t.gps_km)} GPS`:"No accepted measurement pairs"}</span></td><td class="numeric">${km(t.revenue_km,t.pairs>0)}<span class="cell-secondary">${t.pairs?`${km(t.unclassified_km)} km unclassified`:"Classification unavailable"}</span></td><td class="numeric">${t.pairs?elapsed(t.observed_s):'—'}</td><td class="numeric">${t.pairs?elapsed(t.revenue_s):'—'}<span class="cell-secondary">${t.pairs?`${elapsed(t.other_s)} other / unclassified`:"Observed hours unavailable"}</span></td><td class="numeric">${elapsed(t.missing_s)}<span class="cell-secondary">${t.missing_s>0?"Distance unknown for gaps":"No time gap recorded"}</span></td>`;
   if(view==='totals')return `<tr><td class="code"><button class="record-link" data-history-vehicle="${esc(v.vehicle_id)}">${name}</button></td><td>${r.outings} ${r.outings===1?"period":"periods"}<span class="cell-secondary">${esc(v.label)}</span></td>${stats}<td>${time(v.last_seen_at)}</td></tr>`;
   return `<tr><td class="code"><button class="record-link" data-history-vehicle="${esc(v.vehicle_id)}">${name}</button><span class="cell-secondary">${localDate(o.start_at)!==localDate(o.end_at??o.last_seen_at)?'Overnight activity':''}</span></td><td>${time(o.start_at)}<span class="cell-secondary">${o.end_at?time(o.end_at):'Last seen '+time(o.last_seen_at)}</span></td><td>${esc(status(o,v))}<span class="cell-secondary">${o.initial_partial?'Initial capture · start may be missing':''}${o.continuity_uncertain?' · Continuity uncertain':''}</span></td>${stats}<td class="code">${coords(o.start_position)}<span class="cell-secondary">${coords(o.last_position)}</span></td><td><button class="record-link" data-outing-index="${i}">View methods</button></td></tr>`;
  }).join('')||'<tr><td class="empty" colspan="10">No activity periods match this selection. Mileage requires at least two valid GPS measurements.</td></tr>';
  $('outings-page').textContent=list.length?`${list.length.toLocaleString()} rows · all matching records shown`:'No records';
 }
 async open(row){
  if(!row)return;this.map?.remove();this.map=null;
  const {outing:o,vehicle:v}=row,t=outingTotals(o),trips=Object.values(o.trips),schedule=trips.reduce((n,t)=>n+(t.distance_km||0),0),missingSchedule=trips.some(t=>t.distance_km==null);
  $('outing-detail-title').textContent=`Vehicle ${v.vehicle_label||v.vehicle_id} · ${localDate(o.start_at)}`;
  $('outing-detail').innerHTML=`<p>${esc(status(o,v))} · ${time(o.start_at)} → ${o.end_at?time(o.end_at):'last seen '+time(o.last_seen_at)}</p><p class="scope-note">This detail covers the entire bus activity period, including both dates when it crosses midnight. First and last sightings do not confirm leaving or returning to the garage. Pull-in, pull-out and deadhead kilometre totals are not provided.</p><div class="detail-stats"><div class="detail-stat">Estimated total<strong>${km(t.total_km,t.pairs>0)} km</strong></div><div class="detail-stat">Estimated revenue<strong>${km(t.revenue_km,t.pairs>0)} km · ${elapsed(t.revenue_s)}</strong></div><div class="detail-stat">Observed / elapsed span<strong>${elapsed(t.observed_s)} / ${elapsed(t.span_s)}</strong></div><div class="detail-stat">Unmeasured time<strong>${elapsed(t.missing_s)}</strong></div></div><p>${km(t.shape_km)} km estimated along calibrated route shapes; ${km(t.gps_km)} km from GPS straight-line fallback. ${km(t.unclassified_km)} km and ${elapsed(t.other_s)} observed time could not be classified as revenue service.</p><p>Full scheduled distance of identified trips: ${km(schedule)} km${missingSchedule?' (partial reference)':''}. This reference includes complete trips and is not credited as travelled distance.</p>${o.initial_partial?'<div class="notice">Collection began during this activity period. Travel before the first measurement is missing.</div>':''}${o.continuity_uncertain?'<div class="notice">Feed continuity was interrupted. This activity period may contain an unobserved garage return; no automatic split was made during the outage.</div>':''}<h3>Captured trip sections</h3><p class="scope-note">Blue follows the GTFS route only between matched observed positions. Orange shows accepted GPS fallback. No unobserved trip remainder or reporting gap is drawn. ${o.trail_truncated?'The sample trace is reduced for storage; totals retain all earlier accepted intervals.':''}</p><div class="journey-map" id="outing-map" aria-label="Captured outing route sections"></div><p id="outing-trace-note" class="scope-note">Loading retained route geometry…</p><h3>Calculation breakdown</h3><div class="table-wrap"><table><thead><tr><th>Trip / block</th><th>Method</th><th>Service classification</th><th class="numeric">Estimated km</th><th class="numeric">Observed time</th></tr></thead><tbody>${Object.values(o.breakdown).map(b=>`<tr><td>${esc(b.trip_id||'Unassigned')}<span class="cell-secondary">Block ${esc(b.block_id||'unassigned')} · Route ${esc(b.route_id||'unknown')}</span></td><td>${b.method==='shape'?'Along calibrated GTFS shape':'GPS straight-line fallback'}</td><td>${b.revenue?'Estimated revenue service':'Other / unclassified'}</td><td class="numeric">${km(b.km)}</td><td class="numeric">${elapsed(b.seconds)}</td></tr>`).join('')||'<tr><td colspan="5">Waiting for a second valid measurement.</td></tr>'}</tbody></table></div><h3>Daily allocation · Ottawa</h3><div class="table-wrap"><table><thead><tr><th>Date</th><th class="numeric">Estimated total km</th><th class="numeric">Estimated revenue km</th><th class="numeric">Estimated revenue time</th><th class="numeric">Unmeasured time</th></tr></thead><tbody>${[...new Set(splitDays(o.start_at,o.end_at??o.last_seen_at).map(p=>p.date))].map(date=>{const d=outingTotals(o,date);return `<tr><td>${date}</td><td class="numeric">${km(d.total_km,d.pairs>0)}</td><td class="numeric">${km(d.revenue_km,d.pairs>0)}</td><td class="numeric">${elapsed(d.revenue_s)}</td><td class="numeric">${elapsed(d.missing_s)}</td></tr>`;}).join('')}</tbody></table></div><p class="scope-note">An interval crossing midnight is divided by elapsed time. That distance allocation is also an estimate. Revenue time includes interior stop dwell, excludes terminal waiting and does not establish paid working hours.</p><h3>Unmeasured intervals</h3><p>${o.gap_count} rejected or disconnected intervals. Unmeasured time also includes GPS staleness at the observation boundaries.</p><ul>${o.gaps.map(g=>`<li>${time(g.start)} → ${time(g.end)} · ${esc(g.reason)}</li>`).join('')||'<li>No disconnected GPS intervals recorded.</li>'}</ul>${o.gap_details_truncated||o.detail_truncated?'<p class="notice">Older calculation details were bounded for storage. Aggregate totals remain available.</p>':''}`;
  $('outing-dialog').showModal();
  this.map=L.map($('outing-map'),{scrollWheelZoom:false}).setView([45.42,-75.7],11);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors'}).addTo(this.map);
  const map=this.map,generation=++this.mapGeneration,active=()=>this.map===map&&this.mapGeneration===generation&&$('outing-dialog').open;
  const trace=await outingTrace(o,this.data);if(!active())return;
  const drawn=await drawTrace(map,trace.paths,{active});if(!active())return;
  const bounds=[...drawn.bounds];
  for(const [label,p] of [['First observed GPS',o.start_position],['Last measured GPS',o.last_position]])if(p){bounds.push([p.lat,p.lon]);L.circleMarker([p.lat,p.lon],{radius:6,color:'#a51d29'}).addTo(map).bindPopup(`${label}: ${time(p.timestamp)}<br>${coords(p)}`);}
  $('outing-trace-note').textContent=trace.unavailable||drawn.unavailable?'Some older matched intervals lack enough retained geometry or trip identity. They are left undrawn; kilometre totals are unchanged.':trace.reconstructed?'Older route sections were reconstructed from retained GPS samples using the exact matching static feed.':'Only captured trip sections are shown. Blue: GTFS route. Orange: GPS fallback. Gaps remain disconnected.';
  if(bounds.length)map.fitBounds(bounds,{padding:[25,25],maxZoom:15});map.invalidateSize();
 }

 async export(){
  const date=$('vehicles-date').value,mode=$('vehicles-report').value,rows=this.rows();
  const values=mode==='totals'?vehicleTotals(rows).map(g=>({vehicle_id:g.vehicle.vehicle_id,vehicle_label:g.vehicle.vehicle_label,report_date:date||'All retained dates',report_limited:Boolean(this.payload()?.history_limited),activity_periods:g.outings,...this.exportTotals(g.totals)})):rows.map(({vehicle:v,outing:o,totals:t})=>({vehicle_id:v.vehicle_id,vehicle_label:v.vehicle_label,activity_period_id:o.outing_id,report_date:date||'All retained dates',report_limited:Boolean(this.payload()?.history_limited),first_observed_ottawa:time(o.start_at),last_observed_at_end_ottawa:o.end_at?time(o.end_at):null,last_seen_ottawa:time(o.last_seen_at),activity_status:status(o,v),start_latitude:o.start_position?.lat,start_longitude:o.start_position?.lon,last_latitude:o.last_position?.lat,last_longitude:o.last_position?.lon,last_position_ottawa:time(o.last_position?.timestamp),...this.exportTotals(t),initial_capture_partial:o.initial_partial,continuity_uncertain:o.continuity_uncertain,trips:Object.values(o.trips).map(t=>t.trip_id),blocks:[...new Set(Object.values(o.trips).map(t=>t.block_id).filter(Boolean))],boundary_method:'Based on feed visibility; does not confirm garage departure or return'}));
  if(!values.length)return;
  const {excelBytes}=await import('./export.mjs'),bytes=excelBytes(values,Object.keys(values[0]),mode==='totals'?'Vehicle totals':'Bus activity periods'),url=URL.createObjectURL(new Blob([bytes],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'})),a=document.createElement('a');a.href=url;a.download=`vehicle-${mode==='outings'?'activity-periods':mode}-${date||'all-dates'}.xlsx`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
 }
 exportTotals(t){return {estimated_total_km:t.pairs?t.total_km:null,estimated_route_shape_km:t.pairs?t.shape_km:null,estimated_gps_fallback_km:t.pairs?t.gps_km:null,estimated_revenue_km:t.pairs?t.revenue_km:null,estimated_unclassified_km:t.pairs?t.unclassified_km:null,observed_s:t.observed_s,estimated_revenue_s:t.revenue_s,other_unclassified_s:t.other_s,elapsed_span_s:t.span_s,unmeasured_s:t.missing_s,distance_in_unmeasured_intervals:'Unknown; excluded from totals',distance_status:t.pairs?'Estimate of accepted intervals; partial coverage':'Unavailable; no accepted measurement pairs'};}
}
