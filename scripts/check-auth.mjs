#!/usr/bin/env node
// Static guard: every API route handler must either authenticate inline
// (this.auth.current / requireAdmin / a this.user(req) helper), forward the
// request into a service that does (any call passing req), or be
// consciously listed in PUBLIC_HANDLERS below. New routes that do none of
// these fail CI here, instead of shipping silently unauthenticated.
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const srcDir = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "apps",
  "api",
  "src",
);
/** Deliberately public handlers (no session, no per-user data). Every
 * addition here should be justifiable in review the same way these are. */
const PUBLIC_HANDLERS = new Set([
  "agents/chain-status.ts:status", // public contract identity and read-only chain verification; no user data
  "app.ts:health", // liveness + non-sensitive version identity
  "app.ts:manifest", // asset manifest (hashes, sizes)
  "app.ts:asset", // core asset bytes by content hash
  "auth.ts:config", // which login options this deployment offers
  "auth.ts:development", // dev-only login; refuses to start in production
  "auth.ts:guest", // visitor name pickup on share links
  "auth.ts:start", // WeChat OAuth redirect start
  "auth.ts:callback", // WeChat OAuth callback (state/cookie checked inside)
  "joyhouse-auth.ts:start", // central OAuth PKCE start
  "joyhouse-auth.ts:callback", // central OAuth PKCE callback
  "building.ts:read", // public room snapshot by share token (checked in service)
  "content.ts:asset", // published content assets
  "credits.ts:options", // static recharge SKUs
  "npc.ts:status", // speaking-entities feature flags
  "reading.ts:readers", // public reading circle roster
  "shop.ts:catalog", // furniture catalog
  "studio.ts:status", // AI studio availability flags
  "studio.ts:voiced", // published voiceover bytes
  "tutor.ts:status", // tutor availability flags
]);

const routeRe =
  /@(Get|Post|Put|Patch|Delete|All)\(([^)]*)\)\s*(?:async\s+)?(\w+)\s*\(/g;
const authMarkerRe =
  /this\.auth\.current\(|requireAdmin\(|this\.user\(|\w+\.\w+\(req|\(req[,)]/;
const violations = [];
function sources(dir, prefix = "") {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? sources(join(dir, entry.name), prefix + entry.name + "/")
      : entry.name.endsWith(".ts")
        ? [prefix + entry.name]
        : [],
  );
}
for (const file of sources(srcDir).sort()) {
  const src = readFileSync(join(srcDir, file), "utf8");
  let m;
  while ((m = routeRe.exec(src))) {
    const rest = src.slice(m.index);
    // Method decorators sit at two-space indent; parameter decorators
    // (@Req(), @Param() …) sit deeper, and multi-line signatures must not
    // truncate the handler body.
    const nextAt = rest.slice(1).search(/\n  @/) + 1;
    const body = rest.slice(0, nextAt > 0 ? nextAt : rest.length);
    if (authMarkerRe.test(body)) continue;
    if (PUBLIC_HANDLERS.has(`${file}:${m[3]}`)) continue;
    violations.push(
      `${file}: @${m[1]}("${m[2].trim()}") ${m[3]}() — no auth marker, req unused`,
    );
  }
}
if (violations.length) {
  console.error("check-auth: handlers with no visible authentication:");
  for (const v of violations) console.error("  " + v);
  console.error(
    "Authenticate inline, forward req to a service that does, or add a justified PUBLIC_HANDLERS entry.",
  );
  process.exit(1);
}
console.log(
  "check-auth: every route handler authenticates or is explicitly public.",
);
