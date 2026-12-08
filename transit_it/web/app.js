'use strict';
import {PortalData} from './data.js';
const portalData=new PortalData();
const $ = id => document.getElementById(id);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const num = (n, digits=0) => Number(n).toLocaleString(undefined,{minimumFractionDigits:digits,maximumFractionDigits:digits});
const km = n => n == null ? 'Unavailable' : num(n,2);
const clock = n => n == null ? '—' : `${String(Math.floor(n/3600)).padStart(2,'0')}:${String(Math.floor(n/60)%60).padStart(2,'0')}:${String(n%60).padStart(2,'0')}`;
const duration = n => n == null ? 'Unavailable' : `${num(Math.floor(n/3600))}h ${String(Math.floor(n/60)%60).padStart(2,'0')}m${n%60 ? ` ${n%60}s` : ''}`;
let view='blocks', offset=0, meta=null, result=null, queryVersion=0, currentBlock=null;
const LIMIT=75;
const titles={blocks:['Vehicle blocks','Scheduled distance and time, connected trip by trip.','Block overview'],trips:['Individual trips','Inspect each scheduled journey and its assigned vehicle block.','Trip overview'],unassigned:['Unassigned trips','Active trips without a block_id, kept out of block totals.','Trips without a block']};
async function api(path){return portalData.request(path);}
function showError(error){$('error').textContent=error.message||String(error);$('error').hidden=false;}
function clearError(){$('error').hidden=true;}
function params(){return new URLSearchParams({date:$('date').value,view,route:$('route').value,search:$('search').value,quality:$('quality').value,sort:$('sort').value});}
function tripLink(t){return `<button class="record-link" data-trip="${esc(t.trip_id)}">${esc(t.trip_id)}</button>`;}
function tags(routes){return routes.map(r=>`<span class="route-tag">${esc(r)}</span>`).join('');}
function badge(flag, label){return `<span class="badge${flag?' warn':''}">${esc(label)}</span>`;}
function issues(t){return t.issues.length?`<span class="badge warn" title="${esc(t.issues.join('; '))}">${t.issues.length} flag${t.issues.length===1?'':'s'}</span>`:badge(false,'Complete');}
function distanceCell(r){const missing=r.distance_missing||0;return `${km(r.distance_km)}${missing?`<span class="cell-secondary warning-value">Partial · ${missing} missing</span>`:''}`;}
async function loadMeta(){
 meta=await api('/api/meta');
 const publisher=meta.agencies.map(a=>a.agency_name).join(', ')||'GTFS feed';
 $('feed-label').textContent=publisher;
 $('feed-version').textContent=meta.feed_info[0]?.feed_version||meta.filename;
 $('feed-coverage').textContent=`Calendar ${meta.coverage_start} — ${meta.coverage_end}`;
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
 $('distance-status').textContent=t.distance_missing?`PARTIAL · ${num(t.distance_missing)} trips unavailable`:`${meta.units} assumed · ${num(t.trips)} trips`;
 $('distance-status').classList.toggle('warn',!!t.distance_missing);
 $('metric-time').textContent=duration(t.running_s);
 $('time-status').textContent=t.duration_missing?`PARTIAL · ${num(t.duration_missing)} durations unavailable`:'Sum of first departure to last arrival';
 $('time-status').classList.toggle('warn',!!t.duration_missing);
 $('metric-records').textContent=num(data.total);$('record-label').textContent=view==='blocks'?'Vehicle blocks':'Scheduled trips';
 $('record-status').textContent=view==='blocks'?`${num(t.trips)} active trips in these blocks`:`${num(new Set(data.rows.map(t=>t.block_id).filter(Boolean)).size)} block IDs on this page`;
 $('metric-quality').textContent=num(t.flagged);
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
 const head=view==='blocks'?['Block ID','Routes','Trips','Distance · km','Running time','Elapsed span','Gaps / overlaps','Start / end','Quality']:['Trip ID / block','Route / destination','From / to','Distance · km','Duration','Start / end','Quality'];
 $('results').tHead.innerHTML=`<tr>${head.map(h=>`<th scope="col">${esc(h)}</th>`).join('')}</tr>`;
 const rows=data.rows.map(r=>view==='blocks'?`<tr>
 <td><button class="record-link" data-block="${esc(r.block_id)}">${esc(r.block_id)}</button></td>
 <td class="routes-cell">${tags(r.routes)}</td><td class="numeric">${num(r.trips)}</td>
 <td class="numeric">${distanceCell(r)}</td><td class="numeric">${duration(r.running_s)}${r.duration_missing?'<span class="cell-secondary warning-value">Partial</span>':''}</td>
 <td class="numeric">${duration(r.span_s)}</td><td class="numeric">${duration(r.gaps_s)}${r.overlap_s?`<span class="cell-secondary warning-value">${duration(r.overlap_s)} overlap</span>`:''}</td>
 <td class="code">${clock(r.start)}<span class="cell-secondary code">${clock(r.end)}</span></td>
 <td>${badge(r.flagged||r.overlap_s,r.overlap_s?'Overlap':r.flagged?`${r.flagged} flagged trips`:'Complete')}</td></tr>`:
 `<tr><td>${tripLink(r)}<span class="cell-secondary">Block ${esc(r.block_id||'unassigned')}</span></td><td>${tags([r.route_label])}<span class="cell-secondary">${esc(r.trip_headsign||r.route_name)}</span></td><td>${esc(r.first_stop_name)}<span class="cell-secondary">${esc(r.last_stop_name)}</span></td><td class="numeric">${km(r.distance_km)}</td><td class="numeric">${duration(r.duration_s)}</td><td class="code">${clock(r.start)}<span class="cell-secondary code">${clock(r.end)}</span></td><td>${issues(r)}</td></tr>`).join('');
 $('results').tBodies[0].innerHTML=rows||`<tr><td class="empty" colspan="${head.length}">No records match this date and these filters.</td></tr>`;
 $('page-label').textContent=data.total?`${num(offset+1)}–${num(Math.min(offset+LIMIT,data.total))} of ${num(data.total)}`:'No records';
 $('previous').disabled=offset===0;$('next').disabled=offset+LIMIT>=data.total;
 $('export').href='#';
}
function openDetail(title,kicker,content){$('detail-title').textContent=title;$('detail-kicker').textContent=kicker;$('detail-content').innerHTML=content;document.querySelectorAll('.timeline-segment').forEach(el=>{el.style.left=el.dataset.left+'%';el.style.width=el.dataset.width+'%';});if(!$('detail-dialog').open)$('detail-dialog').showModal();}
function stats(items){return `<div class="detail-grid">${items.map(([label,value])=>`<div class="detail-stat"><span>${esc(label)}</span><strong>${esc(value)}</strong></div>`).join('')}</div>`;}
async function showBlock(id){
 try{
 const data=await api(`/api/block?${new URLSearchParams({id,date:$('date').value})}`);currentBlock=id;
 const s=data.summary;
 let note=[];
 if(s.distance_missing)note.push(`Distance is partial: ${s.distance_missing} trip distances unavailable.`);
 if(s.duration_missing)note.push(`Running time is partial: ${s.duration_missing} trip durations unavailable. Elapsed span and gaps are unavailable.`);
 if(s.overlap_s)note.push(`Overlapping trips total ${duration(s.overlap_s)}. Check whether this block represents one vehicle.`);
 const timeline=s.span_s>0?`<h3>Block timeline</h3><div class="timeline" aria-label="Scheduled trips with gaps between them">${data.trips.filter(t=>t.duration_s!=null).map(t=>`<button class="timeline-segment" data-trip="${esc(t.trip_id)}" data-left="${100*(t.start-s.start)/s.span_s}" data-width="${100*t.duration_s/s.span_s}" title="${esc(t.route_label+' · '+t.trip_id+' · '+clock(t.start)+'–'+clock(t.end))}" aria-label="Open trip ${esc(t.trip_id)}"></button>`).join('')}</div><div class="time-axis"><span>${clock(s.start)}</span><span>${clock(s.end)}</span></div><p class="timeline-caption">Red segments are scheduled trips. Empty intervals are gaps; they can include layover or unreported vehicle movements.</p>`:'';
 openDetail(`Block ${id}`,`SERVICE DATE ${$('date').value}`,`
 <p>${tags(s.routes)} <span class="muted">${s.trips} trips · Services ${esc(s.service_ids.join(', '))}</span></p>
 ${stats([['Scheduled distance',`${km(s.distance_km)} km${s.distance_missing?' · partial':''}`],['Trip running time',duration(s.running_s)],['Block elapsed span',duration(s.span_s)],['Gaps between trips',duration(s.gaps_s)]])}
 ${note.length?`<div class="notice">${esc(note.join(' '))}</div>`:''}${timeline}
 <h3>Trip sequence</h3><div class="table-wrap"><table><thead><tr><th>Trip / route</th><th>From / to</th><th>Departure / arrival</th><th>Distance · km</th><th>Duration</th><th>Gap before</th><th>Quality</th></tr></thead><tbody>${data.trips.map((t,i)=>{
 const previous=data.trips[i-1];let gap=previous&&previous.duration_s!=null&&t.duration_s!=null?t.start-previous.end:null;
 return `<tr><td>${tripLink(t)}<span class="cell-secondary">Route ${esc(t.route_label)}</span></td><td>${esc(t.first_stop_name)}<span class="cell-secondary">${esc(t.last_stop_name)}</span></td><td class="code">${clock(t.start)}<span class="cell-secondary code">${clock(t.end)}</span></td><td class="numeric">${km(t.distance_km)}</td><td>${duration(t.duration_s)}</td><td>${gap==null?'—':gap<0?`Overlap ${duration(-gap)}`:duration(gap)}</td><td>${issues(t)}</td></tr>`;
 }).join('')}</tbody></table></div><p class="muted">Block running time sums trips. Elapsed span runs from first departure to latest arrival. Gaps do not establish deadhead distance.</p>`);
 }catch(e){showError(e);}
}
async function showTrip(id){
 try{
 const {trip:t,stop_times:rows}=await api(`/api/trip?${new URLSearchParams({id})}`);
 const first=rows[0],last=rows.at(-1);
 openDetail(`Trip ${id}`,`ROUTE ${t.route_label} · ${t.trip_headsign||t.route_name||'SCHEDULED TRIP'}`,`
 ${currentBlock?`<button class="back-link" data-block="${esc(currentBlock)}">Back to block ${esc(currentBlock)}</button>`:''}
 ${stats([['Scheduled distance',`${km(t.distance_km)} km`],['Trip duration',duration(t.duration_s)],['First departure',clock(t.start)],['Last arrival',clock(t.end)]])}
 <dl class="metadata"><dt>Block ID</dt><dd>${t.block_id?`<button class="record-link" data-block="${esc(t.block_id)}">${esc(t.block_id)}</button>`:'Unassigned'}</dd><dt>Service ID</dt><dd class="code">${esc(t.service_id)}</dd><dt>Shape ID</dt><dd class="code">${esc(t.shape_id||'Not supplied')}</dd><dt>Distance calculation</dt><dd>${esc(last?.shape_dist_traveled??'missing')} − ${esc(first?.shape_dist_traveled??'missing')} = ${t.raw_distance==null?'unavailable':num(t.raw_distance,3)} raw units. ${esc(meta.units)} assumed.${t.distance_km!=null?` Result: ${km(t.distance_km)} km.`:''}</dd></dl>
 ${t.issues.length?`<ul class="issue-list">${t.issues.map(i=>`<li>${esc(i)}</li>`).join('')}</ul>`:''}
 <h3>Stop times · numeric sequence order</h3><div class="table-wrap"><table><thead><tr><th>Sequence</th><th>Stop ID</th><th>Arrival</th><th>Departure</th><th>Cumulative distance · ${esc(meta.units)}</th><th>Timepoint</th></tr></thead><tbody>${rows.map(r=>`<tr><td>${esc(r.stop_sequence)}</td><td class="code">${esc(r.stop_id)}</td><td class="code">${esc(r.arrival_time||'—')}</td><td class="code">${esc(r.departure_time||'—')}</td><td class="numeric">${esc(r.shape_dist_traveled||'missing')}</td><td>${esc(r.timepoint||'—')}</td></tr>`).join('')}</tbody></table></div>`);
 }catch(e){showError(e);}
}
function sourceDetails(){
 if(!meta){showError(Error('Load a feed first.'));return;}
 const f=meta.feed_info[0]||{}, e=meta.unit_evidence, q=meta.quality;
 openDetail('Feed details','SOURCE & DATA QUALITY',`
 <dl class="metadata"><dt>Source</dt><dd>${esc(meta.source.publisher||'Local upload')} · ${esc(meta.filename)}</dd><dt>Download URL</dt><dd class="code">${esc(meta.source.url||'User upload')}</dd><dt>Retrieved</dt><dd>${esc(meta.source.retrieved_at||'Not recorded for uploaded ZIP')}</dd><dt>Imported</dt><dd>${esc(meta.imported_at)}</dd><dt>Calendar coverage</dt><dd>${meta.coverage_start} through ${meta.coverage_end}</dd><dt>feed_info dates</dt><dd>${esc(f.feed_start_date||'Not supplied')} through ${esc(f.feed_end_date||'Not supplied')} · version ${esc(f.feed_version||'not supplied')}</dd><dt>Feed size</dt><dd>${num(meta.trip_count)} trips · ${num(meta.stop_time_count)} stop times · ${meta.routes.length} routes</dd><dt>Agency timezone</dt><dd>${esc(meta.agencies.map(a=>a.agency_timezone).join(', '))}</dd><dt>SHA-256</dt><dd class="code">${esc(meta.sha256)}</dd><dt>Distance units</dt><dd>${esc(meta.units)} — ${esc(meta.source.units_basis||'Selected at import')}</dd><dt>Unit evidence</dt><dd>${e.sample_trips} sampled trips; median raw-distance / stop-coordinate meters = ${e.median_raw_units_per_meter==null?'unavailable':num(e.median_raw_units_per_meter,4)}. A ratio near 1 supports meters; near 0.001 supports kilometers. This is a plausibility check, not publisher certification.</dd><dt>ZIP handling</dt><dd>Integrity test: ${esc(meta.zip_integrity)}. Original archive read only; no files or archive permissions rewritten. Analytics stored separately.</dd></dl>
 <h3>Whole-feed quality</h3><p>${num(q.distance_missing)} trips without usable kilometer distances; ${num(q.duration_missing)} without valid durations; ${num(meta.orphan_stop_times)} stop times reference missing trips; ${num(meta.undefined_service_trips)} trips reference undefined service IDs.</p><p>${num(meta.frequency_templates)} frequency templates are excluded from service totals because frequency expansion is not implemented. Whole-feed counts describe templates across all service patterns, not one operating day.</p><p><a href="https://nextrip-public-api.developer.azure-api.net/" target="_blank" rel="noreferrer">OC Transpo developer source</a> · <a href="https://gtfs.org/documentation/schedule/reference/" target="_blank" rel="noreferrer">GTFS reference</a></p>`);
}
function method(){openDetail('How calculations work','METHODOLOGY',`
 <h3>Distance belongs to the trip</h3><p>Stop times are sorted by numeric stop_sequence. Trip distance is the last cumulative shape_dist_traveled minus the first, converted using the unit selected at import. Every stop’s value must be finite, nonnegative, present, and nondecreasing. Constant cumulative distances across distinct stops are flagged as unavailable. Invalid ordering, missing values, or unconfirmed units make the distance unavailable. No distance is inferred from coordinates or shapes.</p>
 <h3>Connect trips to a block on one date</h3><p>The join is stop_times.trip_id → trips.trip_id → trips.block_id. Weekly calendar rules are applied, then calendar_dates additions and removals. Blocks sum only active trips for the selected service date. Empty block IDs stay in Unassigned trips. A route or search filter in the blocks view selects whole blocks; their other routes stay included.</p>
 <h3>Three different measures of time</h3><p><strong>Trip running time:</strong> last arrival minus first departure, then summed for the block. <strong>Elapsed span:</strong> earliest departure to latest arrival. <strong>Gaps:</strong> uncovered intervals between trips. Overlapping scheduled intervals are flagged. The span and gap totals are withheld if any trip has an invalid duration.</p><p>GTFS hours beyond 24:00 remain on the selected service day. Blank intermediate times are allowed; malformed or decreasing supplied times invalidate duration. All times use the agency’s local service clock, not UTC elapsed time across daylight-saving changes.</p>
 <h3>What totals mean</h3><p>Missing values never become zero. An aggregate sums known values and explicitly marks partial totals. CSV files preserve missing cells and missing-count fields. Distances exclude vehicle movements absent from GTFS, such as deadhead or depot trips. Frequency templates are not expanded and are excluded from service totals.</p><p>Feeds with multiple agencies/timezones require separate analysis for cross-timezone blocks. Trip durations are scheduled service-clock durations. This portal does not estimate actual mileage, travel time, or odometer readings.</p>`);}
