// Public deployment checks only: no fabricated accounts or writes to user saves.
// Paid voice production checks do not send audio or access an account wallet.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
const game=process.env.ISLAND_ORIGIN ?? 'https://island.joyhouse.chat', admin='https://joy-admin.joyhouse.chat';
const hash=b=>createHash('sha256').update(b).digest('hex');
for(const [origin,local,paths] of [[game,'open/apps/web/dist',['/learn','/learn/lessons/geometry-01-solids','/dinosaur','/dinosaur/explore']],[admin,'apps/admin/dist',['/lessons','/lessons/new']]]){
  const index=await readFile(`${local}/index.html`,'utf8');
  for(const path of paths){const r=await fetch(origin+path);assert.equal(r.status,200);assert.equal(await r.text(),index);console.log('Current SPA:',origin+path);}
  for(const match of index.matchAll(/(?:src|href)="(\/assets\/[^\"]+)"/g)){const path=match[1];const r=await fetch(origin+path);assert.equal(r.status,200);assert.equal(hash(Buffer.from(await r.arrayBuffer())),hash(await readFile(local+path)));console.log('Entry asset hash:',path);}
  const auth=await (await fetch(origin+'/api/auth/config')).json();assert.equal(auth.development,false);assert.equal(auth.joyhouse,true);
  const status=await (await fetch(origin+'/api/tutor/status')).json();assert.equal(status.asr,true);assert.equal(status.speech,true);console.log('Production auth and speech flags OK:',origin);
}
const capabilities=await (await fetch(game+'/api/capabilities')).json();assert.equal(capabilities.features.learning,true);
assert.equal((await fetch(game+'/api/learning/catalog')).status,401);
assert.equal((await fetch(admin+'/api/admin/lessons',{headers:{Origin:admin}})).status,401);
assert.equal((await fetch(admin+'/api/admin/lessons',{headers:{Origin:'https://untrusted.invalid'}})).status,403);
assert.equal((await fetch(game+'/api/voice-chat/quote')).status,401);
for(const path of ['/api/tutor/asr','/api/tutor/speech']){
  assert.equal((await fetch(game+path,{method:'POST',headers:{Origin:game}})).status,404);
}
console.log('Anonymous learning and voice access denied; legacy generic audio routes retired.');
