// Skydive's floating capsule (top-centre, always on top), modelled on the Codex desktop app's
// Skydive control: what it is doing, mic, stop, and approvals without switching windows.
import { useEffect, useRef, useState } from "react";
import type { AppState } from "../shared/types";
import { Icon } from "./components/Icon";
import { setLang, tr } from "../shared/i18n";

const api = window.azureLive;

/** A long description: two lines, then "…"; a click shows all of it (the buttons below never move out of reach). */
function Detail({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`cap-detail strong ${open ? "open" : ""}`} title={open ? tr("点一下收起", "Click to collapse") : tr("点一下看全文", "Click to see it all")} onClick={() => setOpen(!open)}>
      {text}
    </div>
  );
}

/** Steps that cannot be undone: 执行 or 取消, with the seconds left (time out = cancelled, never run). */
function ConfirmBar({ text, expiresAt, auto }: { text: string; expiresAt: number; auto: boolean }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, []);
  const left = Math.max(0, Math.ceil((expiresAt - now) / 1000));
  return (
    <div className="capsule-approval confirm">
      <Detail text={`${auto ? tr("马上执行：", "Running now: ") : tr("要执行吗？", "Run this? ")}${text}`} />
      <div className="cap-actions">
        <span className="hint">{auto ? tr(`${left} 秒后执行 · 说“取消”就停`, `Runs in ${left} s · say "cancel" to stop`) : tr(`${left} 秒后自动取消 · 也可以说“确认”或“取消”`, `Cancels in ${left} s · or say "confirm" or "cancel"`)}</span>
        <button className="cap-pill" onClick={() => void api.skydive("cancelConfirm")}>{tr("取消", "Cancel")}</button>
        <button className="cap-pill primary" onClick={() => void api.skydive("confirm")}>{auto ? tr("立即执行", "Run now") : tr("执行", "Run")}</button>
      </div>
    </div>
  );
}

export function Capsule() {
  const [s, setS] = useState<AppState | null>(null);
  useEffect(() => {
    const take = (st: AppState | null) => { if (st?.lang) setLang(st.lang); setS(st); };
    void api.getState().then(take);
    return api.onState(take);
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") void api.skydive("stop", "capsule-esc");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  // The window is as tall as what it shows: the main process sizes it from this (it was fixed at 76 / 196 pt and
  // cut off the 执行 / 允许 buttons whenever the text wrapped or a confirmation and an approval came together).
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const report = () => void api.skydive("fit", String(Math.ceil(el.getBoundingClientRect().height)));
    const ro = new ResizeObserver(report);
    ro.observe(el);
    report();
    return () => ro.disconnect();
  }, [s !== null]);
  if (!s) return null;
  const sky = s.skydive;
  const lastLive = [...s.transcript].reverse().find((t) => t.role === "assistant")?.text.trim();
  const confirm = sky.confirm;
  // A pending confirmation wins: the user must see that the app is waiting for them, not that it is busy.
  const line = confirm ? tr("等你确认", "Waiting for you to confirm") : sky.phase === "acting" || sky.phase === "starting" || sky.phase === "blocked" || sky.phase === "error" ? sky.message : (lastLive ?? sky.message);
  const approval = s.approvals[0];

  return (
    <div className="capsule-root" ref={root}>
      <div className={`capsule ${sky.phase}`}>
        <div className={`mini-orb ${sky.phase}`} />
        <div className="capsule-text ellipsis" title={line ?? ""}>{line ?? "SkyLive"}</div>
        {s.share.kind !== "none" && (
          <span className="cap-tag" title={tr("正在发给 Azure 上的 GPT-Live（设置里有完整说明）", "Being sent to GPT-Live on Azure (details in Settings)")}>{s.share.kind === "camera" ? tr("摄像头", "Camera") : s.share.kind === "screen" && s.share.label && !/^(Entire screen|整个桌面|Screen|屏幕)$/i.test(s.share.label) ? s.share.label : s.share.kind === "window" ? tr("窗口", "Window") : tr("屏幕", "Screen")} → Azure</span>
        )}
        <span className="cap-tag mode" title={tr("操作方式（在设置里改）", "Act mode (change it in Settings)")}>{({ background: tr("后台", "Background"), drive: tr("前台", "Foreground"), dryRun: tr("演练", "Rehearse"), guide: tr("引导", "Guide") })[s.settings.skydiveActMode ?? "background"]}</span>
        {/* Its state shows: the icon did not change when it was clicked, so it seemed to do nothing (owner, 2026-12-29). */}
        <button className={`cap-btn ${s.live.micMuted ? "muted" : ""}`} title={s.live.micMuted ? tr("麦克风已静音：点一下恢复", "Microphone muted: click to unmute") : tr("麦克风开着：点一下静音", "Microphone on: click to mute")} onClick={() => void api.skydive("toggleMic")}><Icon name={s.live.micMuted ? "mic-off" : "mic"} size={16} /></button>
        <button className="cap-btn" title={tr("打开 / 收起 Azure Live 主窗口", "Show / hide the Azure Live window")} onClick={() => void api.skydive("showMain")}><Icon name="window" size={16} /></button>
        <button className="cap-btn stop" title={tr(`停止 SkyLive（${s.settings.skydiveShortcut} 或 Esc）`, `Stop SkyLive (${s.settings.skydiveShortcut} or Esc)`)} onClick={() => void api.skydive("stop", "capsule-button")}><Icon name="stop" size={14} /></button>
      </div>
      {confirm && <ConfirmBar text={confirm.text} expiresAt={confirm.expiresAt} auto={Boolean(confirm.auto)} />}
      {approval && (
        <div className="capsule-approval">
          <Detail text={`${approval.title}${approval.risk ? tr(` · 风险 ${approval.risk}`, ` · risk ${approval.risk}`) : ""}`} />
          {s.approvals.length > 1 && <span className="hint">{tr(`还有 ${s.approvals.length - 1} 个待处理`, `${s.approvals.length - 1} more waiting`)}</span>}
          <div className="cap-actions">
            <button className="cap-pill" onClick={() => void api.respondApproval(approval.requestId, "decline")}>{tr("拒绝", "Decline")}</button>
            <button className="cap-pill" onClick={() => void api.respondApproval(approval.requestId, "accept")}>{tr("允许一次", "Allow once")}</button>
            {approval.canAllowSession && <button className="cap-pill primary" onClick={() => void api.respondApproval(approval.requestId, "acceptSession")}>{tr("本次会话都允许", "Allow for this session")}</button>}
          </div>
        </div>
      )}
    </div>
  );
}
