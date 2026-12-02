import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Where the server keeps its files. All of it lives in the repository's
 * `data/` directory, outside the app packages, so a release swaps the code
 * and leaves the files where they are.
 *
 * This is the one place that works out where `data/` is from the built
 * file's own location: `dist/core/paths.js` sits four levels below the
 * repository root. Anything else that needs a folder under `data/` imports
 * it from here rather than counting `..` for itself, which a file that moves
 * between folders would get wrong at run time and not at compile time.
 */
const dataDir = new URL("../../../../data/", import.meta.url);

/**
 * 核心素材不从开源子模块目录读取。`pnpm assets:prepare` 生成客户端
 * 素材后，复制到本仓库 data/core-assets（或 CORE_ASSETS_DIR），
 * 部署时只需带上这个目录。
 */
export const coreAssetsDir = process.env.CORE_ASSETS_DIR
  ? resolve(process.env.CORE_ASSETS_DIR)
  : fileURLToPath(new URL("core-assets/", dataDir));

/** Uploaded asset files: <repo>/data/assets. */
export const assetStoreDir = fileURLToPath(new URL("assets/", dataDir));

/** Narrated clips are local leftovers, not content: the temporary mux
 *  output goes to <repo>/data/tmp/studio-vo. */
export const voiceoverDir = new URL("tmp/studio-vo/", dataDir);
