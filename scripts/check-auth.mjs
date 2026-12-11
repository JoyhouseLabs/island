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
  "reading/guided.ts:begin", // rate-limited, unpaired device codes grant no book or account access
  "residents/agents/chain-status.ts:status", // public contract identity and read-only chain verification; no user data
  "content/adult-practice.ts:publishedPractices", // published scenarios only; no personal choices
  "app.ts:health", // liveness + non-sensitive version identity
  "app.ts:manifest", // asset manifest (hashes, sizes)
  "app.ts:asset", // core asset bytes by content hash
  "auth/auth.ts:config", // which login options this deployment offers
  "auth/auth.ts:development", // dev-only login; refuses to start in production
  "auth/auth.ts:guest", // visitor name pickup on share links
  "auth/auth.ts:start", // WeChat OAuth redirect start
  "auth/auth.ts:callback", // WeChat OAuth callback (state/cookie checked inside)
  "auth/joyhouse-auth.ts:start", // central OAuth PKCE start
  "auth/joyhouse-auth.ts:callback", // central OAuth PKCE callback
  "auth/email-auth.ts:register", // email sign-up: only a new account, rate-limited per address
  "auth/email-auth.ts:login", // email login: one refusal for unknown address and wrong password, rate-limited
  "auth/email-auth.ts:forgot", // mails a reset link; answers the same whether or not the address is registered
  "auth/email-auth.ts:resetForm", // the reset page, for a reset link not yet spent
  "auth/email-auth.ts:reset", // spends one reset link
  "auth/email-auth.ts:verify", // spends one confirmation link
  "worlds/building.ts:read", // public room snapshot by share token (checked in service)
  "content/content.ts:asset", // published content assets
  "payments/credits.ts:options", // static recharge SKUs
  "residents/npc.ts:status", // speaking-entities feature flags
  "reading/reading.ts:readers", // public reading circle roster
  "payments/shop.ts:catalog", // furniture catalog
  "studio/studio.ts:status", // AI studio availability flags
  "studio/studio.ts:voiced", // published voiceover bytes
  "learning/tutor.ts:status", // tutor availability flags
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
