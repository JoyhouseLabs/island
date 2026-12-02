// Run with: node --env-file-if-exists=.env scripts/check-admin-browser.mjs
// Uses only the explicitly named test database; never production identities.
import assert from 'node:assert/strict';
import {chromium,expect} from '@playwright/test';
import {createRequire} from 'node:module';
const {createServer}=await import(createRequire(new URL('../apps/admin/package.json',import.meta.url)).resolve('vite'));
const pg=createRequire(new URL('../packages/database/package.json',import.meta.url))('pg');
import {createApplication} from '../apps/api/dist/app.js';
const databaseUrl=process.env.TEST_DATABASE_URL;
if(!databaseUrl || !new URL(databaseUrl).pathname.endsWith('_test'))throw Error('Explicit test database required');
const origin='http://127.0.0.1:5194';
const app=await createApplication({databaseUrl,origin,origins:[origin],adminOrigins:[origin],adminSubjects:['admin_browser_check'],production:false,devAuth:true,emailAuth:{smtp:null,from:''},host:'127.0.0.1',port:3108,websiteId:'',websiteSecret:'',h5Id:'',h5Secret:'',platformId:''});
await app.listen(3108,'127.0.0.1');
const vite=await createServer({root:new URL('../apps/admin/',import.meta.url).pathname,configFile:false,server:{host:'127.0.0.1',port:5194,strictPort:true,proxy:{'/api':{target:'http://127.0.0.1:3108',configure(proxy){proxy.on('proxyReq',(req,incoming)=>{if(!incoming.headers.origin && incoming.headers['sec-fetch-site']==='same-origin' && ['GET','HEAD'].includes(incoming.method))req.setHeader('Origin',origin);});}}}}});
await vite.listen();
const browser=await chromium.launch({channel:'chrome',headless:true});
try {
 const context=await browser.newContext({viewport:{width:1360,height:900}}), page=await context.newPage(),errors=[];
 page.on('pageerror',e=>{errors.push(e.message);console.error('PAGE ERROR:',e.message);});
 await page.goto(origin);
 await expect(page.getByRole('heading',{name:'心灵家园 · 管理台'})).toBeVisible();
 await page.getByLabel('开发账号').fill('admin_browser_check');
 await page.getByRole('button',{name:'登录',exact:true}).click();
 await expect(page.getByRole('heading',{name:'总览',exact:true})).toBeVisible();
 assert.equal(await page.evaluate(async()=>(await fetch('/api/admin/overview')).status),200);
 for(const [label,heading] of [['书籍','书籍'],['动物','动物'],['场景','场景'],['素材库','素材库'],['岛屿配置','岛屿配置']]) {
  await page.getByRole('navigation').getByRole('link',{name:label,exact:true}).click();
  await expect(page.locator('.page-head h2')).toContainText(heading);
 }
 await page.goto(origin+'/island');
 await expect(page.getByRole('heading',{name:'总览',exact:true})).toBeVisible();
 await page.screenshot({path:'.local/admin-authenticated-desktop.png'});
 await page.getByRole('button',{name:'退出',exact:true}).click();
 await page.getByLabel('开发账号').fill('admin_regular_check');
 await page.getByRole('button',{name:'登录',exact:true}).click();
 await expect(page.getByRole('heading',{name:'还没有管理员权限'})).toBeVisible();
 assert.equal(await page.evaluate(async()=>(await fetch('/api/admin/overview')).status),403);
 await page.getByRole('button',{name:'退出登录',exact:true}).click();
 await expect(page.getByRole('heading',{name:'心灵家园 · 管理台'})).toBeVisible();
 // Production login rendering: central OAuth enabled, local development login disabled.
 await page.route('**/api/auth/config',route=>route.fulfill({json:{development:false,website:false,h5:false,joyhouse:true}}));
 await page.reload();
 await expect(page.getByRole('link',{name:'微信登录（快捷 / 扫码）'})).toHaveAttribute('href','/api/auth/joyhouse/start');
 await expect(page.getByRole('link',{name:'微信内授权登录'})).toHaveAttribute('href','/api/auth/joyhouse/start?mode=h5');
 await expect(page.getByLabel('开发账号')).toHaveCount(0);
 await page.setViewportSize({width:390,height:844});
 await page.screenshot({path:'.local/admin-login-mobile.png'});
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 // Email sign-in: a wrong password is said where it was typed, and an email
 // account that has been granted admin gets in.
 await page.unroute('**/api/auth/config');
 await page.goto(origin+'/login');
 await expect(page.getByLabel('邮箱')).toBeVisible();
 await page.screenshot({path:'.local/admin-login-email-mobile.png'});
 await page.setViewportSize({width:1360,height:900});
 await page.screenshot({path:'.local/admin-login-email-desktop.png'});
 await page.getByLabel('邮箱').fill(`nobody_${Date.now()}@island.test`);
 await page.getByLabel('密码').fill('not the password');
 await page.getByRole('button',{name:'用邮箱登录'}).click();
 await expect(page.getByRole('alert')).toHaveText('邮箱或密码不对。');
 const email=`admin_browser_${Date.now()}@island.test`;
 const registered=await page.request.post(origin+'/api/auth/email/register',{headers:{origin},data:{email,password:'a browser check'}});
 assert.equal(registered.status(),201);
 // The console has no way to grant admin, by design; granting is the script an operator runs.
 const db=new pg.Pool({connectionString:databaseUrl});
 await db.query("UPDATE users SET role='admin' WHERE id=$1",[(await registered.json()).id]);
 await db.end();
 await page.getByLabel('邮箱').fill(email);
 await page.getByLabel('密码').fill('a browser check');
 await page.getByRole('button',{name:'用邮箱登录'}).click();
 await expect(page.getByRole('heading',{name:'总览',exact:true})).toBeVisible();
 assert.equal(await page.evaluate(async()=>(await fetch('/api/admin/overview')).status),200);
 await page.getByRole('button',{name:'退出',exact:true}).click();
 await expect(page.getByRole('heading',{name:'心灵家园 · 管理台'})).toBeVisible();
 assert.equal((await page.request.get(origin+'/api/auth/me')).status(),401);
 assert.deepEqual(errors,[]);
 console.log('PASS administrator routes, same-origin GET permissions, callback landing, normal-user denial, production login buttons, mobile login and email sign-in.');
}finally{await browser.close();await vite.close();await app.close();}
