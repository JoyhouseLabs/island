import { useEffect, useState } from "react";
import type { VoiceAdminSettings } from "@island/contracts";
import { api } from "../api";
import { formatTime } from "../lib/format";
import { ErrorNotice, Loading, OkNotice } from "../ui/Notices";
import { PageHead } from "../ui/PageHead";

export default function VoiceChat() {
  const [settings, setSettings] = useState<VoiceAdminSettings | null>(null);
  const [read, setRead] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    const abort = new AbortController();
    setError("");
    void api<VoiceAdminSettings>("/admin/voice-chat", { signal: abort.signal })
      .then(setSettings)
      .catch((e) => { if (!abort.signal.aborted) setError(e.message); });
    return () => abort.abort();
  }, [read]);

  async function save() {
    if (!settings || saving) return;
    const { enabled, price, dailyLimit, version } = settings;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      setSettings(await api<VoiceAdminSettings>("/admin/voice-chat", {
        method: "PUT",
        body: JSON.stringify({ enabled, price, dailyLimit, version }),
      }));
      setNotice("语音聊天设置已保存。");
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败。");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <PageHead title="语音聊天" description="设置动物伙伴和小墨老师共用的价格与每日额度。" />
      {error && <ErrorNotice>{error}</ErrorNotice>}
      {notice && <OkNotice>{notice}</OkNotice>}
      {!settings && !error && <Loading />}
      {settings && (
        <form className="card" onSubmit={(event) => { event.preventDefault(); void save(); }}>
          <fieldset disabled={saving}>
            <label><input type="checkbox" checked={settings.enabled}
              onChange={(event) => setSettings({ ...settings, enabled: event.target.checked })} /> 开放语音聊天</label>
            <label>每轮价格（Credit）
              <input type="number" required min={1} max={100_000_000} step={1} value={settings.price || ""}
                onChange={(event) => setSettings({ ...settings, price: Number(event.target.value) })} />
            </label>
            <label>每账号每日上限（Credit）
              <input type="number" required min={settings.price || 1} max={100_000_000} step={1} value={settings.dailyLimit || ""}
                onChange={(event) => setSettings({ ...settings, dailyLimit: Number(event.target.value) })} />
            </label>
            <p>每日额度按北京时间计算，至少够完成一轮。已有语音按受理时的价格结算。</p>
          </fieldset>
          {settings.updatedAt && <p>上次保存于 {formatTime(settings.updatedAt)}</p>}
          <div className="button-row">
            <button type="submit" className="button primary" disabled={saving}>{saving ? "正在保存…" : "保存设置"}</button>
            <button type="button" className="button" disabled={saving} onClick={() => setRead(read + 1)}>重新读取</button>
          </div>
        </form>
      )}
      {!settings && error && <button className="button" onClick={() => setRead(read + 1)}>重试</button>}
    </>
  );
}
