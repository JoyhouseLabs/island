import type {
  TrainingAttempt,
  TrainingPlan,
  TrainingProgram,
  TrainingPreferences,
} from "@island/contracts";

/** Derive reports and suggestions from immutable submissions, never from click counts. */
export function trainingProgress(
  program: TrainingProgram,
  attempts: TrainingAttempt[],
  completed: string[],
  preferences: TrainingPreferences,
  paused: boolean,
  reviewAt: string | null,
  now = Date.now(),
): Pick<TrainingPlan, "recommendation" | "taskProgress" | "summary"> {
  const submitted = attempts.filter((a) => a.assessment !== null);
  const active = attempts.find((a) => a.status === "active");
  const taskProgress = program.tasks.map((task, index) => {
    const history = submitted.filter((a) => a.activity.task.id === task.id);
    const latest = history.at(-1);
    const done = history.some(
      (a) =>
        a.assessment?.status === "demonstrated" ||
        a.assessment?.status === "participated",
    );
    const status =
      active?.activity.task.id === task.id
        ? "active"
        : latest?.assessment?.status === "revisit"
          ? "revisit"
          : done
            ? "completed"
            : latest?.assessment?.status === "skipped"
              ? "skipped"
              : program.tasks
                    .slice(0, index)
                    .every((t) => completed.includes(t.id))
                ? "available"
                : "locked";
    return {
      taskId: task.id,
      status,
      attempts: history.length,
      latestAttemptId: latest?.id ?? null,
    } satisfies TrainingPlan["taskProgress"][number];
  });
  // A later skipped retry does not erase an earlier completed activity.
  const completedCount = program.tasks.filter((t) =>
    submitted.some(
      (a) =>
        a.activity.task.id === t.id &&
        ["demonstrated", "participated"].includes(a.assessment!.status),
    ),
  ).length;
  const summary = {
    completedTasks: completedCount,
    skippedTasks: completed.filter(
      (id) =>
        !submitted.some(
          (a) =>
            a.activity.task.id === id &&
            ["demonstrated", "participated"].includes(a.assessment!.status),
        ),
    ).length,
    totalTasks: program.tasks.length,
    submittedAttempts: submitted.length,
    supportedAttempts: submitted.filter(
      (a) =>
        a.assessment?.status !== "skipped" &&
        a.assessment?.assistance === "supported",
    ).length,
    reviewDue: !!reviewAt && Date.parse(reviewAt) <= now,
  };
  let recommendation: TrainingPlan["recommendation"] = null;
  const suggest = (
    a: TrainingAttempt,
    kind: NonNullable<TrainingPlan["recommendation"]>["kind"],
    reason: string,
  ) => ({ taskId: a.activity.task.id, kind, reason, evidenceIds: [a.id] });
  const latestByTask = program.tasks
    .map((t) => submitted.filter((a) => a.activity.task.id === t.id).at(-1))
    .filter((a): a is TrainingAttempt => !!a);
  const unresolved = latestByTask.find(
    (a) => a.assessment?.status === "revisit",
  );
  const supported = latestByTask.find(
    (a) =>
      a.assessment?.status === "demonstrated" &&
      a.assessment.assistance === "supported",
  );
  const next = program.tasks.find((t) => !completed.includes(t.id));
  // Exclude optional self-reflection and skipped activities from automatic review.
  const reviewCandidates = latestByTask.filter(
    (a) =>
      a.activity.task.stage !== "baseline" &&
      a.activity.task.stage !== "reflection" &&
      a.assessment?.status !== "skipped",
  );
  reviewCandidates.sort(
    (a, b) => Date.parse(a.submittedAt!) - Date.parse(b.submittedAt!),
  );
  const review = reviewCandidates[0];
  if (!paused) {
    if (active)
      recommendation = suggest(
        active,
        "resume",
        "先接着上次尚未提交的练习，输入会保留。",
      );
    else if (unresolved)
      recommendation = suggest(
        unresolved,
        "remediate",
        `“${unresolved.activity.task.title}”还有一项需要再看看。先对照反馈，再换个变式；原记录会保留。`,
      );
    else if (preferences.goal === "practice" && supported)
      recommendation = suggest(
        supported,
        "practice",
        "你选择了多练习。这项活动上次使用过提示，可以换个变式，尝试不看提示完成。",
      );
    else if (
      review &&
      (preferences.goal === "review" || (!next && summary.reviewDue))
    )
      recommendation = suggest(
        review,
        "review",
        summary.reviewDue
          ? "已到你选择的回顾日期，先回顾较早练过的内容。需要提示也没关系。"
          : "你选择了回顾已学内容，先换个变式复习较早的活动。这是提前复习，不计作延后回顾。",
      );
    else if (next)
      recommendation = {
        taskId: next.id,
        kind: "next",
        reason: `继续计划中的“${next.title}”。每次约 ${Math.min(next.minutes, Number(preferences.minutes))} 分钟，时间到了可以先保存。`,
        evidenceIds: submitted.at(-1) ? [submitted.at(-1)!.id] : [],
      };
    else if (review)
      recommendation = suggest(
        review,
        "practice",
        "阶段活动已走完。可以再练一个变式，也可以休息，等到自选回顾日期再来。",
      );
    // An entirely skipped adult package is a valid stopping point, not a reason
    // to send the learner into an endless reflection/re-assessment loop.
  }
  return { recommendation, taskProgress, summary };
}
