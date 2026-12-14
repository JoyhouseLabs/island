const el = (id) => document.getElementById(id);
let key = "",
  items = [],
  role = "";
const node = (tag, text, cls) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  n.textContent = text;
  return n;
};
const action = (title, fn) => {
  const b = node("button", title);
  b.onclick = () => run(fn);
  return b;
};
async function call(path, body, headers = {}, raw = false) {
  const original = key;
  const r = await fetch("/v1/" + path, {
    credentials: "omit",
    redirect: "error",
    method: body ? "POST" : "GET",
    body,
    headers: { ...(key ? { Authorization: "Bearer " + key } : {}), ...headers },
  });
  if (!r.ok) throw Error((await r.json()).error);
  const result = await (raw ? r.blob() : r.json());
  if (original !== key) throw Error("身份已变更，请重试");
  return result;
}
async function run(fn) {
  el("message").textContent = "";
  try {
    await fn();
  } catch (e) {
    el("message").textContent = e.message;
    el("message").scrollIntoView({ block: "center" });
  }
}
const labels = {
  published: "上架",
  pending: "待审",
  withdrawn: "下架",
  revoked: "撤销",
  rejected: "拒绝",
};
const type = (m) =>
  m.requires.includes("surfaces@1") ? "space" : m.scenes ? "flat" : "lesson";
function card(m, workspace = false) {
  const n = node("article", "");
  n.dataset.type = type(m);
  n.append(
    node(
      "small",
      { space: "多层地图", flat: "平地地图", lesson: "单课" }[type(m)] +
        " · " +
        m.lessons +
        " 门课 · " +
        m.scenes +
        " 个场景",
      "status",
    ),
    node("h2", m.title),
    node("small", m.author + " · v" + m.version),
    node("p", m.note),
    node("code", m.id),
  );
  const meta = node("details", "");
  meta.append(
    node("summary", "授权与版本信息"),
    node("p", m.license),
    node("small", m.requires.join(" · ")),
    node("p", "SHA-256"),
    node("code", m.hash),
  );
  n.append(meta);
  if (!workspace) {
    n.append(
      action("复制编号", async () => {
        await navigator.clipboard.writeText(m.id + "@" + m.version);
        el("message").textContent = "已复制";
      }),
    );
    if (key)
      n.append(
        action("举报", async () => {
          const reason = prompt("请说明问题，不要提交个人信息");
          if (reason) {
            await call("report", JSON.stringify({ reason, hash: m.hash }));
            el("message").textContent = "已交给审核员";
          }
        }),
      );
  } else {
    n.append(node("p", labels[m.state] + " · " + m.reason));
    n.append(
      action("下载核验", async () => {
        const a = node("a", "");
        a.href = URL.createObjectURL(
          await call("packs/" + m.hash, null, {}, true),
        );
        a.download = m.hash + ".islandpack";
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 3000);
      }),
    );
    if (role === "reviewer")
      for (const state of {
        pending: ["published", "rejected"],
        published: ["withdrawn", "revoked"],
        withdrawn: ["published", "revoked"],
      }[m.state] || []) {
        n.append(
          action(labels[state], async () => {
            const reason = prompt(
              "请确认" + labels[state] + "并填写原因。撤销后不能恢复。",
            );
            if (reason) {
              await call(
                "review",
                JSON.stringify({ hash: m.hash, state, reason }),
              );
              await workspaceView();
              await load();
            }
          }),
        );
      }
  }
  return n;
}
function render() {
  const q = el("q").value.trim().toLowerCase();
  const filtered = items.filter(
    (m) =>
      m.state === "published" &&
      (!el("type").value || type(m) === el("type").value) &&
      [m.title, m.author, m.id, m.note].join(" ").toLowerCase().includes(q),
  );
  el("cards").replaceChildren(...filtered.map((m) => card(m)));
  if (!filtered.length) el("cards").append(node("p", "暂无符合条件的内容。"));
}
async function load() {
  items = JSON.parse((await call("catalog")).payload).entries;
  render();
}
async function workspaceView() {
  const data = await call("workspace");
  role = data.role;
  el("role").textContent =
    role === "reviewer" ? "审核队列" : "发布者 · " + role;
  el("submit").hidden = role === "reviewer";
  el("queue").replaceChildren(
    ...data.reports.map((r) =>
      node("p", "举报 · " + r.hash + " · " + r.reason),
    ),
    ...data.entries.map((m) => card(m, true)),
  );
}
function clear() {
  role = key = "";
  el("token").value = "";
  el("queue").replaceChildren();
  el("role").textContent = "";
  el("submit").hidden = true;
  el("submit").reset();
  items = [];
  el("cards").replaceChildren();
}
el("tools").onclick = () => {
  el("work").open = true;
  el("work").scrollIntoView();
  el("token").focus();
};
el("auth").onsubmit = (e) => {
  e.preventDefault();
  const input = el("token").value.trim();
  clear();
  key = input;
  run(async () => {
    await load();
    await workspaceView();
  });
};
el("logout").onclick = () => {
  clear();
  run(load);
};
el("submit").onsubmit = (e) => {
  e.preventDefault();
  run(async () => {
    await call("submit", el("file").files[0], {
      "x-rights-confirmed": "true",
      "x-release-note": encodeURIComponent(el("note").value),
    });
    el("submit").reset();
    await workspaceView();
  });
};
el("q").oninput = render;
el("type").onchange = render;
el("refresh").onclick = () => run(load);
run(load);

el("snapshot").onclick = () =>
  run(async () => {
    const file = await call("snapshot", null, {}, true);
    const a = node("a", "");
    a.href = URL.createObjectURL(file);
    a.download = "island-catalog.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 3000);
  });
