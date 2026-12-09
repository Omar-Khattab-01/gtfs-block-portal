import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeFeed,mergeObservation,reachedBoundary,serviceDate,shard} from '../realtime/feed.mjs';
import {instanceMatches,serviceSeconds,scheduledProgress,calibratePath,positionProgress,rangeDistance} from '../web/live-math.mjs';
import {onRequest} from '../functions/api/live.js';
const sha='a'.repeat(64),now=1800000000;
const observation=(extra={})=>({trip_id:'T',start_date:'20270115',start_time:'23:50:00',schedule_sha256:sha,route_id:'R',vehicle_id:'V',timestamp:now,sequence:null,status:'IN_TRANSIT_TO',lat:45,lon:-75,odometer:null,...extra});
test('Actual OC Transpo .NET presence flags do not turn absent odometers or stop sequences into zero',()=>{
 const doc={Header:{GtfsRealtimeVersion:'2.0',Timestamp:now},Entity:[{Vehicle:{Trip:{TripId:'T',StartDate:'20270115',StartTime:'23:50:00'},Vehicle:{Id:'V'},Timestamp:now,HasTimestamp:true,CurrentStopSequence:0,HasCurrentStopSequence:false,CurrentStatus:2,HasCurrentStatus:false,Position:{Latitude:45,HasLatitude:true,Longitude:-75,HasLongitude:true,Odometer:0,HasOdometer:false}}}]};
 const r=normalizeFeed(doc,'vp',now).records[0];assert.equal(r.sequence,null);assert.equal(r.odometer,null);assert.equal(r.lat,45);assert.equal(r.status,'IN_TRANSIT_TO');
 assert.throws(()=>normalizeFeed({...doc,Header:{...doc.Header,Incrementality:1}},'vp',now));
});
test('GPS observations start with unknown distance; gaps, vehicle swaps, duplicates and jumps are not joined',()=>{
 const a=mergeObservation(null,observation(),now);assert.equal(a.gps_m,null);assert.equal(a.observed_s,0);
 const b=mergeObservation(a,observation({timestamp:now+60,lat:45.001}),now+60);assert.ok(Math.abs(b.gps_m-111.1949)<0.1);assert.equal(b.gps_s,60);assert.equal(b.gps_pairs,1);assert.equal(a.last.lat,45);
 const gap=mergeObservation(b,observation({timestamp:now+400,lat:46}),now+400);assert.equal(gap.gps_m,b.gps_m);assert.equal(gap.gaps,1);
 const swap=mergeObservation(b,observation({timestamp:now+120,vehicle_id:'OTHER',lat:45.1}),now+120);assert.equal(swap.gps_m,b.gps_m);assert.equal(swap.vehicle_changes,1);
 const jump=mergeObservation(b,observation({timestamp:now+120,lat:50}),now+120);assert.equal(jump.gps_m,b.gps_m);assert.equal(jump.gps_jump,true);
 assert.equal(mergeObservation(b,observation({timestamp:now+60,lat:50}),now+120).observations,b.observations);
});
test('Reported odometer differences are separate from GPS estimates and reject resets',()=>{
 const a=mergeObservation(null,observation({odometer:5000}),now),b=mergeObservation(a,observation({timestamp:now+60,odometer:5600,lat:45.001}),now+60);
 assert.equal(b.odometer_m,600);assert.notEqual(b.gps_m,b.odometer_m);
 const reset=mergeObservation(b,observation({timestamp:now+120,odometer:100}),now+120);assert.equal(reset.odometer_m,600);assert.equal(reset.odometer_discontinuity,true);
});
test('Service-instance joins require date, schedule fingerprint, route, start time and a scheduled trip',()=>{
 const trip={trip_id:'T',route_id:'R',start:85800,frequency_template:false};
 const state={...observation(),last:observation()};assert.equal(instanceMatches(state,trip,'2027-01-15',sha),true);
 for(const changed of [{start_date:'20270116'},{schedule_sha256:'b'.repeat(64)},{start_time:'00:10:00'},{last:observation({route_id:'OTHER'})}])assert.equal(instanceMatches({...state,...changed},trip,'2027-01-15',sha),false);
 assert.equal(instanceMatches(state,{...trip,frequency_template:true},'2027-01-15',sha),false);
 assert.equal(serviceSeconds('2027-01-15',Date.parse('2027-01-16T05:30:00Z')),88200);
 assert.equal(serviceDate('20270231'),null);assert.equal(serviceDate('20270115'),'2027-01-15');assert.ok(shard('T')>=0&&shard('T')<16);
});
test('Schedule progress and GPS route projection respect nonzero first distance and unavailable geometry',()=>{
 const trip={trip_id:'T',distance_km:2,duration_s:1200,start:85800,end:87000,stop_progress:[[2,500,'A',85800,85800],[10,2500,'B',87000,87000]]};
 assert.equal(scheduledProgress(trip,86400,'meters'),1);
 const entry={trip,shape:[[45,-75],[45.01,-75]],stops:[{stop_lat:45,stop_lon:-75,shape_dist_traveled:500},{stop_lat:45.01,stop_lon:-75,shape_dist_traveled:2500}]};
 const calibrated=calibratePath(entry,'meters');assert.ok(Math.abs(positionProgress(calibrated,{lat:45.005,lon:-75}).km-1)<0.001);
 assert.equal(positionProgress(calibrated,{lat:46,lon:-75}).km,null);assert.equal(calibratePath({...entry,trip:{...trip,distance_km:null}},'meters'),null);
 const loop={...calibrated,shape:[[45,-75],[45.01,-75],[45,-75]]};assert.equal(positionProgress(loop,{lat:45.002,lon:-75}).km,null);
 assert.equal(reachedBoundary(observation({sequence:10,status:'IN_TRANSIT_TO'})),9.5);
 assert.equal(rangeDistance({ranges:[[2,10]]},trip,'meters'),2);assert.equal(rangeDistance({ranges:[[2,11]]},trip,'meters'),null);
});
test('Trip updates remain predictions and cancellation reports, with header fallback only for TU timestamps',()=>{
 const feed={header:{gtfs_realtime_version:'2.0',timestamp:now},entity:[{trip_update:{trip:{trip_id:'T',start_date:'20270115',schedule_relationship:'CANCELED'},stop_time_update:[{stop_sequence:10,arrival:{time:now+60,delay:45}}]}}]};
 const r=normalizeFeed(feed,'tu',now).records[0];assert.equal(r.relationship,'CANCELED');assert.equal(r.timestamp_basis,'feed_header');assert.equal(r.delay_s,45);assert.equal(r.next_stop.time,now+60);assert.equal(r.gps_m,undefined);
});
test('Pages live gateway is read-only, validates dates and does not disclose missing secrets',async()=>{
 const r=await onRequest({request:new Request('https://example.pages.dev/api/live?date=2027-01-15'),env:{}});assert.equal(r.status,503);assert.equal((await r.json()).configured,false);
 assert.equal((await onRequest({request:new Request('https://example.pages.dev/api/live?date=bad'),env:{}})).status,400);
 assert.equal((await onRequest({request:new Request('https://example.pages.dev/api/live?date=2027-01-15',{method:'POST'}),env:{}})).status,405);
});
