/**
 * 给邮箱账号设置新密码。没有配置发信服务的部署，忘记密码只能由管理员
 * 在这里重置；配置了的，用户自己通过邮件重置，不必到这里来。
 *
 *   node --env-file=.env scripts/set-password.mjs <邮箱>
 *
 * 密码在终端里输入两次，不回显，不出现在命令行和历史里；标准输入不是终端时
 * （脚本或自动化），从标准输入读一行。设置后这个账号的所有会话失效。
 * 操作写入 admin_audit，不记密码。
 */
import { userInfo } from "node:os";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { stdin, stdout } from "node:process";
import pg from "pg";
import { hashPassword } from "../apps/api/dist/auth/password.js";

const url = process.env.DATABASE_URL;
const who = process.argv[2];
if (!url) throw new Error("需要 DATABASE_URL。");
if (!who) {
  console.error("用法: node --env-file=.env scripts/set-password.mjs <邮箱>");
  process.exit(1);
}

/** Twice from a terminal, without echoing; once from a pipe. */
async function readPassword() {
  if (!stdin.isTTY) {
    let raw = "";
    stdin.setEncoding("utf8");
    stdin.on("data", (chunk) => (raw += chunk));
    await new Promise((resolve) => stdin.on("end", resolve));
    return raw.trim();
  }
  // A terminal readline echoes what is typed to its output; the output here
  // throws everything away, so nothing reaches the screen.
  const quiet = new Writable({ write(_chunk, _encoding, done) { done(); } });
  const rl = createInterface({ input: stdin, output: quiet, terminal: true });
  const ask = async (prompt) => {
    stdout.write(prompt);
    const answer = await rl.question("");
    stdout.write("\n");
    return answer;
  };
  const first = await ask("新密码（至少 8 位，输入时不显示）：");
  const again = await ask("再输入一次：");
  rl.close();
  if (first !== again) throw new Error("两次输入不一样。");
  return first;
}

const pool = new pg.Pool({ connectionString: url });
const client = await pool.connect();
try {
  await client.query("BEGIN");
  const { rows } = await client.query(
    `SELECT a.user_id, a.email, u.name
     FROM email_accounts a JOIN users u ON u.id = a.user_id
     WHERE a.email = lower($1)`,
    [who.trim()],
  );
  if (rows.length === 0) throw new Error(`找不到邮箱账号：${who}`);
  const account = rows[0];
  const password = await readPassword();
  if (password.length < 8 || password.length > 128)
    throw new Error("密码需要 8 到 128 位。");
  const passwordHash = await hashPassword(password);
  await client.query(
    "UPDATE email_accounts SET password_hash=$2 WHERE user_id=$1",
    [account.user_id, passwordHash],
  );
  await client.query("DELETE FROM email_tokens WHERE user_id=$1", [account.user_id]);
  await client.query("DELETE FROM sessions WHERE user_id=$1", [account.user_id]);
  await client.query(
    "INSERT INTO admin_audit(actor, action, subject, detail) VALUES($1,'set-password',$2,$3)",
    [`cli:${userInfo().username}`, account.user_id, JSON.stringify({ email: account.email, name: account.name })],
  );
  await client.query("COMMIT");
  console.log(`已设置新密码：${account.name}（${account.email}）`);
} catch (error) {
  await client.query("ROLLBACK");
  throw error;
} finally {
  client.release();
  await pool.end();
}
