// GTFS-RT field-presence normalization: JSON camelCase, snake_case and .NET PascalCase.
const fieldNames=new Map();
export function field(obj,name){
 if(!obj||typeof obj!=='object')return undefined;
 let names=fieldNames.get(name);if(!names){const camel=name.replace(/_([a-z])/g,(_,c)=>c.toUpperCase());names=[camel,camel[0].toUpperCase()+camel.slice(1)];fieldNames.set(name,names);}
 const [camel,pascal]=names;
 if(obj['Has'+pascal]===false||obj['has'+pascal]===false)return undefined;
 return obj[name]??obj[camel]??obj[pascal];
}
const text=value=>value==null?'':String(value);
const numeric=value=>value==null||value===''?null:Number.isFinite(Number(value))?Number(value):null;
const epoch=value=>{const n=numeric(value);return Number.isSafeInteger(n)&&n>0?n:null;};
const list=(obj,name)=>{const value=field(obj,name);if(value==null)return [];if(!Array.isArray(value))throw Error('Invalid GTFS-RT list');return value;};
const relationship=value=>({0:'SCHEDULED',1:'ADDED',2:'UNSCHEDULED',3:'CANCELED',5:'REPLACEMENT',6:'DUPLICATED',7:'DELETED',8:'NEW'})[value]||text(value)||'SCHEDULED';
export function normalizeFeed(doc,kind,now=Math.floor(Date.now()/1000)){
 const header=field(doc,'header');if(!header)throw Error('Missing GTFS-RT header');
 if(!/^[12]\.\d+$/.test(text(field(header,'gtfs_realtime_version'))))throw Error('Unsupported GTFS-RT version');
 if(![undefined,0,'0','FULL_DATASET'].includes(field(header,'incrementality')))throw Error('Differential feed unsupported');
 const timestamp=epoch(field(header,'timestamp'));if(timestamp==null)throw Error('Feed timestamp missing');
 const records=[],seen=new Set();let invalid=0;
 for(const entity of list(doc,'entity')){
  if(field(entity,'is_deleted')===true)continue;
  const item=field(entity,kind==='vp'?'vehicle':'trip_update');if(!item)continue;
  const t=field(item,'trip'),v=field(item,'vehicle');
  const r={trip_id:text(field(t,'trip_id')),start_date:text(field(t,'start_date')),start_time:text(field(t,'start_time')),route_id:text(field(t,'route_id')),
   relationship:relationship(field(t,'schedule_relationship')),vehicle_id:text(field(v,'id')),vehicle_label:text(field(v,'label')),timestamp:epoch(field(item,'timestamp'))};
  if(kind==='vp'){
   const p=field(item,'position'),lat=numeric(field(p,'latitude')),lon=numeric(field(p,'longitude'));
   r.lat=lat!=null&&Math.abs(lat)<=90?lat:null;r.lon=lon!=null&&Math.abs(lon)<=180?lon:null;
   r.odometer=numeric(field(p,'odometer'));if(r.odometer!=null&&r.odometer<0)r.odometer=null;
   r.sequence=numeric(field(item,'current_stop_sequence'));if(!Number.isInteger(r.sequence)||r.sequence<0)r.sequence=null;
   r.stop_id=text(field(item,'stop_id'));
   const state=field(item,'current_status');r.status=({0:'INCOMING_AT',1:'STOPPED_AT',2:'IN_TRANSIT_TO'})[state]||text(state)||'IN_TRANSIT_TO';
  }else{
   if(r.timestamp==null){r.timestamp=timestamp;r.timestamp_basis='feed_header';}
   r.delay_s=numeric(field(item,'delay'));r.next_stop=null;
   for(const stop of list(item,'stop_time_update')){
    const a=field(stop,'arrival'),d=field(stop,'departure'),time=epoch(field(a,'time'))??epoch(field(d,'time'));
    const candidate={sequence:numeric(field(stop,'stop_sequence')),stop_id:text(field(stop,'stop_id')),time,delay_s:numeric(field(a,'delay'))??numeric(field(d,'delay')),relationship:text(field(stop,'schedule_relationship'))};
    if(!r.next_stop||time!=null&&time>=now){r.next_stop=candidate;if(time!=null&&time>=now)break;}
   }
   if(r.delay_s==null)r.delay_s=r.next_stop?.delay_s??null;
  }
  const identity=JSON.stringify([r.trip_id,r.start_date,r.start_time,r.vehicle_id]);
  if(seen.has(identity)){invalid++;continue;}seen.add(identity);records.push(r);
 }
 return {kind,timestamp,received_at:now,records,invalid,stale:now-timestamp>120||timestamp-now>30};
}
export function serviceDate(value){
 if(!/^\d{8}$/.test(value))return null;
 const date=value.slice(0,4)+'-'+value.slice(4,6)+'-'+value.slice(6),d=new Date(date+'T12:00:00Z');
 return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===date?date:null;
}
export const instanceKey=r=>JSON.stringify([r.trip_id,r.start_time||'',r.schedule_sha256||'']);
export function shard(key){let hash=2166136261;for(let i=0;i<key.length;i++)hash=Math.imul(hash^key.charCodeAt(i),16777619);return (hash>>>0)%16;}
export function reachedBoundary(r){return r.sequence==null||!['STOPPED_AT','INCOMING_AT','IN_TRANSIT_TO'].includes(r.status)?null:r.sequence-(r.status==='STOPPED_AT'?0:0.5);}
export function mergeObservation(previous,r,now){
 const state=previous?{...previous,ranges:previous.ranges.map(range=>[...range])}:{trip_id:r.trip_id,start_date:r.start_date,start_time:r.start_time,first_seen_at:now,observations:0,ranges:[],observed_s:0,odometer_m:null,gps_m:null,gps_s:0,gps_pairs:0,gaps:0,vehicle_changes:0,schedule_sha256:r.schedule_sha256};
 const old=state.last;
 if(old&&r.timestamp<=old.timestamp)return state;
 state.observations++;state.last_seen_at=now;state.route_id=r.route_id;state.vehicle_id=r.vehicle_id;
 const boundary=reachedBoundary(r);
 const oldBoundary=old?reachedBoundary(old):null;
 const dt=old?r.timestamp-old.timestamp:0;
 const sameVehicle=Boolean(old?.vehicle_id&&r.vehicle_id&&old.vehicle_id===r.vehicle_id);
 const connected=sameVehicle&&dt>0&&dt<=180;
 if(old&&!sameVehicle)state.vehicle_changes++;
 if(old&&!connected)state.gaps++;
 if(connected){
  state.observed_s+=dt;
  if(old.lat!=null&&old.lon!=null&&r.lat!=null&&r.lon!=null){
   const radians=Math.PI/180,a=old.lat*radians,b=r.lat*radians,dl=(r.lon-old.lon)*radians,da=b-a;
   const h=Math.sin(da/2)**2+Math.cos(a)*Math.cos(b)*Math.sin(dl/2)**2;
   const meters=6371000*2*Math.atan2(Math.sqrt(Math.min(1,h)),Math.sqrt(Math.max(0,1-h)));
   if(meters/dt<=60){state.gps_m=(state.gps_m??0)+(meters>=15?meters:0);state.gps_s=(state.gps_s||0)+dt;state.gps_pairs=(state.gps_pairs||0)+1;}else state.gps_jump=true;
  }
  if(oldBoundary!=null&&boundary!=null&&boundary>oldBoundary){
   const last=state.ranges.at(-1);
   if(last&&last[1]===oldBoundary)last[1]=boundary;else state.ranges.push([oldBoundary,boundary]);
   // Bound pathological reassignments/regressions; report incomplete history rather than overclaiming.
   if(state.ranges.length>100){state.ranges.shift();state.history_truncated=true;}
  }
  if(old.odometer!=null&&r.odometer!=null){const delta=r.odometer-old.odometer;if(delta>=0&&delta/dt<=60)state.odometer_m=(state.odometer_m??0)+delta;else state.odometer_discontinuity=true;}
 }
 if(boundary!=null){state.min_boundary=Math.min(state.min_boundary??boundary,boundary);state.max_boundary=Math.max(state.max_boundary??boundary,boundary);}
 state.last=r;return state;
}
