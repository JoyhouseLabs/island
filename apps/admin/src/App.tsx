import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { Link, Navigate, Route, Routes, useNavigate } from "react-router";
import type { User } from "@island/contracts";
import { devLogin, logout as apiLogout, authConfig, me } from "./api";
import Overview from "./pages/Overview";
import Books from "./pages/Books";
import Animals from "./pages/Animals";
import Assets from "./pages/Assets";
import Places from "./pages/Places";

type Session = {
  user: User | null;
  ready: boolean;
  refresh: () => Promise<void>;
  signIn: (user: User) => void;
  signOut: () => Promise<void>;
};
const SessionContext = createContext<Session | null>(null);
export function useSession() {
  const session = useContext(SessionContext);
  if (!session) throw new Error("缺少管理台会话。");
  return session;
}

function Login() {
  const { signIn } = useSession(),
    navigate = useNavigate();
  const [name, setName] = useState("admin"),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [config, setConfig] = useState<Awaited<ReturnType<typeof authConfig>> | null>(
      null,
    );
  useEffect(() => {
    authConfig().then(setConfig).catch(() => {});
  }, []);
  const submit = async () => {
    setBusy(true);
    setError("");
    try {
      signIn(await devLogin(name.trim()));
      navigate("/");
    } catch (e) {
      setError(e instanceof Error ? e.message : "登录失败。");
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className="login-screen">
      <form
        className="login-card"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <h1>心灵家园 · 管理台</h1>
        <p>配置书籍、动物与素材，发布后进入每个玩家的小岛。</p>
        {config?.development && (
          <>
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
          </>
        )}
        {config?.website && (
          <a className="button" href="/api/auth/wechat/website/start">
            微信扫码登录
          </a>
        )}
        {error && <p className="error">{error}</p>}
        <small>账号需在服务端 ADMIN_DEV_SUBJECTS 名单内才会获得管理员权限。</small>
      </form>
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
              ) : user.role !== "admin" ? (
                <NoPermission />
              ) : (
                <Shell />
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
          当前账号是 {user?.name}。请让服务端把该账号加入
          ADMIN_DEV_SUBJECTS 后重新登录，或换管理员账号。
        </p>
        <button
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

function Shell() {
  const { user, signOut } = useSession(),
    navigate = useNavigate();
  return (
    <div className="shell">
      <aside className="sidebar">
        <h1>心灵家园</h1>
        <nav>
          <Link to="/">总览</Link>
          <Link to="/books">书籍</Link>
          <Link to="/animals">动物</Link>
          <Link to="/places">场景</Link>
          <Link to="/assets">素材库</Link>
        </nav>
        <footer>
          <span>{user?.name}</span>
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
          <Route path="/" element={<Overview />} />
          <Route path="/books" element={<Books />} />
          <Route path="/books/:id" element={<Books />} />
          <Route path="/animals" element={<Animals />} />
          <Route path="/animals/:id" element={<Animals />} />
          <Route path="/places" element={<Places />} />
          <Route path="/places/:id" element={<Places />} />
          <Route path="/assets" element={<Assets />} />
        </Routes>
      </div>
    </div>
  );
}
