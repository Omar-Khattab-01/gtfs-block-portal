import test from 'node:test';
import assert from 'node:assert/strict';
import {clipProfile,capturedTrace,drawTrace,vehicleMatches} from '../web/trace.mjs';
import {vehicleHistory} from '../web/vehicle-data.mjs';
import {tripHistory,outingTrace} from '../web/history-model.mjs';
import {retainedOutings,tripProgress,historyExportRows} from '../web/vehicle-history.js';
import {applyVehicleSnapshot} from '../realtime/vehicles.mjs';
import {outingRows} from '../web/outings.js';
const profile={distance_km:.3,points:[[45,-75,0],[45.001,-75,.1],[45.001,-74.998,.3]]};
const profileKey='v1:'+ 'a'.repeat(64)+':'+ 'b'.repeat(24);
const start=Date.parse('2026-12-09T04:59:00Z')/1000;
const context={key:'schedule:T',trip_id:'T',service_date:'2026-12-08',route_id:'R',block_id:'01-12',scheduled_km:.3,profile_key:profileKey,profile};
const bus=(time,lat,lon=-75,trip='T')=>({vehicle_id:'4001',vehicle_label:'4001',trip_id:trip,route_id:'R',start_date:'20261208',relationship:'SCHEDULED',timestamp:time,lat,lon});
const capture=(previous,t,records,ctx=context)=>applyVehicleSnapshot(previous,records,{timestamp:t,received_at:t,stale:false,error:null},t,new Map(ctx?[['4001',ctx]]:[])).document;
const last=d=>d.vehicles['4001'].activity.outings.at(-1);
test('Blue trace interpolates only the observed curved GTFS section, excluding full-trip remainder',()=>{
 const points=clipProfile(profile,.05,.2);
 assert.deepEqual(points,[[45.0005,-75],[45.001,-75],[45.001,-74.999]]);
 assert.equal(clipProfile(profile,.2,.05).length,0);assert.equal(clipProfile(profile,-.1,.2).length,0);
 assert.equal(clipProfile({points:[[45,-75,1],[45,-74,0]]},0,1).length,0);
});
test('Map draws clipped blue sections and orange fallback separately; gaps and missing profiles are never bridged',async()=>{
 const trail=[[1,45,-75,'start'],[61,45.001,-75,'shape',{from:[1,45,-75],profile_key:profileKey,from_km:.05,to_km:.2}],[301,45.1,-75,'gap'],[361,45.101,-75,'gps',{from:[301,45.1,-75]}]];
 const trace=capturedTrace(trail);assert.equal(trace.paths.length,2);
 const drawn=[];globalThis.L={polyline:(points,style)=>({addTo:()=>drawn.push({points,style})})};
 try{const r=await drawTrace({},[...trace.paths,{method:'shape',profile_key:'missing',from_km:.1,to_km:.2}],{profileLoader:async key=>{if(key==='missing')throw Error();return profile;}});
 assert.equal(r.unavailable,1);assert.equal(drawn.length,2);assert.equal(drawn[0].style.color,'#146db5');assert.equal(drawn[0].points.length,3);assert.equal(drawn[1].style.color,'#b66c16');assert.deepEqual(drawn[1].points,[[45.1,-75],[45.101,-75]]);
 }finally{delete globalThis.L;}
});
test('Bus prefix search matches displayed bus numbers only and retains every matching row',()=>{
 const vehicles=Array.from({length:125},(_,i)=>({vehicle_id:String(i<75?4000+i:2400+i),status:'present',activity:{outings:[{outing_id:String(i),start_at:start,last_seen_at:start,trips:{x:{trip_id:'4',block_id:'4'}}}]}}));
 assert.equal(outingRows(vehicles,{search:'4'}).length,75);assert.equal(vehicleMatches({vehicle_id:'2400',trip_id:'4'},'4'),false);
 assert.equal(vehicleMatches({vehicle_id:'internal-1',vehicle_label:'4001'},'4'),true);assert.equal(vehicleMatches({vehicle_id:'4001',vehicle_label:'2400'},'4'),false);
});
test('History loader follows all cursor pages, preserving first-page state and exact filters',async()=>{
 const calls=[];const result=await vehicleHistory({vehicle:'0042',date:'2026-12-09'},async url=>{calls.push(new URL(url,'https://test'));return Response.json({configured:true,meta:{vp:{timestamp:1}},shards:calls.length===1?[{vehicles:{}}]:[],archived:[{outing:{outing_id:'a'}},...(calls.length===2?[{outing:{outing_id:'b'}}]:[])],next_cursor:calls.length===1?'cursor1':null});});
 assert.equal(result.archived.length,2);assert.equal(result.shards.length,1);assert.equal(result.history_pages,2);assert.equal(result.history_limited,false);
 assert.ok(calls.every(u=>u.searchParams.get('vehicle')==='0042'&&u.searchParams.get('date')==='2026-12-09'));assert.equal(calls[1].searchParams.get('cursor'),'cursor1');
 await assert.rejects(vehicleHistory({},async()=>Response.json({configured:true,next_cursor:'same'})),/did not advance/);
});
test('Overnight trip visits retain partial progress, separate assignments and disconnect reporting gaps',()=>{
 let d=capture(null,start,[bus(start,45.0002)]);d=capture(d,start+60,[bus(start+60,45.0008)]);
 d=capture(d,start+120,[bus(start+120,45.001,-74.999)]);
 let visits=tripHistory(last(d));assert.equal(visits.length,1);assert.equal(visits[0].paths.length,1);assert.ok(Math.abs(visits[0].paths[0].from_km-.02)<1e-7);assert.ok(Math.abs(visits[0].paths[0].to_km-.2)<1e-7);assert.equal(visits[0].observed_s,120);assert.ok(Math.abs(tripProgress(visits[0])-66.6666667)<1e-4);
 for(let t=180;t<=300;t+=60)d=capture(d,start+t,[bus(start+120,45.001,-74.999)]);
 d=capture(d,start+360,[bus(start+360,45.001,-74.9984)]);
 visits=tripHistory(last(d));assert.equal(visits[0].paths.length,1);assert.equal(visits[0].gap_count,1);
 const other={...context,key:'schedule:U',trip_id:'U'};d=capture(d,start+420,[bus(start+420,45.0002,-75,'U')],other);d=capture(d,start+480,[bus(start+480,45.0008,-75,'U')],other);
 visits=tripHistory(last(d));assert.equal(visits.length,2);assert.equal(visits[0].end_at,start+360);assert.equal(visits[1].observed_s,60);assert.equal(visits[1].paths.length,1);assert.equal(d.vehicles['4001'].activity.outings.length,1);
 const rows=historyExportRows([last(d)],d.vehicles['4001']);assert.equal(rows.length,2);assert.equal(rows[0].block_id,'01-12');assert.ok(!Object.keys(rows[0]).includes('feed_sha256'));
});
test('Legacy aggregates survive migration once and history combines retained dates without duplicate outings',async()=>{
 let d=capture(null,start,[bus(start,45.0002)]);d=capture(d,start+60,[bus(start+60,45.0008)]);
 const old=last(d);delete old.visits;delete old.prior_trip_history;delete old.prior_trace;delete d.vehicles['4001'].activity.last_observation.visit_key;
 d=capture(d,start+120,[bus(start+120,45.001,-74.999)]);const o=last(d);assert.equal(o.prior_trip_history.length,1);assert.equal(tripHistory(o).length,2);assert.equal(o.prior_trip_history[0].legacy,true);
 d=capture(d,start+180,[bus(start+180,45.001,-74.9985)]);assert.equal(last(d).prior_trip_history.length,1);
 const prior={...last(d),outing_id:'earlier',start_at:start-86400,last_seen_at:start-86000};
 const result=retainedOutings({shards:[d],archived:[{vehicle_id:'4001',outing:last(d)},{vehicle_id:'4001',outing:prior}]},'4001');assert.equal(result.outings.length,2);assert.equal(result.outings[1].outing_id,'earlier');
 const trace=await outingTrace(last(d),{});assert.ok(trace.paths.length>0);
});
test('Cold route lookups share one bounded budget across static assets and D1 profile reads/writes',async()=>{
 const {routeContext}=await import('../realtime/route-context.mjs');let calls=0;
 const records=Array.from({length:30},(_,i)=>({trip_id:'budget-'+i,route_id:'R',start_date:'20261208',relationship:'SCHEDULED'}));
 const trips=Object.fromEntries(records.map((r,i)=>[r.trip_id,{route_id:'R',service_id:'S',start:0,distance_km:.3,profile:i.toString(16).padStart(24,'0')}]));
 const schedule={sha256:'d'.repeat(64),hybrid:{path:'/data/budget-history/hybrid/'},calendar:[],exceptions:[{service_id:'S',date:'20261208',exception_type:'1'}]};
 const budget={remaining:36,readProfile:async()=>{calls++;return null;},saveProfile:async()=>{calls++;},fetch:async url=>{calls++;return Response.json(url.includes('/trips/')?trips:profile);}};
 for(const r of records)await routeContext(r,schedule,budget);
 assert.ok(calls<=36);assert.equal(calls,36);
});
