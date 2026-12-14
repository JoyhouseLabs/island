// Independent of game accounts, learner data and site Postgres. One writer per directory.
import { createServer } from "node:http";
import {
  createPrivateKey,
  createHash,
  generateKeyPairSync,
  randomBytes,
  sign,
  timingSafeEqual,
  randomUUID,
} from "node:crypto";
import {
  existsSync,
  readFileSync,
  writeFileSync,
  renameSync,
  mkdirSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  inspectBytes,
  preflightFlatMap,
} from "../../open/packages/pack-tools/archive.mjs";
const token = () => randomBytes(32).toString("hex");
const slug = /^[a-z0-9-]{2,40}$/;
export function initialize(folder, id, publisher) {
  if (!slug.test(id) || !slug.test(publisher))
    throw Error("Use lowercase hub and publisher IDs");
  mkdirSync(folder, { mode: 0o700 });
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const cfg = {
    id,
    privateKey: privateKey.export({ format: "pem", type: "pkcs8" }),
    reviewer: token(),
    readers: [token()],
    publishers: { [publisher]: token() },
    public: true,
  };
  const save = (filename, data) =>
    writeFileSync(join(folder, filename), JSON.stringify(data, null, 2), {
      flag: "wx",
      mode: 0o600,
    });
  save("credentials.json", cfg);
  save("site.json", [
    {
      id,
      url: "http://127.0.0.1:5490",
      keys: [
        publicKey.export({ format: "der", type: "spki" }).toString("base64"),
      ],
      token: cfg.readers[0],
      publishers: [publisher],
    },
  ]);
  save("registry.json", { revision: 0, entries: [], events: [], reports: [] });
}
const refuse = (status, message) => {
  throw Object.assign(Error(message), { status });
};
async function body(req, limit) {
  const chunks = [];
  let n = 0;
  for await (const chunk of req) {
    n += chunk.length;
    if (n > limit) refuse(413, "文件过大");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
const clean = (v, n) =>
  typeof v === "string" && v.trim() && v.length <= n
    ? v.trim()
    : refuse(400, "请检查文字长度");
export function createHub(folder) {
  const load = (name) => JSON.parse(readFileSync(join(folder, name), "utf8"));
  const cfg = load("credentials.json");
  const key = createPrivateKey(cfg.privateKey);
  const tokens = [
    cfg.reviewer,
    ...cfg.readers,
    ...Object.values(cfg.publishers),
  ];
  if (
    !slug.test(cfg.id) ||
    key.asymmetricKeyType !== "ed25519" ||
    tokens.some((t) => typeof t !== "string" || !/^[a-f0-9]{64}$/.test(t)) ||
    new Set(tokens).size !== tokens.length ||
    Object.keys(cfg.publishers).some((k) => !slug.test(k))
  )
    throw Error("Invalid hub credentials");
  let db = load("registry.json");
  const save = (next, actor, action, hash, reason) => {
    next.events.push({
      at: new Date().toISOString(),
      actor,
      action,
      hash,
      reason,
    });
    const temp = join(folder, randomUUID() + ".tmp");
    writeFileSync(temp, JSON.stringify(next), {
      mode: 0o600,
      flag: "wx",
      flush: true,
    });
    renameSync(temp, join(folder, "registry.json"));
    db = next;
  };
  const file = (h) => join(folder, h + ".islandpack");
  function readVerified(hash) {
    if (!/^[a-f0-9]{64}$/.test(hash)) refuse(409, "版本编号无效");
    const bytes = readFileSync(file(hash));
    if (createHash("sha256").update(bytes).digest("hex") !== hash)
      refuse(409, "原件摘要异常");
    return bytes;
  }
  const visible = () =>
    db.entries.filter((e) =>
      ["published", "withdrawn", "revoked"].includes(e.state),
    );
  const server = createServer(async (req, res) => {
    const json = (value, status = 200) =>
      res
        .writeHead(status, {
          "Content-Type": "application/json; charset=utf-8",
        })
        .end(JSON.stringify(value));
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
    try {
      const url = new URL(req.url, "http://localhost");
      const path = url.pathname;
      const auth = req.headers.authorization ?? "";
      const match = (t) =>
        auth.length === 71 &&
        auth.startsWith("Bearer ") &&
        /^[a-f0-9]{64}$/.test(auth.slice(7)) &&
        timingSafeEqual(Buffer.from(auth.slice(7)), Buffer.from(t));
      const review = match(cfg.reviewer),
        publisher = Object.keys(cfg.publishers).find((k) =>
          match(cfg.publishers[k]),
        );
      const reader = cfg.readers.some(match);
      const get = req.method === "GET";
      if (get && ["/", "/market.js"].includes(path)) {
        res.writeHead(200, {
          "Content-Type":
            path === "/"
              ? "text/html; charset=utf-8"
              : "application/javascript; charset=utf-8",
        });
        return res.end(
          readFileSync(
            new URL(
              path === "/" ? "./index.html" : "./market.js",
              import.meta.url,
            ),
          ),
        );
      }
      if (get && ["/v1/catalog", "/v1/snapshot"].includes(path)) {
        if (!cfg.public && !reader && !review && !publisher)
          refuse(403, "需要目录凭据");
        const offline = path === "/v1/snapshot";
        if (offline)
          res.setHeader(
            "Content-Disposition",
            'attachment; filename="island-catalog.json"',
          );
        const nonce = offline
          ? "0".repeat(32)
          : url.searchParams.get("nonce") || "";
        if (nonce && !/^[0-9a-f]{32}$/.test(nonce)) refuse(400, "无效请求");
        const payload = JSON.stringify({
          format: 1,
          source: cfg.id,
          revision: db.revision,
          nonce,
          entries: visible(),
        });
        return json({
          payload,
          signature: sign(null, Buffer.from(payload), key).toString("base64"),
        });
      }
      const download = path.match(/^\/v1\/packs\/([a-f0-9]{64})$/);
      if (get && download) {
        const item = db.entries.find((e) => e.hash === download[1]);
        if (
          !item ||
          !(
            review ||
            publisher === item.publisher ||
            (reader && item.state === "published")
          )
        )
          refuse(404, "版本不可用");
        const bytes = readVerified(item.hash);
        res.writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Content-Disposition": 'attachment; filename="course.islandpack"',
        });
        return res.end(bytes);
      }
      if (get && path === "/v1/workspace") {
        if (!review && !publisher) refuse(403, "需要投稿或审核凭据");
        return json({
          role: review ? "reviewer" : publisher,
          entries: db.entries.filter(
            (e) => review || e.publisher === publisher,
          ),
          reports: review ? db.reports : [],
        });
      }
      if (req.method !== "POST") refuse(404, "未知操作");
      if (path === "/v1/submit") {
        if (!publisher) refuse(403, "需要发布者身份");
        if (req.headers["x-rights-confirmed"] !== "true")
          refuse(400, "请先核对授权和署名");
        let note;
        try {
          note = decodeURIComponent(req.headers["x-release-note"] ?? "");
        } catch {
          refuse(400, "版本说明无效");
        }
        note = clean(note, 240);
        const bytes = await body(req, 8388608);
        let result;
        try {
          result = await inspectBytes(bytes);
          preflightFlatMap(result.pack);
        } catch {
          refuse(400, "文件未通过课程和地图校验");
        }
        const { pack, hash } = result,
          m = pack.manifest;
        if (!m.id.startsWith(publisher + "/")) refuse(403, "发布者编号不匹配");
        if (!m.map && pack.lessons.length !== 1) refuse(400, "多课包需要地图");
        if (db.entries.some((e) => e.id === m.id && e.version === m.version))
          refuse(409, "版本已占用，请递增版本号");
        if (db.entries.length >= 500) refuse(409, "目录已满");
        const entry = {
          id: m.id,
          publisher,
          version: m.version,
          title: m.title,
          author: m.author,
          license: m.license,
          requires: m.requires,
          note,
          hash,
          bytes: bytes.length,
          lessons: m.lessons.length,
          scenes: pack.scenes.length,
          state: "pending",
          reason: "",
        };
        const next = structuredClone(db);
        next.entries.push(entry);
        if (!existsSync(file(hash)))
          writeFileSync(file(hash), bytes, {
            mode: 0o600,
            flag: "wx",
            flush: true,
          });
        save(next, publisher, "submit", hash, {
          rightsConfirmed: true,
          license: m.license,
        });
        return json(entry, 201);
      }
      if (path !== "/v1/review" && path !== "/v1/report")
        refuse(404, "未知操作");
      if (path === "/v1/review" ? !review : !(reader || publisher || review))
        refuse(403, "需要相应身份");
      const input = JSON.parse((await body(req, 2048)).toString());
      const next = structuredClone(db);
      const item = next.entries.find((e) => e.hash === input.hash);
      if (!item) refuse(404, "未找到版本");
      const reason = clean(input.reason, 180);
      if (path === "/v1/report") {
        if (item.state !== "published" || next.reports.length >= 2000)
          refuse(409, "暂时无法举报该版本");
        next.reports.push({ hash: item.hash, reason });
        save(next, publisher || "site", "report", item.hash, reason);
        return json({ received: true });
      }
      const transitions = {
        pending: ["published", "rejected"],
        published: ["withdrawn", "revoked"],
        withdrawn: ["revoked", "published"],
      };
      if (!transitions[item.state]?.includes(input.state))
        refuse(409, "请刷新后检查版本状态");
      if (input.state === "published") readVerified(item.hash);
      item.state = input.state;
      item.reason = reason;
      next.revision++;
      save(next, "reviewer", item.state, item.hash, reason);
      return json(item);
    } catch (e) {
      if (!res.headersSent)
        json(
          { error: e.status ? e.message : "无法处理该请求" },
          e.status || 400,
        );
      else res.end();
    }
  });
  server.requestTimeout = 30000;
  return server;
}
if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  const [action, dir, id, publisher] = process.argv.slice(2);
  if (action === "init" && dir && id && publisher)
    initialize(dir, id, publisher);
  else if (action === "serve" && dir) {
    const port = Number(process.env.HUB_PORT || 5490);
    createHub(dir).listen(port, "127.0.0.1", () =>
      console.log("Island Hub http://127.0.0.1:" + port),
    );
  } else throw Error("init <new-dir> <source-id> <publisher> | serve <dir>");
}
