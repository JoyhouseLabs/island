import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { migrateTestDatabase } from "../../../scripts/migrate-test-database.mjs";
import { createApplication } from "../dist/app.js";
import { PresenceHub } from "../dist/core/presence.js";
import { BirdService } from "../dist/residents/bird-play.js";

process.env.BIRDS_ENABLED = "true";
const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl || !new URL(databaseUrl).pathname.endsWith("_test"))
  throw Error("Explicit _test database required");
const pool = new pg.Pool({
  connectionString: databaseUrl,
  connectionTimeoutMillis: 3000,
});
const origin = "http://localhost:5193";
let app, http, owner, other, ownerId, world;
/** Stands in for the owner's live walking connection. */
const avatar = { connected: false, island: null, point: { x: 0, z: 0 } };
const MEADOW = { x: 20, z: 69 };
const SUMMIT = { x: -10, z: -79 };
const req = (method, url, payload, cookie = owner) =>
  http.inject({
    method,
    url: "/api" + url,
    headers: { origin, ...(cookie ? { cookie } : {}) },
    ...(payload === undefined ? {} : { payload }),
  });
const ok = (r, status = 200) => {
  assert.equal(r.statusCode, status, r.body);
  return r.json();
};
const code = (r) => r.json().error.code;
const request = (action, revision) => ({
  actionId: randomUUID(),
  expectedRevision: revision,
  action,
});
const throwBall = (bird, revision) => request({ op: "throw", bird }, revision);
const fresh = () => ({
  version: 1,
  revision: 0,
  balls: 3,
  caught: { zapdos: false, fighter: false },
  throws: { zapdos: 0, fighter: 0 },
  escapedInRow: { zapdos: 0, fighter: 0 },
  restUntil: 0,
  giftDay: null,
  history: [],
});
/** Edits one field of a stored record, to reach states that would otherwise wait on the clock. */
const stored = async (id, path, value) => {
  const { rowCount } = await pool.query(
    "UPDATE bird_play SET state = jsonb_set(state, $2::text[], $3::jsonb) WHERE world_id=$1",
    [id, path, JSON.stringify(value)],
  );
  assert.equal(rowCount, 1, "the record must exist before it is edited");
};
const config = {
  databaseUrl,
  origin,
  origins: [origin],
  adminOrigins: [],
  adminSubjects: [],
  production: false,
  devAuth: true,
  host: "127.0.0.1",
  port: 0,
  websiteId: "",
  websiteSecret: "",
  h5Id: "",
  h5Secret: "",
  platformId: "",
};
before(async () => {
  await migrateTestDatabase(pool);
  app = await createApplication(config);
  http = app.getHttpAdapter().getInstance();
  for (const who of ["owner", "other"]) {
    const r = await req(
      "POST",
      "/auth/development",
      { name: "bird_" + who + "_" + randomUUID().slice(0, 8) },
      "",
    );
    const user = ok(r, 201);
    const cookie = r.headers["set-cookie"].split(";")[0];
    if (who === "owner") {
      owner = cookie;
      ownerId = user.id;
    } else other = cookie;
  }
  world = ok(
    await req("POST", "/worlds", { name: "鸟儿测试岛", seed: 20261126 }),
    201,
  );
  avatar.island = world.id;
  // Only the transport is replaced: the area test, database writes and receipts are the real code.
  app.get(PresenceHub).hasPlayerWhere = (parent, scene, user, accepts) =>
    avatar.connected &&
    parent === avatar.island &&
    scene === "island" &&
    user === ownerId &&
    accepts(avatar.point);
});
after(async () => {
  await app?.close();
  await pool.end();
});

test("the record belongs to the owner; a visitor with the live share link may look, nobody else may write", async () => {
  const url = `/birds/${world.id}`;
  assert.equal((await req("GET", url, undefined, "")).statusCode, 404);
  assert.equal((await req("GET", url, undefined, other)).statusCode, 404);
  const first = await req("GET", url);
  const seen = ok(first);
  assert.deepEqual(seen.state, fresh());
  assert.equal(seen.giftReady, true);
  assert.equal(seen.message, "");
  assert.match(first.headers["cache-control"], /no-store/);
  const gift = request({ op: "gift" }, 0);
  assert.equal((await req("POST", url + "/actions", gift, "")).statusCode, 401);
  assert.equal((await req("POST", url + "/actions", gift, other)).statusCode, 404);
  const share = ok(
    await req("PUT", `/worlds/${world.id}/sharing`, { sharing: "link" }),
  );
  const visited = ok(
    await req("GET", `${url}?token=${share.shareToken}`, undefined, ""),
  );
  assert.deepEqual(visited.state, fresh());
  assert.equal(visited.giftReady, false);
  assert.equal(
    (await req("GET", `${url}?token=made-up`, undefined, "")).statusCode,
    404,
  );
  // An unknown id and a small scene's id are both "not here".
  assert.equal((await req("GET", "/birds/not-an-id")).statusCode, 400);
  const scene = ok(
    await req("POST", `/worlds/${world.id}/scenes/garden`, {}),
    201,
  );
  assert.equal((await req("GET", `/birds/${scene.id}`)).statusCode, 404);
});

