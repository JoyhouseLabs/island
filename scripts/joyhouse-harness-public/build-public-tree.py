#!/usr/bin/env python3
"""Build the public tree of Joyhouse Life OS from the private working repository.

Usage: python3 -I build-public-tree.py <private-repo.git> <out-dir> [<commit>]

Takes one commit (default main) of the private repository and leaves out what
is only for inside Joyhouse: deployment records with the production host, the
migration and recovery material, and the working notes. What stays is the
product code and the documents written for the product. Paths and links that
pointed at what was left out are rewritten; every rewrite is checked to hit
exactly once, so a moved file stops the build instead of slipping through.
"""
import re
import shutil
import subprocess
import sys
from pathlib import Path

repo, out = Path(sys.argv[1]), Path(sys.argv[2])
commit = sys.argv[3] if len(sys.argv) > 3 else "main"

LEAVE_OUT = [
    "AGENTS.md",
    "docs/migration",
    "scripts/migration",
    "services/library-sync/deploy",
    "docs/cloud-migration-plan.md",
    "docs/workos-integration.md",
    "docs/workspace-migration.md",
    "docs/plugin-registry-plan.md",
    "docs/upgrades",
]


def git(*args):
    return subprocess.run(["git", "-C", str(repo), *args], check=True, capture_output=True, text=True).stdout


if out.exists():
    shutil.rmtree(out)
out.mkdir(parents=True)
subprocess.run(f"git -C {repo} archive {commit} | tar -x -C {out}", shell=True, check=True)
head = git("rev-parse", "--short", commit).strip()
for rel in LEAVE_OUT:
    path = out / rel
    if not path.exists():
        raise SystemExit(f"nothing at {rel}: the layout changed, look again before publishing")
    if path.is_dir():
        shutil.rmtree(path)
    else:
        path.unlink()


def rewrite(rel, replacements):
    path = out / rel
    text = path.read_text()
    for old, new in replacements:
        if text.count(old) != 1:
            raise SystemExit(f"{rel}: expected exactly one copy of {old[:60]!r}, found {text.count(old)}")
        text = text.replace(old, new)
    path.write_text(text)


rewrite("README.md", [
    ("同时由 JoyHouse 自己拥有桌面品牌、工作台 UI、产品 profile 和发布节奏。\n",
     "同时由 JoyHouse 自己拥有桌面品牌、工作台 UI、产品 profile 和发布节奏。\n"
     f"\n**这是一个公开快照**：内容取自 Joyhouse 内部工作仓库的提交 `{head}`（`main`，2026-11-13），"
     "不带提交历史，也不含内部的部署记录、迁移记录和工作说明。"
     "上游 DeepSeek Harness 以只读 submodule 锁定，许可见 `apps/desktop/LICENSE`；"
     "Joyhouse 自己编写的部分尚未声明许可证，声明之前仅供参考，不授权使用。\n"),
    ("当前开发副本的迁移、验证结果和未完成检查见 [工作副本记录](docs/workspace-migration.md)；开发提交不等于已发布安装包。\n"
     "\n"
     "桌面与云端整合以 [完整迁移计划](docs/cloud-migration-plan.md) 为入口：健康、资料库、创作者、心理成长四核心，统一 app/cloud 后端，保留旧接口兼容，分阶段接入本地与云端执行。"
     "[M0](docs/migration/README.md) 已开始并完成部分备份/恢复与依赖盘点，尚未切流。"
     "[插件目录与只读包服务](services/plugin-catalog/README.md) 已提供",
     "开发提交不等于已发布安装包。\n"
     "\n"
     "[插件目录与只读包服务](services/plugin-catalog/README.md) 已提供"),
    ("迁移协议验证已补齐旧 Web 14 项与 Capture 2 项合成测试，全部通过且无跳过，含双账号隔离与设备撤销；[证据和剩余验收](docs/migration/protocol-fixtures.md)。这不代表真实微信/Capture 浏览器流程、共享服务灾备或整个迁移已完成。\n\n",
     ""),
    ("```bash\ncd /Users/joyhouse/workspace/train-child/joyhouse-desktop\ncorepack pnpm desktop:dev\n```",
     "```bash\ncorepack pnpm desktop:dev\n```"),
    ("同步服务部署见 [服务说明](services/library-sync/README.md)。",
     "资料同步服务的说明见 [服务说明](services/library-sync/README.md)。"),
])

