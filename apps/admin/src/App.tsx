import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { Navigate, NavLink, Route, Routes, useNavigate } from "react-router";
import type { User } from "@island/contracts";
import { api, devLogin, logout as apiLogout, authConfig, me } from "./api";
import { errorText } from "./lib/format";
import { SessionContext, useSession } from "./session";
import { ErrorNotice, OkNotice } from "./ui/Notices";
import {
  ROUTES,
  homePath,
  mayOpen,
  navGroups,
  pageElement,
  pageLabel,
  pagePath,
  type ConsoleRole,
} from "./navigation";


function Login() {
  const { signIn } = useSession(),
    navigate = useNavigate();
  const [name, setName] = useState("admin"),
    [email, setEmail] = useState(""),
    [password, setPassword] = useState(""),
    [notice, setNotice] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [config, setConfig] = useState<Awaited<
      ReturnType<typeof authConfig>
    > | null>(null);
  useEffect(() => {
    authConfig()
      .then(setConfig)
      .catch(() => setError("无法读取登录配置，请稍后刷新重试。"));
  }, []);
  const submit = async () => {
    setBusy(true);
    setError("");
    try {
      signIn(await devLogin(name.trim()));
      navigate("/");
    } catch (e) {
      setError(errorText(e, "登录失败。"));
    } finally {
      setBusy(false);
    }
  };
  const submitEmail = async () => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      signIn(
        await api<User>("/auth/email/login", {
          method: "POST",
          body: JSON.stringify({ email: email.trim(), password }),
        }),
      );
      navigate("/");
    } catch (e) {
      setError(errorText(e, "登录失败。"));
    } finally {
      setBusy(false);
    }
  };
  const forgot = async () => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const answer = await api<{ message: string }>("/auth/email/forgot", {
        method: "POST",
        body: JSON.stringify({ email: email.trim() }),
      });
      setNotice(answer.message);
    } catch (e) {
      setError(errorText(e, "发送失败。"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className="login-screen">
      <div className="login-card">
        <h1>心灵家园 · 管理台</h1>
        <p>配置书籍、动物与素材。发布后按人装到对应的岛上。</p>
        {config?.development && (
          <form
            className="login-choice"
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <label>
              开发账号
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="在 ADMIN_DEV_SUBJECTS 名单内的名字"
                autoFocus
              />
            </label>
            <button className="primary" disabled={busy || !name.trim()}>
              {busy ? "登录中…" : "登录"}
            </button>
          </form>
        )}
        {config?.joyhouse && (
          <>
            <a
              className="button primary"
              href="/api/auth/joyhouse/start"
            >
              微信登录（快捷 / 扫码）
            </a>
            <a className="button" href="/api/auth/joyhouse/start?mode=h5">
              微信内授权登录
            </a>
          </>
        )}
        {!config?.joyhouse && config?.website && (
          <a className="button" href="/api/auth/wechat/website/start">
            微信扫码登录
          </a>
        )}
        {config?.email && (
          <form
            className="login-choice login-email"
            onSubmit={(e) => {
              e.preventDefault();
              void submitEmail();
            }}
          >
            <label>
              邮箱
              <input
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoFocus={!config.development}
              />
            </label>
            <label>
              密码
              <input
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>
            <button
              className="primary"
              disabled={busy || !email.trim() || !password}
            >
              {busy ? "登录中…" : "用邮箱登录"}
            </button>
            {config.emailReset && (
              <button
                type="button"
                disabled={busy || !email.trim()}
                onClick={() => void forgot()}
              >
                忘记密码？
              </button>
            )}
            <small>
              账号先在游戏站用邮箱注册，再由管理员授权（scripts/grant-admin.mjs
              或 scripts/grant-editor.mjs），才能进入这里。
            </small>
          </form>
        )}
        {error && <ErrorNotice>{error}</ErrorNotice>}
        {notice && <OkNotice>{notice}</OkNotice>}
        <small>使用家园统一账号登录，只有已获授权的管理员或内容编辑可以进入。</small>
      </div>
    </main>
  );
}

export default function App() {
  const [user, setUser] = useState<User | null>(null),
    [ready, setReady] = useState(false);
  const refresh = useCallback(async () => {
    try {
      setUser(await me());
    } catch {
      setUser(null);
    } finally {
      setReady(true);
    }
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  const signIn = useCallback((next: User) => setUser(next), []);
  const signOut = useCallback(async () => {
    await apiLogout().catch(() => {});
    setUser(null);
  }, []);
  return (
    <SessionContext.Provider value={{ user, ready, refresh, signIn, signOut }}>
      {!ready ? (
        <main className="login-screen">正在读取会话…</main>
      ) : (
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route
            path="/*"
            element={
              !user ? (
                <Navigate to="/login" replace />
              ) : user.role !== "admin" && user.role !== "editor" ? (
                <NoPermission />
              ) : (
                <Shell role={user.role} />
              )
            }
          />
        </Routes>
      )}
    </SessionContext.Provider>
  );
}

function NoPermission() {
  const { user, signOut } = useSession(),
    navigate = useNavigate();
  return (
    <main className="login-screen">
      <form className="login-card">
        <h1>还没有管理员权限</h1>
        <p>
          当前账号是 {user?.name}
          ，尚未获得后台权限。请联系管理员授权，或切换已获授权的账号。
        </p>
        <button
          type="button"
          className="button"
          onClick={() => {
            void signOut().then(() => navigate("/login"));
          }}
        >
          退出登录
        </button>
      </form>
    </main>
  );
}

function Shell({ role }: { role: ConsoleRole }) {
  const { user, signOut } = useSession(),
    navigate = useNavigate();
  // An editor opening an admin page, by an old link or by typing, lands on
  // the editor's front page instead.
  const home = homePath(role);
  const groups = useMemo(() => navGroups(role), [role]);
  return (
    <div className="shell">
      <aside className="sidebar">
        <h1>心灵家园</h1>
        <nav>
          {groups.map((group, index) => (
            <div className="nav-group" key={group.title ?? index}>
              {group.title && (
                <div className="nav-group-title">{group.title}</div>
              )}
              {group.pages.map((key) => (
                <NavLink
                  key={key}
                  to={pagePath(key)}
                  end={pagePath(key) === "/"}
                  className={({ isActive }) =>
                    isActive ? "active" : undefined
                  }
                >
                  {pageLabel(key)}
                </NavLink>
              ))}
            </div>
          ))}
        </nav>
        <footer>
          <span>
            {user?.name} · {role === "admin" ? "管理员" : "内容编辑"}
          </span>
          <button
            onClick={() => {
              void signOut().then(() => navigate("/login"));
            }}
          >
            退出
          </button>
        </footer>
      </aside>
      <div className="content">
        <Routes>
          {ROUTES.map((route) => (
            <Route
              key={route.path}
              path={route.path}
              element={
                route.page && mayOpen(role, route.page) ? (
                  pageElement(route.page)
                ) : (
                  <Navigate to={home} replace />
                )
              }
            />
          ))}
        </Routes>
      </div>
    </div>
  );
}
