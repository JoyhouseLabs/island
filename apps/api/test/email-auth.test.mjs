import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { createApplication } from '../dist/app.js';
import { loadConfig } from '../dist/core/config.js';
import { migrateTestDatabase } from '../../../scripts/migrate-test-database.mjs';
import { startMailSink } from '../../../scripts/mail-sink.mjs';

// Email sign-up and login. A mail is really sent here: the smallest SMTP
// server takes it, so the path from a registration to a link in a mailbox is
// the one production uses, down to the SMTP conversation.
const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl || !new URL(databaseUrl).pathname.endsWith('_test')) throw new Error('Explicit _test database required');
const pool = new pg.Pool({connectionString: databaseUrl});
const origin = 'https://island.test';
const base = {databaseUrl, origin, origins:[origin], production:true, devAuth:false, port:0, host:'127.0.0.1', websiteId:'', websiteSecret:'', h5Id:'', h5Secret:'', platformId:'', llm:null, aiai:null, adminSubjects:[], adminOrigins:[]};
const mailer = port => ({smtp:{host:'127.0.0.1', port, secure:false, requireTLS:false, auth:undefined}, from:'心灵家园 <no-reply@island.test>'});
const apps = [];

// The mail is quoted-printable on the wire: soft line breaks and =XX come back.
const decode = text => text.replace(/=\r?\n/g, '').replace(/=([0-9A-Fa-f]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
const links = (raw, kind) => [...decode(raw).matchAll(new RegExp(`${origin.replaceAll('.', '\\.')}/api/auth/email/${kind}\\?token=[A-Za-z0-9_-]+`, 'g'))].map(m => m[0]);
/** The next mail of a kind to arrive after the given one. Registration mails
 *  go out in the background, so a later mail is not always the next one. */
const mailed = async (kind, after = 0) => {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const mail = sink.mails.slice(after).find(m => links(m.raw, kind).length);
    if (mail) return {...mail, link:links(mail.raw, kind)[0]};
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.fail(`no ${kind} mail arrived`);
};
const tokenOf = link => new URL(link).searchParams.get('token');
const address = () => `ming-${randomUUID().slice(0, 8)}@example.com`;

let app, http, sink;
// Each test sits at its own client address, as visitors to one site would be
// at different ones, so that the limits meant for a single place do not
// spill from one test into the next.
let clientIp = '203.0.113.1';
const post = (url, payload, cookie, extra = {}) => http.inject({method:'POST', url:`/api${url}`, headers:{origin, 'x-forwarded-for':clientIp, ...(cookie ? {cookie} : {}), ...extra.headers}, ...(extra.form ? {payload:new URLSearchParams(payload).toString()} : {payload})});
const form = {headers:{'content-type':'application/x-www-form-urlencoded'}, form:true};
const get = (url, cookie) => http.inject({method:'GET', url:`/api${url}`, headers:cookie ? {cookie} : {}});
const cookies = response => [].concat(response.headers['set-cookie'] ?? []);
const session = response => cookies(response).find(c => c.startsWith('island_session=')).split(';')[0];
const me = async cookie => (await get('/auth/me', cookie)).json();

before(async () => {
  await migrateTestDatabase(pool);
  sink = await startMailSink();
  app = await createApplication({...base, emailAuth:mailer(sink.port)});
  http = app.getHttpAdapter().getInstance();
});
after(async () => { for (const a of apps) await a.close(); await app?.close(); await sink?.close(); await pool.end(); });

test('the config says email sign-up is on and that a password can be reset by mail', async () => {
  const config = (await get('/auth/config')).json();
  assert.equal(config.email, true);
  assert.equal(config.emailReset, true);
  assert.equal(config.development, false);
});

test('signing up opens an account, signs it in, and mails a confirmation; the address is registered once', async () => {
  clientIp = '203.0.113.2';
  const bad = await post('/auth/email/register', {email:'ming', password:'long enough'});
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.json().error.code, 'INVALID_INPUT');
  assert.equal((await post('/auth/email/register', {email:'ming@example.com', password:'short'})).statusCode, 400);
  const email = address();
  const wrongOrigin = await http.inject({method:'POST', url:'/api/auth/email/register', headers:{origin:'https://elsewhere.test'}, payload:{email, password:'correct horse'}});
  assert.equal(wrongOrigin.statusCode, 403);
  assert.equal(sink.mails.length, 0);

  const email2 = address();
  const signedUp = await post('/auth/email/register', {email:`  ${email2.toUpperCase()} `, password:'correct horse', name:'  小明 ', role:'admin'});
  assert.equal(signedUp.statusCode, 201);
  assert.match(cookies(signedUp).join(';'), /HttpOnly/);
  assert.match(cookies(signedUp).join(';'), /Secure/);
  assert.match(cookies(signedUp).join(';'), /SameSite=Lax/);
  assert.equal(signedUp.json().provider, 'email');
  assert.equal(signedUp.json().role, 'user');
  assert.equal(signedUp.json().name, '小明');
  assert.deepEqual(signedUp.json().email, {address:email2, verified:false});
  const cookie = session(signedUp);
  assert.deepEqual(await me(cookie), signedUp.json());

  const {rows} = await pool.query('SELECT a.email, a.verified_at, u.name, i.provider, i.app_id, i.subject FROM email_accounts a JOIN users u ON u.id=a.user_id JOIN auth_identities i ON i.user_id=u.id WHERE u.id=$1', [signedUp.json().id]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].email, email2);
  assert.equal(rows[0].verified_at, null);
  assert.equal(rows[0].name, '小明');
  assert.deepEqual([rows[0].provider, rows[0].app_id, rows[0].subject], ['email', 'local', email2]);

  const again = await post('/auth/email/register', {email:email2, password:'another password'});
  assert.equal(again.statusCode, 409);
  assert.equal(again.json().error.code, 'IDENTITY_TAKEN');
  assert.deepEqual(cookies(again), []);
});

