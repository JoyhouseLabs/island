import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { StarlightService } from "../dist/residents/starlight-play.js";
import { emptyStarlight } from "../../../open/packages/world-core/dist/index.js";

// Transaction model fixture. Exercises service ordering/replay/rollback; does not
// claim to validate PostgreSQL SQL or locks (covered by starlight.test.mjs).
function fixture() {
  const owner = randomUUID(),
    world = randomUUID(),
    parent = randomUUID();
  let saved = emptyStarlight(),
    receipts = new Map(),
    queue = Promise.resolve(),
    near = true;
  const query = async (sql, params) => {
    if (sql.includes("SELECT w.snapshot"))
      return {
        rows:
          params[0] === world && params[1] === owner
            ? [{ snapshot: { entities: [] }, parent_id: parent }]
            : [],
      };
    if (sql.includes("SELECT w.owner_id"))
      return {
        rows:
          params[0] === world
            ? [
                {
                  owner_id: owner,
                  sharing: "link",
                  share_token: "share-secret",
                  state: structuredClone(saved),
                },
              ]
            : [],
      };
    if (sql.startsWith("SELECT state"))
      return { rows: [{ state: structuredClone(saved) }] };
    if (sql.startsWith("SELECT request_hash"))
      return { rows: receipts.has(params[1]) ? [receipts.get(params[1])] : [] };
    if (sql.startsWith("INSERT INTO starlight_play")) {
      saved = JSON.parse(params[1]);
      return { rows: [] };
    }
    if (sql.startsWith("INSERT INTO starlight_actions")) {
      receipts.set(params[1], {
        request_hash: params[3],
        message: params[5],
        delta: JSON.parse(params[6]),
      });
      return { rows: [] };
    }
    throw Error("Unexpected fixture query: " + sql);
  };
  const db = {
    pool: { query },
    transaction(fn) {
      const run = queue.then(async () => {
        const before = structuredClone(saved),
          ops = new Map(receipts);
        try {
          return await fn({ query });
        } catch (e) {
          saved = before;
          receipts = ops;
          throw e;
        }
      });
      queue = run.catch(() => {});
      return run;
    },
  };
  const service = new StarlightService(db, { hasPlayerNear: () => near });
  const action = (a, rev = saved.revision, key = randomUUID()) => ({
    actionId: key,
    expectedRevision: rev,
    action: a,
  });
  return {
    owner,
    world,
    service,
    action,
    get state() {
      return saved;
    },
    get receipts() {
      return receipts;
    },
    setNear(value) {
      near = value;
    },
  };
}
const harvest = {
  op: "harvest",
  nodeId: "branch-east",
  position: { x: 13, z: 14 },
};
const errorCode = (code) => (e) => e.getResponse().error.code === code;
test("service authenticates ownership before mutation and requires a live walking position", async () => {
  const f = fixture();
  await assert.rejects(
    f.service.act(f.world, randomUUID(), f.action(harvest)),
    errorCode("PLAY_NOT_FOUND"),
  );
  f.setNear(false);
  await assert.rejects(
    f.service.act(f.world, f.owner, f.action(harvest)),
    errorCode("PLAYER_NOT_READY"),
  );
  assert.equal(f.state.revision, 0);
  assert.equal(f.receipts.size, 0);
});
test("service rejects malformed requests and unknown resource identifiers", async () => {
  const f = fixture();
  await assert.rejects(
    f.service.act(f.world, f.owner, { ...f.action(harvest), reward: 300 }),
    errorCode("INVALID_PLAY_ACTION"),
  );
  await assert.rejects(
    f.service.act(
      f.world,
      f.owner,
      f.action({ ...harvest, nodeId: "unknown" }),
    ),
    errorCode("UNKNOWN_RESOURCE"),
  );
  assert.equal(f.state.revision, 0);
});
test("same request replays once and returns the latest state, not an old snapshot", async () => {
  const f = fixture(),
    req = f.action(harvest);
  await f.service.act(f.world, f.owner, req);
  await f.service.act(
    f.world,
    f.owner,
    f.action({
      op: "harvest",
      nodeId: "stone-east",
      position: { x: 6, z: 18 },
    }),
  );
  f.setNear(false); // A lost response remains replayable after disconnecting.
  const replay = await f.service.act(f.world, f.owner, req);
  assert.equal(replay.replayed, true);
  assert.equal(replay.state.revision, 2);
  assert.equal(replay.state.materials.branch, 3);
  assert.equal(replay.state.materials.pebble, 2);
  assert.equal(f.receipts.size, 2);
  assert.deepEqual(f.receipts.get(req.actionId).delta, {
    moonfruit: 0,
    branch: 3,
    pebble: 0,
  });
});
test("reusing an operation key with different content is rejected", async () => {
  const f = fixture(),
    req = f.action(harvest);
  await f.service.act(f.world, f.owner, req);
  await assert.rejects(
    f.service.act(f.world, f.owner, {
      ...req,
      action: { op: "craft", blueprint: "basket" },
    }),
    errorCode("PLAY_KEY_REUSED"),
  );
  assert.equal(f.state.materials.branch, 3);
});
test("concurrent actions serialize and exactly one stale revision loses", async () => {
  const f = fixture();
  const outcomes = await Promise.allSettled([
    f.service.act(f.world, f.owner, f.action(harvest, 0)),
    f.service.act(f.world, f.owner, f.action(harvest, 0)),
  ]);
  assert.equal(outcomes.filter((x) => x.status === "fulfilled").length, 1);
  assert.equal(f.state.materials.branch, 3);
  assert.equal(f.state.revision, 1);
  const failed = outcomes.find((x) => x.status === "rejected");
  assert.equal(failed.reason.getResponse().error.code, "PLAY_CONFLICT");
});
test("atomic build failure changes neither balance nor receipts; successful retry spends once", async () => {
  const f = fixture();
  await f.service.act(f.world, f.owner, f.action(harvest));
  const invalid = f.action({
    op: "build",
    blueprint: "basket",
    placement: { x: 0, z: 10, rotation: 0, color: "gold" },
  });
  await assert.rejects(
    f.service.act(f.world, f.owner, invalid),
    errorCode("INVALID_PLACEMENT"),
  );
  assert.equal(f.state.materials.branch, 3);
  assert.equal(f.receipts.size, 1);
  const valid = f.action({
    op: "build",
    blueprint: "basket",
    placement: { x: 8, z: 15, rotation: 0, color: "gold" },
  });
  await f.service.act(f.world, f.owner, valid);
  await f.service.act(f.world, f.owner, valid);
  assert.equal(f.state.materials.branch, 0);
  assert.equal(f.state.structures.length, 1);
});
test("share links expose placed-world state but redact material balances and trial history", async () => {
  const f = fixture();
  await f.service.act(f.world, f.owner, f.action(harvest));
  await assert.rejects(
    f.service.read(f.world, null, "wrong"),
    errorCode("PLAY_NOT_FOUND"),
  );
  const read = await f.service.read(f.world, null, "share-secret");
  assert.equal(read.state.materials.branch, 0);
  assert.equal(read.state.trial, null);
  const own = await f.service.read(f.world, f.owner);
  assert.equal(own.state.materials.branch, 3);
});
