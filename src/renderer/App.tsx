// Layout follows the ChatGPT desktop app (sidebar · centred conversation · pill composer with a
// voice orb above it). The Skydive shortcut (a setting, Control+Space by default) toggles Skydive (shown from the setting); Esc twice stops.
import { useEffect, useMemo, useRef, useState } from "react";
import { shortcutSymbols } from "../shared/shortcut";
import { folderName } from "../shared/platform";
import { cameraOnly, type LayoutState } from "../shared/layout";
import { LayoutButton } from "./components/LayoutButton";
import { WINDOWS_LAUNCH, type AppState, type CaptureSource, type ControlPrompt, type Settings, type ShareKind, type TaskView, type ThreadSummary } from "../shared/types";
import { LiveClient } from "./live/LiveClient";
import { Icon } from "./components/Icon";
import { InlineMarkdown } from "./components/InlineMarkdown";
import { previewVoice } from "./live/voicePreview";
import { SettingsPage } from "./Settings";
import { setLang, tr } from "../shared/i18n";

const api = window.azureLive;

const taskText = (st: TaskView["status"]): string => ({
  preparing: tr("准备中", "preparing"),
  running: tr("正在处理", "working"),
  completed: tr("已完成", "done"),
  interrupted: tr("已取消", "cancelled"),
  failed: tr("失败", "failed"),
})[st];

type Share = { kind: ShareKind; label: string | null; track: MediaStreamTrack | null; layout?: LayoutState };

