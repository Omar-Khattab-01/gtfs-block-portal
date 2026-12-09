import test from 'node:test';
import assert from 'node:assert/strict';
import {applyVehicleSnapshot} from '../realtime/vehicles.mjs';
import {routeProgress,outingTotals,splitDays,gpsDistance} from '../web/outing-math.mjs';
import {outingRows,vehicleTotals,OutingReport} from '../web/outings.js';
import {excelBytes} from '../web/export.mjs';
import {read} from '../web/xlsx.mjs';
import {tripBucket,routeContext} from '../realtime/route-context.mjs';
const base=Date.parse('2026-12-09T04:50:00Z')/1000;
const profile={distance_km:.3,points:[[45,-75,0],[45.001,-75,.1],[45.001,-74.998,.3]]};
const ctx={key:'T:20261208',trip_id:'T',service_date:'2026-12-08',route_id:'R',block_id:'01-12',scheduled_km:.3,profile};
const bus=(t,lat=45.0002,lon=-75,trip='T')=>({vehicle_id:'0042',vehicle_label:'',trip_id:trip,route_id:'R',start_date:'20261208',relationship:'SCHEDULED',timestamp:t,lat,lon});
function capture(doc,t,records,context=ctx,extra={}){return applyVehicleSnapshot(doc,records,{timestamp:t,received_at:t,stale:false,error:null,...extra},t,new Map(context?[['0042',context]]:[])).document;}
const last=d=>d.vehicles['0042'].activity.outings.at(-1);
test('Hybrid increments count only observed partial route progress, not full scheduled trips or scheduled clocks',()=>{
 let d=capture(null,base,[bus(base)]);assert.equal(outingTotals(last(d)).pairs,0);
 d=capture(d,base+40,[bus(base+40,45.0008)]);
 const t=outingTotals(last(d));assert.ok(Math.abs(t.total_km-.06)<.00001);assert.equal(t.gps_km,0);assert.ok(Math.abs(t.revenue_km-.06)<.00001);assert.equal(t.revenue_s,40);
 assert.ok(t.total_km<ctx.scheduled_km);assert.equal(Object.values(last(d).trips)[0].distance_km,.3);
 const repeated=capture(d,base+40,[]);assert.deepEqual(repeated,d);
 const duplicateGPS=capture(d,base+80,[bus(base+40,45.0008)]);assert.equal(outingTotals(last(duplicateGPS)).total_km,t.total_km);assert.equal(outingTotals(last(duplicateGPS)).missing_s,40);
});
test('GPS fallback is accumulated once and remains unclassified; changing trips does not start a new outing',()=>{
 let d=capture(null,base,[bus(base)],null);
 d=capture(d,base+60,[bus(base+60,45.0008,-75,'OTHER')],null);
 const t=outingTotals(last(d));assert.ok(Math.abs(t.total_km-gpsDistance(bus(base),bus(base+60,45.0008)))<1e-9);assert.equal(t.shape_km,0);assert.equal(t.revenue_km,0);assert.equal(t.revenue_s,0);assert.equal(t.other_s,60);assert.equal(d.vehicles['0042'].activity.outings.length,1);
});
test('Terminal waiting is separate from revenue hours, interior stop dwell is included',()=>{
 let d=capture(null,base,[bus(base,45,-75)]);
 d=capture(d,base+60,[bus(base+60,45,-75)]);assert.equal(outingTotals(last(d)).revenue_s,0);
 d=capture(d,base+120,[bus(base+120,45.001,-74.999)]);assert.equal(outingTotals(last(d)).revenue_s,60);
 d=capture(d,base+180,[bus(base+180,45.001,-74.999)]);assert.equal(outingTotals(last(d)).revenue_s,120);
 d=capture(d,base+240,[bus(base+240,45.001,-74.998)]);
 d=capture(d,base+300,[bus(base+300,45.001,-74.998)]);assert.equal(outingTotals(last(d)).revenue_s,180);assert.equal(outingTotals(last(d)).other_s,120);
});
test('Long GPS gaps, stale measurements and implausible jumps remain unmeasured',()=>{
 let d=capture(null,base,[bus(base)]);
 for(let i=1;i<=3;i++)d=capture(d,base+i*60,[bus(base)]);
 d=capture(d,base+240,[bus(base+240,45.0008)]);
 let t=outingTotals(last(d));assert.equal(t.total_km,0);assert.equal(t.missing_s,240);assert.equal(last(d).gap_count,1);
 d=capture(d,base+300,[bus(base+300,46)]);t=outingTotals(last(d));assert.equal(t.total_km,0);assert.equal(t.missing_s,300);assert.equal(last(d).gap_count,2);
});
test('15 minutes of healthy absence closes at the last sighting and reappearance makes a separate outing',()=>{
 let d=capture(null,base,[bus(base)]);
 for(let i=1;i<15;i++)d=capture(d,base+i*60,[]);
 assert.equal(last(d).end_at,null);
 d=capture(d,base+900,[]);assert.equal(last(d).end_at,base);assert.equal(last(d).closed_at,base+900);
 d=capture(d,base+960,[bus(base+960)]);assert.equal(d.vehicles['0042'].activity.outings.length,2);assert.equal(last(d).start_at,base+960);
 const rows=outingRows([{...d.vehicles['0042'],status:'present',label:'In latest feed'}]);assert.equal(rows.length,2);assert.equal(vehicleTotals(rows).length,1);assert.equal(vehicleTotals(rows)[0].outings,2);
});
test('A short absence stays in one outing and a reappearance at the threshold splits it',()=>{
 let d=capture(null,base,[bus(base)]);
 for(let i=1;i<10;i++)d=capture(d,base+i*60,[]);
 d=capture(d,base+600,[bus(base+600)]);assert.equal(d.vehicles['0042'].activity.outings.length,1);assert.equal(last(d).gap_count,1);
 for(let i=11;i<25;i++)d=capture(d,base+i*60,[]);
 d=capture(d,base+1500,[bus(base+1500)]);assert.equal(d.vehicles['0042'].activity.outings.length,2);
});
test('Feed failures and collector gaps do not create garage-return boundaries or bridge measurements',()=>{
 let d=capture(null,base,[bus(base)]);
 assert.equal(applyVehicleSnapshot(d,[],{timestamp:base+60,received_at:base+60,error:'HTTP 503'},base+60).changed,false);
 d=capture(d,base+120,[bus(base+120,45.0008)],ctx,{last_failure_at:base+60});
 assert.equal(last(d).continuity_uncertain,true);assert.equal(outingTotals(last(d)).observed_s,0);assert.equal(outingTotals(last(d)).missing_s,120);
 d=capture(d,base+1800,[]);assert.equal(last(d).end_at,null);
 d=capture(d,base+1860,[bus(base+1860)]);assert.equal(d.vehicles['0042'].activity.outings.length,1);assert.equal(last(d).end_at,null);
});
test('Overnight outing remains one row; daily distances and hours partition without double counting',()=>{
 const a=Date.parse('2026-12-09T04:59:30Z')/1000;
 let d=capture(null,a,[bus(a)]);d=capture(d,a+60,[bus(a+60,45.0008)]);
 const o=last(d),before=outingTotals(o,'2026-12-08'),after=outingTotals(o,'2026-12-09'),whole=outingTotals(o);
 assert.equal(d.vehicles['0042'].activity.outings.length,1);assert.equal(before.revenue_s,30);assert.equal(after.revenue_s,30);assert.ok(Math.abs(before.total_km+after.total_km-whole.total_km)<1e-12);
 const vehicles=[{...d.vehicles['0042'],status:'present'}];assert.equal(outingRows(vehicles,{date:'2026-12-08'}).length,1);assert.equal(outingRows(vehicles,{date:'2026-12-09'}).length,1);
});
test('Ottawa daily allocation respects 23/25-hour DST dates and actual elapsed seconds',()=>{
 const spring=splitDays(Date.parse('2026-03-08T05:00:00Z')/1000,Date.parse('2026-03-09T04:00:00Z')/1000);
 const fall=splitDays(Date.parse('2026-11-01T04:00:00Z')/1000,Date.parse('2026-11-02T05:00:00Z')/1000);
 assert.deepEqual(spring.map(p=>[p.date,p.seconds]),[['2026-03-08',23*3600]]);assert.deepEqual(fall.map(p=>[p.date,p.seconds]),[['2026-11-01',25*3600]]);
});
test('Off-route and ambiguous looping positions do not produce invented route progress',()=>{
 assert.equal(routeProgress(profile,bus(base,46,-76)),null);
 const loop={distance_km:2,points:[[45,-75,0],[45.001,-75,.1],[45.001,-74.99,1],[45,-75,2]]};assert.equal(routeProgress(loop,bus(base,45,-75)),null);
});
test('Route lookup rejects ambiguous dates, mismatched feed metadata and non-scheduled assignments before fetching',async()=>{
 assert.equal(tripBucket('T'),'43');
 assert.equal(await routeContext(bus(base),{sha256:'bad',hybrid:{path:'/data/test/hybrid/'}}),null);
 assert.equal(await routeContext({...bus(base),relationship:'CANCELED'},{sha256:'a'.repeat(64),hybrid:{path:'/data/test/hybrid/'}}),null);
});
test('Route lookup validates service exceptions, route and trip start while allowing an early observed departure',async()=>{
 const path='/data/test-positive/hybrid/',schedule={sha256:'b'.repeat(64),hybrid:{path},calendar:[],exceptions:[{service_id:'S',date:'20261208',exception_type:'1'}]};
 const loader=async url=>Response.json(url.includes('/trips/')?{T:{route_id:'R',block_id:'01-12',service_id:'S',start:85800,end:87000,distance_km:.3,profile:'c'.repeat(24)}}:profile);
 const r={...bus(base),start_time:'23:50:00'};
 const result=await routeContext(r,schedule,{remaining:36,fetch:loader});assert.equal(result.profile.distance_km,.3);assert.equal(result.block_id,'01-12');
 assert.equal(await routeContext({...r,route_id:'wrong'},schedule,{remaining:36,fetch:loader}),null);
 assert.equal(await routeContext({...r,start_time:'23:51:00'},schedule,{remaining:36,fetch:loader}),null);
 assert.equal(await routeContext(r,{...schedule,hybrid:{path:'/data/test-removed/hybrid/'},exceptions:[{service_id:'S',date:'20261208',exception_type:'2'}]},{remaining:36,fetch:loader}),null);
});
test('Outing exports keep unavailable kilometres blank and retain vehicle/block/outing identifiers as text',()=>{
 const o={start_at:base,last_seen_at:base+60,days:{}},report=new OutingReport(()=>[],()=>null);
 const totals=report.exportTotals(outingTotals(o));assert.equal(totals.estimated_total_km,null);assert.equal(totals.estimated_revenue_km,null);assert.equal(totals.unmeasured_s,60);
 const rows=[{vehicle_id:'0042',block_id:'01-12',outing_id:'0042:1234',...totals}],fields=Object.keys(rows[0]);
 const book=read(excelBytes(rows,fields,'Inferred outings'),{type:'array'}),sheet=book.Sheets['Inferred outings'];assert.equal(sheet.A2.t,'s');assert.equal(sheet.A2.v,'0042');assert.equal(sheet.B2.t,'s');assert.equal(sheet.B2.v,'01-12');assert.equal(sheet.D2,undefined);assert.ok(!fields.includes('feed_sha256'));
});
