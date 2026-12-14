import { randomBytes, createPublicKey, verify } from "node:crypto";
import {
  catalogSchema,
  contentSourcesSchema,
  type SiteCatalog,
  type CatalogEntry,
} from "@island/contracts";
import { inspectBytes } from "@island/pack-tools/archive";
import type { PoolClient } from "@island/database";
import type { Database } from "../../core/database.js";
import { ApiError } from "../../core/errors.js";

const rejected = () =>
  new ApiError(
    409,
    "SOURCE_CHECK",
    "目录来源、签名或版本未通过核对。原有内容保持不变。",
  );
function sources() {
  try {
    const all = contentSourcesSchema.parse(
      JSON.parse(process.env.ISLAND_CONTENT_SOURCES || "[]"),
    );
    if (new Set(all.map((s) => s.id)).size !== all.length) throw rejected();
    return all.map((s) => {
      const url = new URL(s.url);
      if (
        url.origin !== s.url ||
        !(
          url.protocol === "https:" ||
          (url.protocol === "http:" &&
            url.hostname === "127.0.0.1" &&
            process.env.NODE_ENV !== "production")
        )
      )
        throw rejected();
      return {
        ...s,
        keys: s.keys.map((k) => {
          const key = createPublicKey({
            key: Buffer.from(k, "base64"),
            format: "der",
            type: "spki",
          });
          if (key.asymmetricKeyType !== "ed25519") throw rejected();
          return key;
        }),
      };
    });
  } catch {
    throw new ApiError(
      503,
      "SOURCE_CONFIG",
      "内容源配置无效。请检查地址、编号和密钥。",
    );
  }
}
type Source = ReturnType<typeof sources>[number];
function source(id: string) {
  const s = sources().find((s) => s.id === id);
  if (!s) throw rejected();
  return s;
}
async function fetchBounded(s: Source, path: string, limit: number) {
  try {
    const r = await fetch(s.url + path, {
      redirect: "error",
      credentials: "omit",
      headers: { authorization: "Bearer " + s.token },
      signal: AbortSignal.timeout(12000),
    });
    if (!r.ok || !r.body) {
      await r.body?.cancel();
      throw rejected();
    }
    const parts: Buffer[] = [];
    let n = 0;
    for await (const part of r.body as unknown as AsyncIterable<Uint8Array>) {
      n += part.length;
      if (n > limit) throw rejected();
      parts.push(Buffer.from(part));
    }
    return Buffer.concat(parts);
  } catch {
    throw new ApiError(
      502,
      "SOURCE_OFFLINE",
      "无法获取内容，请检查内容源状态和访问凭据。本站已有课程可继续使用。",
    );
  }
}
export async function markets(db: Database): Promise<SiteCatalog[]> {
  const all = sources();
  if (!all.length) return [];
  const { rows } = await db.pool.query("SELECT * FROM pack_catalogs");
  return all.map((s) => {
    const row = rows.find((r) => r.source === s.id);
    return {
      source: s.id,
      checkedAt: row?.checked_at || null,
      offline: row?.offline ?? false,
      entries: ((row?.catalog || []) as CatalogEntry[]).filter((e) =>
        s.publishers.includes(e.publisher),
      ),
    };
  });
}
export async function refresh(db: Database, id: string, offline?: Buffer) {
  const s = source(id),
    nonce = offline ? "0".repeat(32) : randomBytes(16).toString("hex");
  const bytes =
    offline ?? (await fetchBounded(s, "/v1/catalog?nonce=" + nonce, 4194304));
  let catalog;
  try {
    const { payload, signature } = JSON.parse(bytes.toString());
    if (
      typeof payload !== "string" ||
      typeof signature !== "string" ||
      !s.keys.some((key) =>
        verify(
          null,
          Buffer.from(payload),
          key,
          Buffer.from(signature, "base64"),
        ),
      )
    )
      throw rejected();
    catalog = catalogSchema.parse(JSON.parse(payload));
    const seen = new Set<string>();
    if (catalog.source !== id || catalog.nonce !== nonce) throw rejected();
    for (const item of catalog.entries) {
      const name = item.id + "@" + item.version;
      if (
        !item.id.startsWith(item.publisher + "/") ||
        seen.has(name) ||
        seen.has(item.hash)
      )
        throw rejected();
      seen.add(name);
      seen.add(item.hash);
    }
  } catch {
    throw rejected();
  }
  const { revision, entries } = catalog;
  await db.transaction(async (c) => {
    await c.query(
      "INSERT INTO pack_catalogs(source,revision,catalog) VALUES ($1,0,'[]') ON CONFLICT DO NOTHING",
      [id],
    );
    const prior = (
      await c.query(
        "SELECT revision,catalog FROM pack_catalogs WHERE source=$1 FOR UPDATE",
        [id],
      )
    ).rows[0];
    if (Number(prior.revision) > revision) throw rejected();
    for (const old of prior.catalog as CatalogEntry[]) {
      const current = entries.find(
        (e) => e.id === old.id && e.version === old.version,
      );
      if (
        !current ||
        current.hash !== old.hash ||
        (old.state === "revoked" && current.state !== "revoked")
      )
        throw rejected();
    }
    const changed = await c.query(
      "UPDATE pack_catalogs SET revision=$2,catalog=$3,offline=$4,checked_at=clock_timestamp() WHERE source=$1 AND (revision<$2 OR catalog=$3::jsonb)",
      [id, revision, JSON.stringify(entries), !!offline],
    );
    if (!changed.rowCount) throw rejected();
  });
  return entries.filter((e) => s.publishers.includes(e.publisher));
}
export async function downloadFromMarket(
  db: Database,
  id: string,
  hash: string,
) {
  if (!/^[0-9a-f]{64}$/.test(hash)) throw rejected();
  const s = source(id);
  const expected = (await refresh(db, id)).find(
    (e) => e.hash === hash && e.state === "published",
  );
  if (!expected) throw rejected();
  const bytes = await fetchBounded(s, "/v1/packs/" + hash, expected.bytes);
  try {
    const result = await inspectBytes(bytes),
      m = result.pack.manifest;
    if (
      bytes.length !== expected.bytes ||
      result.hash !== hash ||
      m.id !== expected.id ||
      m.version !== expected.version ||
      m.author !== expected.author ||
      m.title !== expected.title ||
      m.license !== expected.license ||
      m.lessons.length !== expected.lessons ||
      (m.map?.scenes.length || 0) !== expected.scenes ||
      JSON.stringify(m.requires) !== JSON.stringify(expected.requires)
    )
      throw rejected();
  } catch {
    throw rejected();
  }
  return bytes;
}
// No remote call on the learning path. The site decides when to disable existing access.
export async function requireOffered(
  c: PoolClient,
  origin: string,
  hash: string,
) {
  if (origin === "local-file") return;
  const s = source(origin.slice(4));
  const row = (
    await c.query(
      "SELECT catalog FROM pack_catalogs WHERE source=$1 FOR SHARE",
      [s.id],
    )
  ).rows[0];
  const e = (row?.catalog as CatalogEntry[] | undefined)?.find(
    (item) => item.hash === hash,
  );
  if (!e || e.state !== "published" || !s.publishers.includes(e.publisher))
    throw rejected();
}