test('the confirmation mail arrives with a link that marks the address verified, once', async () => {
  clientIp = '203.0.113.3';
  const email = address(), after = sink.mails.length;
  const cookie = session(await post('/auth/email/register', {email, password:'correct horse'}));
  const mail = await mailed('verify', after);
  assert.match(mail.to, new RegExp(`<${email}>$`));
  assert.match(mail.from, /<no-reply@island\.test>/i);
  assert.equal((await me(cookie)).email.verified, false);

  const opened = await http.inject({method:'GET', url:mail.link.slice(origin.length)});
  assert.equal(opened.statusCode, 200);
  assert.match(opened.headers['content-type'], /text\/html/);
  assert.match(opened.headers['content-security-policy'], /default-src 'none'/);
  assert.match(opened.headers['cache-control'], /no-store/);
  assert.match(opened.body, /邮箱已确认/);
  assert.equal((await me(cookie)).email.verified, true);
  assert.equal((await me(cookie)).email.address, email);

  const replay = await http.inject({method:'GET', url:mail.link.slice(origin.length)});
  assert.equal(replay.statusCode, 200);
  assert.doesNotMatch(replay.body, /邮箱已确认/);
  assert.match(replay.body, /打不开/);
  assert.match((await http.inject({method:'GET', url:'/api/auth/email/verify?token=not-a-token'})).body, /打不开/);
});

test('a wrong password and an address nobody registered get the same refusal; each sign-in is its own session', async () => {
  clientIp = '203.0.113.4';
  const email = address();
  const first = session(await post('/auth/email/register', {email, password:'correct horse'}));
  const wrong = await post('/auth/email/login', {email, password:'incorrect horse'});
  const unknown = await post('/auth/email/login', {email:address(), password:'incorrect horse'});
  for (const refused of [wrong, unknown]) {
    assert.equal(refused.statusCode, 401);
    assert.equal(refused.json().error.code, 'INVALID_CREDENTIALS');
    assert.equal(refused.json().error.message, '邮箱或密码不对。');
    assert.deepEqual(cookies(refused), []);
  }
  assert.equal((await post('/auth/email/login', {email:email.toUpperCase(), password:'incorrect horse'})).statusCode, 401);
  const second = session(await post('/auth/email/login', {email:` ${email.toUpperCase()} `, password:'correct horse'}));
  assert.equal((await me(second)).id, (await me(first)).id);
  const world = await post('/worlds', {seed:11, name:'邮箱账号的岛'}, second);
  assert.equal(world.statusCode, 201);
  const stranger = session(await post('/auth/email/register', {email:address(), password:'correct horse'}));
  assert.equal((await get(`/worlds/${world.json().id}`, stranger)).statusCode, 404);
  assert.equal((await get(`/worlds/${world.json().id}`, first)).statusCode, 200);
  assert.equal((await post('/auth/email/verify/resend', {}, '')).statusCode, 401);
});

