// Reconcile pending WeChat orders using the configured API and the same signed
// query/atomic crediting path as callbacks. Does not grant synthetic credit.
import { createApplication } from "../apps/api/dist/app.js";
import { CreditsService } from "../apps/api/dist/payments/credits.js";
import { Database } from "../apps/api/dist/core/database.js";
import { loadConfig } from "../apps/api/dist/core/config.js";
const config = loadConfig();
if (!config.wechatPay)
  throw new Error("WECHAT_PAY_ENABLED and merchant configuration are required");
const app = await createApplication(config);
try {
  const rows = (
    await app
      .get(Database)
      .pool.query(
        "SELECT id,user_id FROM credit_recharges WHERE status='PENDING' AND (last_checked_at IS NULL OR last_checked_at < now()-interval '1 minute') ORDER BY last_checked_at ASC NULLS FIRST,created_at LIMIT 100",
      )
  ).rows;
  let failed = 0;
  for (const row of rows) {
    try {
      const result = await app.get(CreditsService).check(row.user_id, row.id);
      console.log(`${row.id}: ${result.status}`);
    } catch {
      failed++;
      console.error(`${row.id}: not confirmed; retained for retry`);
    }
  }
  if (failed) process.exitCode = 1;
} finally {
  await app.close();
}
