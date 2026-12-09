import {visibility,elapsed} from './vehicle-status.mjs';
import {reportPeriod,periodContains,periodLabel} from './report-period.mjs';
import {OutingReport} from './outings.js';
import {VehicleHistory} from './vehicle-history.js';
import {vehicleHistory} from './vehicle-data.mjs';
import {vehicleMatches} from './trace.mjs';
const $=id=>document.getElementById(id),esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const time=s=>s==null?'—':new Date(s*1000).toLocaleString(undefined,{timeZone:'America/Toronto',year:'numeric',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit'});
const day=s=>new Intl.DateTimeFormat('en-CA',{timeZone:'America/Toronto',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(s*1000));
export class VehicleSection{
 constructor(data){this.data=data;this.active=false;this.payload=null;this.offset=0;this.version=0;this.map=null;this.timer=null;this.clock=null;this.history=new VehicleHistory(data);this.outings=new OutingReport(()=>this.reportRows(),()=>this.payload,data,id=>this.history.open(id),()=>this.period());}
 initialize(){
  this.initializeTableScroll();this.history.initialize();this.outings.initialize();$('vehicles-date').value=day(Date.now()/1000);$('vehicles-end-date').value=$('vehicles-date').value;this.updatePeriodFields();
  for(const id of ['vehicles-state','vehicles-date','vehicles-end-date','vehicles-period','vehicles-report'])$(id).addEventListener('change',()=>{this.offset=0;this.outings.offset=0;if(['vehicles-date','vehicles-end-date','vehicles-period'].includes(id)){this.updatePeriodFields();this.refresh();}this.render();});
  $('vehicles-search').addEventListener('input',()=>{this.offset=0;this.outings.offset=0;this.render();});

  $('vehicles-export').addEventListener('click',event=>{event.preventDefault();this.export().catch(e=>this.message(e.message));});
  $('vehicles-results').addEventListener('click',event=>{const button=event.target.closest('[data-vehicle-index]');if(button){const row=this.selection()[Number(button.dataset.vehicleIndex)];if(row)this.history.open(row.vehicle_id);}});
 }
 period(){try{return reportPeriod($('vehicles-period').value,$('vehicles-date').value,$('vehicles-end-date').value);}catch{return null;}}
 updatePeriodFields(){const custom=$('vehicles-period').value==='custom';$('vehicles-date-fields').hidden=!custom;}
 initializeTableScroll(){
  for(const id of ['outings-results','vehicles-results']){
   const table=$(id),viewport=table.parentElement,tools=document.querySelector(`[data-scroll-tools="${id}"]`),buttons=[...tools.querySelectorAll('button')];
   const update=()=>{const max=Math.max(0,viewport.scrollWidth-viewport.clientWidth);tools.hidden=max<2;buttons[0].disabled=viewport.scrollLeft<2;buttons[1].disabled=viewport.scrollLeft>=max-2;};
   for(const button of buttons)button.addEventListener('click',()=>viewport.scrollBy({left:Number(button.dataset.scrollDirection)*Math.max(240,viewport.clientWidth*.65),behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'}));
   viewport.addEventListener('scroll',update,{passive:true});const observer=new ResizeObserver(update);observer.observe(viewport);observer.observe(table);update();
  }
  $('vehicles-report').addEventListener('change',()=>{for(const id of ['outings-results','vehicles-results'])$(id).parentElement.scrollLeft=0;});
 }
 setActive(active){this.active=active;clearTimeout(this.timer);clearInterval(this.clock);if(active){this.fitted=false;this.refresh();this.clock=setInterval(()=>{const p=this.period();if($('vehicles-period').value==='today'&&p&&this.payload?.report_start!==p.start)this.refresh();else this.render();},10000);}else{this.version++;this.abort?.abort();this.map?.remove();this.map=null;}}
 message(text){$('vehicles-message').textContent=text;$('vehicles-message').hidden=!text;}
 async refresh(){
  if(!this.active)return;clearTimeout(this.timer);this.abort?.abort();this.abort=new AbortController();const version=++this.version,period=this.period();if(!period){this.message('Choose a valid start and end date, with the end on or after the start.');this.render();return;}
  try{
   const payload=await vehicleHistory({...period,signal:this.abort.signal});
   if(!this.active||version!==this.version)return;
   this.payload=payload;this.failed=false;this.render();
  }catch(error){if(!this.active||version!==this.version)return;this.failed=true;this.message(error.message+' Presence cannot be checked right now.');this.render();}
  if(this.active)this.timer=setTimeout(()=>this.refresh(),60000);
 }
 rows(){
  const now=Math.floor(Date.now()/1000),feed=this.failed?null:this.payload?.meta?.vp;
  return (this.payload?.shards||[]).flatMap(document=>Object.values(document.vehicles||{}).map(state=>({...state,...visibility(state,document.snapshot_at,feed,now)})));
 }
 reportRows(){
  const rows=new Map(this.rows().map(v=>[v.vehicle_id,{...v,activity:{...v.activity,outings:[...(v.activity?.outings||[])]}}]));
  for(const {vehicle_id,vehicle_label,outing} of this.payload?.archived||[]){
   if(!rows.has(vehicle_id))rows.set(vehicle_id,{vehicle_id,vehicle_label,status:'unknown',label:'Historical record · current status unknown',last_seen_at:outing.end_at,activity:{outings:[]}});
   const v=rows.get(vehicle_id);if(!v.activity.outings.some(o=>o.outing_id===outing.outing_id))v.activity.outings.push(outing);
  }return [...rows.values()];
 }
 selection(){
  const state=$('vehicles-state').value,period=this.period(),search=$('vehicles-search').value.trim().toLowerCase();
  return this.rows().filter(r=>period&&(state==='all'||r.status===state)&&r.seen_dates.some(date=>periodContains(date,period))&&vehicleMatches(r,search))
   .sort((a,b)=>({present:0,absent:1,unknown:2}[a.status]-{present:0,absent:1,unknown:2}[b.status])||b.last_seen_at-a.last_seen_at||a.vehicle_id.localeCompare(b.vehicle_id,undefined,{numeric:true}));
 }
 render(){
  if(!this.active)return;
  const all=this.selection(),now=Math.floor(Date.now()/1000),today=day(now),feed=this.payload?.meta?.vp;
  const fresh=feed&&!feed.error&&!feed.stale&&now-feed.timestamp<=120&&feed.timestamp-now<=30&&now-feed.received_at<=120;
  if(!this.failed){const notes=[];if(!this.period())notes.push('Choose a valid start and end date, with the end on or after the start.');if(!fresh)notes.push('Feed status unavailable or stale. Vehicles are shown as status unknown, not as absent.');if(this.payload&&!this.payload.shards?.length)notes.push('Waiting for the first vehicle visibility collection.');if(feed?.unidentified)notes.push(`${feed.unidentified} source records have no vehicle ID and cannot be tracked.`);this.message(notes.join(' '));}
  $('vehicles-updated').textContent=feed?`Feed checked ${time(feed.received_at)} · updates every minute`:'Connecting to vehicle observations…';
  $('vehicles-coverage').textContent=this.payload?.meta?.vehicle_tracking?.started_at?`Vehicle tracking started ${time(this.payload.meta.vehicle_tracking.started_at)}`:'';
  for(const [id,status] of [['vehicles-present','present'],['vehicles-absent','absent']])$(id).textContent=this.payload?all.filter(r=>r.status===status).length.toLocaleString():'—';
  $('vehicles-today').textContent=this.payload?all.filter(r=>r.seen_dates.includes(today)).length.toLocaleString():'—';
  $('vehicles-total').textContent=this.payload?all.length.toLocaleString():'—';
  $('vehicles-today-label').textContent=`Seen today · ${today}`;
  this.outings.render();
  $('vehicles-results').tBodies[0].innerHTML=all.map((r,i)=>{
   const location=r.last?.lat!=null&&r.last?.lon!=null?`${r.last.lat.toFixed(5)}, ${r.last.lon.toFixed(5)}`:'No coordinates reported';
   const age=r.last?.timestamp?`${elapsed(now-r.last.timestamp)} old`:'Measurement time unavailable';
   return `<tr><td><button class="record-link" data-vehicle-index="${i}">${esc(r.vehicle_label||r.vehicle_id)}</button>${r.vehicle_label&&r.vehicle_label!==r.vehicle_id?`<span class="cell-secondary">Feed ID ${esc(r.vehicle_id)}</span>`:''}</td><td><span class="presence-flag ${r.status}">${esc(r.label)}</span>${r.status==='present'&&!r.position_fresh?'<span class="cell-secondary">GPS position is stale or unavailable</span>':''}</td><td>${time(r.first_seen_at)}</td><td>${time(r.last_seen_at)}</td><td class="numeric">${r.status==='present'?'—':elapsed(r.last_seen_age_s)}${r.status==='unknown'?'<span class="cell-secondary">Presence check unavailable</span>':''}</td><td class="code">${esc(location)}<span class="cell-secondary">GPS ${esc(age)}</span></td><td>${r.last?.route_id?`Route ${esc(this.route(r.last.route_id))}`:'No route assignment'}<span class="cell-secondary">${r.last?.trip_id?`Trip ${esc(r.last.trip_id)}`:'No trip assignment'}</span></td></tr>`;
  }).join('')||'<tr><td class="empty" colspan="7">No tracked vehicles match this selection.</td></tr>';
  $('vehicles-count').textContent=`${all.length.toLocaleString()} ${all.length===1?'vehicle':'vehicles'} · ${this.period()?periodLabel(this.period()):'Choose a reporting period'} · Ottawa`;
  $('vehicles-page').textContent=all.length?`${all.length.toLocaleString()} rows · all matching vehicles shown`:'No records';
  this.drawMap(all);
 }
 route(id){const r=this.data.manifest.meta.routes.find(r=>r.route_id===id);return r?.route_short_name||id;}
 drawMap(rows){
  if(!this.map){this.map=L.map($('vehicles-map'),{scrollWheelZoom:false}).setView([45.42,-75.7],11);L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors'}).addTo(this.map);this.layer=L.layerGroup().addTo(this.map);}
  this.layer.clearLayers();this.markers=new Map();const bounds=[];
  for(const row of rows){const r=row.last;if(r?.lat==null||r.lon==null)continue;const current=row.status==='present'&&row.position_fresh,point=[r.lat,r.lon];bounds.push(point);
   const marker=L.circleMarker(point,{radius:6,color:current?'#fff':'#777',weight:current?2:1,fillColor:current?'#146db5':'#bbb',fillOpacity:current?1:.5}).addTo(this.layer);
   marker.bindPopup(`<strong>Vehicle ${esc(row.vehicle_label||row.vehicle_id)}</strong><div>${esc(row.label)}</div><div>Last seen in feed: ${time(row.last_seen_at)}</div><div>Position measured: ${time(r.timestamp)}</div><div>${r.lat.toFixed(5)}, ${r.lon.toFixed(5)}</div>`);this.markers.set(row.vehicle_id,marker);
  }
  if(!this.fitted&&bounds.length){this.map.fitBounds(bounds,{padding:[25,25],maxZoom:13});this.fitted=true;}this.map.invalidateSize();
 }
 async export(){
  if(!this.payload)throw Error('No vehicle observations to export');
  const rows=this.selection().map(r=>({vehicle_id:r.vehicle_id,vehicle_label:r.vehicle_label,feed_status:r.label,first_tracked_ottawa:time(r.first_seen_at),last_seen_ottawa:time(r.last_seen_at),time_since_last_seen_s:r.status==='present'?0:r.last_seen_age_s,first_missing_snapshot_ottawa:time(r.absent_since),last_position_ottawa:time(r.last?.timestamp),latitude:r.last?.lat,longitude:r.last?.lon,route_id:r.last?.route_id,trip_id:r.last?.trip_id,observed_dates:r.seen_dates}));
  const fields=['vehicle_id','vehicle_label','feed_status','first_tracked_ottawa','last_seen_ottawa','time_since_last_seen_s','first_missing_snapshot_ottawa','last_position_ottawa','latitude','longitude','route_id','trip_id','observed_dates'];
  const {excelBytes}=await import('./export.mjs'),url=URL.createObjectURL(new Blob([excelBytes(rows,fields,'Vehicle visibility')],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'})),a=document.createElement('a');a.href=url;a.download=`vehicle-visibility-${day(Date.now()/1000)}.xlsx`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
 }
}
