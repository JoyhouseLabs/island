import { useEffect, useState } from "react";
import type { ReadingPassage } from "@island/contracts";

interface Props {
  passage: ReadingPassage;
  index: number;
  count: number;
  voiceConfigured?: boolean;
  choose: (delta: number) => void;
}

export function PassageRehearsal({
  passage,
  index,
  count,
  choose,
  voiceConfigured,
}: Props) {
  const [playing, setPlaying] = useState(false);
  const [notes, setNotes] = useState<{ title: string; text: string }[]>([]);
  return (
    <aside className="passage-preview" aria-label="眼镜预览">
      <h2>眼镜预览</h2>
      <RehearsalScreen
        key={passage.id}
        passage={passage}
        index={index}
        count={count}
        choose={choose}
        playing={playing}
        save={(text) =>
          setNotes((rows) => [...rows, { title: passage.title, text }])
        }
      />
      <button
        type="button"
        onClick={() => {
          setPlaying(!playing);
          setNotes([]);
        }}
      >
        {playing ? "结束试玩" : "从本段开始试玩"}
      </button>
      {playing && (
        <section aria-label="试玩笔记">
          <h3>试玩笔记 · {notes.length} 条</h3>
          <p>用文字模拟口述，结束试玩后清空。</p>
          {notes.map((n, i) => (
            <div key={i}>
              <small>{n.title}</small>
              <p>{n.text}</p>
            </div>
          ))}
        </section>
      )}
      <details>
        <summary>手机与眼镜如何配合</summary>
        <p>
          手机选书并输入眼镜配对码。读者翻到提示的原书页，在眼镜看导读、朗读或切段。口述感想经本人确认后，回到手机即可查看本书笔记。
        </p>
        <p>
          声网对话需要安卓应用确认。当前管理服务的语音配置
          {voiceConfigured === undefined
            ? "状态未知"
            : voiceConfigured
              ? "已启用"
              : "未启用"}
          。这里的试玩仅在浏览器运行。
        </p>
      </details>
    </aside>
  );
}

function RehearsalScreen({
  passage,
  index,
  count,
  choose,
  playing,
  save,
}: Props & {
  playing: boolean;
  save: (text: string) => void;
}) {
  const [step, setStep] = useState<"read" | "dictate" | "confirm">("read");
  const [draft, setDraft] = useState("");
  const [feedback, setFeedback] = useState("");
  useEffect(() => {
    setStep("read");
    setDraft("");
    setFeedback("");
    return () => window.speechSynthesis?.cancel();
  }, [playing]);
  function speak() {
    const synth = window.speechSynthesis;
    if (!synth || !window.SpeechSynthesisUtterance) {
      setFeedback("此浏览器无法朗读。");
      return;
    }
    synth.cancel();
    const speech = new SpeechSynthesisUtterance(
      [passage.text, passage.guide, passage.question]
        .filter(Boolean)
        .join("。"),
    );
    speech.lang = "zh-CN";
    speech.onerror = (event) => {
      if (!["canceled", "interrupted"].includes(event.error))
        setFeedback("浏览器朗读失败，请检查系统语音。");
    };
    setFeedback("");
    synth.speak(speech);
  }
  function reset() {
    setDraft("");
    setStep("read");
  }
  return (
    <div className="glasses-screen">
      <small>
        {index + 1}/{count} · PDF {passage.page} 页
      </small>
      <h3>{passage.title || "未填标题"}</h3>
      {step === "read" ? (
        <>
          {passage.text && <p>{passage.text}</p>}
          <p>{passage.guide}</p>
          <p>{passage.question}</p>
          {playing && (
            <div className="glasses-controls">
              <button disabled={index === 0} onClick={() => choose(-1)}>
                上一段
              </button>
              <button onClick={speak}>朗读</button>
              <button disabled={index === count - 1} onClick={() => choose(1)}>
                下一段
              </button>
              <button
                onClick={() => {
                  window.speechSynthesis?.cancel();
                  setFeedback("");
                  setStep("dictate");
                }}
              >
                模拟口述
              </button>
            </div>
          )}
        </>
      ) : step === "dictate" ? (
        <>
          <label>
            模拟口述内容
            <textarea
              autoFocus
              value={draft}
              maxLength={1000}
              onChange={(e) => setDraft(e.target.value)}
            />
          </label>
          <button disabled={!draft.trim()} onClick={() => setStep("confirm")}>
            核对笔记
          </button>
          <button onClick={reset}>取消</button>
        </>
      ) : (
        <>
          <p>核对本段笔记</p>
          <p>{draft}</p>
          <button
            onClick={() => {
              save(draft.trim());
              reset();
              setFeedback("已加入试玩笔记。");
            }}
          >
            确认保存
          </button>
          <button onClick={() => setStep("dictate")}>修改</button>
          <button onClick={reset}>取消</button>
        </>
      )}
      {feedback && <small role="status">{feedback}</small>}
    </div>
  );
}
