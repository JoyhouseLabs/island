import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import pg from 'pg';
import { createApplication } from '../dist/app.js';
import { migrateTestDatabase } from '../../../scripts/migrate-test-database.mjs';

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl || !new URL(databaseUrl).pathname.endsWith('_test')) throw new Error('Explicit _test database required');
const pool = new pg.Pool({connectionString: databaseUrl});
const appOrigin = 'https://island.test';
const clientId = 'island-test';
const grants = new Map();
let exchanges = 0, app, http, central, gatewayLocation = '', providerLocation = '';
const authorizationRequests = [];
const hash = value => createHash('sha256').update(value).digest('hex');
const subject = `test_${randomUUID()}`;
const start = async () => {
  const r = await http.inject({method:'GET',url:'/api/auth/joyhouse/start?mode=scan'});
  assert.equal(r.statusCode,302);
  const u = new URL(r.headers.location);
  assert.equal(u.pathname,'/oauth/authorize');
  assert.equal(u.searchParams.get('client_id'),clientId);
  assert.equal(u.searchParams.get('redirect_uri'),`${appOrigin}/api/auth/joyhouse/callback`);
  assert.equal(u.searchParams.get('code_challenge_method'),'S256');
  assert.match(r.headers['set-cookie'],/HttpOnly/);
  assert.match(r.headers['set-cookie'],/Secure/);
  assert.match(r.headers['set-cookie'],/SameSite=Lax/);
  assert.doesNotMatch(r.headers['set-cookie'],/Domain=/);
  return {state:u.searchParams.get('state'),challenge:u.searchParams.get('code_challenge'),cookie:r.headers['set-cookie'].split(';')[0]};
};
const callback = (attempt, params={}) => http.inject({method:'GET',url:`/api/auth/joyhouse/callback?${new URLSearchParams({state:attempt.state,...params})}`,headers:{cookie:attempt.cookie}});
const grant = (attempt, account={user_id:subject,display_name:'云端旅人',role:'admin',status:'active'}) => {
  const code = randomUUID(); grants.set(code,{challenge:attempt.challenge,account}); return code;
};
before(async()=>{
  // Shared idempotent migration ledger, so this suite runs against the same
  // persistent *_test database as the other integration suites.
  await migrateTestDatabase(pool);
  central=createServer(async(req,res)=>{
    if (req.url.startsWith('/api/v1/wechat/gw/scan?')) {
      const location = providerLocation || `https://open.weixin.qq.com/connect/qrconnect?${new URLSearchParams({
        appid:'wx0123456789abcdef',scope:'snsapi_login',response_type:'code',
        redirect_uri:'https://legacy-auth.test/api/v1/wechat/open/callback',state:'gateway_transaction_state',
      })}#wechat_redirect`;
      res.writeHead(307,{Location:location}).end();return;
    }
    if (req.url.startsWith('/oauth/authorize?')) {
      const u = new URL(req.url,'http://central.test'); authorizationRequests.push(u);
      const location = gatewayLocation || `http://127.0.0.1:${central.address().port}/api/v1/wechat/gw/scan?${new URLSearchParams({origin:`http://127.0.0.1:${central.address().port}`,state:randomUUID()})}`;
      res.writeHead(307,{Location:location}).end();return;
    }
    assert.equal(req.url,'/oauth/token');
    assert.equal(req.method,'POST');
    let raw='';for await (const c of req) raw+=c;
    const body=JSON.parse(raw);exchanges++;
    const saved=grants.get(body.code);grants.delete(body.code);
    if(!saved || body.client_id!==clientId || body.grant_type!=='authorization_code' || body.redirect_uri!==`${appOrigin}/api/auth/joyhouse/callback` || createHash('sha256').update(body.code_verifier).digest('base64url')!==saved.challenge){res.writeHead(400).end('{}');return;}
    res.setHeader('Content-Type','application/json');res.end(JSON.stringify({account:saved.account,access_token:'never-return-this-token'}));
  });
  await new Promise(resolve=>central.listen(0,'127.0.0.1',resolve));
  app=await createApplication({databaseUrl,origin:appOrigin,origins:[appOrigin],production:true,devAuth:false,port:0,host:'127.0.0.1',websiteId:'',websiteSecret:'',h5Id:'',h5Secret:'',platformId:'',llm:null,aiai:null,adminSubjects:[],adminOrigins:[],joyhouseOAuth:{origin:`http://127.0.0.1:${central.address().port}`,clientId}});
  http=app.getHttpAdapter().getInstance();
});
after(async()=>{await app?.close();await pool.end();await new Promise(resolve=>central.close(resolve));});

