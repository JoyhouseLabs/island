import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { createApplication } from "../dist/app.js";
import { learningReturnPath } from "../dist/auth/joyhouse-auth.js";
import { trainingProgress } from "../dist/learning/progress.js";
import { programs, assess } from "../dist/learning/programs.js";
import { migrateTestDatabase } from "../../../scripts/migrate-test-database.mjs";
const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl || !new URL(databaseUrl).pathname.endsWith("_test"))
  throw Error("explicit *_test database required");
const pool = new pg.Pool({ connectionString: databaseUrl });
const origin = "http://localhost:5178";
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
let app, http, owner, other;
const prefs = { minutes: "5", presentation: "2d", goal: "practice" };
const request = (method, path, payload, cookie = owner) =>
  http.inject({
    method,
    url: `/api/learning${path}`,
    headers: { origin, ...(cookie ? { cookie } : {}) },
    ...(payload === undefined ? {} : { payload }),
  });
async function login(name) {
  const r = await http.inject({
    method: "POST",
    url: "/api/auth/development",
    payload: { name },
    headers: { origin },
  });
  assert.equal(r.statusCode, 201);
  return r.headers["set-cookie"].split(";")[0];
}
const enroll = async (id, cookie = owner) => {
  const r = await request("POST", `/programs/${id}/enroll`, prefs, cookie);
  assert.equal(r.statusCode, 201, r.body);
  return r.json();
};
const start = async (plan, task, cookie = owner) => {
  const r = await request(
    "POST",
    `/plans/${plan.id}/attempts`,
    { taskId: task },
    cookie,
  );
  assert.equal(r.statusCode, 201, r.body);
  return r.json();
};
async function solution(a) {
  const d = (
    await pool.query("SELECT definition FROM training_attempts WHERE id=$1", [
      a.id,
    ])
  ).rows[0].definition;
  return {
    choices: Object.fromEntries(
      d.questions.map((q) => [
        q.id,
        d.expected[q.id]?.split("|")[0] ??
          (q.id === "second" ? q.options[1].id : q.options[0].id),
      ]),
    ),
    explanation: d.explanationRequired ? "我比较了底面、顶点和垂直关系。" : "",
    ...(d.target ?? {}),
  };
}
async function submit(a, answer, extras = {}) {
  return request("POST", `/attempts/${a.id}/submissions`, {
    revision: a.revision,
    answer,
    submissionId: randomUUID(),
    ...extras,
  });
}
before(async () => {
  await migrateTestDatabase(pool);
  process.env.LEARNING_ENABLED = "true";
  process.env.ADAPTIVE_LEARNING_ENABLED = "true";
  app = await createApplication(config);
  http = app.getHttpAdapter().getInstance();
  owner = await login(`training_${randomUUID().slice(0, 8)}`);
  other = await login(`training_other_${randomUUID().slice(0, 8)}`);
});
after(async () => {
  await app?.close();
  await pool.end();
});

