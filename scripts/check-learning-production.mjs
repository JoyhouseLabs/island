// Public deployment checks only: no fabricated accounts or writes to user saves.
// Speech probe sends one fixed, non-personal greeting to the configured provider.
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
const speech=await fetch(game+'/api/tutor/speech',{method:'POST',headers:{Origin:game,'Content-Type':'application/json'},body:JSON.stringify({text:'你好，欢迎来到心灵家园。'}),signal:AbortSignal.timeout(60000)});
assert.ok(speech.ok,`Speech HTTP ${speech.status}`);assert.match(speech.headers.get('content-type'),/audio\/wav/);
const audio=Buffer.from(await speech.arrayBuffer());assert.equal(audio.subarray(0,4).toString(),'RIFF');assert.ok(audio.length>1000);
const form=new FormData();form.append('audio',new Blob([audio],{type:'audio/wav'}),'greeting.wav');
const asr=await fetch(game+'/api/tutor/asr',{method:'POST',headers:{Origin:game},body:form,signal:AbortSignal.timeout(60000)});
assert.ok(asr.ok,`ASR HTTP ${asr.status}`);const result=await asr.json();assert.match(result.text,/你好/);
console.log('Live TTS → ASR round trip:',audio.length,'bytes;',result.text);
console.log('Learning enabled; anonymous catalog/admin denied; untrusted admin origin denied.');
