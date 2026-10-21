import { useEffect, useState } from "react";
import { Canvas } from "@react-three/fiber";
import {
  Backpack,
  ChevronUp,
  Hand,
  LoaderCircle,
  Lock,
  Sparkles,
  Star,
  X,
} from "lucide-react";
import { useSyncExternalStore } from "react";
import { forageCatalog } from "@island/world-core";
import { useGrowth } from "../progress/store";
import { useHomeSession } from "../HomeSession";
import { AvatarPreview } from "./AvatarModel";
import { avatarAccents, avatarForms, avatarHats } from "./avatar";
import { playerAction } from "./actions";

/** Tiny shared open/close state so page buttons and the B key agree. */
const listeners = new Set<() => void>();
let openVersion = 0;
let open = false;
const toggle = (next?: boolean) => {
  open = next ?? !open;
  openVersion++;
  for (const l of listeners) l();
};
const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};
const getVersion = () => openVersion;
export function usePackOpen() {
  useSyncExternalStore(subscribe, getVersion);
  return open;
}
/** Hover-away close for pointer users; the panel hides once the mouse
 *  leaves it, matching the dock drawers' transient behaviour. */
const closePack = () => toggle(false);

/** Backpack entry in a page's view-controls cluster. */
/** `tool` renders the island toolbar style with a label; the default is the
 *  round side-button used by sub-scene pages. */
export function BackpackButton({ tool = false }: { tool?: boolean }) {
  const isOpen = usePackOpen();
  return (
    <button
      className={`${tool ? "tool" : "circle-button"} ${isOpen ? "active" : ""}`}
      title="背包"
      aria-label="打开背包"
      onClick={() => toggle()}
    >
      <Backpack size={18} />
      {tool && <span>背包</span>}
    </button>
  );
}

/** Touch-friendly jump, shown while the avatar walks. */
export function JumpButton({
  visible,
  tool = false,
}: {
  visible: boolean;
  tool?: boolean;
}) {
  if (!visible) return null;
  return (
    <button
      className={tool ? "tool" : "circle-button"}
      title="跳跃"
      aria-label="跳跃"
      onClick={() => playerAction.trigger("jump")}
    >
      <ChevronUp size={20} />
      {tool && <span>跳跃</span>}
    </button>
  );
}

const actions = [
  { id: "wave", label: "挥手", key: "1", icon: Hand },
  { id: "sit", label: "坐下", key: "2", icon: Sparkles },
  { id: "spin", label: "转圈", key: "3", icon: LoaderCircle },
] as const;

/** Wear a hat: star-shop hats need buying first (one tap buys and wears). */
function Dressing() {
  const { avatar, setAvatar } = useHomeSession();
  const { state, unlocks, buy } = useGrowth();
  if (!avatar) return null;
  const costOf = (unlockId?: string) =>
    unlockId ? unlocks.find((u) => u.id === unlockId)?.cost : undefined;
  return (
    <>
      <div className="panel-divider" />
      <strong className="weather-title">装扮</strong>
      {/* Live preview: every form, colour and hat change shows right here.
 *          Mirrors the picker's stage (AvatarPreview needs a Canvas). */}
      <div className="avatar-stage pack-stage">
        <Canvas dpr={[1, 1.5]} camera={{ position: [0, 0.95, 3.3], fov: 38 }}>
          <ambientLight intensity={1.1} />
          <directionalLight position={[2, 4, 3]} intensity={2} />
          <AvatarPreview config={avatar} />
        </Canvas>
      </div>
      <div className="pack-forms">
        {avatarForms.map((f) => (
          <button
            key={f.id}
            className={`small-button ${avatar.form === f.id ? "active" : ""}`}
            aria-pressed={avatar.form === f.id}
            title={f.note}
            onClick={() => setAvatar({ ...avatar, form: f.id })}
          >
            {f.name}
          </button>
        ))}
      </div>
      <div className="pack-accents" aria-label="主题色">
        {avatarAccents.map((c) => (
          <button
            key={c}
            className={avatar.accent === c ? "active" : ""}
            style={{ background: c }}
            aria-label={`主题色 ${c}`}
            onClick={() => setAvatar({ ...avatar, accent: c })}
          />
        ))}
      </div>
      <div className="pack-hats">
        {avatarHats.map((h) => {
          const owned = !h.unlockId || state.owned[h.unlockId];
          const cost = costOf(h.unlockId);
          return (
            <button
              key={h.id}
              className={`small-button ${avatar.hat === h.id ? "active" : ""}`}
              aria-pressed={avatar.hat === h.id}
              onClick={() => {
                if (!owned) {
                  if (h.unlockId && buy(h.unlockId))
                    setAvatar({ ...avatar, hat: h.id });
                } else setAvatar({ ...avatar, hat: h.id });
              }}
            >
              {!owned && <Lock size={11} />}
              {h.name}
              {!owned && cost !== undefined && <span className="pack-cost">{cost}★</span>}
            </button>
          );
        })}
      </div>
    </>
  );
}

/**
 * The backpack: the forage collection, stars, unlocks, the next task and
 * the control cheatsheet — plus one-tap actions and dressing. B toggles it.
 */
export default function PlayerPanel() {
  const isOpen = usePackOpen();
  const { state, tasks, progress } = useGrowth();
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const el = document.activeElement;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA")) return;
      if (e.key.toLowerCase() === "b") toggle();
      else if (e.key === "Escape" && open) toggle(false);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  if (!isOpen) return null;
  const nextTask = tasks.find((t) => !state.done[t.id]);
  return (
    <aside
      className="panel pack-panel"
      aria-label="背包"
      onMouseLeave={closePack}
    >
      <button
        className="panel-close"
        aria-label="关闭背包"
        onClick={() => toggle(false)}
      >
        <X size={19} />
      </button>
      <span className="eyebrow">LITTLE THINGS, KEPT</span>
      <h2>我的背包</h2>
      <div className="pack-grid">
        {forageCatalog.map((c) => {
          const count = state.collected[c.kind] ?? 0;
          return (
            <div
              key={c.kind}
              className={`pack-cell ${count ? "" : "empty"}`}
              title={c.note}
            >
              <span className="pack-emoji" aria-hidden="true">
                {c.emoji}
              </span>
              <strong>{count}</strong>
              <small>{c.name}</small>
            </div>
          );
        })}
      </div>
      <p className="tiny-note">
        在岛上散步时会遇到花瓣、松果、贝壳…走近就能捡起来；每类第一次捡到
        +1★。
      </p>
      <div className="panel-divider" />
      <div className="pack-row">
        <Star size={15} />
        <span>星星 {state.stars}</span>
        <span className="pack-owned">
          {Object.keys(state.owned).length > 0
            ? `已换 ${Object.keys(state.owned).length} 件小物件`
            : "小铺还没换过东西"}
        </span>
      </div>
      {nextTask && (
        <p className="tiny-note">
          下一个小目标：「{nextTask.title}」—{" "}
          {progress(nextTask.id)} / {nextTask.goal.count}
        </p>
      )}
      <Dressing />
      <div className="panel-divider" />
      <div className="pack-actions">
        {actions.map((a) => (
          <button
            key={a.id}
            className="small-button"
            onClick={() => playerAction.trigger(a.id)}
          >
            <a.icon size={14} />
            {a.label} · {a.key}
          </button>
        ))}
      </div>
      <p className="tiny-note">
        W/A/S/D 或方向键走路 · Shift 疾跑 · 空格跳跃（靠近伙伴时空格是交谈）·
        长椅可以跳上去坐 · B 关闭背包
      </p>
    </aside>
  );
}
