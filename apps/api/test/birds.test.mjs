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
const avatar = { connected: false, island: null, point: { x: 0, z: 0 }, everywhere: false };
const MEADOW = { x: 20, z: 69 };
const SUMMIT = { x: -10, z: -79 };
/** Homes of three residents, and a spot far from all of them. */
const HOMES = {
  tuantuan: { x: -58, z: -14 },
  fengshao: { x: 8, z: -60 },
  pikachu: { x: -4, z: -80 },
};
const FAR = { x: 80, z: 80 };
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
const throwBall = (target, revision) => request({ op: "throw", target }, revision);
const release = (target, revision) => request({ op: "release", target }, revision);
const fresh = () => ({
  version: 2,
  revision: 0,
  balls: 3,
  caught: [],
  throws: {},
  escapedInRow: {},
  restUntil: {},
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
const row = (id) =>
  pool.query("SELECT state FROM bird_play WHERE world_id=$1", [id]).then((r) => r.rows[0]?.state);
/** A new island for its owner with a record of their own, so counts start clean. */
const island = async (name, seed, state = fresh()) => {
  const made = ok(await req("POST", "/worlds", { name, seed }), 201);
  await pool.query(
    "INSERT INTO bird_play(world_id,state) VALUES($1,$2) ON CONFLICT(world_id) DO NOTHING",
    [made.id, JSON.stringify(state)],
  );
  avatar.island = made.id;
  return made;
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
    avatar.everywhere ||
    (avatar.connected &&
      parent === avatar.island &&
      scene === "island" &&
      user === ownerId &&
      accepts(avatar.point));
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
  // Letting one go is the owner's alone, like everything else here.
  assert.equal((await req("POST", url + "/actions", release("zapdos", 0), "")).statusCode, 401);
  assert.equal((await req("POST", url + "/actions", release("zapdos", 0), other)).statusCode, 404);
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
  assert.deepEqual(await row(world.id), taken.state);
});

test("a throw needs the owner's avatar near that animal; the server's roll decides; a repeat does not throw twice", async () => {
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
  assert.deepEqual(escaped.outcome, {
    target: "fighter",
    caught: false,
    roll: 0.4,
    chance: 0.4,
    guaranteed: false,
  });
  assert.equal(escaped.state.balls, 3);
  assert.equal(escaped.state.escapedInRow.fighter, 1);
  assert.ok(escaped.state.restUntil.fighter > Date.now() - 1);
  state = escaped.state;
  // The escaped bird rests first. Its rest is its own: the summit is open meanwhile.
  assert.equal(
    code(await req("POST", url + "/actions", throwBall("fighter", state.revision))),
    "BIRD_RESTING",
  );
  avatar.point = SUMMIT;
  app.get(BirdService).roll = () => 0.2;
  const summit = ok(
    await req("POST", url + "/actions", throwBall("zapdos", state.revision)),
  );
  assert.deepEqual(summit.outcome, {
    target: "zapdos",
    caught: false,
    roll: 0.2,
    chance: 0.1,
    guaranteed: false,
  });
  state = summit.state;
  // Now both rest, and nothing can be thrown at either.
  for (const [target, point] of [
    ["zapdos", SUMMIT],
    ["fighter", MEADOW],
  ]) {
    avatar.point = point;
    assert.equal(
      code(await req("POST", url + "/actions", throwBall(target, state.revision))),
      "BIRD_RESTING",
    );
  }
  await stored(world.id, ["restUntil"], {});
  app.get(BirdService).roll = () => 0.39;
  avatar.point = MEADOW;
  const thrown = throwBall("fighter", state.revision);
  const caught = ok(await req("POST", url + "/actions", thrown));
  assert.deepEqual(caught.outcome, {
    target: "fighter",
    caught: true,
    roll: 0.39,
    chance: 0.4,
    guaranteed: false,
  });
  assert.equal(caught.state.balls, 1);
  assert.deepEqual(caught.state.caught, ["fighter"]);
  assert.equal(caught.state.escapedInRow.fighter, 0);
  assert.equal(caught.state.restUntil.fighter, undefined);
  // The same request again is answered from its receipt: no second ball, the same result.
  const replay = ok(await req("POST", url + "/actions", thrown));
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.outcome, caught.outcome);
  assert.deepEqual(replay.state, caught.state);
  assert.equal(replay.message, caught.message);
  // The same request number may not be reused for a different throw.
  const reused = await req("POST", url + "/actions", {
    ...thrown,
    action: { op: "throw", target: "zapdos" },
  });
  assert.equal(reused.statusCode, 409);
  assert.equal(code(reused), "BIRD_KEY_REUSED");
  // Nor for letting one go.
  assert.equal(
    code(
      await req("POST", url + "/actions", {
        ...thrown,
        action: { op: "release", target: "fighter" },
      }),
    ),
    "BIRD_KEY_REUSED",
  );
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
    4,
  );
  assert.equal(ok(await req("GET", url)).state.revision, caught.state.revision);
});