test("training feature, ownership, schema validation, enrollment concurrency and OAuth paths", async () => {
  delete process.env.ADAPTIVE_LEARNING_ENABLED;
  assert.equal(
    (await request("GET", "/programs")).json().error.code,
    "FEATURE_DISABLED",
  );
  process.env.ADAPTIVE_LEARNING_ENABLED = "true";
  assert.equal(
    (await request("GET", "/programs", undefined, "")).statusCode,
    401,
  );
  const catalog = (await request("GET", "/programs")).json();
  assert.equal(catalog.programs.length, 2);
  assert.ok(catalog.programs.every((p) => p.tasks.length === 6));
  assert.ok(!JSON.stringify(catalog).includes('"expected"'));
  const [p, same] = await Promise.all([
    enroll("spatial-models-starter"),
    enroll("spatial-models-starter"),
  ]);
  assert.equal(p.id, same.id);
  assert.equal(
    (await request("GET", `/plans/${p.id}`, undefined, other)).statusCode,
    404,
  );
  assert.equal(
    (
      await request("POST", `/plans/${p.id}/attempts`, { taskId: "height" })
    ).json().error.code,
    "TASK_ORDER",
  );
  const [a, b] = await Promise.all([start(p, "observe"), start(p, "observe")]);
  assert.equal(a.id, b.id);
  assert.equal(
    (await request("GET", `/attempts/${a.id}`, undefined, other)).statusCode,
    404,
  );
  assert.equal(
    (await request("POST", `/attempts/${a.id}/hint`, undefined, other))
      .statusCode,
    404,
  );
  assert.ok(!JSON.stringify(a.activity).includes('"expected"'));
  assert.deepEqual(a.activity.hints, []);
  assert.equal(
    (
      await request("PUT", `/attempts/${a.id}/draft`, {
        revision: 1,
        answer: { choices: { forged: "answer" } },
      })
    ).statusCode,
    400,
  );
  const save = await request("PUT", `/attempts/${a.id}/draft`, {
    revision: a.revision,
    answer: { choices: {}, explanation: "留待稍后" },
  });
  assert.equal(save.statusCode, 200);
  assert.equal(
    (await submit(a, await solution(a))).json().error.code,
    "TRAINING_CONFLICT",
  );
  assert.equal(
    (await request("GET", `/attempts/${a.id}`)).json().answer.explanation,
    "留待稍后",
  );
  for (const path of [
    "/learn/programs",
    "/learn/programs/spatial-models-starter",
    `/learn/plans/${p.id}`,
    `/learn/attempts/${a.id}`,
    `/learn/reports/${p.id}`,
  ])
    assert.equal(learningReturnPath(path), path);
  for (const path of [
    "/learn/programs/../admin",
    "/learn/plans/foo",
    "/learn/programs?redirect=evil",
  ])
    assert.equal(learningReturnPath(path), "/island");
});

test("wrong attempts remain immutable; remediation, assistance and idempotent concurrent submission", async () => {
  const p = await enroll("spatial-models-starter");
  let a = await start(p, "observe");
  const answer = await solution(a);
  answer.choices.shape = "cylinder";
  const key = randomUUID();
  const results = await Promise.all([
    submit(a, answer, { submissionId: key }),
    submit(a, answer, { submissionId: key }),
  ]);
  assert.ok(
    results.every((r) => r.statusCode === 201),
    results.map((r) => r.body).join("\n"),
  );
  const wrong = results[0].json();
  assert.equal(wrong.assessment.status, "revisit");
  assert.match(wrong.assessment.evidence[0].detail, /形体辨认/);
  let plan = (await request("GET", `/plans/${p.id}`)).json();
  assert.deepEqual(plan.completedTaskIds, []);
  assert.equal(plan.recommendation.taskId, "observe");
  assert.deepEqual(plan.recommendation.evidenceIds, [a.id]);
  assert.equal(
    (await submit(wrong, await solution(wrong))).json().error.code,
    "ATTEMPT_SUBMITTED",
  );
  a = await start(p, "observe");
  assert.notEqual(a.activity.variantId, wrong.activity.variantId);
  const hint = await request("POST", `/attempts/${a.id}/hint`);
  assert.equal(hint.statusCode, 201);
  a = hint.json();
  assert.equal(a.hint.source, "guide");
  const replay = (await request("POST", `/attempts/${a.id}/hint`)).json();
  assert.equal(replay.revision, a.revision);
  a = (await submit(a, await solution(a))).json();
  assert.equal(a.assessment.assistance, "supported");
  plan = (await request("GET", `/plans/${p.id}`)).json();
  assert.ok(plan.completedTaskIds.includes("observe"));
  assert.equal(plan.skills[0].state, "有提示完成");
  assert.equal(plan.recommendation.kind, "practice");
  assert.equal(plan.summary.completedTasks, 1);
  assert.equal(
    (await request("GET", `/attempts/${wrong.id}`)).json().answer.choices.shape,
    "cylinder",
  );
});

