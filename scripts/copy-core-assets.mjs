/**
 * 把开源客户端生成的核心素材复制到服务端目录。
 * API 只读这里（或 CORE_ASSETS_DIR），不读取子模块里的源码目录。
 */
import { cp, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const from = join(root, "open/apps/web/public/assets");
const to = process.env.CORE_ASSETS_DIR || join(process.env.ISLAND_DATA_DIR || join(root, "data"), "core-assets");
const manifest = JSON.parse(await readFile(join(from, "manifest.json"), "utf8"));
const files = manifest.assets.map((asset) => {
  if (typeof asset.file !== "string" || !/^[\w.-]+$/.test(asset.file))
    throw new Error(`素材清单的文件名无效：${asset.id}`);
  return asset.file;
});
await mkdir(to, { recursive: true });
await cp(join(from, "manifest.json"), join(to, "manifest.json"));
for (const file of files) await cp(join(from, file), join(to, file));
console.log(`Copied ${files.length} core assets to ${to}`);
