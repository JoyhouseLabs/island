// Public checks only: never create users, sessions, rooms, orders or saved game data.
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import WebSocket from 'ws';
const release=process.argv[2];
if(!release) throw Error('Pass the verified local release directory');
const manifest=JSON.parse(await readFile(`${release}/RELEASE.json`,'utf8'));
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const game='https://app.joyhouse.chat';
for(const origin of [game,'https://joy-admin.joyhouse.chat']) {
  const response=await fetch(origin+'/api/physics/config');
  assert.equal(response.status,200);
  assert.equal(response.headers.get('cache-control'),'no-store');
  const config=await response.json();
  assert.equal(config.enabled,true);assert.equal(config.maintenance,false);
  assert.equal(config.maxRooms,manifest.physicsMaxRooms);
  assert.equal(config.schemaVersion,manifest.schemaVersion);
  assert.equal(config.physicsVersion,manifest.physicsVersion);
  assert.equal(config.scenes.length,15);
  assert.equal((await fetch(origin+'/api/physics/worlds')).status,401);
}
const index=await readFile(`${release}/web/index.html`,'utf8');
for(const route of ['/island','/forest','/garden','/library','/dinosaur','/worlds','/physics/online']) {
  const response=await fetch(game+route);assert.equal(response.status,200);assert.equal(await response.text(),index);
}
const chunks=(await readdir(`${release}/web/assets`)).filter(n=>/^(Online|Physics|KnowledgeCard|AccountBackpack|PublishedPlace|index).*\.js$/.test(n));
assert.ok(chunks.length>=5);
for(const chunk of chunks) {
  const response=await fetch(`${game}/assets/${chunk}`);
  assert.equal(response.status,200);assert.match(response.headers.get('content-type'),/javascript/);
  assert.equal(hash(Buffer.from(await response.arrayBuffer())),hash(await readFile(`${release}/web/assets/${chunk}`)));
}
const retired=await fetch(game+'/api/worlds',{method:'POST',headers:{Origin:game,'Content-Type':'application/json'},body:'{}'});
assert.equal(retired.status,409);assert.equal((await retired.json()).error.code,'WORLD_UPGRADE_REQUIRED');
const source=await fetch(game+manifest.clientSource);
assert.equal(source.status,200);assert.equal(hash(Buffer.from(await source.arrayBuffer())),manifest.clientSourceSha256);
await new Promise((resolve,reject)=>{
  const socket=new WebSocket(game.replace('https:','wss:')+'/api/physics/scenes/00000000-0000-4000-8000-000000000000/socket',{origin:game,handshakeTimeout:10000});
  const timer=setTimeout(()=>{socket.terminate();reject(Error('Physics WebSocket timeout'));},12000);
  socket.on('error',e=>{clearTimeout(timer);reject(e)});
  socket.on('close',code=>{clearTimeout(timer);try{assert.equal(code,4401);resolve()}catch(e){reject(e)}});
});
console.log(JSON.stringify({physics:true,maxRooms:manifest.physicsMaxRooms,templates:15,verifiedLazyChunks:chunks.length,legacyWritesRetired:true,anonymousSocketRejected:true,publicCommit:manifest.publicCommit}));