test("student six activities, target checks, frozen content, pause, variant evidence and delayed review", async () => {
  let plan = await enroll("spatial-models-starter");
  const paused = await request("PUT", `/plans/${plan.id}`, {
    revision: plan.revision,
    paused: true,
    preferences: prefs,
  });
  assert.equal(paused.statusCode, 200);
  plan = paused.json();
  assert.equal(
    (
      await request("POST", `/plans/${plan.id}/attempts`, { taskId: "height" })
    ).json().error.code,
    "PLAN_PAUSED",
  );
  const old = plan.revision;
  plan = (
    await request("PUT", `/plans/${plan.id}`, {
      revision: old,
      paused: false,
      preferences: prefs,
    })
  ).json();
  assert.equal(
    (
      await request("PUT", `/plans/${plan.id}`, {
        revision: old,
        paused: true,
        preferences: prefs,
      })
    ).json().error.code,
    "TRAINING_CONFLICT",
  );
  for (const task of plan.program.tasks.slice(1)) {
    let a = await start(plan, task.id);
    if (task.id === "reconstruct") {
      const bad = await solution(a);
      bad.height = 3.2;
      const r = await submit(a, bad);
      assert.equal(r.statusCode, 201);
      assert.equal(r.json().assessment.status, "revisit");
      a = await start(plan, task.id);
    }
    if (task.id === "transfer") {
      const bad = await solution(a);
      bad.choices.roof = "cylinder";
      assert.equal((await submit(a, bad)).json().assessment.status, "revisit");
      a = await start(plan, task.id);
      assert.equal(a.mode, "transfer");
    }
    const r = await submit(a, await solution(a));
    assert.equal(r.statusCode, 201, r.body);
    assert.equal(r.json().assessment.status, "demonstrated");
  }
  plan = (await request("GET", `/plans/${plan.id}`)).json();
  assert.equal(plan.completedTaskIds.length, 6);
  assert.ok(plan.reviewAt);
  const oldTitle = programs[0].program.title;
  programs[0].program.title = "changed runtime title";
  try {
    assert.equal(
      (await request("GET", `/plans/${plan.id}`)).json().program.title,
      oldTitle,
    );
  } finally {
    programs[0].program.title = oldTitle;
  }
  await pool.query(
    "UPDATE training_plans SET review_at=now()-interval '1 day' WHERE id=$1",
    [plan.id],
  );
  let a = await start(plan, "independent");
  assert.equal(a.mode, "review");
  const beforeReview = (await request("GET", `/plans/${plan.id}`)).json()
    .reviewAt;
  const wrongReview = await solution(a);
  wrongReview.height = wrongReview.height === 3.2 ? 0.8 : 3.2;
  assert.equal(
    (await submit(a, wrongReview)).json().assessment.status,
    "revisit",
  );
  plan = (await request("GET", `/plans/${plan.id}`)).json();
  assert.equal(plan.reviewAt, beforeReview);
  assert.equal(plan.summary.reviewDue, true);
  a = await start(plan, "independent");
  assert.equal((await submit(a, await solution(a))).statusCode, 201);
  plan = (await request("GET", `/plans/${plan.id}`)).json();
  assert.ok(plan.skills.some((s) => s.state === "有延后回顾证据"));
  assert.equal(plan.summary.reviewDue, false);
  assert.equal(plan.summary.completedTasks, 6);
});

