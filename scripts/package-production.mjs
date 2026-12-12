// Run from the Island repository after checks/builds. Output contains no .env or user data.
import { mkdir, cp, readdir, symlink, stat, writeFile } from 'node:fs/promises';
import { resolve, relative, join } from 'node:path';
import { spawnSync } from 'node:child_process';
const destination=process.argv[2];
if(!destination)throw new Error('Usage: node scripts/package-production.mjs /absolute/new-release-directory');
const root=resolve(destination);
try{await stat(root);throw new Error('Output must not already exist');}catch(error){if(error.code!=='ENOENT')throw error;}
const run=(command,args)=>{const r=spawnSync(command,args,{stdio:'inherit',env:{...process.env,COPYFILE_DISABLE:'1'}});if(r.status!==0)throw new Error(`${command} failed`);};
run('pnpm',['--filter','@island/api','deploy','--legacy','--prod',join(root,'apps/api')]);
await mkdir(join(root,'scripts'),{recursive:true});
await mkdir(join(root,'packages/database'),{recursive:true});
await cp('packages/database/migrations',join(root,'packages/database/migrations'),{recursive:true});
for(const name of ['migrate.mjs','prepare-guided-pages.mjs','index-guided-pdf.mjs','grant-admin.mjs','activate-production.sh','activate-full-production.sh','activate-credit-production.sh','configure-credit-payment.py','reconcile-credits.mjs','set-password.mjs','publish-starter-study.mjs'])await cp(`scripts/${name}`,join(root,'scripts',name));
await cp('infra/systemd',join(root,'infra/systemd'),{recursive:true});
await mkdir(join(root,'infra/nginx'),{recursive:true});
await cp('infra/nginx/app.joyhouse.chat.conf',join(root,'infra/nginx/app.joyhouse.chat.conf'));
await cp('open/apps/web/dist',join(root,'web'),{recursive:true});
await cp('apps/admin/dist',join(root,'admin'),{recursive:true});
await cp('data/core-assets',join(root,'core-assets'),{recursive:true});
await symlink('apps/api/node_modules',join(root,'node_modules'));
const nodeModules=join(root,'apps/api/node_modules');
const pgVersions=(await readdir(join(nodeModules,'.pnpm'))).filter(n=>n.startsWith('pg@'));
if(pgVersions.length!==1)throw new Error('Expected exactly one pg runtime package');
await symlink(relative(nodeModules,join(nodeModules,'.pnpm',pgVersions[0],'node_modules/pg')),join(nodeModules,'pg'));
await mkdir(join(root,'web/source'),{recursive:true});
run('tar',['--no-xattrs','-czf',join(root,'web/source/island-open-20261021.tar.gz'),'--exclude=.git','--exclude=node_modules','--exclude=dist','--exclude=.env*','--exclude=.local','--exclude=test-results','-C','open','.']);
await writeFile(join(root,'RELEASE.json'),JSON.stringify({createdAt:new Date().toISOString(),node:'22.23.3',clientSource:'/source/island-open-20261021.tar.gz'},null,2));
console.log('Prepared runtime and Web release:',root);
