// Skydive's floating capsule (top-centre, always on top), modelled on the Codex desktop app's
// Skydive control: what it is doing, mic, stop, and approvals without switching windows.
import { useEffect, useRef, useState } from "react";
import type { AppState } from "../shared/types";
import { Icon } from "./components/Icon";
import { LayoutButton } from "./components/LayoutButton";
import { cameraOnly } from "../shared/layout";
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
function ConfirmBar({ id, text, expiresAt, auto }: { id?: string; text: string; expiresAt: number; auto: boolean }) {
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
        <span className="hint">{api.capabilities.windows ? tr(`${left} 秒后自动取消 · 只能点“执行”确认`, `Cancels in ${left} s · select Run to approve`) : auto ? tr(`${left} 秒后执行 · 说“取消”就停`, `Runs in ${left} s · say "cancel" to stop`) : tr(`${left} 秒后自动取消 · 也可以说“确认”或“取消”`, `Cancels in ${left} s · or say "confirm" or "cancel"`)}</span>
        <button className="cap-pill" onClick={() => void api.skydive("cancelConfirm", id)}>{tr("取消", "Cancel")}</button>
        <button className="cap-pill primary" disabled={!left} onClick={e => {
          if (!api.capabilities.windows || e.isTrusted) void api.skydive("confirm", id);
        }}>{auto ? tr("立即执行", "Run now") : tr("执行", "Run")}</button>
      </div>
    </div>
  );
}