document.querySelectorAll('[data-view]').forEach(button=>button.addEventListener('click',()=>{
 view=button.dataset.view;offset=0;currentBlock=null;showWorkspace();
 document.querySelectorAll('.portal-nav button').forEach(b=>b.classList.toggle('active',b===button));
 const [title,description,table]=titles[view];$('view-title').textContent=title;$('view-description').textContent=description;$('table-title').textContent=table;
 query();
}));
for(const id of ['date','route','quality','sort'])$(id).addEventListener('change',()=>{offset=0;currentBlock=null;query();});
let searchTimer;$('search').addEventListener('input',()=>{clearTimeout(searchTimer);searchTimer=setTimeout(()=>{offset=0;currentBlock=null;query();},250);});
$('previous').addEventListener('click',()=>{offset=Math.max(0,offset-LIMIT);query();});
$('next').addEventListener('click',()=>{offset+=LIMIT;query();});
document.addEventListener('click',event=>{const b=event.target.closest('[data-block]'),t=event.target.closest('[data-trip]');if(b)showBlock(b.dataset.block);if(t)showTrip(t.dataset.trip);if(event.target.closest('[data-close]'))event.target.closest('dialog').close();});
$('detail-dialog').addEventListener('close',()=>{currentBlock=null;});
$('source-button').addEventListener('click',sourceDetails);$('method-button').addEventListener('click',method);