test('PKCE exchange signs in a regular Island identity; token stays server-side; existing identity and worlds survive repeated login',async()=>{
  const a=await start();const r=await callback(a,{code:grant(a)});
  assert.equal(r.statusCode,302);assert.equal(r.headers.location,`${appOrigin}/island`);
  assert.doesNotMatch(JSON.stringify(r.headers)+r.body,/never-return-this-token/);
  const cookie=r.headers['set-cookie'].find(c=>c.startsWith('island_session=')).split(';')[0];
  const user=(await http.inject({method:'GET',url:'/api/auth/me',headers:{cookie}})).json();
  assert.equal(user.provider,'joyhouse');assert.equal(user.name,'云端旅人');assert.equal(user.role,'user');
  const created=await http.inject({method:'POST',url:'/api/worlds',headers:{cookie,origin:appOrigin},payload:{seed:321,name:'OAuth 存档验收'}});
  assert.equal(created.statusCode,201);
  const b=await start();const r2=await callback(b,{code:grant(b)});
  const cookie2=r2.headers['set-cookie'].find(c=>c.startsWith('island_session=')).split(';')[0];
  const user2=(await http.inject({method:'GET',url:'/api/auth/me',headers:{cookie:cookie2}})).json();assert.equal(user.id,user2.id);
  assert.equal((await http.inject({method:'GET',url:`/api/worlds/${created.json().id}`,headers:{cookie:cookie2}})).statusCode,200);
  const other=await start();const otherLogin=await callback(other,{code:grant(other,{user_id:`other_${randomUUID()}`,display_name:'另一位旅人',status:'active'})});
  const otherCookie=otherLogin.headers['set-cookie'].find(c=>c.startsWith('island_session=')).split(';')[0];
  assert.equal((await http.inject({method:'GET',url:`/api/worlds/${created.json().id}`,headers:{cookie:otherCookie}})).statusCode,404);
  assert.equal((await http.inject({method:'POST',url:'/api/auth/logout',headers:{cookie:cookie2,origin:appOrigin}})).statusCode,201);
  assert.equal((await http.inject({method:'GET',url:'/api/auth/me',headers:{cookie:cookie2}})).statusCode,401);
});
test('wrong-browser callback cannot sign in or consume the owner attempt; replay is rejected without exchanging twice',async()=>{
  const a=await start(),b=await start(),code=grant(a),before=exchanges;
  assert.equal((await callback({...a,cookie:b.cookie},{code})).statusCode,400);
  assert.equal(exchanges,before);
  assert.equal((await callback(a,{code})).statusCode,302);
  assert.equal((await callback(a,{code})).statusCode,400);
  assert.equal(exchanges,before+1);
});
test('expired, tampered, cancelled, missing and malformed responses fail closed',async()=>{
  const a=await start();await pool.query("UPDATE joyhouse_oauth_attempts SET expires_at=now()-interval '1 second' WHERE state_hash=$1",[hash(a.state)]);
  assert.equal((await callback(a,{code:grant(a)})).statusCode,400);
  const b=await start();assert.equal((await callback({...b,state:randomUUID()},{code:grant(b)})).statusCode,400);
  const c=await start();assert.equal((await callback(c,{error:'access_denied'})).statusCode,400);
  const d=await start();assert.equal((await callback(d,{code:randomUUID()})).statusCode,502);
  const e=await start();assert.equal((await callback(e,{code:grant(e,{email:'admin@example.org',role:'admin'})})).statusCode,502);
  const f=await start();assert.equal((await callback(f,{code:grant(f,{user_id:subject,status:'closed'})})).statusCode,403);
  assert.equal((await http.inject({method:'GET',url:'/api/auth/joyhouse/callback?code=malformed'})).statusCode,400);
  assert.equal((await http.inject({method:'POST',url:'/api/auth/development',payload:{name:'admin'}})).statusCode,404);
});

test('WeChat H5 and auto-detection retain central PKCE; QR remains explicit; untrusted gateway redirects fail closed',async()=>{
  for (const request of [
    {url:'/api/auth/joyhouse/start?mode=h5'},
    {url:'/api/auth/joyhouse/start',headers:{'user-agent':'MicroMessenger/8.0'}},
  ]) {
    const r=await http.inject({method:'GET',...request});assert.equal(r.statusCode,302);
    const u=new URL(r.headers.location);assert.equal(u.pathname,'/api/v1/wechat/gw/h5');
    assert.equal(u.origin,`http://127.0.0.1:${central.address().port}`);
    const auth=authorizationRequests.at(-1);assert.equal(auth.searchParams.get('client_id'),clientId);assert.equal(auth.searchParams.get('code_challenge_method'),'S256');
    const cookie=r.headers['set-cookie'].split(';')[0];
    const attempt={cookie,state:auth.searchParams.get('state'),challenge:auth.searchParams.get('code_challenge')};
    assert.equal((await callback(attempt,{code:grant(attempt)})).statusCode,302);
  }
  const qr=await http.inject({method:'GET',url:'/api/auth/joyhouse/start?mode=scan',headers:{'user-agent':'MicroMessenger'}});
  assert.equal(new URL(qr.headers.location).pathname,'/oauth/authorize');
  assert.equal((await http.inject({method:'GET',url:'/api/auth/joyhouse/start?mode=unknown'})).statusCode,400);
  gatewayLocation='https://evil.example/api/v1/wechat/gw/scan';
  assert.equal((await http.inject({method:'GET',url:'/api/auth/joyhouse/start?mode=h5'})).statusCode,502);
  gatewayLocation='';
});

