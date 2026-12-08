import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {PortalData} from './web/data.js';
const output=resolve(process.argv[2]||'transit_it/dist'),reference=JSON.parse(await readFile('data/transit-it-reference.json','utf8'));
globalThis.location=new URL('http://127.0.0.1:8770');
globalThis.fetch=async path=>{
 const file=resolve(output,'.'+new URL(path,location).pathname);
 if(!file.startsWith(output+'/'))throw Error('Unexpected asset path');
 return new Response(await readFile(file),{status:200});
};
const portal=new PortalData();await portal.initialize();
const close=(a,b)=>{if(a==null||b==null)return a===b;return Math.abs(a-b)<1e-7;};
for(const [date,expected] of Object.entries(reference)){
 const actual=await portal.request(`/api/query?date=${date}&view=blocks&limit=0`);
 for(const field of ['trips','distance_km','distance_missing','running_s','duration_missing','flagged'])if(!close(actual.totals[field],expected.totals[field]))throw Error(`${date}: mismatch in total ${field}`);
 if(actual.total!==expected.total)throw Error('Block count differs');
 const byId=new Map(expected.rows.map(row=>[row.block_id,row]));
 for(const block of actual.rows)for(const field of ['trips','distance_km','distance_missing','running_s','span_s','gaps_s','overlap_s'])if(!close(block[field],byId.get(block.block_id)[field]))throw Error(`${date}: block ${block.block_id} mismatch in ${field}`);
 console.log(`${date}: ${actual.total} blocks and all their distance/time aggregates match Python. Missing distances: ${actual.totals.distance_missing}.`);
}
await portal.day('2026-12-08');const trip=await portal.request('/api/trip?id=30109110');
if(trip.stop_times.length!==34||trip.stop_times[0].shape_dist_traveled!=='0'||trip.stop_times.at(-1).shape_dist_traveled!=='25830.71')throw Error('Trip input drilldown mismatch');
console.log('Trip 30109110: 34 original stop-time inputs and 25.83071 km match.');