test("a thunderstorm helps with Zapdos, and a bird that keeps escaping is caught for certain", async () => {
  const second = await island("雷雨测试岛", 20261127);
  const here = `/birds/${second.id}`;
  avatar.point = SUMMIT;
  const before = ok(await req("GET", here)).state;
  app.get(BirdService).roll = () => 0.2;
  const calm = ok(
    await req("POST", here + "/actions", throwBall("zapdos", before.revision)),
  );
  assert.deepEqual(calm.outcome, {
    target: "zapdos",
    caught: false,
    roll: 0.2,
    chance: 0.1,
    guaranteed: false,
  });
  await stored(second.id, ["restUntil"], {});
  await pool.query(
    `UPDATE worlds SET snapshot = jsonb_set(snapshot, '{environment,weather}', '"thunder"') WHERE id=$1`,
    [second.id],
  );
  app.get(BirdService).roll = () => 0.3;
  const storm = ok(
    await req("POST", here + "/actions", throwBall("zapdos", calm.state.revision)),
  );
  assert.equal(storm.outcome.chance, 1 / 3);
  assert.equal(storm.outcome.caught, true);
  assert.deepEqual(storm.state.caught, ["zapdos"]);
  assert.equal(storm.state.balls, 1);

  // A third island: five escapes in a row are forgiven on the next throw, whatever the roll.
  const third = await island("保底测试岛", 20261128);
  const there = `/birds/${third.id}`;
  await stored(third.id, ["escapedInRow"], { zapdos: 5, fighter: 0 });
  app.get(BirdService).roll = () => 0.999;
  const forgiven = ok(
    await req("POST", there + "/actions", throwBall("zapdos", 0)),
  );
  assert.equal(forgiven.outcome.guaranteed, true);
  assert.equal(forgiven.outcome.caught, true);
  assert.deepEqual(forgiven.state.caught, ["zapdos"]);
  // Balls cannot be bought: the record has no stars or money in it.
  assert.deepEqual(Object.keys(forgiven.state).sort(), Object.keys(fresh()).sort());
  // Malformed requests are refused before anything is read or written.
  for (const bad of [
    { actionId: randomUUID(), expectedRevision: 1, action: { op: "throw", bird: "pikachu" } },
    { actionId: randomUUID(), expectedRevision: 1, action: { op: "throw", target: "皮卡丘" } },
    { actionId: randomUUID(), expectedRevision: 1, action: { op: "release" } },
    { actionId: randomUUID(), action: { op: "gift" } },
    { actionId: randomUUID(), expectedRevision: 1, action: { op: "gift" }, extra: true },
    { actionId: "not-a-uuid", expectedRevision: 1, action: { op: "gift" } },
    {},
  ]) {
    const r = await req("POST", there + "/actions", bad);
    assert.equal(r.statusCode, 400, r.body);
  }
  assert.equal(ok(await req("GET", there)).state.revision, 1);
  // With no ball left and the day's gift taken, only waiting helps.
  avatar.point = MEADOW;
  await stored(third.id, ["balls"], 0);
  assert.equal(
    code(await req("POST", there + "/actions", throwBall("fighter", 1))),
    "NO_BALLS",
  );
  // Tomorrow's free ball is the way out; today's has not been taken on this island.
  const day = ok(await req("POST", there + "/actions", request({ op: "gift" }, 1)));
  assert.equal(day.state.balls, 1);
  assert.equal(day.giftReady, false);
  assert.equal(
    code(await req("POST", there + "/actions", request({ op: "gift" }, day.state.revision))),
    "GIFT_TAKEN",
  );
});

