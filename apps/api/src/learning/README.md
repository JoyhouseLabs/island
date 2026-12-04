# 学习模块：课程

这里管课程从文件到学习记录的整条路。训练（`training`、`programs`、`progress`）和学习小题（`study/`）各有自己的实现，不在本文范围内。

| 东西 | 在哪里 | 说明 |
|---|---|---|
| 课程的数据形状 | `open/packages/contracts/src/learning.ts` | 活动类型在这里声明一次：每种活动一个步骤 schema |
| 仓库里的课程文件 | `content/lessons/`，说明见那里的 README | 一门课一个 JSON 文件；`node scripts/content.mjs check` 校验 |
| 判题 | `activities.ts` | 每种活动一个 judge：怎么读答案、什么答案能存、什么答案能完成 |
| 流程 | `learning.ts` | 开始课程、存进度、发纪念章；不认识具体的活动类型 |
| 客户端 | `open/apps/web/src/learning/activities.tsx` | 每种活动一项：读答案、起始答案、界面、完成页上的展示 |
| 管理台 | `apps/admin/src/pages/lessons/activities.tsx` | 每种活动的编辑字段、类型菜单里的名字、预览说明 |

用现有的活动类型拼一门课不需要改代码，见[课程文件](../../../../content/lessons/README.md)。

## 加一种活动类型

活动类型登记在四处，每一处都是按类型编号索引的表或穷尽的分支，漏掉一处编译不过：

1. **协议**（`learning.ts`）：在 `lessonStepKinds` 里加编号，在 `lessonStepSchema` 里加这种步骤的 schema。它专有的字段写在这个 schema 里，用 `.strict()`。答案不是已有的形状时，在 `learningResponseSchema` 里加一种。给 `learning.test.ts` 补一个样例。
2. **服务端**（`activities.ts`）：在 `activityJudges` 和 `judgeOf` 里各加一条。对错在这里算：单选的正确选项、几何与模型的完成条件都不下发到浏览器。
3. **客户端**（`activities.tsx`）：在表和 `activityOf` 里各加一条。
4. **管理台**（`lessons/activities.tsx`）：在 `stepEditors` 和 `StepFields`、`StepSummary` 里各加一条。

然后跑 `pnpm typecheck`（漏了哪一处会直接报错）和 `pnpm test:e2e:learning`，再在 `content/lessons/` 放一份用到它的课程文件。

## 和已发布版本相处

课程一旦发布，版本就固定了，已经开始的学习一直读它开始时的那一版。所以：

- 给步骤或课程加字段，只能是可选的。老的定义要能原样读出来。
- 客户端严格解析课程，不认识的字段会让解析失败。新字段只在有人发布了带它的版本之后才会出现在线上，所以先上线客户端，再发布带新字段的内容。
- 需要为老版本保留某种行为时，把它收在客户端的 `learning/legacy.ts` 一处，写明是哪一版、为什么，等那些学习记录结束后删掉。

## 测试

- 判题的集成测试：`apps/api/test/learning.test.mjs`。
- 客户端的表：`open/apps/web/src/learning/activities.test.ts`、`series.test.ts`。
- 浏览器里的完整来回（含管理台编辑与发布）：`pnpm test:e2e:learning`，持续集成会跑。