test('a reset link sets a new password; the old one and every session stop working; the link is spent', async () => {
  clientIp = '203.0.113.5';
  const email = address(), after = sink.mails.length;
  const owner = session(await post('/auth/email/register', {email, password:'correct horse'}));
  const other = session(await post('/auth/email/login', {email, password:'correct horse'}));
  await mailed('verify', after);
  const before = sink.mails.length;
  const unknown = await post('/auth/email/forgot', {email:address()});
  assert.equal(unknown.statusCode, 201);
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(sink.mails.length, before, 'nothing is sent for an address without an account');
  const asked = await post('/auth/email/forgot', {email});
  assert.equal(asked.statusCode, 201);
  assert.deepEqual(asked.json(), unknown.json());
  const mail = await mailed('reset', before);
  assert.match(mail.to, new RegExp(`<${email}>$`));
  const link = mail.link;

  const page = await http.inject({method:'GET', url:link.slice(origin.length)});
  assert.equal(page.statusCode, 200);
  assert.match(page.body, /action="\/api\/auth\/email\/reset"/);
  assert.match(page.body, /type="password"/);
  assert.match(page.headers['content-security-policy'], /form-action 'self'/);
  const token = tokenOf(link);
  assert.equal((await post('/auth/email/reset', {token:'not-a-token', password:'another password'})).statusCode, 400);
  const weak = await post('/auth/email/reset', {token, password:'short'});
  assert.equal(weak.statusCode, 400);

  const reset = await post('/auth/email/reset', {token, password:'another password'});
  assert.equal(reset.statusCode, 201);
  assert.deepEqual(reset.json(), {ok:true});
  assert.equal((await get('/auth/me', owner)).statusCode, 401);
  assert.equal((await get('/auth/me', other)).statusCode, 401);
  assert.equal((await post('/auth/email/login', {email, password:'correct horse'})).statusCode, 401);
  const fresh = session(await post('/auth/email/login', {email, password:'another password'}));
  assert.equal((await me(fresh)).id, (await pool.query('SELECT user_id FROM email_accounts WHERE email=$1', [email])).rows[0].user_id);
  assert.equal((await post('/auth/email/reset', {token, password:'third password'})).statusCode, 400);
  assert.match((await http.inject({method:'GET', url:link.slice(origin.length)})).body, /打不开/);
});

test('the form on the reset page posts the ordinary way and gets a page back', async () => {
  clientIp = '203.0.113.6';
  const email = address(), after = sink.mails.length;
  await post('/auth/email/register', {email, password:'correct horse'});
  await post('/auth/email/forgot', {email});
  const token = tokenOf((await mailed('reset', after)).link);
  const done = await post('/auth/email/reset', {token, password:'a third password'}, '', form);
  assert.equal(done.statusCode, 200);
  assert.match(done.headers['content-type'], /text\/html/);
  assert.match(done.body, /密码已更新/);
  assert.equal((await post('/auth/email/login', {email, password:'a third password'})).statusCode, 201);
});

test('a confirmed address is not mailed again by a resend', async () => {
  clientIp = '203.0.113.7';
  const email = address(), after = sink.mails.length;
  const owner = session(await post('/auth/email/register', {email, password:'correct horse'}));
  const first = await http.inject({method:'GET', url:(await mailed('verify', after)).link.slice(origin.length)});
  assert.match(first.body, /邮箱已确认/);
  const before = sink.mails.length;
  assert.equal((await post('/auth/email/verify/resend', {}, owner)).statusCode, 201);
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(sink.mails.length, before, 'a confirmed address is not mailed again');
});