test("every named resident can be caught, from the ground it lives on and from nowhere else", async () => {
  const isle = await island("全岛收服测试岛", 20261202);
  const here = `/birds/${isle.id}`;
  app.get(BirdService).roll = () => 0;
  let state = ok(await req("GET", here)).state;
  assert.deepEqual(state.caught, []);
  const caught = [];
  for (const [id, name, home] of [
    ["tuantuan", "团团", HOMES.tuantuan],
    ["fengshao", "风哨", HOMES.fengshao],
    ["pikachu", "皮卡丘", HOMES.pikachu],
  ]) {
    // Across the island: refused, and no ball leaves.
    avatar.point = FAR;
    const away = await req("POST", here + "/actions", throwBall(id, state.revision));
    assert.equal(code(away), "PLAYER_NOT_NEAR", name);
    assert.equal(ok(await req("GET", here)).state.balls, state.balls);
    // Well-formed but nobody on the island: said as such, not as "go closer".
    avatar.point = HOMES.tuantuan;
    assert.equal(
      code(await req("POST", here + "/actions", throwBall("mewtwo", state.revision))),
      "BIRD_UNKNOWN",
    );
    // Standing where it lives: caught on the first ball.
    avatar.point = home;
    const made = ok(await req("POST", here + "/actions", throwBall(id, state.revision)));
    assert.equal(made.outcome.target, id);
    assert.equal(made.outcome.chance, 0.6);
    assert.equal(made.outcome.caught, true);
    assert.match(made.message, new RegExp(name));
    caught.push(id);
    assert.deepEqual(made.state.caught, caught);
    state = made.state;
  }
  assert.equal(state.balls, 0);
  // Letting one go is the owner's to do from anywhere; its ball is not returned.
  avatar.point = FAR;
  const gone = release("tuantuan", state.revision);
  const freed = ok(await req("POST", here + "/actions", gone));
  assert.deepEqual(freed.state.caught, ["fengshao", "pikachu"]);
  assert.equal(freed.state.balls, 0);
  assert.equal(freed.state.revision, state.revision + 1);
  assert.equal(freed.outcome, undefined);
  assert.match(freed.message, /团团回到了原来的家/);
  // Answered from its receipt when repeated; refused when asked anew.
  const replay = ok(await req("POST", here + "/actions", gone));
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.state, freed.state);
  assert.equal(replay.message, freed.message);
  assert.equal(code(await req("POST", here + "/actions", release("tuantuan", freed.state.revision))), "NOT_CAUGHT");
  assert.deepEqual(await row(isle.id), freed.state);
});

