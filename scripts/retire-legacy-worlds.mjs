// Release-time operation: APIs and payment reconciliation must be stopped first.
// Default is read-only. No world, account, order, balance or learning row is deleted.
import pg from 'pg';
const expected = process.argv[process.argv.indexOf('--database') + 1];
if (!process.argv.includes('--database') || !/^[a-zA-Z0-9_]+$/.test(expected ?? ''))
  throw Error('Usage: retire-legacy-worlds.mjs --database exact_database_name [--apply]');
const apply = process.argv.includes('--apply');
if (apply && process.env.PHYSICS_ENABLED !== 'true')
  throw Error('Enable the new runtime (which retires legacy writes) before applying');
const client = new pg.Client({connectionString:process.env.DATABASE_URL});
await client.connect();
try {
  if ((await client.query('SELECT current_database() AS name')).rows[0].name !== expected)
    throw Error('Target database does not match --database');
  await client.query('BEGIN');
  await client.query('SELECT pg_advisory_xact_lock(18470001)');
  const before = (await client.query('SELECT count(*)::int AS count FROM shop_furniture WHERE world_id IS NOT NULL')).rows[0].count;
  if (apply) await client.query('UPDATE shop_furniture SET world_id=NULL WHERE world_id IS NOT NULL');
  await client.query(apply ? 'COMMIT' : 'ROLLBACK');
  console.log(JSON.stringify({database:expected,applied:apply,legacyFurnitureReleased:apply ? before : 0,legacyFurnitureToRelease:before}));
} catch (error) { await client.query('ROLLBACK'); throw error; }
finally { await client.end(); }