test('desktop widget delegates local access to official WeChat and retains PKCE, browser binding and learning return path',async()=>{
  for (const url of ['/api/auth/joyhouse/start','/api/auth/joyhouse/start?mode=desktop&returnTo=/learn/programs']) {
    const r=await http.inject({method:'GET',url});
    assert.equal(r.statusCode,200);
    assert.match(r.headers['content-type'],/text\/html/);
    assert.equal(r.headers['cache-control'],'no-store');
    assert.equal(r.headers['referrer-policy'],'no-referrer');
    assert.match(r.headers['content-security-policy'],/frame-src https:\/\/open\.weixin\.qq\.com/);
    assert.match(r.headers['permissions-policy'],/local-network-access=/);
    assert.match(r.body,/allow="local-network-access"/);
    const widget=new URL(r.body.match(/<iframe[^>]+src="([^"]+)"/)[1].replaceAll('&amp;','&'));
    assert.equal(widget.origin,'https://open.weixin.qq.com');
    assert.equal(widget.searchParams.get('fast_login'),'1');
    assert.equal(widget.searchParams.get('self_redirect'),'false');
    assert.equal(widget.searchParams.get('login_type'),'jssdk');
    assert.equal(widget.searchParams.get('state'),'gateway_transaction_state');
    assert.equal(widget.searchParams.get('redirect_uri'),'https://legacy-auth.test/api/v1/wechat/open/callback');
    assert.match(r.body,/打开微信官方登录页/);
    assert.doesNotMatch(r.body,/localhost\.weixin\.qq\.com|<script/);
    const auth=authorizationRequests.at(-1);
    const attempt={cookie:r.headers['set-cookie'].split(';')[0],state:auth.searchParams.get('state'),challenge:auth.searchParams.get('code_challenge')};
    const result=await callback(attempt,{code:grant(attempt)});
    assert.equal(result.statusCode,302);
    assert.equal(result.headers.location,`${appOrigin}${url.includes('returnTo')?'/learn/programs':'/island'}`);
    assert.equal((await callback(attempt,{code:grant(attempt)})).statusCode,400);
  }
});

test('desktop login rejects untrusted redirects and cleans up its pending browser attempt',async()=>{
  const good=new URL(`https://open.weixin.qq.com/connect/qrconnect?${new URLSearchParams({
    appid:'wx0123456789abcdef',scope:'snsapi_login',response_type:'code',
    redirect_uri:'https://legacy-auth.test/callback',state:'gateway_transaction_state',
  })}`);
  const invalid=[
    'https://evil.example/connect/qrconnect',
    good.href.replace('open.weixin.qq.com','open.weixin.qq.com.evil.example'),
    good.href.replace('https:','http:'),
    good.href.replace('/connect/qrconnect','/other'),
    good.href.replace('https://','https://user@'),
    good.href.replace('snsapi_login','snsapi_userinfo'),
    good.href.replace('gateway_transaction_state',''),
  ];
  const badCallback=new URL(good);badCallback.searchParams.set('redirect_uri','javascript:alert(1)');invalid.push(badCallback.href);
  try {
    for (const location of invalid) {
      providerLocation=location;
      const r=await http.inject({method:'GET',url:'/api/auth/joyhouse/start?mode=desktop'});
      assert.equal(r.statusCode,502,location);
      assert.doesNotMatch(r.body,/iframe|evil\.example|alert\(1\)/);
      const state=authorizationRequests.at(-1).searchParams.get('state');
      assert.equal((await pool.query('SELECT 1 FROM joyhouse_oauth_attempts WHERE state_hash=$1',[hash(state)])).rowCount,0);
      assert.match(JSON.stringify(r.headers['set-cookie']),/Max-Age=0/);
    }
    gatewayLocation='https://evil.example/api/v1/wechat/gw/scan';
    assert.equal((await http.inject({method:'GET',url:'/api/auth/joyhouse/start?mode=desktop'})).statusCode,502);
  } finally {providerLocation='';gatewayLocation='';}
});
