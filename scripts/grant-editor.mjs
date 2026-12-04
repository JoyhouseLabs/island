/**
 * 给已经存在的用户授予「内容编辑」：可以进管理台编辑内容草稿（书籍、动物、
 * 场景、卡片、课程、题库），不能发布、下架、上传素材、让 AI 写题，也不能管理
 * 用户、居民智能体或运营。生产环境没有开发登录，不能靠 ADMIN_DEV_SUBJECTS。
 *
 *   node --env-file=.env scripts/grant-editor.mjs <用户名、邮箱或用户 id>
 *   node --env-file=.env scripts/grant-editor.mjs --revoke <用户名、邮箱或用户 id>
 *
 * 邮箱账号按注册的邮箱查找。访客身份不能被授予。取消只把内容编辑改回普通
 * 账号；管理员先保持不变。操作写入 admin_audit。
 */
import { userInfo } from "node:os";
import pg from "pg";

const url = process.env.DATABASE_URL;
const args = process.argv.slice(2);
const revoke = args[0] === "--revoke";
const who = revoke ? args[1] : args[0];
if (!url) throw new Error("需要 DATABASE_URL。");
if (!who) {
  console.error(
    "用法: node --env-file=.env scripts/grant-editor.mjs [--revoke] <用户名、邮箱或用户 id>",
  );
  process.exit(1);
}

const pool = new pg.Pool({ connectionString: url });
const client = await pool.connect();
try {
  await client.query("BEGIN");
  const { rows } = await client.query(
    `SELECT u.id, u.name, u.role,
       coalesce(
         array_agg(DISTINCT i.provider) FILTER (WHERE i.provider IS NOT NULL),
         '{}'
       ) AS providers
     FROM users u
     LEFT JOIN auth_identities i ON i.user_id = u.id
     WHERE u.name = $1 OR u.id::text = $1
       OR EXISTS (SELECT 1 FROM email_accounts e WHERE e.user_id = u.id AND e.email = lower($1))
     GROUP BY u.id`,
    [who],
  );
  if (rows.length === 0) throw new Error(`找不到用户：${who}`);
  if (rows.length > 1) {
    throw new Error(
      `有 ${rows.length} 个同名用户，请改用用户 id：\n` +
        rows.map((r) => `${r.id}  ${r.name}`).join("\n"),
    );
  }
  const user = rows[0];
  const providers = user.providers ?? [];
  if (revoke) {
    if (user.role === "admin")
      throw new Error(`${user.name}（${user.id}）是管理员，管理员本来就包含内容编辑的权限；没有改动。`);
    if (user.role !== "editor") {
      console.log(`${user.name}（${user.id}）不是内容编辑；没有改动。`);
    } else {
      await client.query("UPDATE users SET role='user' WHERE id=$1", [user.id]);
      await client.query(
        "INSERT INTO admin_audit(actor, action, subject, detail) VALUES($1,'revoke-editor',$2,$3)",
        [`cli:${userInfo().username}`, user.id, JSON.stringify({ name: user.name })],
      );
      console.log(`已取消内容编辑：${user.name}（${user.id}）`);
    }
  } else if (providers.length > 0 && providers.every((p) => p === "guest")) {
    throw new Error("访客不能成为内容编辑。");
  } else if (user.role === "admin") {
    console.log(`${user.name}（${user.id}）是管理员，本来就包含内容编辑的权限；没有改动。`);
  } else if (user.role === "editor") {
    console.log(`${user.name}（${user.id}）已经是内容编辑。`);
  } else {
    await client.query("UPDATE users SET role='editor' WHERE id=$1", [user.id]);
    await client.query(
      "INSERT INTO admin_audit(actor, action, subject, detail) VALUES($1,'grant-editor',$2,$3)",
      [`cli:${userInfo().username}`, user.id, JSON.stringify({ name: user.name, providers })],
    );
    console.log(`已授予内容编辑：${user.name}（${user.id}）`);
  }
  await client.query("COMMIT");
} catch (error) {
  await client.query("ROLLBACK");
  throw error;
} finally {
  client.release();
  await pool.end();
}