test("adult practice supports skipping and pausing; facts have evidence but feelings never have scores", async () => {
  let plan = await enroll("emotion-awareness-response");
  for (const task of plan.program.tasks) {
    let a = await start(plan, task.id);
    assert.equal(
      (
        await submit(
          a,
          { choices: {}, explanation: "不应被收集的私人日记" },
          { skip: true },
        )
      ).statusCode,
      400,
    );
    if (task.id === "goal") {
      assert.equal(
        (
          await submit(a, { choices: {}, explanation: "" }, { skip: true })
        ).json().assessment.status,
        "skipped",
      );
      continue;
    }
    if (task.id === "facts") {
      const wrong = await solution(a);
      wrong.choices.fact = "motive";
      assert.equal(
        (await submit(a, wrong)).json().assessment.status,
        "revisit",
      );
      a = await start(plan, task.id);
    }
    const answer = await solution(a);
    if (task.id === "reflection") answer.choices.next = "pause";
    const r = await submit(a, answer);
    assert.equal(r.statusCode, 201, r.body);
    assert.equal(
      r.json().assessment.status,
      task.id === "facts" ? "demonstrated" : "participated",
    );
    assert.equal(r.json().assessment.score, undefined);
  }
  plan = (await request("GET", `/plans/${plan.id}`)).json();
  assert.equal(plan.paused, true);
  assert.equal(plan.recommendation, null);
  assert.equal(plan.completedTaskIds.length, 6);
  assert.equal(plan.skills[0].state, "尚无证据");
  assert.equal(plan.summary.completedTasks, 5);
  assert.equal(plan.summary.skippedTasks, 1);
  assert.equal(plan.taskProgress[0].status, "skipped");
});

test("AI can only choose fixed hints; invalid output falls back, reservations prevent duplicate calls", async () => {
  const aiApp = await createApplication({
    ...config,
    llm: {
      baseUrl: "https://ai.invalid",
      apiKey: "fake-test-key",
      model: "test",
      ttsModel: "test",
      ttsVoice: null,
    },
  });
  const original = globalThis.fetch;
  const inject = aiApp
    .getHttpAdapter()
    .getInstance()
    .inject.bind(aiApp.getHttpAdapter().getInstance());
  let calls = 0;
  try {
    globalThis.fetch = async (_url, options) => {
      calls++;
      const body = JSON.parse(options.body);
      assert.equal(body.messages.length, 2);
      assert.ok(!body.messages[1].content.includes("explanation"));
      return new Response(
        JSON.stringify({ choices: [{ message: { content: '{"index":1}' } }] }),
      );
    };
    const p = await enroll("spatial-models-starter", other);
    const a = await start(p, "observe", other);
    const make = () =>
      inject({
        method: "POST",
        url: `/api/learning/attempts/${a.id}/hint`,
        headers: { origin, cookie: other },
      });
    const result = await Promise.all([make(), make()]);
    assert.ok(result.every((r) => r.statusCode === 201));
    assert.equal(calls, 1);
    assert.equal(
      (await request("GET", `/attempts/${a.id}`, undefined, other)).json().hint
        .source,
      "ai-selected",
    );
    const fresh = await enroll("emotion-awareness-response", other);
    const next = await start(fresh, "goal", other);
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          choices: [
            { message: { content: '{"index":99,"text":"unapproved"}' } },
          ],
        }),
      );
    const fallback = await inject({
      method: "POST",
      url: `/api/learning/attempts/${next.id}/hint`,
      headers: { origin, cookie: other },
    });
    assert.equal(fallback.json().hint.source, "guide");
    assert.ok(!fallback.body.includes("unapproved"));
  } finally {
    globalThis.fetch = original;
    await aiApp.close();
  }
});

test("every finite variant uses reachable parameters and permits approved multiple solutions", () => {
  for (const program of programs)
    for (const variants of Object.values(program.variants))
      for (const d of variants) {
        for (const [key, value] of Object.entries(d.expected))
          for (const option of value.split("|"))
            assert.ok(
              d.questions
                .find((q) => q.id === key)
                ?.options.some((o) => o.id === option),
            );
        if (d.target)
          for (const p of [d.target.height, d.target.size])
            assert.ok(Math.abs(p * 10 - Math.round(p * 10)) < 1e-8);
      }
  const d = programs[0].variants.transfer[0];
  for (const roof of ["cone", "square-pyramid"])
    assert.equal(
      assess(
        d,
        {
          choices: { roof, support: "cylinder" },
          explanation: "选择收尖的屋顶",
        },
        false,
        false,
      ).status,
      "demonstrated",
    );
});

