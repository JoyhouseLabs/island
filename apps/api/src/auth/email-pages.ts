const escapeAttribute = (value: string) => value.replace(/[&<>"']/g, (char) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);

// The pages a mailed link opens. They are served by the API itself, styled
// like the WeChat login page and without a line of script, so they work for
// the game's site and the console's alike; the controller locks them down
// with a Content-Security-Policy of nothing but their own styles and form.
const page = (title: string, main: string) => `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer"><meta name="robots" content="noindex">
<title>${title} · 心灵家园</title><style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;background:#f4f6ef;color:#304c3e;font-family:system-ui,sans-serif;padding:32px 16px;display:grid;place-items:center}
main{width:100%;max-width:440px;padding:28px 24px;background:white;border:1px solid #dde5d8;border-radius:24px;text-align:center;box-shadow:0 16px 60px #304c3e0c}
h1{font-size:25px;margin:0 0 12px}p{font-size:14px;line-height:1.8;margin:12px 0;color:#526556}
label{display:block;text-align:left;font-size:14px;margin:20px 0 6px}input{width:100%;min-height:48px;padding:0 12px;border:1px solid #c9d4c4;border-radius:12px;font:inherit}
button{display:block;width:100%;min-height:48px;margin-top:18px;border:0;border-radius:12px;background:#347254;color:white;font:inherit;font-weight:600;cursor:pointer}
a{color:#347254}a:focus-visible,button:focus-visible,input:focus-visible{outline:3px solid #d29a3f;outline-offset:3px}
</style></head><body><main>${main}</main></body></html>`;

/** Where a mailed link leads back to: the site that sent it. */
const home = (origin: string) => escapeAttribute(`${origin}/`);

/** Setting a new password for the account a reset link was mailed for. */
export function resetPage(origin: string, token: string): string {
  return page("设置新密码", `
<h1>给家园换一把新钥匙</h1>
<p>为这个账号设置新的密码。保存之后，所有设备上都要用新密码重新登录。</p>
<form method="post" action="/api/auth/email/reset">
<input type="hidden" name="token" value="${escapeAttribute(token)}">
<label for="password">新密码（至少 8 位）</label>
<input id="password" name="password" type="password" minlength="8" maxlength="128" autocomplete="new-password" required>
<button type="submit">保存新密码</button>
</form>
<p>不是你申请的？不用理会，<a href="${home(origin)}">回到家园</a>就好，密码不会改变。</p>`);
}

export function resetDonePage(origin: string): string {
  return page("密码已更新", `
<h1>密码已更新</h1>
<p>旧密码已经不能用了，其他设备上的登录也已退出。<br>现在可以用新密码登录。</p>
<p><a href="${home(origin)}">回到家园</a></p>`);
}

/** A link that was already used, has expired, or was never issued. The same
 *  page for both cases, so that a guess teaches nothing. */
export function linkExpiredPage(origin: string, what: string): string {
  return page("链接不可用", `
<h1>这个链接打不开了</h1>
<p>${what === "确认邮箱" ? "确认邮箱的链接" : "重置密码的链接"}已经用过，或者已经过期。<br>回到家园重新申请一封新的邮件就好。</p>
<p><a href="${home(origin)}">回到家园</a></p>`);
}

export function verifiedPage(origin: string): string {
  return page("邮箱已确认", `
<h1>邮箱已确认</h1>
<p>以后忘记密码时，可以通过这个邮箱找回来。<br>没有别的要做了，回去继续让小岛生长吧。</p>
<p><a href="${home(origin)}">回到家园</a></p>`);
}