test('limits: five registrations and a run of failures per address from one place', async () => {
  const limited = await createApplication({...base, emailAuth:{smtp:null, from:''}});
  apps.push(limited);
  const ask = (url, payload) => limited.getHttpAdapter().getInstance().inject({method:'POST', url:`/api${url}`, headers:{origin}, payload});
  for (let i = 0; i < 5; i++) assert.equal((await ask('/auth/email/register', {email:address(), password:'correct horse'})).statusCode, 201);
  const sixth = await ask('/auth/email/register', {email:address(), password:'correct horse'});
  assert.equal(sixth.statusCode, 429);
  assert.equal(sixth.json().error.code, 'TOO_MANY_ATTEMPTS');
  const email = address(), password = 'correct horse';
  assert.equal((await ask('/auth/email/login', {email, password})).statusCode, 401);
  for (let i = 1; i < 10; i++) assert.equal((await ask('/auth/email/login', {email, password:'wrong'})).statusCode, 401);
  const blocked = await ask('/auth/email/login', {email, password:'wrong'});
  assert.equal(blocked.statusCode, 429);
  // A right password does not get past the lock either: that is what a guesser would be sending.
  assert.equal((await ask('/auth/email/login', {email, password})).statusCode, 429);
  const other = address();
  assert.equal((await ask('/auth/email/login', {email:other, password:'wrong'})).statusCode, 401);
});

test('without a mail server there is no reset and no confirmation, and signing up still works', async () => {
  const dry = await createApplication({...base, emailAuth:{smtp:null, from:''}});
  apps.push(dry);
  const h = dry.getHttpAdapter().getInstance();
  const config = (await h.inject({method:'GET', url:'/api/auth/config'})).json();
  assert.equal(config.email, true);
  assert.equal(config.emailReset, false);
  const email = address();
  const cookie = session(await h.inject({method:'POST', url:'/api/auth/email/register', headers:{origin}, payload:{email, password:'correct horse'}}));
  assert.equal((await h.inject({method:'POST', url:'/api/auth/email/forgot', headers:{origin}, payload:{email}})).statusCode, 404);
  assert.equal((await h.inject({method:'POST', url:'/api/auth/email/verify/resend', headers:{cookie}})).statusCode, 404);
  assert.equal((await h.inject({method:'GET', url:'/api/auth/me', headers:{cookie}})).json().email.verified, false);
});

test('while the switch is off every entry is gone and the config says so', async () => {
  const off = await createApplication({...base});
  apps.push(off);
  const h = off.getHttpAdapter().getInstance();
  assert.equal((await h.inject({method:'GET', url:'/api/auth/config'})).json().email, false);
  for (const [method, url, payload] of [
    ['POST', '/api/auth/email/register', {email:address(), password:'correct horse'}],
    ['POST', '/api/auth/email/login', {email:address(), password:'correct horse'}],
    ['POST', '/api/auth/email/forgot', {email:address()}],
    ['POST', '/api/auth/email/reset', {token:'x'.repeat(43), password:'correct horse'}],
    ['POST', '/api/auth/email/verify/resend', {}],
  ])
    assert.equal((await h.inject({method, url, headers:{origin}, payload})).statusCode, 404, url);
  for (const url of ['/api/auth/email/verify?token=x', '/api/auth/email/reset?token=x'])
    assert.equal((await h.inject({method:'GET', url})).statusCode, 404, url);
});

