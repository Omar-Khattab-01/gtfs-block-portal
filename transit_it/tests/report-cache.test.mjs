import test from 'node:test';
import assert from 'node:assert/strict';
import {reportCache,storeReport} from '../realtime/worker.js';
test('Public reports reuse bodies only for the same period, cursor, vehicle and both dispatcher stamps',async()=>{
 let stamp='collection:1|vehicle_collection:1',versionReads=0;const bodies=new Map(),pending=[];
 const env={DB:{prepare:()=>({first:async()=>{versionReads++;return {stamp,n:2};}})}},ctx={waitUntil:p=>pending.push(p)},cache={match:async k=>bodies.get(k.url)?.clone(),put:async(k,r)=>{bodies.set(k.url,r);}};
 const request=new Request('https://api.test/vehicles'),selection={start:'2026-12-09',end:'2026-12-09'};
 const first=await reportCache(request,env,ctx,selection,cache);assert.equal(first.hit,null);
 const response=storeReport(first,Response.json({configured:true,server_time:10}));assert.equal(response.headers.get('X-Report-Cache'),'miss');await Promise.all(pending);
 const second=await reportCache(request,env,ctx,selection,cache);assert.equal(second.hit.headers.get('X-Report-Cache'),'hit');assert.equal((await second.hit.json()).server_time,10);assert.equal(versionReads,2);
 for(const change of [{end:'2026-12-10'},{vehicle:'4001'},{cursor:'next'},{date:'2026-12-09'}])assert.equal((await reportCache(request,env,ctx,{...selection,...change},cache)).hit,null);
 stamp='collection:2|vehicle_collection:1';assert.equal((await reportCache(request,env,ctx,selection,cache)).hit,null);
 storeReport(await reportCache(request,env,ctx,selection,cache),Response.json({server_time:20}));await Promise.all(pending);
 stamp='collection:2|vehicle_collection:2';assert.equal((await reportCache(request,env,ctx,selection,cache)).hit,null,'The second dispatcher must invalidate a first-half snapshot');
});
test('Cache failure, missing dispatch metadata and credentials bypass the shared cache',async()=>{
 const ctx={waitUntil:()=>{}},env={DB:{prepare:()=>({first:async()=>({stamp:'a',n:1})})}},cache={match:async()=>{throw Error('unavailable');}};
 assert.equal(await reportCache(new Request('https://api.test/vehicles'),env,ctx,{},cache),null);
 env.DB.prepare=()=>({first:async()=>({stamp:'a',n:2})});assert.equal(await reportCache(new Request('https://api.test/vehicles'),env,ctx,{},cache),null);
 env.DB.prepare=()=>{throw Error('Credentials must bypass database and shared cache');};
 for(const header of ['Authorization','Cookie'])assert.equal(await reportCache(new Request('https://api.test/vehicles',{headers:{[header]:'private'}}),env,ctx,{},cache),null);
 const error=Response.json({error:'unavailable'},{status:503});assert.equal(storeReport({},error),error);
});
