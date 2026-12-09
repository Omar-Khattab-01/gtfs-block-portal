// Synthetic before/after main-thread CPU in Node, not a Cloudflare CPU guarantee.
// Run with Node 22: node transit_it/realtime/benchmark.mjs
import {build} from 'esbuild';
import {execFileSync} from 'node:child_process';
import {readFile,writeFile,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {resolve,relative,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {applyVehicleSnapshot} from './vehicles.mjs';
import {shard} from './feed.mjs';
import {tripBucket} from './route-context.mjs';
import {hotVehicleSQL} from './history-storage.mjs';
import {DatabaseSync} from 'node:sqlite';
const projectionDB=new DatabaseSync(':memory:'),project=projectionDB.prepare('SELECT '+hotVehicleSQL('?1','1')+' AS state');
const modeArg=process.argv.find(x=>x.startsWith('--mode='));
if(!modeArg){const results=['before','after'].map(mode=>JSON.parse(execFileSync(process.execPath,['--expose-gc',new URL(import.meta.url).pathname,'--mode='+mode],{encoding:'utf8',maxBuffer:4*1024*1024})));console.log(JSON.stringify({note:'Node main-thread CPU, synthetic data; garbage collection before each measurement; separate processes, not Cloudflare CPU limits',results},null,2));process.exit(0);}
const root=resolve(new URL('../..',import.meta.url).pathname),directory=await mkdtemp(join(tmpdir(),'route-block-cpu-'));
const now=Math.floor(Date.now()/1000),date=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Toronto',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(now*1000));
const sha='a'.repeat(64),schedule={sha256:sha,calendar:[],exceptions:[{service_id:'S',date:date.replaceAll('-',''),exception_type:'1'}],hybrid:{path:'/data/synthetic/hybrid/'}};
const points=Array.from({length:1722},(_,i)=>[45+i*.00006,-75+Math.sin(i/60)*.004,i*39.99/1721]);
const profile=JSON.stringify({distance_km:39.99,points});
const records=Array.from({length:535},(_,i)=>({vehicle_id:String(4000+i),vehicle_label:String(4000+i),trip_id:'T'+i,route_id:'R',start_date:date.replaceAll('-',''),start_time:'03:00:00',relationship:'SCHEDULED',timestamp:now-1,lat:points[100+i%1200][0],lon:points[100+i%1200][1]}));
const grouped=Array.from({length:16},()=>[]);for(const r of records)grouped[shard(r.vehicle_id)].push(r);
const buckets=grouped.map(rows=>{
 const previous=applyVehicleSnapshot(null,rows.map(r=>({...r,timestamp:now-61})),{timestamp:now-61,received_at:now-61},now-61).document;
 for(const r of rows){const s=previous.vehicles[r.vehicle_id],o=s.activity.outings[0],key=JSON.stringify([sha,date,r.trip_id,10800]);
  s.activity.last_observation.progress={km:1,timestamp:now-61,key};
  o.trail=Array.from({length:96},(_,i)=>[now-6000+i*60,45+i*.0001,-75,'gps',{from:[now-6060+i*60,45,-75]}]);
  o.visits=Array.from({length:12},(_,i)=>({visit_id:r.vehicle_id+':'+i,key:'historic'+i,trip_id:'OLD'+i,first_at:now-8000+i*500,last_at:now-7600+i*500,end_at:now-7600+i*500,paths:[{method:'gps',points:Array.from({length:25},(_,j)=>[now-8000+i*500+j*20,45+j*.00001,-75+j*.00001])}]}));
 }return JSON.stringify(previous);
});
const oldFeed=JSON.stringify({kind:'vp',timestamp:now-1,received_at:now,records,schedule,schedule_sha256:sha}),metadata=JSON.stringify({kind:'vp',timestamp:now-1,received_at:now,schedule:{...schedule,hybrid:{...schedule.hybrid,trip_buckets:4096}},schedule_sha256:sha});
const assetBodies=[256,4096].map(count=>{const indexes=new Map();for(const r of records){const key=tripBucket(r.trip_id,count);if(!indexes.has(key)){const index={};for(let i=0;i<Math.ceil(112680/count);i++)index['OTHER'+i]={route_id:'R',block_id:'01-12',service_id:'S',start:10800,end:12000,distance_km:39.99,frequency_template:false,profile:'c'.repeat(24)};indexes.set(key,index);}indexes.get(key)[r.trip_id]={route_id:'R',block_id:'01-12',service_id:'S',start:10800,end:12000,distance_km:39.99,frequency_template:false,profile:(Number(r.trip_id.slice(1))+1).toString(16).padStart(24,'0'),...(count===4096?{matcher:1}:{})};}return new Map([...indexes].map(([key,value])=>[key,JSON.stringify(value)]));});
const packs=JSON.parse(execFileSync('python3',['-c',"import json,sys; from transit_it.hybrid_assets import matcher_packs; print(json.dumps(matcher_packs(json.load(sys.stdin)),separators=(',',':')))"],{cwd:root,input:profile,encoding:'utf8',maxBuffer:32*1024*1024}));const matcherBodies=new Map(packs.map((p,i)=>[i.toString(16),JSON.stringify(p)]));
async function bundle(before){
 const out=await build({entryPoints:[join(root,'transit_it/realtime/collector.js')],bundle:true,write:false,format:'esm',target:'es2022',plugins:before?[{name:'baseline',setup(b){b.onLoad({filter:/\.(mjs|js)$/},async args=>({contents:execFileSync('git',['show','045c2dc:'+relative(root,args.path)],{cwd:root,encoding:'utf8'}),loader:'js'}));}}]:[]});
 const path=join(directory,before?'before.mjs':'after.mjs');await writeFile(path,out.outputFiles[0].text);return path;
}
function fixture(part,before,module){let reads=0,writes=0,assetBytes=0;const leaves=[];let queue=Promise.resolve();const previous=JSON.parse(buckets[part]),{vehicles,...stateMetadata}=previous,stateJSON=new Map(Object.entries(vehicles).map(([id,v])=>[id,before?JSON.stringify(v):project.get(JSON.stringify(v)).state]));
 const env={DB:{prepare(sql){let args=[];return {bind(...values){args=values;return this;},async first(){reads++;
  if(sql.includes("json_remove(payload,'$.vehicles')"))return {metadata:JSON.stringify(stateMetadata),ids:JSON.stringify(Object.keys(vehicles))};
  if(sql.includes('json_group_object'))return {vehicles:'{'+JSON.parse(sql.includes('json_group_object(i.value')?args[0]:args[1]).filter(id=>stateJSON.has(id)).map(id=>JSON.stringify(id)+':'+stateJSON.get(id)).join(',')+'}'};
  if(sql.includes('json_remove(payload'))return {metadata,records:JSON.stringify(grouped[part])};
  if(sql.includes("WHERE id='feed:vp'"))return {payload:oldFeed};
  if(sql.includes('rt_profiles'))return {payload:profile,updated_at:now};return null;},
  async all(){reads++;return {results:[{bucket:part,payload:buckets[part]}]};},async run(){writes++;return {};}};},async batch(statements){writes+=statements.length;return [];}},
 ROUTE_ASSETS:{async fetch(request){const url=String(request.url||request),key=url.split('/').at(-1).replace('.json','');let body;if(url.includes('/matchers/'))body=matcherBodies.get(key)||'{}';else if(url.includes('/profiles/'))body=profile;else body=assetBodies[before?0:1].get(key)||'{}';assetBytes+=body.length;return new Response(body);}}};
 if(!before)env.SLICES={fetch:(url,init)=>{const task=queue.then(async()=>{const start=process.threadCpuUsage(),response=await module.vehicleSlice(new Request(url,init),env),body=await response.text(),delta=process.threadCpuUsage(start);leaves.push((delta.user+delta.system)/1000);return new Response(body,{status:response.status});});queue=task.catch(()=>{});return task;}};
 return {env,stats:()=>({reads,writes,assetBytes,leaves})};
}
try{
 const mode=modeArg.endsWith('before')?0:1,path=await bundle(mode===0),results=[];
 {
  const cold=[],warm=[],leafCold=[],leafWarm=[],io=[],module=await import(pathToFileURL(path).href),worker=module.default;
  for(let part=0;part<16;part++){
   for(let iteration=0;iteration<4;iteration++){
    const {env,stats}=fixture(part,mode===0,module);globalThis.gc?.();const start=process.threadCpuUsage();
    const response=await worker.fetch(new Request('https://collector.internal/vehicles?partition='+part,{method:'POST'}),env);
    await response.text();const elapsed=process.threadCpuUsage(start),ms=(elapsed.user+elapsed.system)/1000;
    if(response.status!==200)throw Error('Synthetic collector failed: '+response.status);
    const details=stats();(iteration===0?cold:warm).push(ms-details.leaves.reduce((a,b)=>a+b,0));(iteration===0?leafCold:leafWarm).push(...details.leaves);io.push(details);
   }
  }
  const summary=values=>{const sorted=[...values].sort((a,b)=>a-b);return {median_ms:+sorted[Math.floor(sorted.length*.5)].toFixed(2),p95_ms:+sorted[Math.floor(sorted.length*.95)].toFixed(2),max_ms:+sorted.at(-1).toFixed(2)};};
  results.push({version:mode===0?'before 045c2dc':'after',cold:summary(cold),warm:summary(warm),...(mode===1?{slice_cold:summary(leafCold),slice_warm:summary(leafWarm)}:{}),mean_asset_bytes:Math.round(io.reduce((n,r)=>n+r.assetBytes,0)/io.length),mean_sql_mutations:io.reduce((n,r)=>n+r.writes,0)/io.length});
 }
 console.log(JSON.stringify({runtime:process.version,synthetic_vehicles:records.length,vertices_per_profile:points.length,history_bucket_bytes:{min:Math.min(...buckets.map(s=>s.length)),max:Math.max(...buckets.map(s=>s.length))},results},null,2));
}finally{await rm(directory,{recursive:true,force:true});}
