// Date-scoped analytics over prevalidated trip summaries. No invented distance inputs.
export function activeServices(calendar, exceptions, date) {
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date))throw Error('Choose a valid service date');
  const day=new Date(`${date}T12:00:00Z`);
  if(!Number.isFinite(day.getTime())||day.toISOString().slice(0,10)!==date)throw Error('Choose a valid service date');
  const weekday=['sunday','monday','tuesday','wednesday','thursday','friday','saturday'][day.getUTCDay()];
  const compact=date.replaceAll('-','');
  const active=new Set(calendar.filter(r=>r.start_date<=compact&&compact<=r.end_date&&r[weekday]==='1').map(r=>r.service_id));
  for(const r of exceptions)if(r.date===compact){if(r.exception_type==='1')active.add(r.service_id);else if(r.exception_type==='2')active.delete(r.service_id);}
  return active;
}
export function totals(trips){
  const knownDistances=trips.filter(t=>t.distance_km!=null),knownDurations=trips.filter(t=>t.duration_s!=null);
  return {trips:trips.length,distance_km:trips.length&&!knownDistances.length?null:knownDistances.reduce((s,t)=>s+t.distance_km,0),distance_missing:trips.length-knownDistances.length,
    running_s:trips.length&&!knownDurations.length?null:knownDurations.reduce((s,t)=>s+t.duration_s,0),duration_missing:trips.length-knownDurations.length,flagged:trips.filter(t=>t.issues.length).length};
}
export const orderedTrips=trips=>[...trips].sort((a,b)=>(a.start==null)-(b.start==null)||(a.start||0)-(b.start||0)||a.trip_id.localeCompare(b.trip_id));
export function blockSummary(block_id,trips){
  const ordered=orderedTrips(trips),complete=ordered.every(t=>t.duration_s!=null);
  const starts=ordered.filter(t=>t.start!=null).map(t=>t.start),ends=ordered.filter(t=>t.end!=null).map(t=>t.end);
  const start=starts.length?Math.min(...starts):null,end=ends.length?Math.max(...ends):null;
  let frontier=null,gaps=0,overlap=0;
  for(const t of ordered){if(t.duration_s==null)continue;if(frontier!=null){gaps+=Math.max(0,t.start-frontier);overlap+=Math.max(0,Math.min(frontier,t.end)-t.start);}frontier=Math.max(frontier??t.end,t.end);}
  return {...totals(ordered),block_id,routes:[...new Set(ordered.map(t=>t.route_label))].sort(),start,end,span_s:complete&&ordered.length?end-start:null,
    gaps_s:complete?gaps:null,overlap_s:complete?overlap:null,service_ids:[...new Set(ordered.map(t=>t.service_id))].sort()};
}
export function queryTrips(allTrips,{view='blocks',route='',search='',quality='all',sort='distance',offset=0,limit=75}={}){
  const active=allTrips.filter(t=>!t.frequency_template),q=search.trim().toLocaleLowerCase();
  const match=t=>(!route||(route.startsWith('label:')?t.route_label===route.slice(6):t.route_id===route))&&(!q||['trip_id','block_id','trip_headsign','route_label','first_stop_name','last_stop_name'].map(k=>t[k]||'').join(' ').toLocaleLowerCase().includes(q));
  let rows,included;
  if(view==='blocks'){
    const groups=new Map();for(const t of active)if(t.block_id){if(!groups.has(t.block_id))groups.set(t.block_id,[]);groups.get(t.block_id).push(t);}
    let selected=[...groups.values()].filter(ts=>ts.some(match));
    if(quality==='flagged')selected=selected.filter(ts=>ts.some(t=>t.issues.length)||blockSummary(ts[0].block_id,ts).overlap_s);
    rows=selected.map(ts=>blockSummary(ts[0].block_id,ts));included=selected.flat();
  }else{included=active.filter(t=>match(t)&&(view!=='unassigned'||!t.block_id)&&(quality!=='flagged'||t.issues.length));rows=[...included];}
  const id=r=>view==='blocks'?r.block_id:r.trip_id;
  if(sort==='distance')rows.sort((a,b)=>(a.distance_km==null)-(b.distance_km==null)||(b.distance_km||0)-(a.distance_km||0)||id(a).localeCompare(id(b)));
  else if(sort==='start')rows.sort((a,b)=>(a.start==null)-(b.start==null)||(a.start||0)-(b.start||0)||id(a).localeCompare(id(b)));
  else rows.sort((a,b)=>id(a).localeCompare(id(b)));
  return {rows:limit?rows.slice(offset,offset+limit):rows,total:rows.length,totals:totals(included),unassigned_trips:active.filter(t=>!t.block_id).length,frequency_templates_excluded:allTrips.filter(t=>t.frequency_template).length};
}
export function csvText(rows,fields){
 const cell=value=>{if(value==null)return '';if(typeof value==='object')value=JSON.stringify(value);else value=String(value);if(/^[=+@\-\t\r]/.test(value))value="'"+value;return /[",\r\n]/.test(value)?'"'+value.replaceAll('"','""')+'"':value;};
 return '\ufeff'+[fields.join(','),...rows.map(row=>fields.map(f=>cell(row[f])).join(','))].join('\r\n')+'\r\n';
}