test("the switch keeps the whole thing closed", async () => {
  const url = `/birds/${world.id}`;
  process.env.BIRDS_ENABLED = "false";
  try {
    assert.equal((await req("GET", url)).statusCode, 403);
    const r = await req("POST", url + "/actions", request({ op: "gift" }, 0));
    assert.equal(r.statusCode, 403);
    assert.equal(code(r), "FEATURE_DISABLED");
    assert.equal(ok(await req("GET", "/capabilities")).features.birds, false);
  } finally {
    process.env.BIRDS_ENABLED = "true";
  }
  assert.equal(ok(await req("GET", "/capabilities")).features.birds, true);
});

test("the free ball comes once a day, only into the owner's record, and leaves a receipt", async () => {
  const url = `/birds/${world.id}`;
  const taken = ok(
    await req("POST", url + "/actions", request({ op: "gift" }, 0)),
  );
  assert.equal(taken.state.balls, 4);
  assert.equal(taken.state.revision, 1);
  assert.equal(taken.giftReady, false);
  assert.equal(taken.outcome, undefined);
  assert.match(taken.message, /精灵球/);
  assert.ok(taken.serverTime <= Date.now());
  const again = await req(
    "POST",
    url + "/actions",
    request({ op: "gift" }, taken.state.revision),
  );
  assert.equal(again.statusCode, 409);
  assert.equal(code(again), "GIFT_TAKEN");
  const rows = (
    await pool.query(
      "SELECT actor_id, revision, outcome FROM bird_actions WHERE world_id=$1",
      [world.id],
    )
  ).rows;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].actor_id, ownerId);
  assert.equal(rows[0].revision, 1);
  assert.equal(rows[0].outcome, null);
  const saved = (
    await pool.query("SELECT state FROM bird_play WHERE world_id=$1", [world.id])
  ).rows[0];
  assert.deepEqual(saved.state, taken.state);
});

test("a throw needs the owner's avatar near that bird; the server's roll decides; a repeat does not throw twice", async () => {
  const url = `/birds/${world.id}`;
  let state = ok(await req("GET", url)).state;
  const far = throwBall("fighter", state.revision);
  assert.equal(code(await req("POST", url + "/actions", far)), "PLAYER_NOT_NEAR");
  avatar.connected = true;
  avatar.point = { x: 20, z: 88 };
  assert.equal(code(await req("POST", url + "/actions", far)), "PLAYER_NOT_NEAR");
  avatar.point = { x: 33, z: 69 };
  app.get(BirdService).roll = () => 0.4;
  const escaped = ok(await req("POST", url + "/actions", far));
  assert.equal(escaped.outcome.caught, false);
  assert.equal(escaped.state.balls, 3);
  assert.equal(escaped.state.escapedInRow.fighter, 1);
  assert.ok(escaped.state.restUntil > Date.now() - 1);
  state = escaped.state;
  // The escaped bird rests first, and no ball may be thrown at the other one meanwhile.
  assert.equal(
    code(await req("POST", url + "/actions", throwBall("fighter", state.revision))),
    "BIRD_RESTING",
  );
  avatar.point = SUMMIT;
  assert.equal(
    code(await req("POST", url + "/actions", throwBall("zapdos", state.revision))),
    "BIRD_RESTING",
  );
  await stored(world.id, ["restUntil"], 0);
  app.get(BirdService).roll = () => 0.39;
  avatar.point = MEADOW;
  const thrown = throwBall("fighter", state.revision);
  const caught = ok(await req("POST", url + "/actions", thrown));
  assert.deepEqual(caught.outcome, {
    bird: "fighter",
    caught: true,
    roll: 0.39,
    chance: 0.4,
    guaranteed: false,
  });
  assert.equal(caught.state.balls, 2);
  assert.equal(caught.state.caught.fighter, true);
  assert.equal(caught.state.escapedInRow.fighter, 0);
  assert.equal(caught.state.restUntil, 0);
  // The same request again is answered from its receipt: no second ball, the same result.
  const replay = ok(await req("POST", url + "/actions", thrown));
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.outcome, caught.outcome);
  assert.deepEqual(replay.state, caught.state);
  assert.equal(replay.message, caught.message);
  // The same request number may not be reused for a different throw.
  const reused = await req("POST", url + "/actions", {
    ...thrown,
    action: { op: "throw", bird: "zapdos" },
  });
  assert.equal(reused.statusCode, 409);
  assert.equal(code(reused), "BIRD_KEY_REUSED");
  // A request built against an older record is refused, not applied.
  avatar.point = SUMMIT;
  assert.equal(
    code(await req("POST", url + "/actions", throwBall("zapdos", state.revision))),
    "BIRD_CONFLICT",
  );
  avatar.point = MEADOW;
  assert.equal(
    code(
      await req("POST", url + "/actions", throwBall("fighter", caught.state.revision)),
    ),
    "BIRD_CAUGHT",
  );
  const receipt = (
    await pool.query(
      "SELECT outcome FROM bird_actions WHERE world_id=$1 AND action_id=$2",
      [world.id, thrown.actionId],
    )
  ).rows[0];
  assert.deepEqual(receipt.outcome, caught.outcome);
  assert.equal(
    (await pool.query("SELECT count(*)::int AS n FROM bird_actions WHERE world_id=$1", [world.id])).rows[0].n,
    3,
  );
  assert.equal(ok(await req("GET", url)).state.revision, caught.state.revision);
});