function WindowsMedia({ s }: { s: AppState }) {
  const [frame, setFrame] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(true);
  const { kind, layout, label } = s.share;
  const camera = kind === "camera" || !!layout;
  const source = kind === "camera" || cameraOnly(layout) ? tr("摄像头", "Camera") :
    kind === "screen" ? label || tr("屏幕", "Screen") : kind === "window" ? tr("窗口", "Window") : tr("未共享", "Not sharing");
  const muted = s.live.micMuted;
  const preview = expanded && kind !== "none" && s.skydive.active && !s.skydive.confirm && !s.approvals.length;
  useEffect(() => {
    if (!preview) { setFrame(null); return; }
    return api.onPreview(setFrame);
  }, [preview, s.live.sessionId]);
  return <>
    <div className="cap-controls">
      <button className={`cap-mic${muted ? " muted" : ""}`} aria-pressed={!muted} onClick={() => void api.skydive("toggleMic")}>
        <Icon name={muted ? "mic-off" : "mic"} size={16} />{muted ? tr("已静音", "Muted") : tr("麦克风", "Mic")}
      </button>
      <button className="camera-toggle" aria-pressed={camera} onClick={e => {
        if (e.isTrusted) void api.skydive("camera", s.live.sessionId ?? "");
      }}>
        <Icon name={camera ? "camera" : "camera-off"} size={16} />{camera ? tr("摄像头开", "Camera on") : tr("摄像头关", "Camera off")}
      </button>
      {layout && <LayoutButton layout={layout} onClick={() => void api.skydive("layout", s.live.sessionId ?? "")} />}
      <button className="cap-source" disabled={kind === "none"} aria-expanded={expanded}
        title={expanded ? tr("收起画面预览", "Hide preview") : tr("展开画面预览", "Show preview")} onClick={() => setExpanded(!expanded)}>
        <span className="ellipsis">{source}{layout && layout.layout !== "single" && tr(" + 摄像头", " + camera")}</span>
        {kind !== "none" && <>→ Azure<Icon name={expanded ? "chevron-up" : "chevron-down"} size={14} /></>}
      </button>
      <button className="cap-window" title={tr("显示或隐藏主窗口", "Show or hide the main window")} onClick={() => void api.skydive("showMain")}>
        <Icon name="window" size={16} />{tr("主窗口", "Window")}
      </button>
    </div>
    {preview && frame && <img className="cap-preview" src={frame} draggable={false} alt={tr("发送给 GPT-Live 的画面", "Video sent to GPT-Live")} />}
  </>;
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
  const desktopSwitch = api.capabilities.windows && s.settings.windowsControl !== "advanced";
  const enabled = !!sky.controlTarget;
  const latest = [...s.transcript].reverse().find((t) => t.role === "assistant" || t.sessionStart);
  const lastLive = latest?.role === "assistant" ? latest.text.trim() : undefined;
  const confirm = sky.confirm;
  // A pending confirmation wins: the user must see that the app is waiting for them, not that it is busy.
  const line = confirm ? tr("等你确认", "Waiting for you to confirm") : sky.paused || sky.phase === "acting" || sky.phase === "starting" || sky.phase === "blocked" || sky.phase === "error" ? sky.message : (lastLive ?? sky.message);
  const approval = s.approvals[0];

  return (
    <div className="capsule-root" ref={root}>
      <div className={`capsule ${sky.phase}${api.capabilities.windows ? " windows-bar" : ""}`}>
        <div className={`mini-orb ${sky.phase}`} />
        <div className="capsule-text ellipsis" title={sky.controlTarget ?? line ?? ""}>
          {sky.controlTarget && <strong className="control-label ellipsis"><bdi>{sky.controlTarget}</bdi></strong>}
          {api.capabilities.windows && !sky.controlTarget && !sky.paused ? sky.message : line ?? "Skydive"}
        </div>
        {!api.capabilities.windows && s.share.kind !== "none" && (
          <span className="cap-tag" title={tr("正在发给 Azure 上的 GPT-Live（设置里有完整说明）", "Being sent to GPT-Live on Azure (details in Settings)")}>{s.share.kind === "camera" ? tr("摄像头", "Camera") : tr("屏幕", "Screen")} → Azure</span>
        )}
        {desktopSwitch ? (
          <button className="desktop-switch" role="switch" aria-checked={enabled}
            disabled={!enabled && (!sky.canRequestControl || sky.paused)}
            title={s.settings.windowsControl === "never" ? tr("已在 Skydive 高级设置中禁用", "Disabled in Skydive advanced settings")
              : enabled ? tr("关闭桌面控制，保留语音和共享", "Stop desktop control without ending voice or sharing")
              : tr("本次通话中允许跨应用操作共享屏幕。输入和敏感操作仍需确认。", "Allow control across apps on this display for this call. Typing and sensitive actions still need confirmation.")}
            onClick={e => {
              if (enabled) void api.skydive("revoke");
              else if (e.isTrusted) void api.skydive("enableDesktop", String(sky.controlEpoch));
            }}>
            {tr("桌面控制", "Desktop control")}
            <span aria-hidden="true" className={`switch${enabled ? " on" : ""}`}><span /></span>
          </button>
        ) : <span className="cap-tag mode" title={tr("操作方式（在设置里改）", "Act mode (change it in Settings)")}>{({ background: tr("后台", "Background"), drive: tr("前台", "Foreground"), dryRun: tr("演练", "Rehearse"), guide: tr("引导", "Guide") })[s.settings.skydiveActMode ?? "background"]}</span>}
        {api.capabilities.windows && <button className="cap-btn control-action-pause" disabled={cameraOnly(s.share.layout)} onClick={() => void api.skydive(sky.paused ? "resume" : "pause")}>{sky.paused ? tr("继续", "Resume") : tr("暂停", "Pause")}</button>}
        {!desktopSwitch && sky.controlTarget && <button className="cap-btn control-action" onClick={() => void api.skydive("revoke")}>{tr("撤销授权", "Revoke control")}</button>}
        {!desktopSwitch && !sky.controlTarget && sky.canRequestControl && !sky.paused && <button className="cap-btn control-action" onClick={() => void api.skydive("control")}>{tr("授权操作", "Allow control")}</button>}
        {!api.capabilities.windows && <>
          <button className="cap-btn" title={tr("麦克风", "Microphone")} onClick={() => void api.skydive("toggleMic")}><Icon name="mic" size={16} /></button>
          <button className="cap-btn" title={tr("打开主窗口", "Open the main window")} onClick={() => void api.skydive("showMain")}><Icon name="window" size={16} /></button>
        </>}
        <button className="cap-btn stop" title={api.capabilities.windows ? tr("停止 Skydive（连按两次 Esc）", "Stop Skydive (press Esc twice)") : tr(`停止 Skydive（${s.settings.skydiveShortcut} 或 Esc）`, `Stop Skydive (${s.settings.skydiveShortcut} or Esc)`)} onClick={() => void api.skydive("stop", "capsule-button")}><Icon name="stop" size={14} />{api.capabilities.windows && tr("停止", "Stop")}</button>
        {api.capabilities.windows && <WindowsMedia s={s} />}
      </div>
      {confirm && <ConfirmBar key={confirm.id} id={confirm.id} text={confirm.text} expiresAt={confirm.expiresAt} auto={Boolean(confirm.auto)} />}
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
