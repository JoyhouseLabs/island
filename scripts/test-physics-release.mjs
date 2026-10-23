import pg from 'pg';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
const source = new URL(process.env.TEST_DATABASE_URL);
if (!source.pathname.endsWith('_test')) throw Error('test database required');
const admin = new pg.Client({ connectionString: source.href });
await admin.connect();
const names = (await readdir('packages/database/migrations')).filter(n => /^\d{4}.*\.sql$/.test(n)).sort();
const result = [];
try {
  for (const mode of ['empty', 'upgrade22']) {
    const name = `island_review_${mode}_${Date.now()}_test`;
    await admin.query(`CREATE DATABASE "${name}"`);
    const url = new URL(source); url.pathname = '/' + name;
    const db = new pg.Client({ connectionString: url.href });
    await db.connect();
    try {
      if (mode === 'upgrade22') {
        await db.query('CREATE TABLE schema_migrations(name text PRIMARY KEY,applied_at timestamptz NOT NULL DEFAULT now())');
        for (const file of names.filter(n => Number(n.slice(0,4)) <= 22)) {
          await db.query(await readFile('packages/database/migrations/' + file, 'utf8'));
          await db.query('INSERT INTO schema_migrations(name) VALUES($1)', [file]);
        }
        const user = randomUUID(), world = randomUUID();
        await db.query('INSERT INTO users(id,name) VALUES($1,$2)', [user,'release-review']);
        await db.query('INSERT INTO worlds(id,owner_id,revision,snapshot) VALUES($1,$2,1,$3)', [world,user,JSON.stringify({schemaVersion:3})]);
        await db.query('INSERT INTO credit_wallets(user_id,credits) VALUES($1,600)', [user]);
        await db.query('INSERT INTO shop_furniture(id,user_id,item_id,world_id) VALUES($1,$2,$3,$4)', [randomUUID(),user,'wood-chair',world]);
      }
      const run = spawnSync(process.execPath, ['scripts/migrate.mjs'], { env: {...process.env, DATABASE_URL:url.href},encoding:'utf8' });
      if (run.status !== 0) throw Error(run.stderr || run.stdout);
      const migrations = (await db.query('SELECT name FROM schema_migrations ORDER BY name')).rows;
      const balances = (await db.query('SELECT credits FROM credit_wallets')).rows;
      const stock = (await db.query('SELECT count(*)::int AS total, count(*) FILTER (WHERE world_id IS NOT NULL)::int AS legacy_occupied FROM shop_furniture')).rows[0];
      assert.equal(migrations.at(-1).name, '0038_exploration_forage.sql');
      let retirement = null;
      if (mode === 'upgrade22') {
        assert.deepEqual(balances,[{credits:600}]);
        assert.equal(stock.legacy_occupied,1);
        const runRetire = (args) => spawnSync(process.execPath,['scripts/retire-legacy-worlds.mjs',...args],{env:{...process.env,DATABASE_URL:url.href,PHYSICS_ENABLED:'true'},encoding:'utf8'});
        const wrong = runRetire(['--database','incorrect_test','--apply']);
        assert.notEqual(wrong.status,0);
        const preview = runRetire(['--database',name]);
        assert.equal(preview.status,0,preview.stderr);
        assert.equal(JSON.parse(preview.stdout).applied,false);
        const occupied = (await db.query('SELECT count(*)::int AS n FROM shop_furniture WHERE world_id IS NOT NULL')).rows[0].n;
        assert.equal(occupied,1);
        const applied = runRetire(['--database',name,'--apply']);
        assert.equal(applied.status,0,applied.stderr);
        retirement=JSON.parse(applied.stdout);
        assert.equal(retirement.legacyFurnitureReleased,1);
        assert.equal((await db.query('SELECT count(*)::int AS n FROM shop_furniture')).rows[0].n,1);
        assert.equal((await db.query('SELECT count(*)::int AS n FROM shop_furniture WHERE world_id IS NOT NULL')).rows[0].n,0);
        assert.equal((await db.query('SELECT credits FROM credit_wallets')).rows[0].credits,600);
        assert.equal((await db.query('SELECT count(*)::int AS n FROM worlds')).rows[0].n,1);
        const repeated=runRetire(['--database',name,'--apply']);
        assert.equal(repeated.status,0,repeated.stderr);
        assert.equal(JSON.parse(repeated.stdout).legacyFurnitureReleased,0);
      }
      result.push({mode,migrationCount:migrations.length,latest:migrations.at(-1).name,balances,stockBeforeRetirement:stock,retirement});
    } finally {
      await db.end();
      await admin.query(`DROP DATABASE "${name}"`);
    }
  }
  console.log(JSON.stringify(result,null,2));
} finally { await admin.end(); }
