import test from 'node:test';
import assert from 'node:assert/strict';
import {reportPeriod,vehicleHours} from '../web/report-period.mjs';
import {outingTotals,splitDays} from '../web/outing-math.mjs';
import {outingRows,vehicleTotals} from '../web/outings.js';
import {vehicleHistory} from '../web/vehicle-data.mjs';
const epoch=s=>Date.parse(s)/1000;
test('Today follows Ottawa midnight, independently of UTC and daylight saving',()=>{
 assert.deepEqual(reportPeriod('today','','',epoch('2026-12-09T04:59:59Z')),{start:'2026-12-08',end:'2026-12-08'});
 assert.deepEqual(reportPeriod('today','','',epoch('2026-12-09T05:00:00Z')),{start:'2026-12-09',end:'2026-12-09'});
 assert.equal(reportPeriod('today','','',epoch('2026-07-02T03:59:59Z')).start,'2026-07-01');
 assert.equal(reportPeriod('today','','',epoch('2026-07-02T04:00:00Z')).start,'2026-07-02');
 assert.throws(()=>reportPeriod('custom','2026-02-30','2026-03-01'));
 assert.throws(()=>reportPeriod('custom','2026-12-09','2026-12-08'));
});
test('Fleet summaries and per-vehicle totals allocate only selected dates, while overnight periods stay whole',()=>{
 const start=epoch('2026-12-09T04:30:00Z'),end=epoch('2026-12-09T06:00:00Z');
 const outing={outing_id:'overnight',start_at:start,last_seen_at:end,trips:{},days:{'2026-12-08':{shape_km:5,revenue_km:5,observed_s:1200,revenue_s:900,pairs:2},'2026-12-09':{shape_km:10,revenue_km:8,observed_s:3000,revenue_s:2400,pairs:4}}};
 const vehicles=[{vehicle_id:'4001',activity:{outings:[outing]}},{vehicle_id:'4002',activity:{outings:[{...outing,outing_id:'another'}]}}];
 const period=reportPeriod('custom','2026-12-09','2026-12-09'),rows=outingRows(vehicles,{period}),groups=vehicleTotals(rows);
 assert.equal(rows.length,2);assert.equal(rows[0].outing.start_at,start);assert.equal(groups.reduce((n,g)=>n+g.totals.revenue_s,0),4800);
 assert.equal(groups.reduce((n,g)=>n+g.totals.total_km,0),20);assert.equal(groups.reduce((n,g)=>n+g.totals.missing_s,0),1200);
 const both=outingTotals(outing,reportPeriod('custom','2026-12-08','2026-12-09'));assert.equal(both.revenue_s,3300);assert.equal(both.missing_s,1200);assert.equal(both.total_km,15);
 assert.equal(outingRows(vehicles,{period:reportPeriod('custom','2026-12-10','2026-12-10')}).length,0);
 assert.equal(vehicleHours(42*86400+11*3600),(1019).toLocaleString(undefined,{minimumFractionDigits:1,maximumFractionDigits:1}));
});
test('Ottawa spring and fall reporting days use 23 and 25 actual hours',()=>{
 for(const [start,end,date,hours] of [['2026-03-08T05:00:00Z','2026-03-09T04:00:00Z','2026-03-08',23],['2026-11-01T04:00:00Z','2026-11-02T05:00:00Z','2026-11-01',25]]){
  const outing={start_at:epoch(start),last_seen_at:epoch(end),days:{}};assert.equal(outingTotals(outing,{start:date,end:date}).span_s,hours*3600);assert.equal(splitDays(outing.start_at,outing.last_seen_at).length,1);
 }
});
test('Every paginated history request retains both reporting dates',async()=>{
 const urls=[];await vehicleHistory({start:'2026-12-08',end:'2026-12-09'},async url=>{urls.push(new URL(url,'https://test'));return Response.json({configured:true,archived:[],next_cursor:urls.length===1?'next':null});});
 assert.equal(urls.length,2);for(const url of urls){assert.equal(url.searchParams.get('start'),'2026-12-08');assert.equal(url.searchParams.get('end'),'2026-12-09');}
});
