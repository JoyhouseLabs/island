# 主岛左上角直达官网

2026-12-08 21:12（北京时间），游戏前端切换到 `20261208-family-welcome-v3`，客户端提交 `a065ec002c655be909ffe53e268b7e6b04518737`。点击主岛左上角的「心灵家园」，在当前标签页进入官网。[主岛](https://island.joyhouse.chat/island) · [官网](https://joyhouse.chat/)

切换前的备份在 `/var/backups/island/pre-web-20261208-family-welcome-v3-20261208T131238Z`，包括经过归档清单校验的数据库转储、前一版指针和配置。若需回退，持有 `/var/lock/island-deploy.lock` 后，以备份里的 `previous-web` 为目标原子切换 `/var/www/island-web/current`，再确认页面和游戏 API。

公网用 390 和 1440 像素视口实际点击左上角，均到达 `https://joyhouse.chat/` 并看到新版官网。公网游戏首页、静态文件和对应的源码包与发行包一致，游戏与管理 API 健康，讨论开关为关闭。工作区通过类型检查、382 项单元测试、183 项隔离集成测试、构建及两项游戏流程回归。