export function App() {
  const [s, setS] = useState<AppState | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [micMuted, setMicMuted] = useState(false);
  const [share, setShare] = useState<Share>({ kind: "none", label: null, track: null });
  const [picker, setPicker] = useState<{ kind: "window" | "screen"; sources: CaptureSource[]; skydive: boolean } | null>(null);
  const [videoFallback, setVideoFallback] = useState<string | null>(null);
  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [menu, setMenu] = useState<"plus" | "effort" | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [sidebar, setSidebar] = useState(true);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const previewRef = useRef<HTMLVideoElement>(null);
  /** The end button takes the start button's place: a double click on start used to hang up at once (2026-12-28). */
  const startClickAt = useRef(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const orbRef = useRef<HTMLDivElement>(null);
  const lastEsc = useRef(0);

  const client = useMemo(
    () =>
      new LiveClient(api, {
        onStatus: (st, detail) => {
          if (st === "error" && detail) setToast(detail);
        },
        onShare: (kind, label, track, layout) => {
          setShare({ kind, label, track, layout });
          api.shareChanged({ kind, label, layout, ...client.sourceSize() });
        },
        onMicMuted: muted => { setMicMuted(muted); if (api.capabilities.windows) api.liveMic(muted); },
        onError: setToast,
      }),
    [],
  );

  const inCall = s?.live.status === "connected" || s?.live.status === "connecting";
  const cameraOn = api.capabilities.windows && (share.kind === "camera" || !!share.layout);
  const taskActive = !!s?.task && (s.task.status === "running" || s.task.status === "preparing");

  useEffect(() => {
    // Debug hooks for the E2E scripts (no secrets): media counters and a still of the shared source.
    (window as unknown as { __alcStats: () => unknown }).__alcStats = () => client.outboundStats();
    (window as unknown as { __alcKeyframe: () => unknown }).__alcKeyframe = () => client.keyframe();
    (window as unknown as { __alcAsk: (t: string) => void }).__alcAsk = (t) => client.ask(t);
    // P2 check: the colour of the outgoing frame at a point of the shared source (fractions), and the mask count.
    (window as unknown as { __alcFramePixel: (fx: number, fy: number) => unknown }).__alcFramePixel = (fx, fy) => client.framePixel(fx, fy);
    (window as unknown as { __alcMaskCount: () => number }).__alcMaskCount = () => client.maskCount;
    (window as unknown as { __alcPreviewVoice: (v: string, o?: object) => unknown }).__alcPreviewVoice = (v, o) => previewVoice(api, v, o);
    // The language in effect comes with every state; set it before React renders that state.
    const take = (st: AppState | null) => { if (st?.lang) setLang(st.lang); setS(st); };
    void api.getState().then(take);
    const offs = [
      api.onState(take),
      api.onLiveSend((ev) => client.send(ev)),
      api.onKeyframeRequest(async (reqId) => api.keyframeResult(reqId, await client.keyframe())),
    ];
    return () => offs.forEach((off) => off());
  }, [client]);

  // Recents = Codex threads (shared with the ChatGPT desktop app). Refresh when Codex is ready and
  // after each task finishes.
  const taskStatus = s?.task?.status;
  useEffect(() => {
    if (s?.codex.status === "ready") void api.listThreads().then(setThreads).catch(() => undefined);
  }, [s?.codex.status, taskStatus, s?.codex.threadId]);

  useEffect(() => {
    if (previewRef.current) previewRef.current.srcObject = share.track ? new MediaStream([share.track]) : null;
  }, [share.track]);

  useEffect(() => {
    if (!api.capabilities.windows || !s?.skydive.active || !share.track || !client.sessionId) return;
    const id = client.sessionId;
    const send = () => api.previewFrame(id, client.previewFrame());
    send();
    const timer = setInterval(send, 500);
    return () => clearInterval(timer);
  }, [client, s?.skydive.active, s?.live.sessionId, share]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [s?.transcript.length, s?.transcript[s.transcript.length - 1]?.text, s?.task?.steps.length]);

  // Voice orb follows the loudness of whoever is speaking.
  useEffect(() => {
    if (!inCall) return;
    let raf = 0;
    const tick = () => {
      const { mic, out } = client.levels();
      const lvl = Math.max(mic, out);
      const el = orbRef.current;
      if (el) {
        el.style.setProperty("--lvl", lvl.toFixed(3));
        el.dataset.speaker = out > mic && out > 0.03 ? "live" : mic > 0.03 ? "you" : "idle";
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [inCall, client]);

  // Commands from the main process (Skydive start/stop, capsule buttons) and Esc twice to stop.
  useEffect(() => {
    const off = api.onUiCommand(async (cmd) => {
      if (cmd.type === "chooseDesktop") {
        setSettingsOpen(false);
        if (picker?.skydive) dismissPicker();
        else if (!busy) await openPicker("screen", true);
      } else if (cmd.type === "startVoice") {
        if (!client.sessionId) await startCall();
        if (api.capabilities.desktopSharing && cmd.shareDesktop && client.sessionId) {
          const screens = await api.listCaptureSources("screen").catch((e) => (setToast((e as Error).message), []));
          if (screens[0]) await client.shareSource("screen", screens[0].id, screens[0].name);
        }
      } else if (cmd.type === "endVoice") {
        if (api.capabilities.windows) await client.close("user", true);
        else {
          await client.stopShare();
          await client.close("user");
        }
      } else if (cmd.type === "masks") {
        client.setMasks(cmd.rects);
      } else if (cmd.type === "toggleMic") {
        await client.setMic(!client.micEnabled);
      } else if (cmd.type === "toggleCamera") {
        await client.toggleCamera();
      } else if (cmd.type === "cycleLayout") {
        client.setLayout();
      } else if (cmd.type === "setLayout") {
        client.setLayout(cmd.state);
      } else if (cmd.type === "interrupt") {
        client.interruptSpeech();
      }
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const prompt = s?.skydive.controlPrompt;
      if (prompt) void api.decideControl({ id: prompt.id, choice: "share" });
      if (api.capabilities.windows && picker) dismissPicker();
      const tag = (document.activeElement?.tagName ?? "").toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select") return;
      const now = Date.now();
      if (now - lastEsc.current < 1000) {
        lastEsc.current = 0;
        if (client.sessionId) client.interruptSpeech();
        void api.cancelTask();
        if (s?.skydive.active) void api.skydive("stop", "main-double-esc");
        setToast(tr("已停止：打断播报并取消后台任务（已执行的操作不会回滚）", "Stopped: speech interrupted and the background task cancelled (steps already done are not rolled back)"));
      } else lastEsc.current = now;
      setMenu(null);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      off();
      window.removeEventListener("keydown", onKey);
    };
  });

  if (!s) return <div className="loading">{tr("正在启动…", "Starting…")}</div>;

  const live = s.live;
  const model = s.codex.models.find((m) => m.model === (s.settings.codexModel || s.codex.models.find((x) => x.isDefault)?.model));
  const skyModel = s.codex.models.find((m) => m.model === s.settings.skydiveModel || m.id === s.settings.skydiveModel);
  const save = (patch: Partial<Settings>) => void api.saveSettings(patch).then((n) => n && setS(n));
  const tasks = new Map<string, TaskView>([...s.history, ...(s.task ? [s.task] : [])].map((t) => [t.id, t]));
  const currentThread = threads.find((t) => t.id === s.codex.threadId);
  const title = (currentThread?.name ?? (s.codex.threadId ? tr("Codex 线程", "Codex thread") : tr("新线程", "New thread"))).replace(/^Azure Live(：|: )/, "");

  async function startCall(modelName = s!.settings.liveModel, withVideo = true) {
    startClickAt.current = Date.now();
    setToast(null);
    setBusy(true);
    const r = await client.start(modelName, withVideo);
    setBusy(false);
    if (!r.ok && r.videoRelated) setVideoFallback(r.error ?? tr("视频协商失败", "Video negotiation failed"));
  }

  async function openPicker(kind: "window" | "screen", skydive = false) {
    setMenu(null);
    try {
      const sources = await api.listCaptureSources(kind);
      if (!api.capabilities.windows && kind === "screen" && sources.length === 1) return void client.shareSource("screen", sources[0]!.id, sources[0]!.name);
      setPicker({ kind, sources, skydive });
    } catch (e) {
      setToast((e as Error).message);
    }
  }

  async function chooseSource(src: CaptureSource) {
    setPicker(null);
    const start = picker?.skydive && !client.sessionId;
    if (start) await startCall();
    if (!client.sessionId) return;
    if (s?.skydive.active && api.capabilities.windows) await api.skydive("pause");
    const shared = await client.shareSource(src.kind, src.id, src.name);
    if (!picker?.skydive) return;
    if (shared) {
      await api.skydive("activate", src.id);
      if ((await api.getState())?.skydive.active) return;
      await client.stopShare();
    }
    if (start && client.sessionId) await client.close("user", true);
  }

  function dismissPicker() {
    setPicker(null);
    if (api.capabilities.windows) void api.selectCaptureSource("");
  }

  function submit() {
    const text = typed.trim();
    if (!text) return;
    setTyped("");
    void api.submitText(text);
  }

  const problems = [...s.env.problems, ...(s.codex.error ? [`Codex：${s.codex.error}`] : [])];

  return (
    <>
    {/* Over the whole window, the app stays mounted underneath: a running call keeps its audio and video. */}
    {settingsOpen && <SettingsPage s={s} save={save} model={model} skyModel={skyModel} inCall={inCall} onClose={() => setSettingsOpen(false)} onToast={setToast} />}
    <div className={`app ${sidebar ? "" : "no-sidebar"}`}>
      <aside className="sidebar">
        <div className="side-top">
          <button className="icon-btn" title={tr("收起侧栏", "Hide sidebar")} onClick={() => setSidebar(false)}><Icon name="sidebar" /></button>
        </div>
        <div className="brand-row">
          <span className="brand-mark" aria-hidden="true"><Icon name="waveform" size={16} /></span>
          <span className="brand-name">Azure Live</span>
          <span className="brand-sub">for Codex</span>
        </div>
        <nav className="side-nav">
          <button className="nav-item" disabled={taskActive} onClick={() => void api.newThread()}><Icon name="edit" />{tr("新线程", "New thread")}</button>
          <button className="nav-item" onClick={() => setSettingsOpen(true)}><Icon name="sliders" />{tr("设置", "Settings")}</button>
        </nav>

        <div className="side-section row-between">
          <span>{tr("项目", "Projects")}</span>
          <button className="icon-btn small" title={tr("添加项目（选择工作目录）", "Add a project (choose a working folder)")} onClick={() => void api.pickWorkspace()}><Icon name="plus" size={15} /></button>
        </div>
        {!api.capabilities.windows && s.settings.workspace && /\/(Documents|Downloads|Desktop)(\/|$)/.test(s.settings.workspace) && (
          <p className="side-hint">{tr("当前项目在受 macOS 隐私保护的目录里。请点“+”重新选择一次，或在“系统设置 → 隐私与安全性 → 文件与文件夹”里允许本应用。", "This project is in a folder protected by macOS privacy. Click \"+\" to choose it again, or allow this app in System Settings → Privacy & Security → Files and Folders.")}</p>
        )}
        <div className="recents">
          {/* Presentation mode: the owner's project and thread titles stay off recordings. */}
          {!s.env.demo && projects(threads, s.settings.workspace).map((p) => (
            <div key={p.cwd} className="project">
              <button
                className={`nav-item project-head ${p.cwd === s.settings.workspace ? "current" : ""}`}
                title={p.cwd}
                disabled={taskActive}
                onClick={() => void api.saveSettings({ workspace: p.cwd } as Partial<Settings>).then((n) => n && setS(n))}
              >
                <Icon name="folder" />
                <span className="ellipsis">{p.name}</span>
              </button>
              {p.threads.slice(0, p.cwd === s.settings.workspace ? 8 : 3).map((t) => (
                <button
                  key={t.id}
                  className={`nav-item recent ${t.id === s.codex.threadId ? "active" : ""}`}
                  title={t.name ?? ""}
                  disabled={taskActive}
                  onClick={() => void api.resumeThread(t.id).then((r) => !r.ok && setToast(r.error ?? tr("恢复失败", "Could not resume")))}
                >
                  <span className="ellipsis">{(t.name ?? t.id.slice(0, 8)).replace(/^Azure Live(：|: )/, "")}</span>
                  {t.id === s.codex.threadId && taskActive && <span className="spinner" />}
                </button>
              ))}
            </div>
          ))}
          {!s.env.demo && threads.length === 0 && <p className="side-hint">{tr("还没有 Codex 线程。", "No Codex threads yet.")}</p>}
        </div>

        <div className="side-footer">
          {api.capabilities.skydive && <button className={`skydive-entry ${s.skydive.active ? "on" : ""}`} disabled={api.capabilities.windows && !s.skydive.active && (busy || taskActive)} title={api.capabilities.windows ? tr("Skydive：用语音操作共享屏幕上的应用", "Skydive: operate apps on the shared display by voice") : tr(`Skydive：语音实时操作电脑（${s.settings.skydiveShortcut}）`, `Skydive: operate your Mac by voice (${s.settings.skydiveShortcut})`)} onClick={() => void api.skydive(s.skydive.active ? "stop" : "start")}>
            <Icon name="cursor" size={16} />
            <span>Skydive</span>
            {!s.skydive.shortcutUnavailable && <kbd>{shortcutSymbols(s.settings.skydiveShortcut, api.capabilities.windows)}</kbd>}
          </button>}
          <div className="status-row" title={`${s.env.azureHost ?? ""} · Codex ${s.env.codexVersion ?? ""}`}>
            <span className={`dot ${s.codex.status === "ready" ? "ok" : s.codex.status === "error" ? "err" : "warn"}`} />
            <span className="ellipsis">Azure · {s.env.azureHost ? s.env.azureHost.split(".")[0] : tr("未配置", "not configured")} · Codex {s.env.codexVersion ?? ""}</span>
          </div>
        </div>
      </aside>

      <section className={`main ${share.kind !== "none" ? "sharing" : ""}`}>
        <header className="topbar">
          {!sidebar && <button className="icon-btn" title={tr("展开侧栏", "Show sidebar")} onClick={() => setSidebar(true)}><Icon name="sidebar" /></button>}
          <div className="title ellipsis">{title}</div>
          {s.settings.workspace && <span className="chip" title={s.settings.workspace}><Icon name="folder" size={13} />{folderName(s.settings.workspace, api.capabilities.windows)}</span>}
          <div className="spacer" />
          <span className="chip azure" title={tr("实时模型（Azure GPT-Live）", "Live model (Azure GPT-Live)")}>Azure · {s.settings.liveModel}</span>
          {inCall && <span className="usage">{!live.withVideo ? tr("纯语音 · ", "voice only · ") : ""}{fmtDuration(live.usageSeconds)} · {tr("约", "≈")} ${((live.usageSeconds / 60) * (live.withVideo ? 0.07 : 0.05)).toFixed(2)}</span>}
          <button className="icon-btn" title={tr("设置", "Settings")} onClick={() => setSettingsOpen(true)}><Icon name="sliders" /></button>
        </header>

        {problems.length > 0 && (
          <div className="banner">
            {problems.map((p) => <div key={p}>{p}</div>)}
          </div>
        )}

        <div className="scroll" ref={scrollRef}>
          <div className="thread">
            {s.transcript.length === 0 && (
              <div className="empty">
                <h1>{tr("有什么可以帮你？", "What can I help with?")}</h1>
                <p>{tr("点右下角开始语音，边说边共享画面；需要读代码、查文件、跑命令时，Live 会交给 Codex 在后台完成。", "Start a voice call at the bottom right and share your screen while you talk; when code needs reading, files checking or commands running, Live hands it to Codex in the background.")}</p>
              </div>
            )}
            {s.transcript.map((t) => {
              if (t.taskId) {
                const task = tasks.get(t.taskId);
                return task ? <TaskCard key={t.id} task={task} open={expanded[task.id] ?? (task.status === "running" || task.status === "preparing")} onToggle={() => setExpanded((x) => ({ ...x, [task.id]: !(x[task.id] ?? (task.status === "running" || task.status === "preparing")) }))} onCancel={() => void api.cancelTask()} /> : null;
              }
              if (t.role === "system") return <div key={t.id} className="sys">{t.text}</div>;
              if (t.role === "user") return <div key={t.id} className="msg user"><div className="bubble">{t.text.trim()}</div></div>;
              return <div key={t.id} className="msg live"><InlineMarkdown text={t.text.trim()} /></div>;
            })}
          </div>
        </div>

        {share.kind !== "none" && (
          <div className="share-pip">
            <video ref={previewRef} autoPlay muted playsInline />
            <div className="pip-bar">
              <span className="rec-dot" />
              <span className="ellipsis">{tr("正在共享：", "Sharing: ")}{cameraOnly(share.layout) ? tr("摄像头", "Camera") : share.label}
                {share.layout && share.layout.layout !== "single" && tr(" + 摄像头", " + camera")}</span>
              <button className="link" onClick={() => void client.stopShare()}>{tr("停止", "Stop")}</button>
            </div>
          </div>
        )}

        <footer className="dock">
          {inCall && (
            <div className="orb-wrap">
              <div className="orb" ref={orbRef} data-speaker="idle" />
            </div>
          )}
          <div className="disclaimer">{tr("Live 和 Codex 都可能出错，重要信息请核实。", "Live and Codex can make mistakes. Check important information.")}</div>
          <div className="composer">
            <div className="menu-anchor">
              <button className="icon-btn" title={tr("共享画面", "Share screen")} disabled={!inCall || !live.withVideo} onClick={() => setMenu(menu === "plus" ? null : "plus")}><Icon name="plus" /></button>
              {menu === "plus" && (
                <div className="menu up">
                  <button className="camera-toggle" onClick={e => {
                    if (api.capabilities.windows && !e.isTrusted) return;
                    setMenu(null);
                    void client.toggleCamera();
                  }}><Icon name={cameraOn ? "camera-off" : "camera"} />{cameraOn ? tr("关闭摄像头", "Turn off camera") : tr("摄像头", "Camera")}</button>
                  <button onClick={() => {
                    if (!api.capabilities.systemPicker) return void openPicker("window");
                    setMenu(null);
                    void client.shareSource("window", "system", tr("所选窗口", "Selected window"));
                  }}><Icon name="window" />{tr("共享窗口", "Share window")}</button>
                  {api.capabilities.desktopSharing && <button onClick={() => void openPicker("screen", api.capabilities.windows && s.skydive.active)}><Icon name="monitor" />{tr("共享桌面", "Share desktop")}</button>}
                  <button disabled={share.kind === "none"} onClick={() => { setMenu(null); void client.stopShare(); }}><Icon name="stop" />{tr("停止共享", "Stop sharing")}</button>
                </div>
              )}
            </div>
            {inCall && share.layout && <LayoutButton layout={share.layout} onClick={() => client.setLayout()} />}
            <input
              className="type"
              placeholder={taskActive ? tr("给正在运行的任务补充指令…", "Add to the running task…") : tr("输入", "Type")}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  submit();
                }
              }}
            />
            <div className="menu-anchor">
              <button className="effort" title={tr("后台推理模型与强度", "Background model and effort")} onClick={() => setMenu(menu === "effort" ? null : "effort")}>
                {s.settings.effort === "auto" ? "Auto" : s.settings.effort}
              </button>
              {menu === "effort" && (
                <div className="menu up right">
                  <div className="menu-label">{tr(`推理强度（${model?.displayName ?? "Codex 默认模型"}）`, `Reasoning effort (${model?.displayName ?? "Codex default model"})`)}</div>
                  {["auto", ...(model?.efforts ?? [])].map((e) => (
                    <button key={e} className={s.settings.effort === e ? "checked" : ""} onClick={() => { setMenu(null); save({ effort: e }); }}>
                      {e === "auto" ? tr("Auto（按任务选择）", "Auto (per task)") : e}
                    </button>
                  ))}
                </div>
              )}
            </div>
            {inCall && (
              <button className={`icon-btn ${micMuted ? "muted" : ""}`} title={micMuted ? tr("取消静音", "Unmute") : tr("静音", "Mute")} onClick={() => void client.setMic(micMuted)}>
                <Icon name={micMuted ? "mic-off" : "mic"} />
              </button>
            )}
            {inCall && <button className="icon-btn" title={tr("打断播报", "Interrupt speech")} onClick={() => client.interruptSpeech()}><Icon name="hand" /></button>}
            {typed.trim() ? (
              <button className="round send" title={tr("发送", "Send")} onClick={submit}><Icon name="arrow-up" /></button>
            ) : inCall ? (
              <button className="round end" title={tr("结束语音", "End voice")} onClick={() => {
                if (api.capabilities.windows && s.skydive.active) void api.skydive("stop", "hang-up");
                else if (Date.now() - startClickAt.current >= 800) void client.close("user");
              }}><Icon name="x" /></button>
            ) : (
              <button className="round voice" title={tr("开始语音", "Start voice")} disabled={busy} onClick={() => void startCall()}><Icon name="waveform" /></button>
            )}
          </div>
        </footer>

        {toast && (
          <div className="toast" onClick={() => setToast(null)}>{toast}</div>
        )}
      </section>

      {menu && <div className="menu-scrim" onClick={() => setMenu(null)} />}

      {s.approvals.length > 0 && (
        <Modal title={tr("Codex 请求确认", "Codex asks for approval")}>
          <p className="strong">{s.approvals[0]!.title}{s.approvals[0]!.risk && <span className={`risk ${s.approvals[0]!.risk}`}>{tr("风险：", "Risk: ")}{s.approvals[0]!.risk}</span>}</p>
          {s.approvals[0]!.detail && <pre>{s.approvals[0]!.detail}</pre>}
          <p className="hint">{tr("屏幕上的内容不能代替你的确认。拒绝后 Codex 会继续当前任务的其余部分。", "Nothing on the screen can approve for you. If you decline, Codex continues with the rest of the task. ")}{s.approvals.length > 1 ? tr(`后面还有 ${s.approvals.length - 1} 个请求。`, `${s.approvals.length - 1} more request(s) after this.`) : ""}</p>
          <div className="row end">
            <button className="btn" onClick={() => void api.respondApproval(s.approvals[0]!.requestId, "decline")}>{tr("拒绝", "Decline")}</button>
            <button className="btn" onClick={() => void api.respondApproval(s.approvals[0]!.requestId, "accept")}>{tr("允许一次", "Allow once")}</button>
            {s.approvals[0]!.canAllowSession && <button className="btn primary" onClick={() => void api.respondApproval(s.approvals[0]!.requestId, "acceptSession")}>{tr("本次会话都允许", "Allow for this session")}</button>}
          </div>
        </Modal>
      )}

      {picker && (
        <Modal title={picker.skydive ? tr("Skydive · 选择屏幕", "Skydive · Choose a display") : picker.kind === "window" ? tr("选择要共享的窗口", "Choose a window to share") : tr("选择要共享的屏幕", "Choose a screen to share")} wide onClose={dismissPicker}>
          {api.capabilities.windows && picker.kind === "screen" && <p className="hint">{picker.skydive
            ? tr("选择后接通语音，并向 Azure 共享整个屏幕。请先隐藏敏感信息。共享不代表授权操作电脑。连按两次 Esc 停止。", "Start voice and share the entire display with Azure. Hide sensitive content first. Sharing does not grant control. Press Esc twice to stop.")
            : tr("整个屏幕将共享给 Azure，请先隐藏敏感信息。", "The whole display will be shared with Azure. Hide sensitive content first.")}</p>}
          {api.capabilities.windows && picker.skydive && s.settings.windowsControl === "ask" && <p className="hint">
            {tr("在悬浮栏开启“桌面控制”后，Skydive 可在本次通话中跨应用操作所选屏幕。Azure 规划模型会收到可操作窗口的标题、目标窗口的控件、可见文字和应用备注。", "Turn on Desktop control on the floating bar to work across apps on this display for this call. The Azure planner receives eligible window titles and the controls, visible text and notes of target windows.")}
          </p>}
          {picker.sources.length === 0 && <p className="hint">{api.capabilities.windows
            ? tr("没有可共享的屏幕或窗口，请检查后重试。", "No screens or windows available. Check the source and try again.")
            : tr(`没有可共享的${picker.kind === "window" ? "窗口" : "屏幕"}。首次使用请在“系统设置 → 隐私与安全性 → 屏幕与系统录音”里允许本应用，然后重启应用。`, `No ${picker.kind === "window" ? "window" : "screen"} to share. On first use, allow this app in System Settings → Privacy & Security → Screen & System Audio Recording, then restart the app.`)}</p>}
          <div className="sources">
            {picker.sources.map((src) => (
              <button key={src.id} className="source" onClick={() => void chooseSource(src)}>
                <img src={src.thumbnail} alt="" />
                <span className="ellipsis">{src.name}</span>
              </button>
            ))}
          </div>
        </Modal>
      )}

      {s.skydive.controlPrompt && <ControlDialog key={s.skydive.controlPrompt.id} prompt={s.skydive.controlPrompt} />}
      {videoFallback && (
        <Modal title={tr("视频会话没能建立", "The video session could not be set up")}>
          <pre>{videoFallback}</pre>
          <p>{tr(`可以改用纯语音（${s.settings.fallbackLiveModel}）继续，共享画面会不可用。`, `You can continue voice-only (${s.settings.fallbackLiveModel}); screen sharing will not be available.`)}</p>
          <div className="row end">
            <button className="btn" onClick={() => setVideoFallback(null)}>{tr("取消", "Cancel")}</button>
            <button className="btn primary" onClick={() => { setVideoFallback(null); void startCall(s.settings.fallbackLiveModel, false); }}>{tr("改用纯语音", "Continue voice-only")}</button>
          </div>
        </Modal>
      )}

    </div>
    </>
  );
}

function TaskCard({ task, open, onToggle, onCancel }: { task: TaskView; open: boolean; onToggle: () => void; onCancel: () => void }) {
  const active = task.status === "running" || task.status === "preparing";
  const secs = Math.round(((task.endedAt ?? Date.now()) - task.startedAt) / 1000);
  return (
    <div className={`task-card ${task.status}`}>
      <button className="task-head" onClick={onToggle}>
        {active ? <span className="spinner" /> : <Icon name={task.status === "completed" ? "check" : "x"} />}
        <span>{active ? tr("Codex 正在处理", "Codex is working") : `Codex ${taskText(task.status)}`} · {secs}{tr(" 秒", " s")}</span>
        <span className="task-meta">{task.model} · {task.effort}{task.keyframe ? tr(" · 含截图", " · with screenshot") : ""}</span>
        <Icon name={open ? "chevron-up" : "chevron-down"} />
      </button>
      {open && (
        <div className="task-body">
          <ul className="steps">
            {task.steps.map((st, i) => (
              <li key={i} className={`${st.kind} ${st.done ? "done" : "open"}`}>{st.text}</li>
            ))}
          </ul>
          {active && <button className="btn small danger" onClick={onCancel}>{tr("取消后台任务", "Cancel background task")}</button>}
        </div>
      )}
      {task.finalText && <div className="task-final"><InlineMarkdown text={task.finalText} /></div>}
      {task.error && !task.finalText && <div className="task-final err">{task.error}</div>}
    </div>
  );
}

function ControlDialog({ prompt }: { prompt: ControlPrompt }) {
  const { id, targets, mode, request, display } = prompt;
  const [target, setTarget] = useState("");
  const [desktop, setDesktop] = useState(false);
  const [launch, setLaunch] = useState<typeof WINDOWS_LAUNCH[number] | "">("");
  const share = () => void api.decideControl({ id, choice: "share" });
  const allow = (choice: "once" | "session") => void api.decideControl(desktop
    ? { id, choice, display: true } : { id, choice, target });
  const acts = mode === "background" || mode === "drive";
  const access = mode === "drive" ? tr("前台：操作控件、输入文字和使用受限快捷键", "Foreground: use controls, type and use restricted keys")
    : mode === "background" ? tr("后台：操作控件并填写可编辑字段，不模拟按键", "Background: use controls and fill editable fields, without keyboard input")
    : mode === "guide" ? tr("引导：只读并标出控件", "Guide: read and highlight controls only") : tr("演练：只读并预览步骤", "Rehearse: read and preview steps only");
  return (
    <Modal title={tr("Skydive 访问权限", "Skydive access")} onClose={share}>
      {request && <p className="control-request"><strong>{tr("请求：", "Request: ")}</strong><bdi>{request}</bdi></p>}
      <strong>{tr("共享屏幕：", "Shared display: ")}<bdi>{display}</bdi></strong>
      {acts && <div className="row control-scopes">
        <label><input type="radio" name="scope" checked={!desktop} onChange={() => setDesktop(false)} />{tr("控制一个窗口", "Control one window")}</label>
        <label><input className="control-display" type="radio" name="scope" checked={desktop} onChange={() => { setDesktop(true); setTarget(""); setLaunch(""); }} />{tr("控制此屏幕", "Control this display")}</label>
      </div>}
      {!desktop && <>
        <select aria-label={tr("选择窗口", "Choose a window")} className="sselect control-target" value={target} onChange={e => { setTarget(e.target.value); setLaunch(""); }}>
          <option value="">{tr("选择要授权的窗口", "Choose a window")}</option>
          {targets.map((t, i) => <option key={t.id} value={t.id}>{`${i + 1}. ${t.app} — ${t.title}`}</option>)}
        </select>
        {prompt.notice && <p className="hint">{prompt.notice}</p>}
      </>}
      {desktop && <p>{tr("允许在此屏幕上启动受支持的应用、切换和排列窗口，并跨应用操作。窗口可能会切到前台。打开指定的 Windows 设置页面前会另行询问。", "Launch supported apps, switch and arrange windows, and work across apps on this display. Windows may come to the front. Opening a Windows Settings page requires confirmation.")}</p>}
      <p>{access}</p>
      <p className="hint">{desktop
        ? tr("Azure 规划模型会收到可操作窗口的标题，以及任务涉及的窗口中的控件、可见文字和应用备注。", "The Azure planner receives eligible window titles, plus controls, visible text and notes from windows used for the task. ")
        : tr("Azure 规划模型会收到所选窗口的控件、可见文字和应用备注。", "The Azure planner receives controls, visible text and notes for this window. ")}
        {tr("GPT-Live 仍能看到整个屏幕。输入文字和敏感操作需另行确认。可随时在悬浮栏撤销授权。", "GPT-Live still sees the whole display. Typing and sensitive steps need separate confirmation. Revoke access on the floating bar at any time.")}</p>
      {acts && !desktop && <details>
        <summary>{tr("目标应用未打开", "App not open")}</summary>
        <div className="row">
          <select className="sselect" aria-label={tr("启动应用", "Launch app")} value={launch} onChange={e => { setTarget(""); setLaunch(e.target.value as typeof launch); }}>
            <option value="">{tr("选择应用", "Choose an app")}</option>
            {WINDOWS_LAUNCH.map(name => <option key={name}>{name}</option>)}
          </select>
          <button className="btn" disabled={!launch} onClick={e => {
            if (e.isTrusted && launch) void api.decideControl({ id, choice: "launch", app: launch });
          }}>{tr("仅启动，不授权", "Launch without control")}</button>
        </div>
      </details>}
      <p className="hint">{tr("30 秒内未选择，默认仅共享。", "Defaults to sharing only after 30 seconds.")}</p>
      <div className="row end">
        <button className="btn control-share" autoFocus onClick={share}>{tr("仅共享", "Share only")}</button>
        {request && <button className="btn control-once" disabled={!desktop && !target} onClick={e => {
          if (e.isTrusted) allow("once");
        }}>{tr("仅允许一次", "Allow once")}</button>}
        <button className="btn control-session" disabled={!desktop && !target} onClick={e => {
          if (e.isTrusted) allow("session");
        }}>{tr("本次会话内允许", "Allow for this session")}</button>
      </div>
    </Modal>
  );
}

function Modal({ title, children, wide, onClose }: { title: string; children: React.ReactNode; wide?: boolean; onClose?: () => void }) {
  return (
    <div className="modal" onClick={onClose}>
      <div className={`dialog ${wide ? "wide" : ""}`} onClick={(e) => e.stopPropagation()}>
        <div className="dialog-head">
          <h3>{title}</h3>
          {onClose && <button className="icon-btn" onClick={onClose}><Icon name="x" /></button>}
        </div>
        {children}
      </div>
    </div>
  );
}

/** Group Codex threads by project (working directory), current project first — like Codex. */
function projects(threads: ThreadSummary[], current: string | null): { cwd: string; name: string; threads: ThreadSummary[] }[] {
  const map = new Map<string, ThreadSummary[]>();
  if (current) map.set(current, []);
  for (const t of threads) {
    if (!t.cwd) continue;
    if (!map.has(t.cwd)) map.set(t.cwd, []);
    map.get(t.cwd)!.push(t);
  }
  return [...map.entries()].map(([cwd, list]) => ({ cwd, name: folderName(cwd, api.capabilities.windows), threads: list }));
}

function fmtDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const r = Math.round(sec % 60);
  return m ? `${m}:${String(r).padStart(2, "0")}` : tr(`${r} 秒`, `${r} s`);
}
