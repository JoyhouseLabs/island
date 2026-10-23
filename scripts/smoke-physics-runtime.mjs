// Exercise only in-memory packaged workers. No authentication or database writes.
import {PhysicsWorkerClient} from '../apps/api/dist/physics/worker-client.js';
import {createPhysicsScene,physicsSceneDefinitions} from '../apps/api/node_modules/@island/physics-core/dist/index.js';
const worker=new PhysicsWorkerClient({frame(){},fault(id,error){console.error(id,error.message)}});
try {
  for(const {key} of physicsSceneDefinitions) {
    await worker.request({type:'create',roomId:key,scene:createPhysicsScene(key),epoch:'release-smoke',layoutRevision:1});
    await worker.request({type:'close',roomId:key});
  }
  console.log(JSON.stringify({packagedWorkerTemplatesPassed:physicsSceneDefinitions.length}));
} finally {await worker.dispose();}
