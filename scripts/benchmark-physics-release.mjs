// Headless benchmark of the packaged Linux runtime. No database or network writes.
import {performance} from 'node:perf_hooks';
import {cpus,platform,arch} from 'node:os';
import {writeFile} from 'node:fs/promises';
import {createPhysicsScene,officialPhysicsObjects} from '../apps/api/node_modules/@island/physics-core/dist/index.js';
import {PhysicsRoom} from '../apps/api/node_modules/@island/physics-core/dist/room.js';
const scene=createPhysicsScene('island');
const box=officialPhysicsObjects().find(d=>d.id==='core:box');
if (!scene.definitions.some(d=>d.id===box.id)) scene.definitions.push(box);
let id=0;
const uuid=()=>`00000000-0000-4000-9000-${String(++id).padStart(12,'0')}`;
for(let i=0;i<32;i++) scene.objects.push({id:uuid(),definitionId:box.id,definitionVersion:box.version,position:{x:(i%8)*1.3-4,y:12+Math.floor(i/8),z:12+Math.floor(i/8)*1.3},rotation:{x:0,y:0,z:0,w:1}});
let staticCount=scene.terrain.length+scene.objects.reduce((n,o)=>{const d=scene.definitions.find(d=>d.id===o.definitionId&&d.version===o.definitionVersion);return n+(d.bodyType==='dynamic'?0:d.parts.length)},0);
for(const count of [4,1]) {
  const definition={...box,id:`core:release-static-${count}`,name:'容量夹具',bodyType:'fixed',abilities:[],parts:Array.from({length:count},(_,i)=>({...box.parts[0],id:`part-${i}`,position:{x:(i%2)*1.2,y:0,z:Math.floor(i/2)*1.2}}))};
  scene.definitions.push(definition);
  while(staticCount+count<=4096) {
    scene.objects.push({id:uuid(),definitionId:definition.id,definitionVersion:definition.version,position:{x:-70+(id%40)*3,y:0,z:30+Math.floor(id/40)*3},rotation:{x:0,y:0,z:0,w:1}});
    staticCount+=count;
  }
}
const results=[];
for(const count of [1,2]) {
  const rooms=[];
  try {
    for(let i=0;i<count;i++) {
      const room=await PhysicsRoom.create(scene,`release-${i}`,1);
      for(let j=0;j<4;j++) room.join(`p${j}`,true);
      rooms.push(room);
    }
    const times=[];let bytes=0,frames=0;
    for(let tick=0;tick<720;tick++) {
      const start=performance.now();
      for(const room of rooms) {
        if(tick%60===0) for(const body of room.runtime.bodies.values()) if(body.isDynamic()) body.applyImpulse({x:0.1,y:0.3,z:0},true);
        if(tick%4===0) for(let j=0;j<4;j++) room.command(`p${j}`,{type:'input',layoutRevision:1,sequence:tick/4+1,x:Math.sin(tick/60+j),z:Math.cos(tick/60+j),jump:tick%120===0,yaw:0});
        room.step();
        if(tick%4===0) {const size=Buffer.byteLength(JSON.stringify(room.frame()));if(tick>=120){bytes+=size;frames++;}}
      }
      if(tick>=120) times.push(performance.now()-start);
    }
    times.sort((a,b)=>a-b);
    results.push({rooms:count,playersPerRoom:4,dynamicBodiesPerRoom:32,staticPartsPerRoom:staticCount,p95Ms:times[Math.floor(times.length*.95)],p99Ms:times[Math.floor(times.length*.99)],maxMs:times.at(-1),estimatedBytesPerClientSecond:bytes/frames*15,rss:process.memoryUsage().rss});
  } finally {rooms.forEach(r=>r.dispose());}
}
const output={at:new Date().toISOString(),node:process.version,platform:platform(),arch:arch(),cpu:cpus()[0].model,scope:'Packaged core, main island terrain + 4096 static parts + 32 single-part boxes + four players; includes input and JSON frames. Excludes database, actual network, browser rendering and maximum compound/behavior budgets.',results};
if(process.argv[2]) await writeFile(process.argv[2],JSON.stringify(output,null,2)+'\n');
console.log(JSON.stringify(output,null,2));