test("at most five are caught at once; a sixth is refused without spending a ball, and letting one go makes room", async () => {
  const isle = await island("五个伙伴测试岛", 20261203);
  const here = `/birds/${isle.id}`;
  await stored(isle.id, ["balls"], 5);
  avatar.everywhere = true;
  try {
    app.get(BirdService).roll = () => 0;
    let state = ok(await req("GET", here)).state;
    const five = ["tuantuan", "gaogao", "fangfang", "pikachu", "leafeon"];
    for (const id of five) {
      state = ok(await req("POST", here + "/actions", throwBall(id, state.revision))).state;
    }
    assert.deepEqual(state.caught, five);
    assert.equal(state.balls, 0);
    // Said in terms of the party, even with no ball left.
    let full = await req("POST", here + "/actions", throwBall("vaporeon", state.revision));
    assert.equal(code(full), "PARTY_FULL");
    assert.match(full.json().error.message, /放生/);
    // And with balls to spare, none is spent.
    await stored(isle.id, ["balls"], 3);
    full = await req("POST", here + "/actions", throwBall("vaporeon", state.revision));
    assert.equal(code(full), "PARTY_FULL");
    const kept = ok(await req("GET", here)).state;
    assert.equal(kept.balls, 3);
    assert.equal(kept.revision, state.revision);
    assert.deepEqual(kept.caught, five);
    // Letting one go makes room for exactly one more; the others keep their order.
    const freed = ok(await req("POST", here + "/actions", release("gaogao", state.revision)));
    assert.deepEqual(freed.state.caught, ["tuantuan", "fangfang", "pikachu", "leafeon"]);
    state = ok(
      await req("POST", here + "/actions", throwBall("vaporeon", freed.state.revision)),
    ).state;
    assert.deepEqual(state.caught, ["tuantuan", "fangfang", "pikachu", "leafeon", "vaporeon"]);
    assert.equal(state.balls, 2);
    assert.equal(code(await req("POST", here + "/actions", throwBall("gaogao", state.revision))), "PARTY_FULL");
    // Nobody is let go who was not caught, wild or not.
    assert.equal(code(await req("POST", here + "/actions", release("zapdos", state.revision))), "NOT_CAUGHT");
    assert.equal(
      (await pool.query("SELECT count(*)::int AS n FROM bird_actions WHERE world_id=$1", [isle.id])).rows[0].n,
      7,
    );
  } finally {
    avatar.everywhere = false;
  }
});

test("a record written before every animal could be caught is read as a current one, and stored as one at its next change", async () => {
  const isle = await island("旧记录测试岛", 20261204, {
    version: 1,
    revision: 7,
    balls: 2,
    caught: { zapdos: true, fighter: false },
    throws: { zapdos: 4, fighter: 1 },
    escapedInRow: { zapdos: 0, fighter: 0 },
    restUntil: 0,
    giftDay: "2026-11-25",
    history: [
      { at: 1, bird: "zapdos", caught: false },
      { at: 2, bird: "zapdos", caught: true },
    ],
  });
  const here = `/birds/${isle.id}`;
  const read = ok(await req("GET", here)).state;
  assert.deepEqual(read, {
    version: 2,
    revision: 7,
    balls: 2,
    caught: ["zapdos"],
    throws: { zapdos: 4, fighter: 1 },
    escapedInRow: { zapdos: 0, fighter: 0 },
    restUntil: {},
    giftDay: "2026-11-25",
    history: [
      { at: 1, target: "zapdos", caught: false },
      { at: 2, target: "zapdos", caught: true },
    ],
  });
  // Reading changed nothing on disk.
  assert.equal((await row(isle.id)).version, 1);
  avatar.everywhere = true;
  try {
    // A request built on what was read is applied: the revision carried over.
    const gifted = ok(await req("POST", here + "/actions", request({ op: "gift" }, 7)));
    assert.equal(gifted.state.revision, 8);
    assert.equal(gifted.state.balls, 3);
    assert.equal((await row(isle.id)).version, 2);
    assert.deepEqual(await row(isle.id), gifted.state);
    assert.equal(code(await req("POST", here + "/actions", throwBall("zapdos", 8))), "BIRD_CAUGHT");
    // The other bird, never caught, is simply there to be caught.
    app.get(BirdService).roll = () => 0;
    const fighter = ok(await req("POST", here + "/actions", throwBall("fighter", 8)));
    assert.deepEqual(fighter.state.caught, ["zapdos", "fighter"]);
    const freed = ok(await req("POST", here + "/actions", release("zapdos", fighter.state.revision)));
    assert.deepEqual(freed.state.caught, ["fighter"]);
    assert.match(freed.message, /飞回了山顶/);
  } finally {
    avatar.everywhere = false;
  }
});
