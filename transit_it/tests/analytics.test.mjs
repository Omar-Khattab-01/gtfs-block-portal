import test from 'node:test';
import assert from 'node:assert/strict';
import {activeServices,blockSummary,totals,queryTrips,csvText} from '../web/analytics.mjs';
import {onRequest} from '../functions/api/refresh.js';
const t=(id,route,start,end,extra={})=>({trip_id:id,block_id:'B',service_id:'weekday',route_id:route,route_label:route,trip_headsign:'Downtown',first_stop_name:'First',last_stop_name:'Last',frequency_template:false,distance_km:2,start,end,duration_s:end-start,issues:[],...extra});
const calendar=[{service_id:'weekday',monday:'1',tuesday:'1',wednesday:'1',thursday:'1',friday:'1',saturday:'0',sunday:'0',start_date:'20261201',end_date:'20261231'}];
test('Calendar uses service date, applies additions/removals and rejects rollover dates',()=>{
 const ex=[{service_id:'weekday',date:'20261208',exception_type:'2'},{service_id:'holiday',date:'20261208',exception_type:'1'}];
 assert.deepEqual([...activeServices(calendar,ex,'2026-12-08')],['holiday']);assert.equal(activeServices(calendar,[],'2026-12-06').size,0);
 assert.throws(()=>activeServices(calendar,[],'2026-02-31'));assert.throws(()=>activeServices(calendar,[],'invalid'));
});
test('Whole-block route/search selection retains other routes and supports 24+ times',()=>{
 const trips=[t('a','1',85800,87000),t('b','2',87600,89400)];
 const q=queryTrips(trips,{route:'label:2',search:'b'});assert.equal(q.total,1);assert.equal(q.totals.distance_km,4);assert.equal(q.rows[0].running_s,3000);assert.equal(q.rows[0].span_s,3600);assert.equal(q.rows[0].gaps_s,600);
});
test('Nested overlap, gaps, and running span remain distinct',()=>{
 const b=blockSummary('B',[t('c','1',90,110),t('b','1',20,30),t('a','1',0,100)]);
 assert.equal(b.running_s,130);assert.equal(b.span_s,110);assert.equal(b.gaps_s,0);assert.equal(b.overlap_s,20);
});
test('Unknown distances and durations remain unavailable and aggregates are partial',()=>{
 const bad=t('bad','1',0,1,{distance_km:null,duration_s:null,issues:['missing']});
 assert.equal(totals([bad]).distance_km,null);assert.equal(totals([bad]).running_s,null);
 const b=blockSummary('B',[bad,t('good','1',10,30)]);assert.equal(b.distance_km,2);assert.equal(b.distance_missing,1);assert.equal(b.duration_missing,1);assert.equal(b.span_s,null);assert.equal(b.gaps_s,null);
});
test('Unassigned trips are separate and frequency templates are excluded',()=>{
 const trips=[t('assigned','1',0,10),t('none','1',20,30,{block_id:''}),t('frequency','1',40,50,{frequency_template:true})];
 const blocks=queryTrips(trips);assert.equal(blocks.total,1);assert.equal(blocks.totals.trips,1);assert.equal(blocks.unassigned_trips,1);assert.equal(blocks.frequency_templates_excluded,1);
 assert.equal(queryTrips(trips,{view:'unassigned'}).rows[0].trip_id,'none');
});
test('CSV retains null cells, quotes lists/text, and escapes formula-like identifiers',()=>{
 const csv=csvText([{id:'=bad',distance:null,routes:['1','2'],note:'a,"b"'}],['id','distance','routes','note']);
 assert.ok(csv.includes("'=bad,,"));assert.ok(csv.includes('"a,""b"""'));assert.ok(csv.startsWith('\ufeff'));
});
test('Retired visitor endpoint never invokes a deployment hook, even with prior owner credentials',async()=>{
 const original=globalThis.fetch;let calls=0;
 try{
  globalThis.fetch=async()=>{calls++;throw Error('No upstream requests allowed');};
  for(const method of ['GET','POST','PUT']){
   const response=await onRequest({request:new Request('https://example.pages.dev/api/refresh',{method,headers:{Origin:'https://example.pages.dev','X-Portal-Request':'1',Authorization:'Bearer '+'a'.repeat(40)}}),env:{PORTAL_REFRESH_KEY:'a'.repeat(40),CLOUDFLARE_DEPLOY_HOOK:'https://api.cloudflare.com/client/v4/pages/webhooks/deploy_hooks/unused'}});
   assert.equal(response.status,410);assert.equal(response.headers.get('Cache-Control'),'no-store');
  }
  assert.equal(calls,0);
 }finally{globalThis.fetch=original;}
});
