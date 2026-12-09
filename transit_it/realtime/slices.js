import {vehicleSlice} from './collector.js';
import {collectRemainingVehicles} from './worker.js';
import {failureReason} from './failure.mjs';
export default {
 async scheduled(event,env){await collectRemainingVehicles(env,Math.floor(event.scheduledTime/1000));},
 async fetch(request,env){
  if(request.method!=='POST'||new URL(request.url).pathname!=='/slice')return new Response('Private processor',{status:405});
  try{return await vehicleSlice(request,env);}catch(error){console.error('Vehicle slice failed:',failureReason(error));return Response.json({error:'Vehicle slice failed; previous history retained'},{status:503});}
 }
};