rewrite("docs/runtime-startup.md", [
    ("```bash\ncd /Users/joyhouse/workspace/train-child/joyhouse-desktop\npnpm desktop:dev\n```",
     "```bash\n# 在仓库根目录\npnpm desktop:dev\n```"),
])
rewrite("docs/harness-0.2.2-rc.1-upgrade.md", [
    ("```bash\ncd /Users/joyhouse/workspace/train-child/joyhouse-desktop\npnpm desktop:prepare",
     "```bash\n# 在仓库根目录\npnpm desktop:prepare"),
])
rewrite("packages/joyhouse-dsh-creator/README.md", [
    ("设计参考旧 `/Users/joyhouse/workspace/joyhouse-lifeos` 的创作者工作流、ADR 0033 和 ADR 0037；",
     "设计参考 Joyhouse 旧桌面产品的创作者工作流及其 ADR 0033、ADR 0037（内部资料，不在此公开）；"),
])
rewrite("docs/curated-plugins.md", [
    ("社区包和必需依赖托管、版本/许可证/摘要、实际功能限制以及安装验证结果位于 `../joyhouse-lifeos-cloud/docs/curated-plugins.md`。",
     "社区包和必需依赖托管、版本/许可证/摘要、实际功能限制以及安装验证记录在 Joyhouse 的云端仓库，不在此公开。"),
])
rewrite("services/plugin-catalog/README.md", [
    ("**生产分发已转入独立 `JoyhouseLabs/joyhouse-lifeos-cloud`**，2026-11-12 上线：",
     "**生产分发已转入 Joyhouse 的云端服务（不在此仓库）**，2026-11-12 上线："),
    ("没有发布写接口、私有插件授权或安装权限管理；实际功能边界见新仓库部署记录。",
     "没有发布写接口、私有插件授权或安装权限管理。"),
    ("实际通过的代码 SHA、CI 地址与检查结果记录在 [资格报告](../../docs/migration/evidence/plugin-registry-qualification.json)。7 项本地检查",
     "7 项本地检查"),
])
rewrite("docs/island-integration.md", [
    ("2026-11-12 更新：跨产品迁移顺序与新云端任务职责以 [桌面与云端统一迁移计划](cloud-migration-plan.md) 为准。Cloud 协同层尚未实施；",
     "2026-11-12 更新：Cloud 协同层尚未实施；"),
    ("当前工作副本与验证结果见 [迁移记录](workspace-migration.md)。发布前还要处理",
     "发布前还要处理"),
])
rewrite("docs/product-account.md", [
    ("See cloud docs/product-account.md for expiry, browser consent and server-side protocol.",
     "Expiry, browser consent and the server-side protocol belong to the cloud service, which is not public."),
])

# The library-sync README doubles as the production deployment record. Keep
# what describes the service and its protocol, leave the deployment out.
path = out / "services/library-sync/README.md"
text = path.read_text()
local = text[text.index("## 本地启动"):text.index("## 正式部署")]
protocol = text[text.index("## 协议 v1"):text.index("## 验证")]
checks = text[text.index("## 验证"):]
checks = checks[:checks.index("部署后可用")]
checks = checks.replace(
    "自动测试覆盖完整 HTTP 路由处理器（进程内）、SQLite 持久化、账号隔离、撤销、版本分页、上传 CAS、删除、额度，以及 Rust 同步引擎的双文件夹编辑、离线、冲突和恢复。2026-11-08 已在生产独立测试库完成真实 HTTPS 双设备凭据验证，并在重启服务后复测。系统文件选择器和两台真实桌面的完整验收尚未完成；",
    "自动测试覆盖完整 HTTP 路由处理器（进程内）、SQLite 持久化、账号隔离、撤销、版本分页、上传 CAS、删除、额度，以及 Rust 同步引擎的双文件夹编辑、离线、冲突和恢复。系统文件选择器和两台真实桌面的完整验收尚未完成；")
assert "生产" not in checks and "cloud.joyhouse.chat" not in checks, checks
path.write_text(
    "# Joyhouse Life OS 资料同步\n\n"
    "> 2026-11-12 起，生产环境改用 Joyhouse 云端的 PostgreSQL 服务（入口 `https://app.joyhouse.chat/library`）。"
    "本目录保留这份 SQLite 实现和协议测试作参考，不再是生产部署源。配套的网页资料中心源码在 `packages/joyhouse-library-web/src`。\n\n"
    "独立的 Node + SQLite 服务，默认仅监听 `127.0.0.1:4410`。桌面默认本地保存；只有用户为当前资料库导入连接文件后，才上传 Markdown 和图片。"
    "标签与链接保存在 Markdown 中，在各端重新建立索引，不同步缓存、模型凭据、隐藏文件、Agent 配置或工具权限。\n\n"
    + local + protocol + checks.rstrip() + "\n")

# Nothing of the inside may be left: the build stops on any of these.
LEFT_INSIDE = re.compile(
    r"116\.62\.105\.150|47\.97\.254\.14|/Users/|/private/(var|tmp)/|root SSH|root@\d|/etc/letsencrypt|/opt/joyhouse|/var/backups|"
    r"/var/lib/joyhouse|/opt/island|/etc/island|joyhouse-lifeos|joyhouse-workos-desktop|joyhouse-workos\b|joyhouse-cloud|smartstudy|"
    r"train-child|joyhouselabs-backend|market_[a-z_]+|smart-study-api|docs/migration|scripts/migration|deploy/PRODUCTION|"
    r"\.\./joyhouse")
# The enterprise edition's data-directory names, which the shared desktop core
# must know to leave alone, and a test that asserts the updater no longer
# points at the upstream desktop repository; a Rust test's name; and the
# qualification script's calls to the enterprise plugin by its rpc name.
FINE = re.compile(r'JOYHOUSE_WORKOS_DSH_HOME|"\.joyhouse-workos(\.dev)?"|/hairyf\\/deepseek-harness-desktop/|dshmarket_|rpc\(\x27joyhouse-workos\x27')
left = []
for file in sorted(out.rglob("*")):
    if not file.is_file() or file.name == "pnpm-lock.yaml":
        continue
    try:
        body = file.read_text()
    except (UnicodeDecodeError, IsADirectoryError, OSError):
        continue
    for number, line in enumerate(body.splitlines(), 1):
        if LEFT_INSIDE.search(line) and not FINE.search(line):
            left.append(f"{file.relative_to(out)}:{number}: {line.strip()[:150]}")
if left:
    print("\n".join(left))
    raise SystemExit(f"{len(left)} lines still point inside; review them before publishing")
print(f"public tree of {commit} ({head}) built at {out}: {sum(1 for p in out.rglob('*') if p.is_file())} files")
