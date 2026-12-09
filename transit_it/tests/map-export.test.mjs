import test from 'node:test';
import assert from 'node:assert/strict';
import {read} from '../web/xlsx.mjs';
import {excelBytes} from '../web/export.mjs';
import {segments,located,stopPaths} from '../web/map-data.mjs';
test('Excel exports retain date-like, zero-padded and long IDs as actual text cells',()=>{
 const ids=['03-01','12-05','000123','12345678901234567890','=HYPERLINK("https://example.org")'];
 const bytes=excelBytes(ids.map(id=>({block_id:id,trip_id:'00042',route_id:'01',distance_km:12.34,missing:null})),['block_id','trip_id','route_id','distance_km','missing']);
 const sheet=read(bytes,{type:'array'}).Sheets['Scheduled service'];
 ids.forEach((id,i)=>{assert.equal(sheet[`A${i+2}`].t,'s');assert.equal(sheet[`A${i+2}`].v,id);assert.equal(sheet[`A${i+2}`].f,undefined);});
 assert.equal(sheet.B2.v,'00042');assert.equal(sheet.C2.v,'01');assert.equal(sheet.D2.t,'n');assert.equal(sheet.D2.v,12.34);assert.equal(sheet.E2,undefined);
});
test('Map segment distances subtract successive schedule values, including nonzero first distance',()=>{
 const stops=[500,1152.56,2500].map(shape_dist_traveled=>({shape_dist_traveled:String(shape_dist_traveled)}));
 const deltas=segments(stops,'meters',2);assert.equal(deltas[0],null);assert.ok(Math.abs(deltas[1]-0.65256)<1e-12);assert.ok(Math.abs(deltas[2]-1.34744)<1e-12);
 const km=segments(stops,'kilometers',2000);assert.ok(Math.abs(km[1]-652.56)<1e-10);assert.ok(Math.abs(km[2]-1347.44)<1e-10);
 assert.deepEqual(segments(stops,'meters',null),[null,null,null]);
 assert.deepEqual(segments(stops,'unknown',2),[null,null,null]);
});
test('Map never invents distances for invalid or missing values or connects over missing coordinates',()=>{
 assert.deepEqual(segments([{shape_dist_traveled:'20'},{shape_dist_traveled:'10'},{shape_dist_traveled:''}],'meters',1),[null,null,null]);
 const p=(lat,lon)=>({stop_lat:lat,stop_lon:lon});
 assert.equal(located(p(null,null)),false);assert.equal(located(p('45','-75')),false);assert.equal(located(p(91,0)),false);assert.equal(located(p(0,0)),true);
 assert.deepEqual(stopPaths([p(45,-75),p(46,-75),p(null,null),p(47,-75),p(48,-75)]),[[[45,-75],[46,-75]],[[47,-75],[48,-75]]]);
});