// Each latest submission matters; a later success on another task must not hide a gap.
function record(program, taskId, status, day, assistance = "independent") {
  return {
    id: `${taskId}-${day}`,
    status: "submitted",
    activity: { task: program.tasks.find((t) => t.id === taskId) },
    assessment: { status, assistance },
    submittedAt: `2026-01-${String(day).padStart(2, "0")}T00:00:00Z`,
  };
}
test("recommendations retain unresolved tasks, respect goals and prioritize active work", () => {
  const program = programs[0].program;
  const attempts = [
    record(program, "observe", "demonstrated", 1),
    record(program, "height", "revisit", 2),
    record(program, "observe", "demonstrated", 3),
  ];
  const derive = (goal, records = attempts) =>
    trainingProgress(
      program,
      records,
      ["observe"],
      { ...prefs, goal },
      false,
      null,
    );
  assert.equal(derive("explore").recommendation.taskId, "height");
  assert.equal(derive("review").recommendation.kind, "remediate");
  const supported = [
    record(program, "observe", "demonstrated", 1, "supported"),
  ];
  assert.equal(derive("practice", supported).recommendation.taskId, "observe");
  assert.equal(derive("explore", supported).recommendation.taskId, "height");
  const active = {
    id: "active",
    status: "active",
    assessment: null,
    activity: { task: program.tasks[0] },
  };
  assert.equal(
    derive("review", [...attempts, active]).recommendation.kind,
    "resume",
  );
  assert.equal(
    trainingProgress(program, attempts, [], prefs, true, null).recommendation,
    null,
  );
});

test("review prefers least recently practiced content and excludes skipped/self-reflection records", () => {
  const program = programs[1].program;
  const attempts = [
    record(program, "goal", "skipped", 1),
    record(program, "facts", "demonstrated", 2),
    record(program, "options", "participated", 3),
    record(program, "facts", "demonstrated", 4),
    record(program, "reflection", "participated", 5),
  ];
  const p = trainingProgress(
    program,
    attempts,
    ["goal", "facts", "options", "reflection"],
    { ...prefs, goal: "review" },
    false,
    null,
  );
  assert.equal(p.recommendation.taskId, "options");
  assert.equal(p.recommendation.kind, "review");
  assert.deepEqual(p.recommendation.evidenceIds, ["options-3"]);
  const skipped = program.tasks.map((t, i) =>
    record(program, t.id, "skipped", i + 1),
  );
  const allSkipped = trainingProgress(
    program,
    skipped,
    program.tasks.map((t) => t.id),
    prefs,
    false,
    "2026-01-01T00:00:00Z",
  );
  assert.equal(allSkipped.recommendation, null);
  assert.equal(allSkipped.summary.completedTasks, 0);
  assert.equal(allSkipped.summary.skippedTasks, 6);
  const previouslyCompleted = trainingProgress(
    program,
    [
      record(program, "goal", "participated", 1),
      record(program, "goal", "skipped", 2),
    ],
    ["goal"],
    prefs,
    false,
    null,
  );
  assert.equal(previouslyCompleted.summary.completedTasks, 1);
  assert.equal(previouslyCompleted.summary.skippedTasks, 0);
  assert.equal(previouslyCompleted.taskProgress[0].status, "completed");
});

test("assessment feedback identifies the specific incorrect choice and parameter direction", () => {
  const model = programs[0].variants.reconstruct[0];
  const result = assess(
    model,
    {
      ...model.target,
      choices: {},
      explanation: "",
      height: model.target.height + 0.2,
    },
    false,
    false,
  );
  assert.equal(result.status, "revisit");
  assert.match(result.evidence.at(-1).detail, /高度偏高/);
  assert.doesNotMatch(
    result.evidence.at(-1).detail,
    /形体种类还不匹配|底面大小偏/,
  );
  assert.equal(result.rubricVersion, "pilot-rules-2");
  const height = programs[0].variants.height[0];
  const wrong = assess(
    height,
    { choices: { height: "slant" }, explanation: "" },
    false,
    false,
  );
  assert.match(wrong.evidence[0].detail, /垂直底面/);
});