test("a thunderstorm helps with Zapdos, and a bird that keeps escaping is caught for certain", async () => {
  const url = `/birds/${world.id}`;
  avatar.point = SUMMIT;
  const before = ok(await req("GET", url)).state;
  app.get(BirdService).roll = () => 0.2;
  const calm = ok(
    await req("POST", url + "/actions", throwBall("zapdos", before.revision)),
  );
  assert.deepEqual(calm.outcome, {
    bird: "zapdos",
    caught: false,
    roll: 0.2,
    chance: 0.1,
    guaranteed: false,
  });
  await stored(world.id, ["restUntil"], 0);
  await pool.query(
    `UPDATE worlds SET snapshot = jsonb_set(snapshot, '{environment,weather}', '"thunder"') WHERE id=$1`,
    [world.id],
  );
  app.get(BirdService).roll = () => 0.3;
  const storm = ok(
    await req("POST", url + "/actions", throwBall("zapdos", calm.state.revision)),
  );
  assert.equal(storm.outcome.chance, 1 / 3);
  assert.equal(storm.outcome.caught, true);
  assert.deepEqual(storm.state.caught, { zapdos: true, fighter: true });
  assert.equal(storm.state.balls, 0);

  // A second island: five escapes in a row are forgiven on the next throw, whatever the roll.
  const second = ok(
    await req("POST", "/worlds", { name: "雷雨测试岛", seed: 20261127 }),
    201,
  );
  const here = `/birds/${second.id}`;
  await pool.query(
    "INSERT INTO bird_play(world_id,state) VALUES($1,$2) ON CONFLICT(world_id) DO NOTHING",
    [second.id, JSON.stringify(fresh())],
  );
  await stored(second.id, ["escapedInRow"], { zapdos: 5, fighter: 0 });
  avatar.island = second.id;
  app.get(BirdService).roll = () => 0.999;
  const forgiven = ok(await req("POST", here + "/actions", throwBall("zapdos", 0)));
  assert.equal(forgiven.outcome.guaranteed, true);
  assert.equal(forgiven.outcome.caught, true);
  assert.equal(forgiven.state.caught.zapdos, true);
  // Balls cannot be bought: the record has no stars or money in it.
  assert.deepEqual(Object.keys(forgiven.state).sort(), Object.keys(fresh()).sort());
  // Malformed requests are refused before anything is read or written.
  for (const bad of [
    { actionId: randomUUID(), expectedRevision: 1, action: { op: "throw", bird: "pikachu" } },
    { actionId: randomUUID(), action: { op: "gift" } },
    { actionId: randomUUID(), expectedRevision: 1, action: { op: "gift" }, extra: true },
    { actionId: "not-a-uuid", expectedRevision: 1, action: { op: "gift" } },
    {},
  ]) {
    const r = await req("POST", here + "/actions", bad);
    assert.equal(r.statusCode, 400, r.body);
  }
  assert.equal(ok(await req("GET", here)).state.revision, 1);
  // With no ball left and the day's gift taken, only waiting helps.
  avatar.point = MEADOW;
  await stored(second.id, ["balls"], 0);
  assert.equal(
    code(await req("POST", here + "/actions", throwBall("fighter", 1))),
    "NO_BALLS",
  );
  // Tomorrow's free ball is the way out; today's has not been taken on this island.
  const day = ok(await req("POST", here + "/actions", request({ op: "gift" }, 1)));
  assert.equal(day.state.balls, 1);
  assert.equal(day.giftReady, false);
  assert.equal(
    code(await req("POST", here + "/actions", request({ op: "gift" }, day.state.revision))),
    "GIFT_TAKEN",
  );
});
