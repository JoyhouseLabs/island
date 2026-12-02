const escapeAttribute = (value: string) => value.replace(/[&<>"']/g, (char) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);

/** The official widget owns desktop detection and authorization; Island never probes local WeChat. */
export function wechatLoginPage(provider: URL, returnPath: string): string {
  const official = new URL(provider);
  official.searchParams.set("fast_login", "1");
  const widget = new URL(official);
  widget.searchParams.set("login_type", "jssdk");
  widget.searchParams.set("self_redirect", "false");
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>微信登录 · 心灵家园</title><style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;background:#f4f6ef;color:#304c3e;font-family:system-ui,sans-serif;padding:32px 16px;display:grid;place-items:center}
main{width:100%;max-width:440px;padding:28px 20px;background:white;border:1px solid #dde5d8;border-radius:24px;text-align:center;box-shadow:0 16px 60px #304c3e0c}
h1{font-size:25px;margin:0 0 12px}p{font-size:14px;line-height:1.8;margin:12px 0;color:#526556}iframe{display:block;border:0;width:300px;max-width:100%;height:440px;margin:12px auto 0}
.help{background:#f4f6ef;border-radius:12px;padding:12px 16px;text-align:left}.help p{margin:0}.official{display:block;border-radius:12px;padding:12px;background:#347254;color:white;text-decoration:none;font-weight:600;margin:16px 0 12px}
nav{display:flex;justify-content:center;gap:24px;flex-wrap:wrap}nav a{font-size:14px;color:#347254;padding:8px 0}a:focus-visible{outline:3px solid #d29a3f;outline-offset:3px}
@media(max-width:360px){main{padding:24px 8px}}
</style></head><body><main>
<h1>用微信，回到你的家园</h1>
<p>电脑已登录微信时，可使用下方的快捷登录。<br>也可以用手机微信扫码。</p>
<iframe title="微信扫码与桌面快捷登录" src="${escapeAttribute(widget.href)}" allow="local-network-access" referrerpolicy="no-referrer"></iframe>
<div class="help"><p>没有出现快捷登录？请确认电脑版微信已登录；若浏览器询问本地网络访问权限，请允许微信登录页访问。仍不可用时，可打开微信官方页重试或扫码登录。</p></div>
<a class="official" href="${escapeAttribute(official.href)}">打开微信官方登录页</a>
<nav><a href="/api/auth/joyhouse/start?mode=desktop&amp;returnTo=${escapeAttribute(encodeURIComponent(returnPath))}">刷新登录</a><a href="${escapeAttribute(returnPath)}">返回家园</a></nav>
</main></body></html>`;
}
