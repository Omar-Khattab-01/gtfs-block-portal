import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import worker from '../scheduler/worker.js';
test('Cloudflare scheduler uses daily 00:05 UTC and exposes a read-only health response',async()=>{
 const config=JSON.parse(await readFile(new URL('../scheduler/wrangler.jsonc',import.meta.url),'utf8'));
 assert.deepEqual(config.triggers.crons,['5 0 * * *']);
 assert.equal((await (await worker.fetch()).json()).timezone,'UTC');
});
test('Scheduled handler posts to the private Cloudflare build hook and rejects failures',async()=>{
 const original=globalThis.fetch;let called;
 try{
  globalThis.fetch=async(url,options)=>{called={url,options};return new Response('{}',{status:200});};
  await worker.scheduled({}, {CLOUDFLARE_DEPLOY_HOOK:'https://api.cloudflare.com/client/v4/pages/webhooks/deploy_hooks/test'});
  assert.equal(called.options.method,'POST');assert.equal(called.options.redirect,'manual');
  await assert.rejects(()=>worker.scheduled({},{}));
  globalThis.fetch=async()=>new Response('fail',{status:500});
  await assert.rejects(()=>worker.scheduled({},{CLOUDFLARE_DEPLOY_HOOK:'https://api.cloudflare.com/client/v4/pages/webhooks/deploy_hooks/test'}));
 }finally{globalThis.fetch=original;}
});
