import test from 'node:test';
import assert from 'node:assert/strict';
import {applyVehicleSnapshot,calendarDate} from '../realtime/vehicles.mjs';
import {visibility,elapsed} from '../web/vehicle-status.mjs';
import {onRequest} from '../functions/api/vehicles.js';
const feed=t=>({timestamp:t,received_at:t,stale:false,error:null});
const bus=(id,t,trip='')=>({vehicle_id:id,vehicle_label:id==='B'?'6723':'',trip_id:trip,timestamp:t,lat:45,lon:-75});
test('Vehicle presence includes unassigned records, counts IDs once and ignores duplicate snapshots',()=>{
 const now=Date.parse('2026-12-09T04:50:00Z')/1000;
 const first=applyVehicleSnapshot(null,[bus('B',now-60),bus('B',now),bus('C',now)],feed(now),now);
 assert.deepEqual(Object.keys(first.document.vehicles),['B','C']);assert.equal(first.document.vehicles.B.last.timestamp,now);assert.equal(first.document.vehicles.B.vehicle_label,'6723');
 assert.equal(first.document.vehicles.B.last.trip_id,'');assert.equal(first.document.vehicles.B.present,true);
 const duplicate=applyVehicleSnapshot(first.document,[],feed(now),now+60);assert.equal(duplicate.changed,false);assert.equal(duplicate.document.vehicles.B.present,true);
});
test('Absence and reappearance use source snapshots without claiming a garage return or ending an outing',()=>{
 const now=Date.parse('2026-12-09T04:50:00Z')/1000;
 let document=applyVehicleSnapshot(null,[bus('B',now,'T1')],feed(now),now).document;
 document=applyVehicleSnapshot(document,[],feed(now+60),now+60).document;
 assert.equal(document.vehicles.B.present,false);assert.equal(document.vehicles.B.absent_since,now+60);assert.equal(document.vehicles.B.last_seen_at,now);
 const state=visibility(document.vehicles.B,document.snapshot_at,feed(now+60),now+90);assert.equal(state.status,'absent');assert.equal(state.last_seen_age_s,90);assert.equal(state.absence_s,30);
 document=applyVehicleSnapshot(document,[],feed(now+120),now+120).document;assert.equal(document.vehicles.B.absent_since,now+60);
 document=applyVehicleSnapshot(document,[bus('B',now+180,'T2')],feed(now+180),now+180).document;
 assert.equal(document.vehicles.B.present,true);assert.equal(document.vehicles.B.first_seen_at,now);assert.equal(document.vehicles.B.absent_since,null);assert.equal(document.vehicles.B.last.trip_id,'T2');assert.equal(document.vehicles.B.ended_at,undefined);
});
test('Stale/error/regressing feeds do not make vehicles absent; stale GPS can still be present in a fresh feed',()=>{
 const now=Date.parse('2026-12-09T04:50:00Z')/1000;
 const original=applyVehicleSnapshot(null,[bus('B',now-900)],feed(now),now).document;
 assert.equal(visibility(original.vehicles.B,now,feed(now),now).status,'present');assert.equal(visibility(original.vehicles.B,now,feed(now),now).position_fresh,false);
 for(const broken of [{...feed(now+60),error:'HTTP 503'},{...feed(now+60),stale:true},feed(now-60)])assert.equal(applyVehicleSnapshot(original,[],broken,now+60).changed,false);
 assert.equal(visibility(original.vehicles.B,now,{...feed(now),error:'HTTP 503'},now+30).status,'unknown');
 assert.equal(visibility(original.vehicles.B,now,feed(now),now+121).status,'unknown');
 assert.equal(visibility(original.vehicles.B,now-60,feed(now),now).status,'unknown');
});
test('Vehicle identity survives midnight and trip/service-day changes with separate Ottawa daily counts',()=>{
 const before=Date.parse('2026-12-09T04:59:00Z')/1000,after=before+120;
 assert.equal(calendarDate(before),'2026-12-08');assert.equal(calendarDate(after),'2026-12-09');
 let document=applyVehicleSnapshot(null,[{...bus('B',before,'old'),start_date:'20261208'}],feed(before),before).document;
 document=applyVehicleSnapshot(document,[{...bus('B',after,'new'),start_date:'20261209'}],feed(after),after).document;
 assert.equal(Object.keys(document.vehicles).length,1);assert.equal(document.vehicles.B.first_seen_at,before);assert.deepEqual(document.vehicles.B.seen_dates,['2026-12-08','2026-12-09']);
 document=applyVehicleSnapshot(document,[bus('B',after+60)],feed(after+60),after+60).document;assert.equal(document.vehicles.B.seen_dates.length,2);
});
test('Vehicle retention keeps seven Ottawa calendar dates and safe identifier keys',()=>{
 const now=Date.parse('2026-12-09T17:00:00Z')/1000;
 const old={snapshot_at:now-60,vehicles:{A:{vehicle_id:'A',last_seen_at:now-7*86400,seen_dates:['2026-12-02']},B:{vehicle_id:'B',first_seen_at:now-10*86400,last_seen_at:now-6*86400,seen_dates:['2026-12-02','2026-12-03']}}};
 const {document}=applyVehicleSnapshot(old,[bus('__proto__',now)],feed(now),now);
 assert.equal(document.vehicles.A,undefined);assert.deepEqual(document.vehicles.B.seen_dates,['2026-12-03']);assert.equal(Object.hasOwn(document.vehicles,'__proto__'),true);assert.equal(Object.getPrototypeOf(document.vehicles),null);
 assert.equal(elapsed(0),'0s');assert.equal(elapsed(3660),'1h 01m');assert.equal(elapsed(90000),'1d 1h');
});
test('Vehicle gateway remains read-only and enforces the approved upstream',async()=>{
 assert.equal((await onRequest({request:new Request('https://portal.test/api/vehicles',{method:'POST'}),env:{}})).status,405);
 const response=await onRequest({request:new Request('https://portal.test/api/vehicles'),env:{LIVE_WORKER_URL:'https://unrelated.test'}});assert.equal(response.status,503);
 assert.equal((await onRequest({request:new Request('https://portal.test/api/vehicles?date=2026-02-31'),env:{}})).status,400);
});
