// Read-only smoke check. Never bypass TLS and never create fake production users.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import WebSocket from 'ws';
const origin = process.env.ISLAND_ORIGIN ?? 'https://island.joyhouse.chat';
for (const path of ['/', '/island', '/garden', '/library']) {
  const r=await fetch(origin+path);assert.equal(r.status,200);assert.match(r.headers.get('content-type'),/text\/html/);
  const html=await r.text();assert.match(html,/<div id="root">/);console.log('SPA route OK:',path);
}
const health=await (await fetch(origin+'/api/health')).json();assert.equal(health.status,'ok');
const config=await (await fetch(origin+'/api/auth/config')).json();assert.equal(config.development,false);assert.equal(config.joyhouse,true);
assert.equal((await fetch(origin+'/api/auth/development',{method:'POST',headers:{'Content-Type':'application/json',Origin:origin},body:'{"name":"demo"}'})).status,404);
assert.equal((await fetch(origin+'/api/worlds')).status,401);
assert.equal((await fetch(origin+'/api/auth/joyhouse/callback?code=invalid')).status,400);
assert.equal((await fetch(origin+'/assets/missing-smoke-test.js')).status,404);
const manifest=await (await fetch(origin+'/api/content/core')).json();
for (const asset of manifest.assets) {
  const r=await fetch(origin+asset.url);assert.equal(r.status,200);
  const b=Buffer.from(await r.arrayBuffer());assert.equal(b.length,asset.bytes);assert.equal(createHash('sha256').update(b).digest('hex'),asset.sha256);
}
console.log('Auth disabled-dev, protected worlds, missing assets and all core hashes OK');
await new Promise((resolve,reject)=>{
  const socket=new WebSocket(origin.replace('https:','wss:')+'/api/presence',{origin,handshakeTimeout:10000});
  const timer=setTimeout(()=>{socket.terminate();reject(new Error('WebSocket smoke timeout'));},12000);
  socket.on('error',reject);
  socket.on('close',(code)=>{clearTimeout(timer);try{assert.equal(code,4401);console.log('WebSocket upgrade OK; anonymous session correctly rejected');resolve();}catch(e){reject(e);}});
});
