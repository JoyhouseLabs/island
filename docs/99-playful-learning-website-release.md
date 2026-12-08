# 官网采用亲子游戏化学习定位

2026-12-08 21:29（北京时间），官网切换到 `20261208-playful-learning-v1`。首屏定位为「面向亲子家庭的游戏化学习」，主标题为「在小岛上，边玩边学」。首页用猜测锦鲤会怎么游、比较不同灯罩的夜间效果等现有玩法，说明家长和孩子怎样在岛上观察、试验及创作。页面标题和分享摘要同步更新。[官网首页](https://joyhouse.chat/)

本次从 `20261208-family-welcome-v1` 的生产官网复制发布目录，更新首页 HTML。发布前的站点归档、原指针和 Nginx 配置保存在 `/var/backups/joyhouse-website/20261208-playful-learning-v1`。需要回退时，持有 `/var/lock/joyhouse-website-deploy.lock` 后按备份的 `previous-release` 原子切换官网 `current` 指针。

已核对源站和公网首页均与发布文件一致。390 和 1440 像素浏览器视口的首屏均显示上岛和发布日志入口，点击「一起上岛」到达主岛。公网岛屿手记和游戏 API 可用。