function showWorkspace(){$('portal-home').hidden=true;$('workspace').hidden=false;}
function showHome(){$('portal-home').hidden=false;$('workspace').hidden=true;document.querySelectorAll('.portal-nav button').forEach(b=>b.classList.toggle('active',b.id==='home-button'));}
$('home-button').addEventListener('click',showHome);$('back-home').addEventListener('click',showHome);
$('open-analytics').addEventListener('click',()=>document.querySelector('[data-view="blocks"]').click());
$('open-quality').addEventListener('click',sourceDetails);
$('export').addEventListener('click',async event=>{event.preventDefault();try{await portalData.export(params());}catch(e){showError(e);}});
let refreshKey='',refreshStarted=0,refreshTimer=null;
const isLocal=['localhost','127.0.0.1'].includes(location.hostname);
async function refreshConfig(){
 try{const r=await fetch('/api/refresh',{cache:'no-store'});if(!r.ok)throw Error();const c=await r.json();
 $('schedule-state').textContent=c.daily_enabled?'Automatic refresh connected':isLocal?'Local preview · schedule connects on Cloudflare':'Awaiting Cloudflare schedule connection';
 $('refresh-config-note').textContent=c.configured?'':c.message||'Owner refresh is not connected yet.';
 }catch{$('schedule-state').textContent='Awaiting Cloudflare schedule connection';$('refresh-config-note').textContent='Owner refresh will connect after Cloudflare setup.';}
}
async function requestRefresh(){
 try{
  clearError();const headers={'X-Portal-Request':'1'};if(refreshKey)headers.Authorization=`Bearer ${refreshKey}`;
  const response=await fetch('/api/refresh',{method:'POST',headers}),data=await response.json();
  if(response.status===401){refreshKey='';$('refresh-dialog').showModal();throw Error('The owner refresh key was not accepted.');}
  if(!response.ok)throw Error(data.error||'Refresh could not be started');
  $('refresh-dialog').close();$('refresh-key').value='';
  $('job-status').textContent='Refresh requested. The current snapshot remains available while OC Transpo’s latest feed is processed.';$('job-status').hidden=false;
  $('fetch-now').disabled=true;$('refresh-button').disabled=true;refreshStarted=Date.now();
  const oldSnapshot=portalData.manifest.snapshot;
  clearTimeout(refreshTimer);
  async function check(){
   try{const r=await fetch('/data/manifest.json',{cache:'no-store'});if(r.ok){const manifest=await r.json();if(manifest.snapshot!==oldSnapshot){location.reload();return;}}}catch{}
   if(Date.now()-refreshStarted<15*60*1000)refreshTimer=setTimeout(check,15000);
   else{$('job-status').textContent='A new snapshot has not appeared yet. Check the deployment status before requesting another refresh.';$('fetch-now').disabled=false;$('refresh-button').disabled=false;}
  }
  refreshTimer=setTimeout(check,10000);
 }catch(e){showError(e);if($('refresh-dialog').open)$('refresh-config-note').textContent=e.message;}
}
function beginRefresh(){if(isLocal||refreshKey)requestRefresh();else $('refresh-dialog').showModal();}
for(const id of ['fetch-now','refresh-button','open-refresh'])$(id).addEventListener('click',beginRefresh);
$('refresh-form').addEventListener('submit',event=>{event.preventDefault();refreshKey=$('refresh-key').value;requestRefresh();});
async function initialize(){
 try{const manifest=await portalData.initialize();await loadMeta();
 const retrieved=manifest.meta.source.retrieved_at||manifest.generated_at;
 $('snapshot-updated').textContent=`Retrieved ${new Date(retrieved).toLocaleString(undefined,{timeZone:'UTC',dateStyle:'medium',timeStyle:'short'})} UTC`;
 $('snapshot-note').textContent=`${num(manifest.meta.trip_count)} trips · ${num(manifest.meta.stop_time_count)} stop times · ${new Set(manifest.meta.routes.map(r=>r.route_short_name||r.route_id)).size} routes`;
 if(Date.now()-Date.parse(retrieved)>36*3600*1000){$('job-status').textContent='This feed snapshot is more than 36 hours old. Check the refresh connection or fetch a new schedule.';$('job-status').hidden=false;}
 await refreshConfig();
 }catch(e){showError(e);$('snapshot-updated').textContent='Feed snapshot not available';}
}
initialize();
