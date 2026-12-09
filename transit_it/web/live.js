import {instanceMatches,serviceSeconds,scheduledProgress,calibratePath,positionProgress} from './live-math.mjs';
const $=id=>document.getElementById(id),esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=(v,d=2)=>v==null?'Unavailable':Number(v).toLocaleString(undefined,{maximumFractionDigits:d,minimumFractionDigits:d});
const duration=s=>s==null?'Unavailable':`${Math.floor(s/3600)}h ${String(Math.floor(s/60)%60).padStart(2,'0')}m`;
const time=s=>s==null?'—':new Date(s*1000).toLocaleString(undefined,{timeZone:'America/Toronto',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit'});
const sum=(rows,key)=>{const known=rows.filter(r=>r[key]!=null);return known.length?known.reduce((n,r)=>n+r[key],0):null;};
const fresh=(r,now)=>r?.timestamp!=null&&now-r.timestamp<=120&&r.timestamp-now<=30;
export class LiveSection{
 constructor(data,onTrip,onBlock){this.data=data;this.onTrip=onTrip;this.onBlock=onBlock;this.payload=null;this.timer=null;this.version=0;this.rows=[];this.states=new Map();this.calibrations=new Map();this.active=false;this.map=null;this.offset=0;this.fetchedAt=0;}
 initialize(){
  $('live-date').value=$('date').value;$('live-route').innerHTML=$('route').innerHTML;
  for(const id of ['live-date','live-route','live-group','live-state'])$(id).addEventListener('change',()=>{this.offset=0;id==='live-date'?this.refresh():this.render();});
  let search;$('live-search').addEventListener('input',()=>{clearTimeout(search);search=setTimeout(()=>{this.offset=0;this.render();},200);});
  $('live-previous').addEventListener('click',()=>{this.offset=Math.max(0,this.offset-50);this.render();});
  $('live-next').addEventListener('click',()=>{this.offset+=50;this.render();});
  $('live-export').addEventListener('click',event=>{event.preventDefault();this.export().catch(error=>this.error(error.message));});
  $('live-results').addEventListener('click',event=>{const trip=event.target.closest('[data-live-trip]'),block=event.target.closest('[data-live-block]');if(trip)this.onTrip(trip.dataset.liveTrip,$('live-date').value);if(block)this.onBlock(block.dataset.liveBlock,$('live-date').value);});
 }
 setActive(active){this.active=active;clearTimeout(this.timer);if(active){this.mapFitted=false;this.refresh();}else this.map?.remove();if(!active)this.map=null;}
 error(message){$('live-message').textContent=message;$('live-message').hidden=false;}
 async refresh(){
  if(!this.active)return;const version=++this.version,date=$('live-date').value;clearTimeout(this.timer);
  $('live-updated').textContent='Connecting to live observations…';$('live-message').hidden=true;
  try{
   const [response,day]=await Promise.all([fetch('/api/live?'+new URLSearchParams({date}),{cache:'no-store'}),this.data.day(date)]);
   const payload=await response.json();if(!response.ok)throw Error(payload.error||'Live connection unavailable');
   if(version!==this.version||!this.active)return;
   this.payload=payload;this.trips=day.trips.filter(t=>!t.frequency_template);this.fetchedAt=Date.now();
   this.prepare();this.render();this.timer=setTimeout(()=>this.refresh(),payload.meta?.collection?60000:10000);
  }catch(error){
   if(version!==this.version||!this.active)return;
   $('live-updated').textContent='Live observations unavailable';this.error(error.message+' The scheduled views remain available.');
   // Old observations are never silently presented as a current successful response.
   this.payload=null;this.rows=[];this.states.clear();this.render();this.timer=setTimeout(()=>this.refresh(),60000);
  }
 }
 prepare(){
  const now=Math.floor(Date.now()/1000),date=$('live-date').value,sha=this.data.manifest.meta.sha256;
  const states=Object.values(Object.assign({},...(this.payload.shards||[]))),byId=new Map();this.unmatched=0;this.mismatched=0;
  const trips=new Map(this.trips.map(t=>[t.trip_id,t]));
  for(const state of states){const trip=trips.get(state.trip_id);if(state.schedule_sha256!==sha){this.mismatched++;continue;}if(!trip||!instanceMatches(state,trip,date,sha)){this.unmatched++;continue;}if(!byId.has(trip.trip_id))byId.set(trip.trip_id,[]);byId.get(trip.trip_id).push(state);}
  this.states.clear();
  this.rows=this.trips.map(trip=>{
   const group=byId.get(trip.trip_id)||[],vps=group.filter(s=>s.last),updates=group.filter(s=>s.update&&instanceMatches({...s,last:null},trip,date,sha)).map(s=>s.update).sort((a,b)=>(b.timestamp||0)-(a.timestamp||0));
   // Conflicting scheduled instances stay unresolved rather than combining vehicles or runs.
   const state=vps.length===1?vps[0]:vps.length?null:group[0]||null,update=updates[0]||null,last=state?.last||null;
   if(state)this.states.set(trip.trip_id,{...state,update});
   const current=fresh(last,now)&&!this.payload.meta?.vp?.error&&now-(this.payload.meta?.vp?.timestamp||0)<=120;
   const cancelled=update&&fresh(update,now)&&!this.payload.meta?.tu?.error&&['CANCELED','DELETED'].includes(update.relationship);
   const observed=Boolean(state?.observations),status=cancelled?'Cancellation reported':vps.length>1?'Unresolved instance':current?'Live':observed?'Previously observed':update?'Prediction only':'No observation';
   return {trip_id:trip.trip_id,block_id:trip.block_id,route_label:trip.route_label,trip_headsign:trip.trip_headsign,vehicle_id:last?.vehicle_id||update?.vehicle_id||'',
    scheduled_distance_km:trip.distance_km,scheduled_running_s:trip.duration_s,gps_km:state?.gps_m==null?null:state.gps_m/1000,observed_s:state?.gps_pairs?state.gps_s:null,
    odometer_km:state?.odometer_m==null?null:state.odometer_m/1000,last_seen:last?.timestamp??null,delay_s:current&&fresh(update,now)?update?.delay_s??null:null,
    progress_km:null,progress_percent:null,progress_reason:current?'Matching route position…':'No current vehicle position',scheduled_progress_km:scheduledProgress(trip,serviceSeconds(date),this.data.manifest.meta.units),
    current,observed,cancelled,status,last,trip,state};
  });
  this.computeProgress(this.version);
 }
 async computeProgress(version){
  const rows=this.rows.filter(r=>r.current&&r.last?.lat!=null&&r.last?.lon!=null);let cursor=0;
  const worker=async()=>{while(cursor<rows.length&&version===this.version&&this.active){const row=rows[cursor++];try{
   if(!this.calibrations.has(row.trip_id)){const entry=await this.data.mapTrip(row.trip);this.calibrations.set(row.trip_id,calibratePath(entry,this.data.manifest.meta.units));}
   if(version!==this.version)return;
   const progress=positionProgress(this.calibrations.get(row.trip_id),row.last);row.progress_km=progress.km;row.progress_reason=progress.reason;row.progress_percent=row.trip.distance_km>0&&progress.km!=null?Math.min(100,Math.max(0,100*progress.km/row.trip.distance_km)):null;
  }catch{row.progress_reason='Route progress unavailable';}}};
  await Promise.all(Array.from({length:4},worker));if(version===this.version&&this.active)this.render();
 }
 selection(){
  const route=$('live-route').value.replace(/^label:/,''),search=$('live-search').value.trim().toLowerCase(),mode=$('live-state').value;
  const matches=r=>(!route||r.route_label===route)&&(!search||[r.trip_id,r.block_id,r.vehicle_id,r.route_label,r.trip_headsign].join(' ').toLowerCase().includes(search))&&(mode==='all'||mode==='live'&&r.current||mode==='observed'&&r.observed||mode==='unobserved'&&!r.observed||mode==='cancelled'&&r.cancelled);
  if($('live-group').value==='trips')return this.rows.filter(matches).sort((a,b)=>Number(b.current)-Number(a.current)||Number(b.observed)-Number(a.observed)||(b.last_seen||0)-(a.last_seen||0)||a.trip_id.localeCompare(b.trip_id));
  const groups=new Map();for(const row of this.rows)if(row.block_id){if(!groups.has(row.block_id))groups.set(row.block_id,[]);groups.get(row.block_id).push(row);}
  return [...groups].filter(([,rows])=>rows.some(matches)).map(([block_id,rows])=>({block_id,trip_ids:rows.map(r=>r.trip_id),routes:[...new Set(rows.map(r=>r.route_label))],trips:rows.length,seen:rows.filter(r=>r.observed).length,
   scheduled_distance_km:sum(rows,'scheduled_distance_km'),scheduled_distance_missing:rows.filter(r=>r.scheduled_distance_km==null).length,gps_km:sum(rows,'gps_km'),observed_s:sum(rows,'observed_s'),current:rows.filter(r=>r.current).length,last_seen:Math.max(...rows.map(r=>r.last_seen||0))||null,rows})).sort((a,b)=>b.current-a.current||b.seen-a.seen||a.block_id.localeCompare(b.block_id));
 }
 render(){
  const block=$('live-group').value==='blocks',all=this.selection(),rows=all.slice(this.offset,this.offset+50),flat=block?all.flatMap(r=>r.rows):all;
  const latest=this.payload?.meta?.collection?.last_check;
  if(this.payload){$('live-updated').textContent=latest?`Last check ${time(latest)} · refreshes every minute`:'Waiting for the first collection';
   const began=this.payload.meta?.collection?.first_check;$('live-coverage').textContent=began?`Collection started ${time(began)}`:'Collection has not started';
   const notes=[];if(this.payload.meta?.collection?.schedule_error)notes.push(this.payload.meta.collection.schedule_error);if(!this.payload.meta?.collection)notes.push('Waiting for the first live observation.');
   for(const kind of ['vp','tu']){const f=this.payload.meta?.[kind];if(f?.error)notes.push((kind==='vp'?'Vehicle positions: ':'Trip predictions: ')+f.error);else if(f?.timestamp&&Math.floor(Date.now()/1000)-f.timestamp>120)notes.push((kind==='vp'?'Vehicle positions':'Trip predictions')+' are stale.');}
   if(this.mismatched)notes.push(`${this.mismatched} observations refer to a different static feed version and are excluded. Reload if the schedule has changed.`);
   if(this.unmatched)notes.push(`${this.unmatched} observed instances could not be matched to this date’s scheduled trips.`);
   const undated=(this.payload.meta?.vp?.undated||0)+(this.payload.meta?.tu?.undated||0);if(undated)notes.push(`${undated} current records have no service date and are not assigned to a block.`);
   $('live-message').textContent=notes.join(' ');$('live-message').hidden=!notes.length;
  }else $('live-coverage').textContent='No live data available';
  const missing=flat.filter(r=>r.scheduled_distance_km==null).length;$('live-planned-note').textContent=missing?`Partial total · distance unavailable for ${missing} trips`:'Full scheduled service for this selection';
  $('live-planned').textContent=this.payload?fmt(sum(flat,'scheduled_distance_km'),1):'—';$('live-gps').textContent=this.payload?fmt(sum(flat,'gps_km'),1):'—';
  $('live-seen').textContent=this.payload?`${flat.filter(r=>r.observed).length} / ${flat.length}`:'—';$('live-vehicles').textContent=this.payload?new Set(flat.filter(r=>r.current).map(r=>r.vehicle_id).filter(Boolean)).size:'—';
  const heads=block?['Block','Routes','Trips seen / planned','Scheduled · km','Observed GPS · km','Observed time','Live vehicles','Last observation']:['Trip / block','Route / vehicle','State','Scheduled · km','Observed GPS · km','Route progress estimate','Predicted delay','Last observation'];
  $('live-results').tHead.innerHTML='<tr>'+heads.map((h,i)=>`<th scope="col"${(block?i>=2&&i<=6:i>=3&&i<=6)?' class="numeric"':''}>${esc(h)}</th>`).join('')+'</tr>';
  $('live-results').tBodies[0].innerHTML=rows.map(r=>block?`<tr><td><button class="record-link" data-live-block="${esc(r.block_id)}">${esc(r.block_id)}</button></td><td>${esc(r.routes.join(', '))}</td><td class="numeric">${r.seen} / ${r.trips}</td><td class="numeric">${fmt(r.scheduled_distance_km)}${r.scheduled_distance_missing?'<span class="cell-secondary">Partial schedule distance</span>':''}</td><td class="numeric">${fmt(r.gps_km)}</td><td class="numeric">${duration(r.observed_s)}</td><td class="numeric">${r.current}</td><td>${time(r.last_seen)}</td></tr>`:
   `<tr><td><button class="record-link" data-live-trip="${esc(r.trip_id)}">${esc(r.trip_id)}</button><span class="cell-secondary">Block ${esc(r.block_id||'unassigned')}</span></td><td>Route ${esc(r.route_label)}<span class="cell-secondary">Vehicle ${esc(r.vehicle_id||'unreported')}</span></td><td>${esc(r.status)}</td><td class="numeric">${fmt(r.scheduled_distance_km)}</td><td class="numeric">${fmt(r.gps_km)}</td><td class="numeric">${r.progress_km==null?esc(r.progress_reason):`${fmt(r.progress_percent,0)}% · ${fmt(r.progress_km)} km`}<span class="cell-secondary">${r.scheduled_progress_km==null?'':`Schedule by now: ${fmt(r.scheduled_progress_km)} km`}</span></td><td class="numeric">${r.delay_s==null?'Unavailable':`${r.delay_s>=0?'+':''}${fmt(r.delay_s/60,1)} min`}</td><td>${time(r.last_seen)}</td></tr>`).join('')||`<tr><td class="empty" colspan="${heads.length}">${this.payload?'No scheduled records match these filters.':'Connect the live feeds to begin comparing observations.'}</td></tr>`;
  $('live-count').textContent=`${all.length} ${block?'blocks':'trips'} · ${$('live-date').value}`;$('live-page').textContent=all.length?`${this.offset+1}–${Math.min(this.offset+50,all.length)} of ${all.length}`:'No records';$('live-previous').disabled=this.offset===0;$('live-next').disabled=this.offset+50>=all.length;
  this.drawMap(flat.filter(r=>r.current&&r.last?.lat!=null&&r.last?.lon!=null));
 }
 drawMap(rows){
  if(!this.active)return;const container=$('live-map');
  if(!this.map){this.map=L.map(container,{scrollWheelZoom:false}).setView([45.42,-75.7],11);L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors'}).addTo(this.map);this.layer=L.layerGroup().addTo(this.map);}
  this.layer.clearLayers();
  for(const row of rows){const marker=L.circleMarker([row.last.lat,row.last.lon],{radius:7,color:'#fff',weight:2,fillColor:'#146db5',fillOpacity:1}).addTo(this.layer),popup=document.createElement('div');
   popup.innerHTML=`<strong>Vehicle ${esc(row.vehicle_id)}</strong><div>Route ${esc(row.route_label)} · Trip ${esc(row.trip_id)}</div><div>Block ${esc(row.block_id||'unassigned')}</div><div>${time(row.last_seen)}</div><button class="record-link">Open trip comparison</button>`;popup.querySelector('button').addEventListener('click',()=>this.onTrip(row.trip_id,$('live-date').value));marker.bindPopup(popup);
  }
  if(!this.mapFitted&&rows.length){this.map.fitBounds(rows.map(r=>[r.last.lat,r.last.lon]),{padding:[25,25],maxZoom:13});this.mapFitted=true;}
  this.map.invalidateSize();$('live-map-count').textContent=`${rows.length} current vehicle observations on this map`;
 }
 observation(id,date){if(date!==$('live-date').value)return null;const row=this.rows.find(r=>r.trip_id===id);return row?.current?row.last:null;}
 detail(id,date){if(date!==$('live-date').value)return '';const row=this.rows.find(r=>r.trip_id===id);if(!row)return '';return `<section class="live-detail"><h3>Live comparison</h3><p>${esc(row.status)} · Vehicle ${esc(row.vehicle_id||'unreported')} · Last observation ${time(row.last_seen)}</p><div class="detail-grid"><div class="detail-stat"><span>Scheduled distance</span><strong>${fmt(row.scheduled_distance_km)} km</strong></div><div class="detail-stat"><span>Observed GPS estimate</span><strong>${fmt(row.gps_km)} km</strong></div><div class="detail-stat"><span>Observed time</span><strong>${duration(row.observed_s)}</strong></div><div class="detail-stat"><span>Route progress estimate</span><strong>${row.progress_percent==null?'Unavailable':fmt(row.progress_percent,0)+'%'}</strong></div></div><p class="map-caption">Observations cover only the periods collected. Blue map markers show current vehicle locations. GPS distance and route progress are estimates, not odometer readings or proof of a completed trip.</p></section>`;}
 blockDetail(id,date){
  if(date!==$('live-date').value||!this.payload)return '';
  const rows=this.rows.filter(r=>r.block_id===id);if(!rows.length)return '';
  return `<section class="live-detail"><h3>Live block comparison</h3><p>${rows.filter(r=>r.observed).length} of ${rows.length} scheduled trips observed · ${rows.filter(r=>r.current).length} current trip observations</p><div class="detail-grid"><div class="detail-stat"><span>Scheduled distance</span><strong>${fmt(sum(rows,'scheduled_distance_km'))} km</strong></div><div class="detail-stat"><span>Observed GPS estimate</span><strong>${fmt(sum(rows,'gps_km'))} km</strong></div><div class="detail-stat"><span>Observed time</span><strong>${duration(sum(rows,'observed_s'))}</strong></div></div><p class="map-caption">Partial observation history. These estimates do not prove that unseen trips were operated, cancelled, or completed.</p></section>`;
 }
 async export(){
  if(!this.payload)throw Error('No live observations are available to export');
  const rows=this.selection().map(row=>({...row,service_date:$('live-date').value})),block=$('live-group').value==='blocks';
  const fields=block?['service_date','block_id','routes','trips','seen','scheduled_distance_km','scheduled_distance_missing','gps_km','observed_s','current','last_seen']:['service_date','trip_id','block_id','route_label','vehicle_id','status','scheduled_distance_km','gps_km','observed_s','progress_percent','progress_km','scheduled_progress_km','delay_s','last_seen'];
  const {excelBytes}=await import('./export.mjs'),bytes=excelBytes(rows,fields,'Live comparison'),url=URL.createObjectURL(new Blob([bytes],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'})),a=document.createElement('a');a.href=url;a.download=`live-${block?'blocks':'trips'}-${$('live-date').value}.xlsx`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
 }
}
