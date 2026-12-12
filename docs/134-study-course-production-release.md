# 《千字文》从头读生产发布

2026-12-12 19:41（北京时间），游戏前端、游戏 API、管理 API 和管理台切换至 `20261212-study-course-v1`。[主岛](https://island.joyhouse.chat/island)

伙伴档案新增「从头读《千字文》」。伙伴按内置原文的顺序问每一句的下一句，共 249 步，进度记在账号上，答对才前进。读到第 50、125 步和读完各得星星（2、3、5 颗），书屋书架按读到的节点亮起一行、两行、整面暖光。摸摸动物的随机小题照旧。[设计与验证范围](131-study-course-qianziwen.md)

## 备份与切换

- 发布代码对应服务端 `ec0385ff45d504ec2e182d22c7a99b4282525f80`（合并 [island#11](https://github.com/JoyhouseLabs/island/pull/11)）、客户端 `bbc5df9a83408bd70ed05d8a1d2d26868e139a58`（合并 [island-open#9](https://github.com/JoyhouseLabs/island-open/pull/9)）。发布包 SHA-256 为 `e31c126d91a0ea67cf5cb86849e15a89476727346a3be0362b0ca6c7750d0b3c`，上传后在服务器复核一致。
- 切换前备份至 `/var/backups/island/pre-20261212-study-course-v1-20261212T114051Z`，含数据库 dump 与 `pg_restore --list` 清单、两个环境文件和三个 previous 指针。迁移 `0049_study_courses.sql` 新增 `study_courses` 表，生产迁移数由 63 增至 64。核对过新包的迁移与线上已应用的完全一致，只多出 0049。
- 切换前核对 `STUDY_ENABLED=true`、`DEV_AUTH_ENABLED=false`，切换后两个环境文件与备份逐字节相同。`STUDY_ENABLED` 在此前的版本里已经开启，本版没有改开关。

## 验证

- 合并后的 `main` 上：类型检查通过；415 项单元测试通过；`apps/api/test/study.test.mjs` 38 项通过，含课程的 7 项；`node scripts/check-auth.mjs` 通过；游戏前端、API 和管理台构建通过。客户端 PR 的 CI（check、runner）在合并前通过。
- 上线后：两个 API 健康检查返回 `migrations: 64`，`study_courses` 表存在，`island-api` 与 `island-admin-api` 均为 active，切换后 5 分钟的 API 日志没有 error。公网 `/api/health`、主岛页面和管理台均返回 200，公网首页引用的脚本与发布包一致且可下载。未登录访问 `/api/study/courses` 和带 `intent: "course"` 的出题请求都返回 401。
- 未验证：没有登录后在线上从头读、答题和看书架暖光，没有在手机上试过。书架暖光的位置按代码里的书架坐标推算，没有目测。

## 回退

三个 current 指针切回备份中的 previous（API 与前端为 `20261212-glasses-voice-v1`，管理台为 `20261212-reading-dictation-v1`）。`0049` 只新增一张表，旧版 API 不读它，回退不需要动数据。
