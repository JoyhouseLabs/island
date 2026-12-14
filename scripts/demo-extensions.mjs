import { localWish } from "../open/packages/pack-tools/wish.mjs";
// Offline demo. Uses only the original project examples and disposable local keys.
// It never opens a game DB, contacts an outside service or writes to a source directory.
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { initialize, createHub } from "../apps/hub/server.mjs";
import { preview } from "../open/apps/web/preview-server.mjs";
import {
  buildArchive,
  readDirectory,
  preflightFlatMap,
} from "../open/packages/pack-tools/archive.mjs";
const root = await mkdtemp(join(tmpdir(), "island-extension-demo-")),
  folder = join(root, "hub"),
  servers = [];
async function stop() {
  for (const s of servers) {
    s.closeAllConnections();
    s.close();
  }
  await rm(root, { recursive: true, force: true });
}
const origin = (s) => "http://127.0.0.1:" + s.address().port;
try {
  initialize(folder, "demo", "island");
  const cfg = JSON.parse(await readFile(join(folder, "credentials.json")));
  const hub = createHub(folder);
  servers.push(hub);
  hub.listen(0, "127.0.0.1");
  await once(hub, "listening");
  const post = async (path, key, body) => {
    const r = await fetch(origin(hub) + "/v1/" + path, {
      method: "POST",
      body,
      redirect: "error",
      headers: {
        authorization: "Bearer " + key,
        "x-rights-confirmed": "true",
        "x-release-note": encodeURIComponent("Island 原创示例 · 本机试用"),
      },
    });
    if (!r.ok) throw Error((await r.json()).error);
    return r.json();
  };
  for (const sample of ["forest-study", "geometry-kingdom", "balance-lab"]) {
    const load = () => readDirectory("open/examples/" + sample);
    const pack = await load();
    const { hash } = await post(
      "submit",
      cfg.publishers.island,
      buildArchive(pack),
    );
    await post(
      "review",
      cfg.reviewer,
      JSON.stringify({
        hash,
        state: "published",
        reason: "本地示范数据，未对外分发",
      }),
    );
    const edit = !!pack.manifest.map;
    const server = await preview(
      load,
      edit
        ? (input) => {
            preflightFlatMap(input);
            return buildArchive(input);
          }
        : undefined,
      edit ? localWish() : undefined,
    );
    servers.push(server);
    console.log(pack.manifest.title, origin(server) + (edit ? "/#edit" : "/"));
  }
  console.log("内容中心", origin(hub), "(仅本机 · Ctrl+C 结束)");
  await Promise.race([once(process, "SIGINT"), once(process, "SIGTERM")]);
} finally {
  await stop();
}
