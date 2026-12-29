import { randomUUID } from "node:crypto";
import { WINDOWS_LAUNCH, type ControlDecision, type ControlPrompt, type ControlTarget, type SkydiveActMode } from "../../shared/types";
import { tr } from "../../shared/i18n";
import { modeRules } from "./gate";
import { refusalCode, windowsMessage } from "./windowsFeedback";
import type { DecisionRoute } from "./windowsDecision";

export interface Capture {
  session: string;
  source: string;
  display: number;
  label: string;
}
export interface ControlScope {
  capture: Capture;
  mode: SkydiveActMode | "auto";
}
interface Request { text: string; delegationId: string | null; route?: DecisionRoute }
interface Grant extends ControlScope {
  id: string;
  target: ControlTarget | null;
  activeApp?: string;
  once: boolean;
}

export function discoveryNotice(reason: string) {
  switch (reason) {
    case "display": return tr("请将目标窗口完整移到共享屏幕上，确保窗口已还原。", "Restore the target window and move it entirely onto the shared display.");
    case "protected": return tr("不能操作已受保护或以管理员身份运行的窗口。", "Protected or elevated windows cannot be controlled.");
    case "timeout": return tr("读取窗口超时，请检查应用是否响应。", "Window discovery timed out. Check that the app is responding.");
    case "provider": return tr("无法读取窗口。请检查应用是否响应，然后重试。", "Windows could not list the windows. Check that the app is responding and retry.");
    case "changed": return tr("窗口或页面已变化。请重新选择并授权。", "The window or page changed. Select it again and approve access.");
    case "launched": return tr("已启动应用。请选择窗口并重新发出指令。", "App opened. Select its window and repeat your request.");
    default: return tr("请在共享屏幕上打开受支持的普通窗口，例如记事本、计算器、Edge、文件资源管理器或 Office。", "Open a supported, non-elevated window on the shared display, such as Notepad, Calculator, Edge, File Explorer or Office.");
  }
}

/** Every transition invalidates outstanding async work, including a native bind in flight. */
export class WindowsControl {
  private generation = 0;
  private pending?: { scope: ControlScope; prompt: ControlPrompt; request: Request };
  private granted?: Grant;
  private timer?: NodeJS.Timeout;
  private asking = false;
  private manualOnly = false;

  constructor(private readonly deps: {
    scope(): ControlScope | null;
    send(cmd: Record<string, unknown>): Promise<{ ok: boolean; refused?: string; error?: string; targets?: ControlTarget[] }>;
    changed(): void;
    show(): void;
    revoke(reason: string): void;
    log(event: string, detail: Record<string, unknown>): void;
  }) {}

  get prompt() { return this.pending?.prompt; }
  get grant() { return this.granted; }
  get label() {
    const grant = this.granted;
    if (!grant) return;
    if (grant.target) return `${grant.target.app} · ${grant.target.title}`;
    if (grant.mode === "auto") return [grant.activeApp, grant.capture.label].filter(Boolean).join(" · ");
    return [grant.activeApp, tr("屏幕控制", "Display control"), grant.capture.label].filter(Boolean).join(" · ");
  }
  get waiting() { return this.asking; }
  get canAsk() { return !this.manualOnly && !this.asking && !!this.deps.scope(); }
  get epoch() { return this.generation; }

  private valid(scope: ControlScope, epoch: number) {
    if (this.generation !== epoch) return false;
    const now = this.deps.scope();
    return now?.capture === scope.capture && now.mode === scope.mode;
  }

  current(grant: Grant, epoch: number) {
    return this.granted === grant && this.valid(grant, epoch);
  }

  invalidate(manualOnly = true, pause = false) {
    this.generation++;
    clearTimeout(this.timer);
    this.asking = false;
    this.pending = undefined;
    this.manualOnly = manualOnly;
    if (!pause || this.granted?.once) this.granted = undefined;
    if (this.granted) this.granted.activeApp = undefined;
    this.deps.changed();
  }

