import {segments,located,stopPaths} from './map-data.mjs';
const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const decimal=(n,d=2)=>Number(n).toLocaleString(undefined,{maximumFractionDigits:d,minimumFractionDigits:d});
const distance=n=>n==null?'Unavailable':`${decimal(n,3)} km`;
const colors=['#bd202d','#126cba','#27804b','#8056b3','#c15b05','#007d87','#ae357a','#596a22'];
export function mapSection(){return '<section class="journey-map-section" aria-label="Trip map"><h3>Trip map</h3><div id="map-status" class="muted" role="status">Loading stop locations and route shapes…</div><div id="map-controls"></div><div id="journey-map" class="journey-map" hidden aria-label="Interactive map of scheduled trips"></div><div id="map-legend" class="map-legend"></div></section>';}
export class JourneyMap{
 constructor(entries,units,failed=0,onTrip=()=>{}){
  this.onTrip=onTrip;this.entries=entries;this.units=units;this.failed=failed;this.routeColors=new Map([...new Set(entries.map(e=>e.trip.route_label))].map((r,i)=>[r,colors[i%colors.length]]));this.selected=entries.length===1?'0':'all';this.markers=new Map();this.vehicles=[];
  const container=document.getElementById('journey-map');container.hidden=false;
  const controls=document.getElementById('map-controls');
  controls.innerHTML=`<div class="map-toolbar"><label>Show on map <select id="map-trip" aria-label="Show on map">${entries.length>1?'<option value="all">All trips in this block</option>':''}${entries.map((e,i)=>`<option value="${i}">${i+1}. Route ${escape(e.trip.route_label)} · ${escape(e.trip.trip_id)} · ${escape(e.stops[0]?.departure_time||'')}</option>`).join('')}</select></label><label class="map-check"><input type="checkbox" id="map-distances" ${entries.length===1?'checked':''}> Stop distances</label><button class="button small" id="map-fit">Fit trips</button></div><p class="map-caption">Click a stop for coordinates, times, and distance from the previous stop. Select a trip to see numbered stops. Zoom in for distance labels. Solid lines follow GTFS shapes; dashed lines connect stops where a shape is unavailable.</p>`;
  this.select=document.getElementById('map-trip');this.labels=document.getElementById('map-distances');
  this.map=L.map(container,{scrollWheelZoom:false}).setView([45.42,-75.7],11);
  const tiles=L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors'}).addTo(this.map);
  let tileFailures=0;tiles.on('tileerror',()=>{if(++tileFailures===3){document.getElementById('map-status').textContent+=' Basemap unavailable; trip traces and stops remain visible.';}});
  this.layer=L.layerGroup().addTo(this.map);
  this.select.addEventListener('change',()=>{this.selected=this.select.value;this.labels.checked=this.selected!=='all';this.draw(true);});
  this.labels.addEventListener('change',()=>this.draw(false));
  document.getElementById('map-fit').addEventListener('click',()=>this.fit());
  const legend=document.getElementById('map-legend');
  legend.innerHTML=entries.length>1?entries.map((e,i)=>`<button class="map-trip-key" data-map-trip="${i}"><span class="trip-swatch"></span><span>${i+1}. Route ${escape(e.trip.route_label)} · ${escape(e.trip.trip_id)}<small>${escape(e.stops[0]?.departure_time||'')}–${escape(e.stops.at(-1)?.arrival_time||'')} · ${distance(e.trip.distance_km)}</small></span></button>`).join(''):'';
  // Apply the palette through DOM properties to keep the strict style CSP intact.
  legend.querySelectorAll('.trip-swatch').forEach((el,i)=>el.style.setProperty('--trip-color',this.routeColors.get(entries[i].trip.route_label)));
  legend.addEventListener('click',event=>{const b=event.target.closest('[data-map-trip]');if(b)this.choose(b.dataset.mapTrip);});
  this.map.on('zoomend',()=>{container.classList.toggle('map-zoomed',this.map.getZoom()>=14);});
  this.draw(true);this.map.invalidateSize();
 }
 choose(index){this.selected=String(index);this.select.value=this.selected;this.labels.checked=true;this.draw(true);}
 popup(entry,stop,index,deltas){
  const next=deltas[index+1],from=deltas[index];
  return `<strong>${escape(stop.stop_sequence)}. ${escape(stop.stop_name)}</strong><div>Stop ${escape(stop.stop_id)} · Route ${escape(entry.trip.route_label)}</div><div>Trip ${escape(entry.trip.trip_id)}</div><div>${decimal(stop.stop_lat,6)}, ${decimal(stop.stop_lon,6)}</div><div>Arrival ${escape(stop.arrival_time||'—')} · Departure ${escape(stop.departure_time||'—')}</div><div>From previous: ${index?distance(from):'First stop'}</div><div>To next: ${index+1<entry.stops.length?distance(next):'Last stop'}</div><button class="record-link" data-trip="${escape(entry.trip.trip_id)}">Open trip details</button>`;
 }
 draw(refit){
  this.labels.disabled=this.selected==='all';
  this.layer.clearLayers();this.markers.clear();const bounds=[],seen=new Set(),drawn=new Set();let missing=0,fallbacks=0;
  const selected=this.selected==='all'?this.entries.map((entry,i)=>({entry,i})):[{entry:this.entries[Number(this.selected)],i:Number(this.selected)}];
  for(const {entry,i} of selected){
   const color=this.routeColors.get(entry.trip.route_label),paths=entry.shape.length>1?[entry.shape]:stopPaths(entry.stops),isFallback=entry.shape.length<2;
   if(isFallback)fallbacks++;
   const traceKey=entry.trip.route_label+':'+entry.trip.shape_id;
   const drawTrace=this.selected!=='all'||isFallback||!drawn.has(traceKey);drawn.add(traceKey);
   for(const path of drawTrace?paths:[]){
    bounds.push(...path);
    const line=L.polyline(path,{color,weight:this.selected==='all'?4:5,opacity:this.selected==='all'?0.65:0.9,dashArray:isFallback?'7 7':null}).addTo(this.layer);
    line.bindTooltip(`Route ${escape(entry.trip.route_label)} · Trip ${escape(entry.trip.trip_id)} · ${distance(entry.trip.distance_km)}`);
    line.on('click',()=>this.choose(i));
   }
   const deltas=segments(entry.stops,this.units,entry.trip.distance_km);
   entry.stops.forEach((stop,j)=>{
    if(!located(stop)){missing++;return;}
    const point=[stop.stop_lat,stop.stop_lon];bounds.push(point);
    const key=`${stop.stop_id}:${point.join(',')}`;
    if(this.selected==='all'&&seen.has(key))return;
    seen.add(key);
    let marker;
    if(this.selected==='all')marker=L.circleMarker(point,{radius:4,color:'#fff',weight:1,fillColor:'#25272b',fillOpacity:0.9}).addTo(this.layer);
    else marker=L.marker(point,{icon:L.divIcon({className:'numbered-stop',html:`<span>${escape(stop.stop_sequence)}</span>`,iconSize:[24,24],iconAnchor:[12,12]}),title:`${stop.stop_sequence}. ${stop.stop_name}`,keyboard:true}).addTo(this.layer);
    const popup=document.createElement('div');popup.innerHTML=this.popup(entry,stop,j,deltas);popup.querySelector('[data-trip]').addEventListener('click',()=>this.onTrip(entry.trip.trip_id));
    marker.bindPopup(popup,{maxWidth:330});
    if(this.labels.checked&&this.selected!=='all'&&j>0)marker.bindTooltip(distance(deltas[j]),{permanent:true,direction:'right',offset:[12,0],className:'segment-distance'});
    this.markers.set(`${i}:${j}`,marker);
   });
  }
  for(const vehicle of this.vehicles){
   if(!selected.some(({entry})=>entry.trip.trip_id===vehicle.trip_id)||vehicle.lat==null||vehicle.lon==null)continue;
   const point=[vehicle.lat,vehicle.lon];bounds.push(point);
   const marker=L.circleMarker(point,{radius:10,color:'#fff',weight:3,fillColor:'#146db5',fillOpacity:1}).addTo(this.layer);
   marker.bindPopup(`<strong>Live vehicle ${escape(vehicle.vehicle_id)}</strong><div>Trip ${escape(vehicle.trip_id)}</div><div>Measured ${escape(new Date(vehicle.timestamp*1000).toLocaleTimeString())}</div>`);
  }
  this.bounds=bounds;
  const messages=[this.selected==='all'?`${selected.length} trips shown. Choose any trip in the list to inspect its stops.`:`${selected[0].entry.stops.length} stops · ${distance(selected[0].entry.trip.distance_km)}`];
  if(missing)messages.push(`${missing} stop visits have no coordinates.`);
  if(fallbacks)messages.push(`${fallbacks} trip${fallbacks===1?' has':'s have'} no usable shape; dashed links are not a road trace.`);
  if(this.failed)messages.push(`${this.failed} trip maps could not load.`);
  if(!bounds.length)messages.push('No usable coordinates are available for this selection.');
  document.getElementById('map-status').textContent=messages.join(' ');
  document.querySelectorAll('[data-map-trip]').forEach(b=>b.setAttribute('aria-pressed',String(this.selected===b.dataset.mapTrip)));
  if(refit)this.fit();
 }
 setVehicles(vehicles){this.vehicles=vehicles;this.draw(false);}
 fit(){if(this.bounds.length)this.map.fitBounds(this.bounds,{padding:[32,32],maxZoom:16});}
 focusStop(index){if(this.selected==='all')this.choose(0);const marker=this.markers.get(`${this.selected}:${index}`);if(marker){this.map.setView(marker.getLatLng(),Math.max(15,this.map.getZoom()));marker.openPopup();document.getElementById('journey-map').scrollIntoView({behavior:'smooth',block:'center'});}}
 destroy(){this.map.remove();}
}
