'use strict';
import {PortalData} from './data.js';
import {JourneyMap,mapSection} from './map.js';
import {segments} from './map-data.mjs';
import {LiveSection} from './live.js';
import {VehicleSection} from './vehicles.js';
const portalData=new PortalData();
const vehiclesSection=new VehicleSection(portalData);
const liveSection=new LiveSection(portalData,(id,date)=>{$('date').value=date;showTrip(id);},(id,date)=>{$('date').value=date;showBlock(id);});
const $ = id => document.getElementById(id);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const num = (n, digits=0) => Number(n).toLocaleString(undefined,{minimumFractionDigits:digits,maximumFractionDigits:digits});
const km = n => n == null ? 'Unavailable' : num(n,2);
const clock = n => n == null ? '—' : `${String(Math.floor(n/3600)).padStart(2,'0')}:${String(Math.floor(n/60)%60).padStart(2,'0')}:${String(n%60).padStart(2,'0')}`;
const duration = n => n == null ? 'Unavailable' : `${num(Math.floor(n/3600))}h ${String(Math.floor(n/60)%60).padStart(2,'0')}m ${String(n%60).padStart(2,'0')}s`;
let view='blocks', offset=0, meta=null, result=null, queryVersion=0, currentBlock=null;
let journeyMap=null,detailGeneration=0,detailRequest=0;
const LIMIT=75;
const timeDefinitions={
 span:'Time from the block’s earliest trip departure to its latest trip arrival on the selected service date. Includes trip running time and gaps.',
 gaps:'Total uncovered time between scheduled trips in the block. May include layovers, breaks, or vehicle movements not described by the schedule. Overlaps are counted separately.'
};
let timeHelpId=0;
function timeHelp(label,key){const id=`time-help-${++timeHelpId}`;return `<span class="time-help" tabindex="0" aria-describedby="${id}">${esc(label)} <span class="help-icon" aria-hidden="true">ⓘ</span><span class="time-tooltip" role="tooltip" id="${id}">${esc(timeDefinitions[key])}</span></span>`;}
function timeLegend(){return `<aside class="time-legend" aria-label="Time legend"><strong>Time legend</strong><dl><div><dt>Elapsed span</dt><dd>${esc(timeDefinitions.span)}</dd></div><div><dt>Gaps</dt><dd>${esc(timeDefinitions.gaps)}</dd></div></dl><p>Excel time fields ending in <code>_s</code> contain seconds: 3,600 seconds = 1 hour. Gaps do not establish deadhead distance.</p></aside>`;}

