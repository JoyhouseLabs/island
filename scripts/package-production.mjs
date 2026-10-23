// Run from the Island repository after checks/builds. Output contains no .env or user data.
import { mkdir, cp, readdir, symlink, stat, writeFile, readFile, realpath, unlink } from 'node:fs/promises';
import { resolve, relative, join, dirname } from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
const destination=process.argv[2];
if(!destination)throw new Error('Usage: node scripts/package-production.mjs /absolute/new-release-directory');
const root=resolve(destination);
const git=(args)=>execFileSync('git',args,{encoding:'utf8'}).trim();
if(git(['status','--porcelain']) || git(['-C','open','status','--porcelain'])) throw Error('Commit and verify both repositories before packaging');
const privateCommit=git(['rev-parse','HEAD']), publicCommit=git(['-C','open','rev-parse','HEAD']);
if(git(['rev-parse','HEAD:open'])!==publicCommit) throw Error('Public commit differs from the committed submodule pointer');
try{await stat(root);throw new Error('Output must not already exist');}catch(error){if(error.code!=='ENOENT')throw error;}
const run=(command,args)=>{const r=spawnSync(command,args,{stdio:'inherit',env:{...process.env,COPYFILE_DISABLE:'1'}});if(r.status!==0)throw new Error(`${command} failed`);};
run('pnpm',['--filter','@island/api','deploy','--legacy','--prod',join(root,'apps/api')]);
await mkdir(join(root,'scripts'),{recursive:true});
await mkdir(join(root,'packages/database'),{recursive:true});
await cp('packages/database/migrations',join(root,'packages/database/migrations'),{recursive:true});
for(const name of ['migrate.mjs','grant-admin.mjs','activate-production.sh','activate-full-production.sh','activate-credit-production.sh','configure-credit-payment.py','reconcile-credits.mjs','activate-physics-production.sh','configure-physics-production.py','retire-legacy-worlds.mjs','benchmark-physics-release.mjs','smoke-physics-runtime.mjs'])await cp(`scripts/${name}`,join(root,'scripts',name));
await cp('infra/systemd',join(root,'infra/systemd'),{recursive:true});
await mkdir(join(root,'infra/nginx'),{recursive:true});
await cp('infra/nginx/app.joyhouse.chat.conf',join(root,'infra/nginx/app.joyhouse.chat.conf'));
await cp('open/apps/web/dist',join(root,'web'),{recursive:true});
await cp('apps/admin/dist',join(root,'admin'),{recursive:true});
await cp('data/core-assets',join(root,'core-assets'),{recursive:true});
await symlink('apps/api/node_modules',join(root,'node_modules'));
const nodeModules=join(root,'apps/api/node_modules');
// pnpm legacy deploy leaves its self-alias pointing at the source checkout.
const selfAlias=join(nodeModules,'.pnpm/node_modules/@island/api');
try { await unlink(selfAlias); } catch(error) { if(error.code!=='ENOENT') throw error; }
await symlink(relative(dirname(selfAlias),join(root,'apps/api')),selfAlias);
const pgVersions=(await readdir(join(nodeModules,'.pnpm'))).filter(n=>n.startsWith('pg@'));
if(pgVersions.length!==1)throw new Error('Expected exactly one pg runtime package');
await symlink(relative(nodeModules,join(nodeModules,'.pnpm',pgVersions[0],'node_modules/pg')),join(nodeModules,'pg'));
async function verifyLinks(directory) {
  for(const entry of await readdir(directory,{withFileTypes:true})) {
    const path=join(directory,entry.name);
    if(entry.isSymbolicLink()) {
      const target=await realpath(path);
      if(relative(root,target).startsWith('..')) throw Error(`Release dependency escapes its directory: ${path}`);
    } else if(entry.isDirectory()) await verifyLinks(path);
  }
}
await verifyLinks(root);
await mkdir(join(root,'web/source'),{recursive:true});
run('tar',['--no-xattrs','-czf',join(root,'web/source/island-open-20261021.tar.gz'),'--exclude=.git','--exclude=node_modules','--exclude=dist','--exclude=.env*','--exclude=.local','--exclude=test-results','-C','open','.']);
const hash=async path=>createHash('sha256').update(await readFile(path)).digest('hex');
const require=createRequire(await realpath(join(nodeModules,'@island/physics-core/dist/index.js')));
const rapierDir=dirname(require.resolve('@dimforge/rapier3d-compat'));
const migrationNames=(await readdir('packages/database/migrations')).filter(n=>n.endsWith('.sql')).sort();
const migrations=Object.fromEntries(await Promise.all(migrationNames.map(async n=>[n,await hash(join(root,'packages/database/migrations',n))])));
await writeFile(join(root,'RELEASE.json'),JSON.stringify({createdAt:new Date().toISOString(),node:'22.23.3',privateCommit,publicCommit,lockSha256:await hash('pnpm-lock.yaml'),rapier:'0.19.2',wasmSha256:await hash(join(rapierDir,'rapier_wasm3d_bg.wasm')),schemaVersion:4,physicsVersion:'1.0.0',physicsMaxRooms:2,migrations,clientSource:'/source/island-open-20261021.tar.gz',clientSourceSha256:await hash(join(root,'web/source/island-open-20261021.tar.gz'))},null,2));
console.log('Prepared runtime and Web release:',root);
