import {visibility,elapsed} from './vehicle-status.mjs';
import {OutingReport} from './outings.js';
const $=id=>document.getElementById(id),esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const time=s=>s==null?'—':new Date(s*1000).toLocaleString(undefined,{timeZone:'America/Toronto',year:'numeric',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit'});
const day=s=>new Intl.DateTimeFormat('en-CA',{timeZone:'America/Toronto',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(s*1000));
export class VehicleSection{
 constructor(data){this.data=data;this.active=false;this.payload=null;this.offset=0;this.version=0;this.map=null;this.timer=null;this.clock=null;this.outings=new OutingReport(()=>this.reportRows(),()=>this.payload);}
 initialize(){
  this.outings.initialize();$('vehicles-date').value=day(Date.now()/1000);
  for(const id of ['vehicles-state','vehicles-date','vehicles-report'])$(id).addEventListener('change',()=>{this.offset=0;this.outings.offset=0;if(id==='vehicles-date')this.refresh();this.render();});
  $('vehicles-search').addEventListener('input',()=>{this.offset=0;this.outings.offset=0;this.render();});
  $('vehicles-clear-date').addEventListener('click',()=>{$('vehicles-date').value='';this.offset=0;this.outings.offset=0;this.refresh();this.render();});
  $('vehicles-previous').addEventListener('click',()=>{this.offset=Math.max(0,this.offset-50);this.render();});
  $('vehicles-next').addEventListener('click',()=>{this.offset+=50;this.render();});
  $('vehicles-export').addEventListener('click',event=>{event.preventDefault();this.export().catch(e=>this.message(e.message));});
  $('vehicles-results').addEventListener('click',event=>{const button=event.target.closest('[data-vehicle-index]');if(!button)return;const row=this.selection()[Number(button.dataset.vehicleIndex)];if(row?.last?.lat!=null&&row.last.lon!=null){this.map.setView([row.last.lat,row.last.lon],15);this.markers.get(row.vehicle_id)?.openPopup();$('vehicles-map').scrollIntoView({behavior:'smooth',block:'center'});}});
 }
 setActive(active){this.active=active;clearTimeout(this.timer);clearInterval(this.clock);if(active){this.fitted=false;this.refresh();this.clock=setInterval(()=>this.render(),10000);}else{this.version++;this.map?.remove();this.map=null;}}
 message(text){$('vehicles-message').textContent=text;$('vehicles-message').hidden=!text;}
 async refresh(){
  if(!this.active)return;clearTimeout(this.timer);const version=++this.version,date=$('vehicles-date').value;
  try{
   const response=await fetch('/api/vehicles?date='+encodeURIComponent(date),{cache:'no-store'}),payload=await response.json();
   if(!response.ok||payload.configured!==true)throw Error(payload.error||'Vehicle visibility unavailable');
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
  const state=$('vehicles-state').value,date=$('vehicles-date').value,search=$('vehicles-search').value.trim().toLowerCase();
  return this.rows().filter(r=>(state==='all'||r.status===state)&&(!date||r.seen_dates.includes(date))&&(!search||[r.vehicle_id,r.vehicle_label,r.last?.trip_id,r.last?.route_id].join(' ').toLowerCase().includes(search)))
   .sort((a,b)=>({present:0,absent:1,unknown:2}[a.status]-{present:0,absent:1,unknown:2}[b.status])||b.last_seen_at-a.last_seen_at||a.vehicle_id.localeCompare(b.vehicle_id,undefined,{numeric:true}));
 }
 render(){
  if(!this.active)return;
  const all=this.selection(),now=Math.floor(Date.now()/1000),today=day(now),feed=this.payload?.meta?.vp;
  const fresh=feed&&!feed.error&&!feed.stale&&now-feed.timestamp<=120&&feed.timestamp-now<=30&&now-feed.received_at<=120;
  if(!this.failed){const notes=[];if(!fresh)notes.push('Feed status unavailable or stale. Vehicles are shown as status unknown, not as absent.');if(this.payload&&!this.payload.shards?.length)notes.push('Waiting for the first vehicle visibility collection.');if(feed?.unidentified)notes.push(`${feed.unidentified} source records have no vehicle ID and cannot be tracked.`);this.message(notes.join(' '));}
  $('vehicles-updated').textContent=feed?`Feed checked ${time(feed.received_at)} · updates every minute`:'Connecting to vehicle observations…';
  $('vehicles-coverage').textContent=this.payload?.meta?.vehicle_tracking?.started_at?`Vehicle tracking started ${time(this.payload.meta.vehicle_tracking.started_at)}`:'';
  for(const [id,status] of [['vehicles-present','present'],['vehicles-absent','absent']])$(id).textContent=this.payload?all.filter(r=>r.status===status).length.toLocaleString():'—';
  $('vehicles-today').textContent=this.payload?all.filter(r=>r.seen_dates.includes(today)).length.toLocaleString():'—';
  $('vehicles-total').textContent=this.payload?all.length.toLocaleString():'—';
  $('vehicles-today-label').textContent=`Seen today · ${today}`;
  this.outings.render();
  if(this.payload?.history_limited)this.message('This selection exceeds 5,000 archived outings. Totals and exports are partial. Choose one report date to narrow the selection.');
  if(this.offset>=all.length)this.offset=Math.max(0,Math.floor((all.length-1)/50)*50);
  $('vehicles-results').tBodies[0].innerHTML=all.slice(this.offset,this.offset+50).map((r,i)=>{
   const location=r.last?.lat!=null&&r.last?.lon!=null?`${r.last.lat.toFixed(5)}, ${r.last.lon.toFixed(5)}`:'No coordinates reported';
   const age=r.last?.timestamp?`${elapsed(now-r.last.timestamp)} old`:'Measurement time unavailable';
   return `<tr><td><button class="record-link" data-vehicle-index="${this.offset+i}">${esc(r.vehicle_label||r.vehicle_id)}</button>${r.vehicle_label&&r.vehicle_label!==r.vehicle_id?`<span class="cell-secondary">Feed ID ${esc(r.vehicle_id)}</span>`:''}</td><td><span class="presence-flag ${r.status}">${esc(r.label)}</span>${r.status==='present'&&!r.position_fresh?'<span class="cell-secondary">GPS position is stale or unavailable</span>':''}</td><td>${time(r.first_seen_at)}</td><td>${time(r.last_seen_at)}</td><td class="numeric">${r.status==='present'?'—':elapsed(r.last_seen_age_s)}${r.status==='unknown'?'<span class="cell-secondary">Presence check unavailable</span>':''}</td><td class="code">${esc(location)}<span class="cell-secondary">GPS ${esc(age)}</span></td><td>${r.last?.route_id?`Route ${esc(this.route(r.last.route_id))}`:'No route assignment'}<span class="cell-secondary">${r.last?.trip_id?`Trip ${esc(r.last.trip_id)}`:'No trip assignment'}</span></td></tr>`;
  }).join('')||'<tr><td class="empty" colspan="7">No tracked vehicles match this selection.</td></tr>';
  $('vehicles-count').textContent=`${all.length.toLocaleString()} ${all.length===1?'vehicle':'vehicles'} · last 7 calendar dates`;
  $('vehicles-page').textContent=all.length?`${this.offset+1}–${Math.min(this.offset+50,all.length)} of ${all.length}`:'No records';
  $('vehicles-previous').disabled=this.offset===0;$('vehicles-next').disabled=this.offset+50>=all.length;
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