const titles={blocks:['Scheduled blocks','Block overview'],trips:['Scheduled trips','Trip overview'],unassigned:['Scheduled unassigned trips','Trips without a block']};
async function api(path){return portalData.request(path);}
function showError(error){$('error').textContent=error.message||String(error);$('error').hidden=false;}
function clearError(){$('error').hidden=true;}
function params(){return new URLSearchParams({date:$('date').value,view,route:$('route').value,search:$('search').value,sort:$('sort').value});}
function tripLink(t){return `<button class="record-link" data-trip="${esc(t.trip_id)}">${esc(t.trip_id)}</button>`;}
function tags(routes){return routes.map(r=>`<span class="route-tag">${esc(r)}</span>`).join('');}
function distanceCell(r){const missing=r.distance_missing||0;return `${km(r.distance_km)}${missing?`<span class="cell-secondary warning-value">Partial · ${missing} missing</span>`:''}`;}
async function loadMeta(){
 meta=await api('/api/meta');
 $('feed-coverage').textContent=`Calendar coverage: ${meta.coverage_start} — ${meta.coverage_end}`;
 const old=$('route').value;
 const routeGroups=new Map();
 for(const r of meta.routes){const label=r.route_short_name||r.route_long_name||r.route_id;if(!routeGroups.has(label))routeGroups.set(label,r.route_long_name||'');}
 $('route').innerHTML='<option value="">All routes</option>'+[...routeGroups].sort((a,b)=>a[0].localeCompare(b[0],undefined,{numeric:true})).map(([label,name])=>`<option value="${esc('label:'+label)}">${esc(label)}${name?` · ${esc(name)}`:''}</option>`).join('');
 if([...$('route').options].some(o=>o.value===old))$('route').value=old;
 if(!$('date').value){
  const today=new Intl.DateTimeFormat('en-CA',{timeZone:meta.agencies[0]?.agency_timezone||'America/Toronto',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  $('date').value=today>=meta.coverage_start&&today<=meta.coverage_end?today:meta.coverage_start;
 }
 await query();
}
async function query(){
 if(!meta||!$('date').value)return;
 const version=++queryVersion;
 clearError();
 $('result-count').textContent='Loading service…';
 try{
  const p=params();p.set('offset',offset);p.set('limit',LIMIT);
  const data=await api(`/api/query?${p}`);
  if(version!==queryVersion)return;
  result=data;render(data);
 }catch(e){if(version===queryVersion){showError(e);$('result-count').textContent='Unable to load records';}}
}
function render(data){
 const t=data.totals;
 $('metric-distance').textContent=t.distance_km==null?'—':num(t.distance_km,1);
 $('distance-status').textContent=t.distance_missing?`Known distance · ${num(t.distance_missing)} trip distances unavailable`:`${num(t.trips)} scheduled trips`;
 $('distance-status').classList.toggle('warn',!!t.distance_missing);
 $('metric-time').textContent=duration(t.running_s);
 $('time-status').textContent=t.duration_missing?`PARTIAL · ${num(t.duration_missing)} durations unavailable`:'Sum of first departure to last arrival';
 $('time-status').classList.toggle('warn',!!t.duration_missing);
 $('metric-records').textContent=num(data.total);$('record-label').textContent=view==='blocks'?'Vehicle blocks':'Scheduled trips';
 $('record-status').textContent=view==='blocks'?`${num(t.trips)} active trips in these blocks`:`${num(new Set(data.rows.map(t=>t.block_id).filter(Boolean)).size)} block IDs on this page`;
 $('result-count').textContent=`${num(data.total)} ${view==='blocks'?'blocks':'trips'} · ${data.date}`;
 $('scope-note').textContent=view==='blocks'?'Each block includes every active trip, even when a route or search filter matches only part of it.':'Trip filters apply to individual trips. Unassigned trips have no block_id and are not combined into a shared block.';
 const notes=[];
 if(data.outside_coverage)notes.push('This date is outside the feed’s calendar coverage.');
 const declared=meta.feed_info[0];const compact=data.date.replaceAll('-','');
 if(declared&&((declared.feed_start_date&&compact<declared.feed_start_date)||(declared.feed_end_date&&compact>declared.feed_end_date)))notes.push('Outside the feed_info declared date range; calendar records extend beyond the publisher’s declared horizon.');
 if(!data.active_services.length)notes.push('No services are active on this date. Choose another service date.');
 if(data.exceptions.length)notes.push(`${data.exceptions.length} calendar exception records applied for this date.`);
 if(view==='blocks'&&data.unassigned_trips)notes.push(`${num(data.unassigned_trips)} active trips have no block_id; inspect Unassigned trips.`);
 if(data.frequency_templates_excluded)notes.push(`${num(data.frequency_templates_excluded)} frequency templates excluded: repeated departures are not expanded.`);
 if(meta.undefined_service_trips)notes.push(`${num(meta.undefined_service_trips)} feed trips reference undefined service IDs and cannot be scheduled.`);
 $('date-note').textContent=notes.join(' ');$('date-note').hidden=!notes.length;
 $('time-legend').innerHTML=view==='blocks'?timeLegend():'';
 $('time-legend').hidden=view!=='blocks';
 const head=view==='blocks'?['Block ID','Routes','Trips','Distance · km','Running time','Elapsed span','Gaps / overlaps','Start / end']:['Trip ID / block','Route / destination','From / to','Distance · km','Duration','Start / end'];
 $('results').tHead.innerHTML=`<tr>${head.map((h,i)=>`<th scope="col"${(view==='blocks'?i>=2:i>=3)?' class="numeric"':''}>${h==='Elapsed span'?timeHelp(h,'span'):h==='Gaps / overlaps'?timeHelp(h,'gaps'):esc(h)}</th>`).join('')}</tr>`;
 const rows=data.rows.map(r=>view==='blocks'?`<tr>
 <td><button class="record-link" data-block="${esc(r.block_id)}">${esc(r.block_id)}</button></td>
 <td class="routes-cell">${tags(r.routes)}</td><td class="numeric">${num(r.trips)}</td>
 <td class="numeric">${distanceCell(r)}</td><td class="numeric">${duration(r.running_s)}${r.duration_missing?'<span class="cell-secondary warning-value">Partial</span>':''}</td>
 <td class="numeric" title="${esc(timeDefinitions.span)}">${duration(r.span_s)}</td><td class="numeric" title="${esc(timeDefinitions.gaps)}">${duration(r.gaps_s)}${r.overlap_s?`<span class="cell-secondary warning-value">${duration(r.overlap_s)} overlap</span>`:''}</td>
 <td class="numeric code">${clock(r.start)}<span class="cell-secondary code">${clock(r.end)}</span></td></tr>`:
 `<tr><td>${tripLink(r)}<span class="cell-secondary">Block ${esc(r.block_id||'unassigned')}</span></td><td>${tags([r.route_label])}<span class="cell-secondary">${esc(r.trip_headsign||r.route_name)}</span></td><td>${esc(r.first_stop_name)}<span class="cell-secondary">${esc(r.last_stop_name)}</span></td><td class="numeric">${km(r.distance_km)}</td><td class="numeric">${duration(r.duration_s)}</td><td class="numeric code">${clock(r.start)}<span class="cell-secondary code">${clock(r.end)}</span></td></tr>`).join('');
 $('results').tBodies[0].innerHTML=rows||`<tr><td class="empty" colspan="${head.length}">No records match this date and these filters.</td></tr>`;
 $('page-label').textContent=data.total?`${num(offset+1)}–${num(Math.min(offset+LIMIT,data.total))} of ${num(data.total)}`:'No records';
 $('previous').disabled=offset===0;$('next').disabled=offset+LIMIT>=data.total;
 $('export').href='#';
}
function openDetail(title,kicker,content){detailGeneration++;journeyMap?.destroy();journeyMap=null;$('detail-title').textContent=title;$('detail-kicker').textContent=kicker;$('detail-content').innerHTML=content;document.querySelectorAll('.timeline-segment').forEach(el=>{el.style.left=el.dataset.left+'%';el.style.width=el.dataset.width+'%';});if(!$('detail-dialog').open)$('detail-dialog').showModal();}
async function loadDetailMap(trips,stopTimes=null){
 const generation=detailGeneration,entries=new Array(trips.length);let next=0;
 async function worker(){
  while(next<trips.length){if(generation!==detailGeneration)return;const i=next++;try{entries[i]=await portalData.mapTrip(trips[i],stopTimes);}catch{entries[i]=null;}}
 }
 await Promise.all(Array.from({length:Math.min(4,trips.length)},worker));
 if(generation!==detailGeneration||!$('detail-dialog').open)return;
 const available=entries.filter(Boolean);
 if(!available.length){$('map-status').textContent='Map locations could not load. Distance and time details remain available.';return;}
 try{
  journeyMap=new JourneyMap(available,meta.units,entries.length-available.length,id=>showTrip(id));
  journeyMap.setVehicles(available.map(entry=>({trip_id:entry.trip.trip_id,...liveSection.observation(entry.trip.trip_id,$('date').value)})).filter(r=>r.timestamp));
  if(trips.length===1)available[0].stops.forEach((stop,i)=>{
   const name=document.querySelector(`[data-stop-name="${i}"]`),location=document.querySelector(`[data-stop-location="${i}"]`);
   if(name)name.textContent=stop.stop_name;
   if(location)location.textContent=stop.stop_lat==null||stop.stop_lon==null?'Coordinates unavailable':`${stop.stop_lat.toFixed(6)}, ${stop.stop_lon.toFixed(6)}`;
  });
 }catch(e){console.error('Map display failed',e);$('map-status').textContent='Map could not be displayed. Distance and time details remain available.';}
}
function stats(items){return `<div class="detail-grid">${items.map(([label,value,help])=>`<div class="detail-stat"${help?` title="${esc(timeDefinitions[help])}"`:''}><span>${help?timeHelp(label,help):esc(label)}</span><strong>${esc(value)}</strong></div>`).join('')}</div>`;}
async function showBlock(id){
 const request=++detailRequest;
 try{
 const data=await api(`/api/block?${new URLSearchParams({id,date:$('date').value})}`);if(request!==detailRequest)return;currentBlock=id;
 const s=data.summary;
 let note=[];
 if(s.distance_missing)note.push(`Distance is partial: ${s.distance_missing} trip distances unavailable.`);
 if(s.duration_missing)note.push(`Running time is partial: ${s.duration_missing} trip durations unavailable. Elapsed span and gaps are unavailable.`);
 if(s.overlap_s)note.push(`Overlapping trips total ${duration(s.overlap_s)}. Check whether this block represents one vehicle.`);
 const timeline=s.span_s>0?`<h3>Block timeline</h3><div class="timeline" aria-label="Scheduled trips with gaps between them">${data.trips.filter(t=>t.duration_s!=null).map(t=>`<button class="timeline-segment" data-trip="${esc(t.trip_id)}" data-left="${100*(t.start-s.start)/s.span_s}" data-width="${100*t.duration_s/s.span_s}" title="${esc(t.route_label+' · '+t.trip_id+' · '+clock(t.start)+'–'+clock(t.end))}" aria-label="Open trip ${esc(t.trip_id)}"></button>`).join('')}</div><div class="time-axis"><span>${clock(s.start)}</span><span>${clock(s.end)}</span></div><p class="timeline-caption">Red segments are scheduled trips. Empty intervals are gaps; they can include layover or unreported vehicle movements.</p>`:'';
 openDetail(`Block ${id}`,`SERVICE DATE ${$('date').value}`,`
 <p>${tags(s.routes)} <span class="muted">${s.trips} trips · Services ${esc(s.service_ids.join(', '))}</span></p>
 ${stats([['Scheduled distance',`${km(s.distance_km)} km${s.distance_missing?' · partial':''}`],['Trip running time',duration(s.running_s)],['Block elapsed span',duration(s.span_s),'span'],['Gaps between trips',duration(s.gaps_s),'gaps']])}
 ${liveSection.blockDetail(id,$('date').value)}
 ${timeLegend()}
 ${note.length?`<div class="notice">${esc(note.join(' '))}</div>`:''}${mapSection()}${timeline}
 <h3>Trip sequence</h3><div class="table-wrap"><table><thead><tr><th>Trip / route</th><th>From / to</th><th class="numeric">Departure / arrival</th><th class="numeric">Distance · km</th><th class="numeric">Duration</th><th class="numeric">Gap before</th></tr></thead><tbody>${data.trips.map((t,i)=>{
 const previous=data.trips[i-1];let gap=previous&&previous.duration_s!=null&&t.duration_s!=null?t.start-previous.end:null;
 return `<tr><td>${tripLink(t)}<span class="cell-secondary">Route ${esc(t.route_label)}</span></td><td>${esc(t.first_stop_name)}<span class="cell-secondary">${esc(t.last_stop_name)}</span></td><td class="numeric code">${clock(t.start)}<span class="cell-secondary code">${clock(t.end)}</span></td><td class="numeric">${km(t.distance_km)}</td><td class="numeric">${duration(t.duration_s)}</td><td class="numeric">${gap==null?'—':gap<0?`Overlap ${duration(-gap)}`:duration(gap)}</td></tr>`;
 }).join('')}</tbody></table></div><p class="muted">Block running time sums trips. Elapsed span runs from first departure to latest arrival. Gaps do not establish deadhead distance.</p>`);
 loadDetailMap(data.trips);
 }catch(e){showError(e);}
}
async function showTrip(id){
 const request=++detailRequest;
 try{
 const {trip:t,stop_times:rows}=await api(`/api/trip?${new URLSearchParams({id})}`);if(request!==detailRequest)return;
 const first=rows[0],last=rows.at(-1),deltas=segments(rows,meta.units,t.distance_km);
 openDetail(`Trip ${id}`,`ROUTE ${t.route_label} · ${t.trip_headsign||t.route_name||'SCHEDULED TRIP'}`,`
 ${currentBlock?`<button class="back-link" data-block="${esc(currentBlock)}">Back to block ${esc(currentBlock)}</button>`:''}
 ${stats([['Scheduled distance',`${km(t.distance_km)} km`],['Trip duration',duration(t.duration_s)],['First departure',clock(t.start)],['Last arrival',clock(t.end)]])}
 ${liveSection.detail(id,$('date').value)}
 ${mapSection()}
 <dl class="metadata"><dt>Block ID</dt><dd>${t.block_id?`<button class="record-link" data-block="${esc(t.block_id)}">${esc(t.block_id)}</button>`:'Unassigned'}</dd><dt>Service ID</dt><dd class="code">${esc(t.service_id)}</dd><dt>Shape ID</dt><dd class="code">${esc(t.shape_id||'Not supplied')}</dd><dt>Distance calculation</dt><dd>${esc(last?.shape_dist_traveled??'missing')} − ${esc(first?.shape_dist_traveled??'missing')} = ${t.raw_distance==null?'unavailable':num(t.raw_distance,3)} raw units. ${esc(meta.units)} assumed.${t.distance_km!=null?` Result: ${km(t.distance_km)} km.`:''}</dd></dl>
 <h3>Stop times · numeric sequence order</h3><div class="table-wrap"><table><thead><tr><th class="numeric">Sequence</th><th>Stop / coordinates</th><th class="numeric">Arrival</th><th class="numeric">Departure</th><th class="numeric">Cumulative distance · ${esc(meta.units)}</th><th class="numeric">From previous · km</th><th class="numeric">Timepoint</th></tr></thead><tbody>${rows.map((r,i)=>`<tr><td class="numeric">${esc(r.stop_sequence)}</td><td><button class="record-link" data-map-stop="${i}">${esc(r.stop_id)}</button><span class="cell-secondary" data-stop-name="${i}"></span><span class="cell-secondary code" data-stop-location="${i}">Loading coordinates…</span></td><td class="numeric code">${esc(r.arrival_time||'—')}</td><td class="numeric code">${esc(r.departure_time||'—')}</td><td class="numeric">${esc(r.shape_dist_traveled||'missing')}</td><td class="numeric">${i===0?'—':deltas[i]==null?'Unavailable':num(deltas[i],3)}</td><td class="numeric">${esc(r.timepoint||'—')}</td></tr>`).join('')}</tbody></table></div>`);
 loadDetailMap([t],rows);
 }catch(e){showError(e);}
}
document.querySelectorAll('[data-view]').forEach(button=>button.addEventListener('click',()=>{
 view=button.dataset.view;offset=0;currentBlock=null;
 $('workspace').hidden=false;$('live-section').hidden=true;$('vehicles-section').hidden=true;liveSection.setActive(false);vehiclesSection.setActive(false);
 document.querySelectorAll('.portal-nav button').forEach(b=>b.classList.toggle('active',b===button));
 const [title,table]=titles[view];$('view-title').textContent=title;$('table-title').textContent=table;
 query();
}));
$('live-button').addEventListener('click',()=>{
 $('workspace').hidden=true;$('live-section').hidden=false;$('vehicles-section').hidden=true;vehiclesSection.setActive(false);
 document.querySelectorAll('.portal-nav button').forEach(b=>b.classList.toggle('active',b.id==='live-button'));
 liveSection.setActive(true);
});
$('vehicles-button').addEventListener('click',()=>{
 $('workspace').hidden=true;$('live-section').hidden=true;$('vehicles-section').hidden=false;liveSection.setActive(false);
 document.querySelectorAll('.portal-nav button').forEach(b=>b.classList.toggle('active',b.id==='vehicles-button'));
 vehiclesSection.setActive(true);
});
for(const id of ['date','route','sort'])$(id).addEventListener('change',()=>{offset=0;currentBlock=null;query();});
let searchTimer;$('search').addEventListener('input',()=>{clearTimeout(searchTimer);searchTimer=setTimeout(()=>{offset=0;currentBlock=null;query();},250);});
$('previous').addEventListener('click',()=>{offset=Math.max(0,offset-LIMIT);query();});
$('next').addEventListener('click',()=>{offset+=LIMIT;query();});
document.addEventListener('click',event=>{const b=event.target.closest('[data-block]'),t=event.target.closest('[data-trip]');if(b)showBlock(b.dataset.block);if(t)showTrip(t.dataset.trip);const stop=event.target.closest('[data-map-stop]');if(stop)journeyMap?.focusStop(Number(stop.dataset.mapStop));if(event.target.closest('[data-close]'))event.target.closest('dialog').close();});
$('detail-dialog').addEventListener('close',()=>{detailRequest++;detailGeneration++;journeyMap?.destroy();journeyMap=null;currentBlock=null;});
$('export').addEventListener('click',async event=>{event.preventDefault();try{await portalData.export(params());}catch(e){showError(e);}});
async function initialize(){
 try{const manifest=await portalData.initialize();await loadMeta();liveSection.initialize();vehiclesSection.initialize();$('live-button').disabled=false;$('vehicles-button').disabled=false;
 const retrieved=manifest.meta.source.retrieved_at||manifest.generated_at;
 $('snapshot-updated').textContent=`Retrieved ${new Date(retrieved).toLocaleString(undefined,{timeZone:'UTC',dateStyle:'medium',timeStyle:'short'})} UTC`;
 }catch(e){showError(e);$('snapshot-updated').textContent='Feed snapshot not available';}
}
initialize();