test('the mail server is read strictly from the environment', () => {
  const keys = ['EMAIL_AUTH_ENABLED', 'SMTP_URL', 'EMAIL_FROM', 'NODE_ENV', 'DEV_AUTH_ENABLED', 'JOYHOUSE_OAUTH_CLIENT_ID', 'PUBLIC_ORIGIN'];
  const saved = Object.fromEntries(keys.map(k => [k, process.env[k]]));
  const config = vars => {
    for (const k of keys) if (process.env[k] !== undefined) delete process.env[k];
    Object.assign(process.env, {NODE_ENV:'production', DEV_AUTH_ENABLED:'false', PUBLIC_ORIGIN:'https://island.test', ...vars});
    return loadConfig();
  };
  try {
    assert.equal(config({}).emailAuth, null);
    assert.equal(config({EMAIL_AUTH_ENABLED:'false', SMTP_URL:'smtps://smtp.example.com:465'}).emailAuth, null);
    assert.deepEqual(config({EMAIL_AUTH_ENABLED:'true'}).emailAuth, {smtp:null, from:''});
    assert.throws(() => config({EMAIL_AUTH_ENABLED:'true', EMAIL_FROM:'a <no-reply@example.com>'}), /EMAIL_FROM is set but SMTP_URL/);
    const from = '家园 <no-reply@example.com>';
    assert.throws(() => config({EMAIL_AUTH_ENABLED:'true', SMTP_URL:'smtp://u:p@smtp.example.com'}), /explicit port/);
    assert.throws(() => config({EMAIL_AUTH_ENABLED:'true', SMTP_URL:'https://smtp.example.com:465', EMAIL_FROM:from}), /smtp:\/\/ or smtps:\/\//);
    assert.throws(() => config({EMAIL_AUTH_ENABLED:'true', SMTP_URL:'smtp://u:p@smtp.example.com:587'}), /EMAIL_FROM is required/);
    assert.throws(() => config({EMAIL_AUTH_ENABLED:'true', SMTP_URL:'smtp://u:p@smtp.example.com:587', EMAIL_FROM:'no-reply@example.com'}), /angle brackets/);
    const mail = vars => config({EMAIL_AUTH_ENABLED:'true', EMAIL_FROM:from, ...vars}).emailAuth;
    assert.deepEqual(mail({SMTP_URL:'smtp://u:p%40ss@smtp.example.com:587'}), {smtp:{host:'smtp.example.com', port:587, secure:false, requireTLS:true, auth:{user:'u', pass:'p@ss'}}, from});
    assert.deepEqual(mail({SMTP_URL:'smtps://smtp.example.com:465'}).smtp, {host:'smtp.example.com', port:465, secure:true, requireTLS:false, auth:undefined});
    assert.equal(mail({SMTP_URL:'smtp://127.0.0.1:2525'}).smtp.requireTLS, false);
    assert.equal(mail({SMTP_URL:'smtp://localhost:25'}).smtp.secure, false);
  } finally {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
});

test('an administrator is found by email, and a password can be set from the command line', async () => {
  clientIp = '203.0.113.8';
  const email = address();
  const owner = (await post('/auth/email/register', {email, password:'correct horse'})).json();
  const run = (script, input) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [`scripts/${script}`, email], {env:{...process.env, DATABASE_URL:databaseUrl}});
    let out = '', err = '';
    child.stdout.on('data', c => (out += c));
    child.stderr.on('data', c => (err += c));
    child.on('error', reject);
    child.on('close', code => resolve({code, out, err}));
    child.stdin.end(input ?? '');
  });
  const tooShort = await run('set-password.mjs', 'short');
  assert.notEqual(tooShort.code, 0);
  assert.match(tooShort.err + tooShort.out, /8 到 128/);
  const set = await run('set-password.mjs', 'set from the terminal\n');
  assert.equal(set.code, 0, set.err);
  assert.match(set.out, /已设置新密码/);
  assert.equal((await post('/auth/email/login', {email, password:'correct horse'})).statusCode, 401);
  const cookie = session(await post('/auth/email/login', {email, password:'set from the terminal'}));
  assert.equal((await pool.query("SELECT action FROM admin_audit WHERE subject=$1 AND action='set-password'", [owner.id])).rowCount, 1);
  const granted = await run('grant-admin.mjs');
  assert.equal(granted.code, 0, granted.err);
  assert.match(granted.out, /已授予管理员/);
  assert.equal((await me(cookie)).role, 'admin');
  assert.equal((await me(cookie)).email.address, email);
});