  async enableDesktop(epoch: number) {
    const scope = this.deps.scope();
    if (epoch !== this.generation || scope?.mode !== "auto" || this.granted || this.asking) return;
    const id = randomUUID();
    const binding = ++this.generation;
    this.asking = true;
    this.deps.changed();
    // The local switch grants this capture only, never a command spoken before the click.
    const result = await this.deps.send({ op: "enableDesktop", scope: id }).catch(() => ({ ok: false }));
    if (!this.valid(scope, binding)) return;
    if (!result.ok) return this.deps.revoke("provider");
    return this.grantAccess(scope, id, null, false);
  }

  async ask(request: Request, manual = false, notice?: string) {
    const current = this.deps.scope();
    if (!current || current.mode === "auto" || this.granted || this.asking || (!manual && !this.canAsk)) return;
    const scope = { ...current };
    this.asking = true;
    const epoch = ++this.generation;
    const id = randomUUID();
    const started = Date.now();
    const result = await this.deps.send({ op: "discover", scope: id, mode: scope.mode });
    if (!this.valid(scope, epoch)) return;
    const targets = result.targets ?? [];
    const reason = ["display", "protected", "provider", "timeout"].find(r => r === (result.refused ?? result.error)) ??
      (!result.ok ? "provider" : targets.length ? "ok" : "unsupported");
    this.deps.log("windows.discovery", { mode: scope.mode, count: targets.length, reason, ms: Date.now() - started });
    if (!result.ok) return this.deps.revoke(reason);
    const expiresAt = Date.now() + 30_000;
    const prompt = { id, expiresAt, display: scope.capture.label, mode: current.mode, request: request.text, targets,
      notice: notice ?? (reason !== "ok" ? discoveryNotice(reason) : undefined) };
    this.pending = { scope, prompt, request };
    this.timer = setTimeout(() => {
      if (this.pending?.prompt === prompt) this.deps.revoke("expired");
    }, 30_000);
    this.deps.show();
    this.deps.changed();
  }

  async decide(answer: ControlDecision): Promise<Request | undefined> {
    const pending = this.pending;
    if (!pending || pending.prompt.id !== answer?.id) return;
    const { scope, prompt, request } = pending;
    const epoch = this.generation;
    this.pending = undefined;
    clearTimeout(this.timer);
    this.deps.changed();
    if (!this.valid(scope, epoch) || Date.now() >= prompt.expiresAt || answer.choice === "share") {
      this.deps.revoke(answer.choice === "share" ? "denied" : "expired");
      return;
    }
    if (answer.choice === "launch" && modeRules(scope.mode).acts && WINDOWS_LAUNCH.includes(answer.app)) {
      this.deps.log("windows.begin", { kind: "launch" });
      const r = await this.deps.send({ op: "launch", scope: prompt.id, name: answer.app });
      const reason = refusalCode(r.refused ?? r.error ?? "");
      this.deps.log("windows.action", { kind: "launch", ok: r.ok, reason: r.ok ? undefined : reason });
      if (!this.valid(scope, epoch)) return;
      this.asking = false;
      const notice = r.ok ? discoveryNotice("launched") :
        reason === "failed" || reason === "unverified" ? windowsMessage("unavailable") : windowsMessage(reason);
      await this.ask({ text: "", delegationId: null }, true, notice);
      return;
    }
    const desktop = "display" in answer && answer.display === true && !("target" in answer) && modeRules(scope.mode).acts;
    const target = "target" in answer && !("display" in answer) ? prompt.targets.find(t => t.id === answer.target) : null;
    if ((!desktop && !target) || !(answer.choice === "session" || (answer.choice === "once" && request.text))) {
      this.deps.revoke("denied");
      return;
    }
    const once = answer.choice === "once";
    const r = await this.deps.send(target ? { op: "bind", scope: prompt.id, target: target.id, once }
      : { op: "bindDisplay", scope: prompt.id, once });
    if (!this.valid(scope, epoch)) return;
    if (!r.ok || Date.now() >= prompt.expiresAt) {
      this.deps.revoke(r.ok ? "expired" : "changed");
      return;
    }
    this.grantAccess(scope, prompt.id, target ?? null, once);
    return request;
  }

  private grantAccess(scope: ControlScope, id: string, target: ControlTarget | null, once: boolean) {
    this.granted = { ...scope, target, id, once };
    this.generation++;
    this.asking = false;
    this.manualOnly = false;
    this.deps.log("windows.permission", { mode: scope.mode, desktop: !target, once, allowed: true });
    this.deps.changed();
    return this.granted;
  }
}
