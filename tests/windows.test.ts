import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DefaultAzureCredential } from "@azure/identity";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { findWindowsCli, windowsFileSettings } from "../src/main/windows";
import { WindowPicker } from "../src/main/windowPicker";
import { WindowsControl, type ControlScope } from "../src/main/skydive/windowsControl";
import { officeRequest, runWindowsTask, type WindowsTask } from "../src/main/skydive/windowsPlanner";
import { desktopAction, type WindowsList } from "../src/main/skydive/windowsDesktop";
import { appRequest, inputApp, outlookChoice, proposalTarget, restrictedTarget } from "../src/main/skydive/windowsAppCommands";
import { decisionOptions, decisionRequest, readDecision, WindowsDecision } from "../src/main/skydive/windowsDecision";
import { askRealtime, singleControl } from "../src/main/skydive/windowsRealtime";
import { matchesProposal } from "../src/main/skydive/windowsProposal";
import { folderName } from "../src/shared/platform";

describe("Windows launches", () => {
  it("uses the first native executable, preserving drive letters, spaces and quoted PATH entries", () => {
    const cli = "C:\\Program Files\\Codex\\codex.exe";
    const files = new Set(["D:\\npm\\codex.cmd", cli, "D:\\bin\\codex.exe"]);
    const path = 'D:\\npm;;.;"C:\\Program Files\\Codex";D:\\bin';
    expect(findWindowsCli("codex", "", path, (p) => files.has(p))).toBe(cli);
  });

  it("respects an explicit .exe without falling back to a shell, PATH or the working directory", () => {
    const exe = "D:\\开发工具\\Codex.EXE";
    expect(findWindowsCli("codex", exe, undefined, () => true)).toBe(exe);
    expect(findWindowsCli("codex", "C:\\bin\\codex.cmd", "C:\\bin", () => true)).toBeNull();
    expect(findWindowsCli("codex", exe, "C:\\bin", (p) => p !== exe)).toBeNull();
    expect(findWindowsCli("codex", "", ";.;tools", () => true)).toBeNull();
  });

  it("shows only the project name for Windows folders and preserves literal backslashes on macOS", () => {
    expect(folderName("C:\\Work\\项目\\", true)).toBe("项目");
    expect(folderName("\\\\server\\share\\project", true)).toBe("project");
    expect(folderName("/work/one\\two", false)).toBe("one\\two");
  });
});

describe("Windows .env fallback", () => {
  const key = "AZURE_OPENAI_API_KEY";
  function fixture() {
    const root = mkdtempSync(join(tmpdir(), "alc-env-"));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    return root;
  }

  it("reads only the Azure key, planner and Decision settings, not provider overrides or other variables", () => {
    const root = fixture();
    const overrides = { AZURE_DECISION_DEPLOYMENT: "router", AZURE_SKYDIVE_COMPLEX_PLANNER: "strong",
      AZURE_DECISION_MIN_COMPLETION: "0.93", AZURE_DECISION_COMPLETION_TIMEOUT_MS: "9000" };
    writeFileSync(join(root, ".env"), `PATH=ignored\r\nOTHER_KEY=ignored\r\n${key}="quoted#value=" # comment\r\n` +
      Object.entries(overrides).map(([k, v]) => `${k}=${v}`).join("\r\n"));
    expect(windowsFileSettings(root)).toEqual({ [key]: "quoted#value=", ...overrides });
  });

  it("uses the checkout only for this app's local build and respects an adjacent .env", () => {
    const root = fixture();
    const appDir = join(root, "out", "Azure Live for Codex-win32-x64");
    mkdirSync(appDir, { recursive: true });
    writeFileSync(join(root, ".env"), `${key}=checkout`);
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "another-app" }));
    expect(windowsFileSettings(appDir)).toEqual({});
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "azure-live-for-codex" }));
    expect(windowsFileSettings(appDir)[key]).toBe("checkout");
    writeFileSync(join(appDir, ".env"), `${key}="   "`);
    expect(windowsFileSettings(appDir)).toEqual({});
  });
});

describe("Windows capture picker", () => {
  const screen = { id: "screen:0:0" };
  const editor = { id: "window:123:0" };
  const other = { id: "window:456:0" };

  it("consumes the chosen window before async enumeration and never grants the same choice twice", async () => {
    const picker = new WindowPicker();
    expect(picker.offer([screen, editor, other])).toEqual([editor, other]);
    picker.select(editor.id);
    const list = async () => [screen, other, editor];
    expect(await Promise.all([picker.take(list), picker.take(list)])).toEqual([editor, undefined]);
  });

  it("rejects the system picker, screens, unlisted windows, stale selections and windows that closed", async () => {
    const picker = new WindowPicker();
    for (const id of ["system", screen.id, other.id]) {
      picker.offer([editor]);
      picker.select(id);
      expect(await picker.take(async () => [screen, other, editor])).toBeUndefined();
    }
    picker.offer([editor]);
    picker.select(editor.id);
    picker.offer([other]);
    expect(await picker.take(async () => [editor])).toBeUndefined();
    picker.select(other.id);
    expect(await picker.take(async () => [screen, editor])).toBeUndefined();
  });

  it("grants one specific display once, and revokes an in-flight choice when the picker changes", async () => {
    const picker = new WindowPicker();
    expect(picker.offer([editor, screen], "screen")).toEqual([screen]);
    picker.select(screen.id);
    const list = vi.fn(async () => [editor, screen]);
    expect(await picker.take(list)).toBe(screen);
    expect(list).toHaveBeenCalledWith("screen");
    expect(await picker.take(list)).toBeUndefined();
    picker.offer([screen], "screen");
    picker.select(screen.id);
    const pending = picker.take(list);
    picker.offer([editor]);
    expect(await pending).toBeUndefined();
    picker.select(screen.id);
    expect(await picker.take(list)).toBeUndefined();
  });
});

describe("Windows control decisions", () => {
  const request = { text: "Type the new title", delegationId: "d", route: "windows" as const };
  const targets = [{ id: "a", app: "Edge", title: "Same" }, { id: "b", app: "Edge", title: "Same" }];
  function setup() {
    const scope: ControlScope = { capture: { session: "call", display: 1, source: "screen", label: "Display 1" }, mode: "background" };
    const send = vi.fn(async (_cmd: Record<string, unknown>) => ({ ok: true, targets }));
    const revoke = vi.fn((_reason: string) => { control.invalidate(); });
    const show = vi.fn();
    const control = new WindowsControl({ send, scope: () => scope, revoke, changed: vi.fn(), show, log: vi.fn() });
    onTestFinished(() => control.invalidate());
    return { control, scope, send, revoke, show };
  }

  it("only a fresh desktop switch gesture grants the shared display, without a picker or queued request", async () => {
    const { control, scope, send, show } = setup();
    scope.mode = "auto";
    await control.ask(request);
    await control.ask(request, true);
    expect(send).not.toHaveBeenCalled();
    const epoch = control.epoch;
    await Promise.all([control.enableDesktop(epoch), control.enableDesktop(epoch)]);
    expect(show).not.toHaveBeenCalled();
    expect(control.prompt).toBeUndefined();
    expect(control.grant).toMatchObject({ mode: "auto", capture: scope.capture, target: null, once: false });
    expect(send).toHaveBeenCalledExactlyOnceWith({ op: "enableDesktop", scope: control.grant!.id });
    control.invalidate();
    await control.enableDesktop(epoch);
    expect(control.grant).toBeUndefined();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("discards a pending switch on revoke, and stays off if the helper fails", async () => {
    const { control, scope, send, revoke } = setup();
    scope.mode = "auto";
    const enabling = control.enableDesktop(control.epoch);
    control.invalidate();
    expect(await enabling).toBeUndefined();
    send.mockRejectedValueOnce(new Error("helper stopped"));
    await control.enableDesktop(control.epoch);
    expect(revoke).toHaveBeenCalledWith("provider");
    expect(control.grant).toBeUndefined();
    expect(control.waiting).toBe(false);
  });

  it.each(["background", "drive", "guide", "dryRun"] as const)("cannot override manual %s permissions with the switch", async mode => {
    const { control, scope, send } = setup();
    scope.mode = mode;
    await control.enableDesktop(control.epoch);
    expect(send).not.toHaveBeenCalled();
    expect(control.grant).toBeUndefined();
  });

  it("only discovers metadata before consent, binds the chosen duplicate once and rejects replay", async () => {
    const { control, send } = setup();
    const transfer = { ...request, text: "Copy the table into Excel", route: "complex" as const };
    await control.ask(transfer);
    const id = control.prompt!.id;
    await control.ask({ ...request, text: "yes" });
    await control.decide({ id: "stale", choice: "session", target: "a" });
    expect(send.mock.calls).toEqual([[{ op: "discover", scope: id, mode: "background" }]]);
    const choice = { id, choice: "once", target: "b" } as const;
    expect(await Promise.all([control.decide(choice), control.decide(choice)])).toEqual([transfer, undefined]);
    expect(send).toHaveBeenLastCalledWith({ op: "bind", scope: id, target: "b", once: true });
    expect(control.grant?.target).toEqual(targets[1]);
    control.invalidate(true, true);
    expect(control.grant).toBeUndefined();
  });

  it("times out to share only, requiring a new local gesture", async () => {
    vi.useFakeTimers();
    try {
      const { control, revoke, send } = setup();
      await control.ask(request);
      const id = control.prompt!.id;
      await vi.advanceTimersByTimeAsync(30_000);
      await control.decide({ id, choice: "once", target: "a" });
      await control.ask(request);
      expect(revoke).toHaveBeenCalledWith("expired");
      expect(send).toHaveBeenCalledTimes(1);
      expect(control.grant).toBeUndefined();
    } finally { vi.useRealTimers(); }
  });

  it.each(["capture", "mode", "pause", "revoke"])("drops a bind in flight on %s change", async change => {
    const { control, scope } = setup();
    await control.ask(request);
    const binding = control.decide({ id: control.prompt!.id, choice: "session", target: "a" });
    if (change === "capture") scope.capture = { ...scope.capture };
    else if (change === "mode") scope.mode = "drive";
    else control.invalidate(true, change === "pause");
    expect(await binding).toBeUndefined();
    expect(control.grant).toBeUndefined();
  });

  it("never turns launching an app into approval for a different window or the original request", async () => {
    const { control } = setup();
    await control.ask(request);
    const id = control.prompt!.id;
    await control.decide({ id, choice: "launch", app: "Word" });
    expect(control.prompt?.id).not.toBe(id);
    expect(control.prompt?.request).toBe("");
    expect(control.grant).toBeUndefined();
  });

  it("binds a display only by explicit local choice, with no app required, and expires a single request on pause", async () => {
    const { control, send } = setup();
    send.mockResolvedValueOnce({ ok: true, targets: [] });
    await control.ask(request);
    const id = control.prompt!.id;
    expect(await control.decide({ id, choice: "once", display: true })).toEqual(request);
    expect(send).toHaveBeenLastCalledWith({ op: "bindDisplay", scope: id, once: true });
    expect(control.grant?.target).toBeNull();
    expect(control.label).toContain("Display 1");
    control.invalidate(true, true);
    expect(control.grant).toBeUndefined();
    expect(await control.decide({ id, choice: "session", display: true })).toBeUndefined();
  });

  it.each(["guide", "dryRun"] as const)("refuses display escalation from %s", async mode => {
    const { control, send, scope } = setup();
    scope.mode = mode;
    await control.ask(request);
    await control.decide({ id: control.prompt!.id, choice: "session", display: true });
    expect(send).toHaveBeenCalledTimes(1);
    expect(control.grant).toBeUndefined();
  });
});

describe("Windows Decision routing", () => {
  const provider = "https://example-resource.services.ai.azure.com/openai/v1";
  function result(choice: string, probability = 1, followup = false) {
    const request = decisionRequest("router", "", followup ? { kind: "draft", request: "Analyze logs" } : undefined);
    const labels = Object.keys(request.questions.route.criteria);
    const probabilities = Object.fromEntries(labels.map(label => [label, label === choice ? probability : (1 - probability) / (labels.length - 1)]));
    return { answers: { route: { type: "choice", choice, probabilities } } };
  }

  it("defaults to Entra, validates the endpoint and never reuses a provider key across origins", () => {
    expect(decisionOptions(provider, {}, "unused")).toMatchObject({
      endpoint: "https://example-resource.services.ai.azure.com/providers/microsoft/v1/systemone", apiKey: undefined,
    });
    for (const endpoint of ["http://127.0.0.1:7000", "https://example.org", `${provider}/extra`, "https://example-resource.services.ai.azure.com.evil.test"])
      expect(() => decisionOptions(provider, { AZURE_DECISION_ENDPOINT: endpoint }, null)).toThrow("endpoint");
    expect(() => decisionOptions(provider, { AZURE_DECISION_AUTH: "api-key", AZURE_DECISION_ENDPOINT: "https://your-resource.services.ai.azure.com" }, "unused")).toThrow("auth");
    expect(() => decisionOptions(provider, { AZURE_DECISION_MIN_CONFIDENCE: "NaN" }, null)).toThrow("configuration");
    expect(() => decisionOptions(provider, { AZURE_DECISION_MIN_COMPLETION: "1.1" }, null)).toThrow("configuration");
    expect(() => decisionOptions(provider, { AZURE_DECISION_COMPLETION_TIMEOUT_MS: "0" }, null)).toThrow("configuration");
    expect(() => decisionOptions(provider, { AZURE_SKYDIVE_REALTIME_TIMEOUT_MS: "NaN" }, null)).toThrow("configuration");
  });

  it("never sends Realtime credentials to another resource or a non-Azure URL", async () => {
    const client = new WindowsDecision(decisionOptions(provider, { AZURE_DECISION_AUTH: "api-key" }, "unused"));
    for (const url of ["https://your-resource.services.ai.azure.com/openai/v1", `${provider}?redirect=1`, "http://localhost/openai/v1"]) {
      await expect(client.pickControl(url, "Click Search", [], new AbortController().signal)).rejects.toThrow("endpoint");
    }
  });

  it("selects the configured planner from a single Choice, not from task keywords", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(result("complex", 0.95)))
      .mockResolvedValueOnce(Response.json(result("windows", 0.91)));
    vi.stubGlobal("fetch", fetch);
    onTestFinished(() => { vi.unstubAllGlobals(); });
    const router = new WindowsDecision(decisionOptions("http://127.0.0.1:7000", { AZURE_SKYDIVE_COMPLEX_PLANNER: "strong" }, null));
    for (const expected of ["strong", "standard"]) {
      const { route } = await router.classify("Update the table", undefined, new AbortController().signal);
      if (route !== "windows" && route !== "complex") throw new Error("Not a desktop route");
      expect(router.plannerModel(route, "standard")).toBe(expected);
    }
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("checks a separate Noul score, rejects malformed results and never retries", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    onTestFinished(() => { vi.unstubAllGlobals(); });
    const router = new WindowsDecision(decisionOptions("http://127.0.0.1:7000", { AZURE_DECISION_MIN_COMPLETION: "0.93" }, null));
    const state = { request: "Open Start", verifiedActions: [{ action: "start", app: undefined }] };
    const check = (noul: unknown, type = "noul") => {
      fetch.mockResolvedValueOnce(Response.json({ answers: { complete: { type, noul } } }));
      return router.checkCompletion(state, new AbortController().signal);
    };
    expect((await check(0.92)).complete).toBe(false);
    expect((await check(0.93)).complete).toBe(true);
    const body = JSON.parse(fetch.mock.calls[0]![1].body);
    expect(body.state).toEqual(state);
    expect(Object.keys(body.questions)).toEqual(["complete"]);
    expect(body.questions.complete.type).toBe("noul");
    for (const invalid of [null, "0.99", -1, 1.01]) await expect(check(invalid)).rejects.toThrow("response");
    await expect(check(1, "choice")).rejects.toThrow("response");
    expect(fetch).toHaveBeenCalledTimes(7);
  });

  it("uses the model choice rather than trigger phrases, with only the user's text and bounded follow-up context", async () => {
    const fetch = vi.fn(async (_endpoint: string, _init: RequestInit) => Response.json(result("followup", 0.9, true)));
    vi.stubGlobal("fetch", fetch);
    onTestFinished(() => { vi.unstubAllGlobals(); });
    const options = decisionOptions("http://127.0.0.1:7000/openai/v1", { AZURE_DECISION_DEPLOYMENT: "router" }, null);
    const context = { kind: "draft" as const, request: "x".repeat(650), screen: "private" };
    const route = await new WindowsDecision(options).classify("就用 Rust 吧", context, new AbortController().signal);
    expect(route).toEqual({ route: "followup", probability: 0.9 });
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe("http://127.0.0.1:7000/providers/microsoft/v1/systemone");
    expect(init.headers).toEqual({ "Content-Type": "application/json" });
    const body = JSON.parse(String(init.body));
    expect(body.model).toBe("router");
    expect(body.state).toEqual({ request: "就用 Rust 吧", context: { kind: "draft", request: "x".repeat(600) } });
    expect(body.questions.route.type).toBe("choice");
  });

  it("clarifies uncertain choices and rejects malformed results, stale follow-ups and non-winning labels", () => {
    expect(readDecision(result("windows", 0.69), 0.7, false).route).toBe("clarify");
    expect(readDecision(result("codex", 0.7), 0.7, false).route).toBe("codex");
    for (const invalid of [null, result("execute"), result("followup", 1, true), result("windows", 0.01), result("codex", NaN)])
      expect(() => readDecision(invalid, 0.7, false)).toThrow("response");
  });

  it("does not retry or guess on HTTP failure or cancellation", async () => {
    const fetch = vi.fn(async () => new Response("private", { status: 429 }));
    vi.stubGlobal("fetch", fetch);
    onTestFinished(() => { vi.unstubAllGlobals(); });
    const router = new WindowsDecision(decisionOptions("http://127.0.0.1:7000", {}, null));
    const cancel = new AbortController();
    await expect(router.classify("open Word", undefined, cancel.signal)).rejects.toThrow("HTTP 429");
    cancel.abort();
    await expect(router.classify("analyze logs", undefined, cancel.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("cancels a credential lookup that ignores abort without dispatching the request", async () => {
    const token = vi.spyOn(DefaultAzureCredential.prototype, "getToken").mockImplementation(() => new Promise(() => {}));
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    onTestFinished(() => { token.mockRestore(); vi.unstubAllGlobals(); });
    const cancel = new AbortController();
    const routing = new WindowsDecision(decisionOptions(provider, {}, null)).classify("Open Word", undefined, cancel.signal);
    cancel.abort();
    await expect(routing).rejects.toMatchObject({ name: "AbortError" });
    expect(token).toHaveBeenCalledOnce();
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("Windows local action validation", () => {
  it("keeps edition choices separate from standalone requests and preserves switch vs open", () => {
    expect(appRequest("新版")).toBeUndefined();
    expect(outlookChoice("新版。", "open")).toEqual({ kind: "open", name: "new Outlook" });
    expect(outlookChoice("Classic", "switch")).toEqual({ kind: "switch", name: "classic Outlook" });
    expect(outlookChoice("新版，然后发邮件", "open")).toBeUndefined();
    expect(restrictedTarget("你能确认你和Codex的连接是好的吗,帮我通过Codex打开一下Terminal")).toBe("terminal");
  });

  it("allows a Codex proposal only for the original, complete, locally recognized app action", () => {
    const app = proposalTarget("你通过Codex来让我打开Outlook嘛")!;
    expect(app).toEqual({ kind: "open", name: "Outlook" });
    expect(matchesProposal('{"command":"open Outlook"}', app)).toBe(true);
    for (const reply of ['{"command":"open new Outlook"}', '{"command":"switch to Outlook"}', '{"command":"open Edge"}',
      '{"command":"open Outlook","then":"send"}', '{"command":"open Outlook and read mail"}', "open Outlook"])
      expect(matchesProposal(reply, app)).toBe(false);
    expect(matchesProposal('{"command":"put Excel and Edge side by side"}', { kind: "pair", left: "Edge", right: "Excel" })).toBe(false);
    expect(proposalTarget("Use Codex to open Outlook and read my messages")).toBeUndefined();
    expect(proposalTarget("Use Codex to open Edge --new-window")).toBeUndefined();
    expect(proposalTarget("Don't open Edge via Codex")).toBeUndefined();
    expect(appRequest("操作一下 Excel，把 Edge 放到最前面")).toBeUndefined();
  });

  it("explains self-targeted desktop input without intercepting questions, literal text or coding tasks", () => {
    for (const text of ["It's Azure Live for Codex.", "Type hello in Azure Live for Codex", "在 Azure Live for Codex 里输入你好"])
      expect(restrictedTarget(text)).toBe("selfTarget");
    expect(restrictedTarget("What is Azure Live for Codex?")).toBeUndefined();
    expect(restrictedTarget("Type Azure Live for Codex in Notepad")).toBeUndefined();
    expect(restrictedTarget("Ask Codex to review the Azure Live for Codex project")).toBeUndefined();
  });

  it("resolves an explicit input target, never a quoted payload or a mail app", () => {
    expect(inputApp('In the window titled "Calculator", press Seven, Plus, Five, then Equals. Verify the display.'))
      .toEqual({ name: "Calculator", title: "Calculator" });
    expect(inputApp("In Edge, type hello in the address bar")?.name).toBe("Edge");
    expect(inputApp("在计算器中按七")?.name).toBe("Calculator");
    expect(inputApp('Type "In Calculator, press Seven" in Notepad')).toBeUndefined();
    expect(inputApp("In Outlook, click the first message")).toBeUndefined();
  });

  it("does not reduce a compound task, mail operation, file or shell argument to an app command", () => {
    expect(restrictedTarget("Open the Data Sorted Enriched Excel file")).toBe("workbook");
    expect(restrictedTarget("打开销售报表.xlsx")).toBe("workbook");
    expect(restrictedTarget("Open Outlook and read my messages")).toBe("outlookOnly");
    for (const text of ["Open Edge --new-window", "Open cmd.exe", "Open Excel and delete rows", "打开 Edge，然后输入网址"])
      expect(appRequest(text)).toBeUndefined();
  });
});

describe("Windows Realtime selection", () => {
  const button = { name: "预览", role: "AXButton", id: "9:1", enabled: true, x: 5, y: 6, w: 30, h: 16 };
  const list: WindowsList = { snapshot: 9, app: "Edge", window: "Private", pid: 1, elements: [button] };
  const choices = [{ number: 1, label: "预览", role: "Button" }];
  const signal = new AbortController().signal;
  const call = { type: "function_call", name: "choose_control", status: "completed", arguments: '{"number":1}' };

  it("sends only current actionable labels and roles, not values, secure fields, coordinates or stale IDs", async () => {
    const pick = vi.fn(async () => 1);
    const elements = [{ ...button, value: "private" }, { ...button, secure: true }, { ...button, editable: true },
      { ...button, enabled: false }, { ...button, id: "8:1" }, { ...button, w: 0 }, { ...button, role: "AXTextField" }];
    expect(await singleControl("点击“预览”按钮", { ...list, elements }, pick, signal)).toEqual({ element: elements[0], targetFromRequest: "预览" });
    expect(pick).toHaveBeenCalledWith("点击“预览”按钮", choices, signal);
    expect(await singleControl("点击预览", { ...list, snapshot: undefined }, pick, signal)).toBeUndefined();
    expect(pick).toHaveBeenCalledTimes(1);
  });

  it("refuses duplicates, unnamed targets, partial words and multiple named controls even if the model chooses one", async () => {
    const pick = async () => 1;
    const search = { ...button, name: "Search" };
    const refresh = { ...button, name: "Refresh", id: "9:2" };
    expect(await singleControl("Click Search", { ...list, elements: [search, { ...refresh, name: " SEARCH " }] }, pick, signal)).toBeUndefined();
    for (const text of ["Click it", "Click Research", "Click Search and Refresh"]) {
      expect(await singleControl(text, { ...list, elements: [search, refresh] }, pick, signal)).toBeUndefined();
    }
  });

  function socket() {
    const stop = new AbortController();
    const ws: any = { readyState: 1, close: vi.fn(), send: vi.fn() };
    const result = askRealtime("https://example-resource.openai.azure.com/openai/v1", "realtime", {}, "点击预览", choices, stop.signal, () => ws);
    const emit = (event: object) => ws.onmessage?.({ data: JSON.stringify(event) });
    ws.onopen();
    emit({ type: "session.updated" });
    emit({ ...call, type: "response.function_call_arguments.done" });
    return { ws, result, stop, done: (output: object[]) => emit({ type: "response.done", response: { status: "completed", output } }) };
  }

  it("waits for one completed tool call and closes on cancellation, extra calls or malformed selections", async () => {
    const ok = socket();
    expect(ok.ws.close).not.toHaveBeenCalled();
    ok.done([call]);
    await expect(ok.result).resolves.toBe(1);
    expect(ok.ws.close).toHaveBeenCalledOnce();
    for (const output of [[call, call], [], [{ ...call, status: "incomplete" }], [{ ...call, name: "act" }],
      [{ ...call, arguments: '{"number":2}' }], [{ ...call, arguments: '{"number":1,"type":"draft"}' }]]) {
      const s = socket();
      s.done(output);
      await expect(s.result).rejects.toThrow("realtime");
    }
    const s = socket();
    s.stop.abort();
    s.done([call]);
    await expect(s.result).rejects.toThrow("realtime");
    expect(s.ws.close).toHaveBeenCalledOnce();
  });
});

describe("Windows Skydive planner", () => {
  const button = { name: "Send", role: "AXButton", x: 90, y: 60, w: 24, h: 16 };
  function scenario(...turns: string[]) {
    const stop = new AbortController();
    const send = vi.fn<WindowsTask["send"]>(async (cmd) => cmd.op === "list"
      ? { ok: true, list: { app: "Edge", pid: 123, window: "Inbox", foreground: true, elements: [button] } }
      : { ok: true });
    const stream = vi.fn<WindowsTask["stream"]>(async (_turn, delta) => {
      delta(turns.shift() ?? 'done "Finished"');
      return { usage: null, firstMs: 1, ms: 2 };
    });
    const task: WindowsTask = {
      signal: stop.signal, mode: "background", stream, send, confirm: vi.fn(async () => true),
      checkCompletion: vi.fn(async () => ({ complete: true, probability: 0.99 })),
      guide: vi.fn(), notes: () => [], status: vi.fn(), log: vi.fn(),
    };
    return { task, stop, send, stream };
  }

  function displayScenario(...turns: string[]) {
    const setup = scenario(...turns);
    const { task, send } = setup;
    task.desktop = true;
    const windows = [
      { id: "W2", app: "Edge", title: "Regional sales", selected: false, foreground: true, minimized: false, maximized: false },
      { id: "W5", app: "Excel", title: "Book1", selected: false, foreground: false, minimized: false, maximized: false },
    ];
    let snapshot = 0;
    send.mockImplementation(async cmd => {
      if (cmd.op === "list") {
        const picked = windows.find(w => w.selected);
        const list: WindowsList = { app: picked?.app ?? "Desktop", window: picked?.title ?? "", elements: [],
          pid: picked ? 222 : 0, snapshot: ++snapshot, windows: windows.map(w => ({ ...w })), foreground: !!picked?.foreground };
        if (picked?.app === "Edge") list.texts = ["Region", "Sales", "North", "120"].map((text, x) => ({ text, x, y: 1 }));
        return { ok: true, list };
      }
      if (cmd.action === "use" || cmd.action === "switch") windows.forEach(w => { w.selected = w.id === cmd.target; });
      return { ok: true, verified: true };
    });
    return { ...setup, windows, actions: () => send.mock.calls.map(([c]) => c).filter(c => c.op !== "list") };
  }

  it("requires Run for the matched control, presses its snapshot ID once and checks completion without exposing UI data", async () => {
    const { task, send, stream } = scenario();
    task.pickControl = vi.fn(async () => 1);
    send.mockResolvedValueOnce({ ok: true, list: { app: "Edge", pid: 123, window: "Private", snapshot: 8,
      elements: [{ ...button, enabled: true, id: "8:17", name: "Search" }] } }).mockResolvedValueOnce({ ok: true, verified: true });
    expect(await runWindowsTask("Click Search", task)).toMatchObject({ feedback: "verified", actionSent: true });
    expect(task.confirm).toHaveBeenCalledWith(expect.stringContaining("Search"), "press");
    expect(send.mock.calls.slice(1)).toEqual([[{ op: "act", pid: 123, steps: [{ press: "8:17" }], activate: false, snapshot: 8 }]]);
    expect(task.checkCompletion).toHaveBeenCalledWith({ request: "Click Search",
      verifiedActions: [{ action: "click", app: "Edge", targetFromRequest: "search", verified: true }] }, task.signal);
    expect(stream).not.toHaveBeenCalled();
  });

  it("does not act on a late approval or retry an uncertain press with another executor", async () => {
    for (const late of [true, false]) {
      const { task, stop, send, stream } = scenario();
      task.pickControl = async () => 1;
      task.confirm = async () => { if (late) stop.abort(); return true; };
      send.mockResolvedValueOnce({ ok: true, list: { app: "Edge", pid: 123, window: "Inbox", snapshot: 7,
        elements: [{ ...button, enabled: true, id: "7:2" }] } }).mockResolvedValueOnce({ ok: false, refused: "changed" });
      const result = await runWindowsTask("Click Send", task);
      expect(result.status).toBe(late ? "stopped" : "failed");
      expect(result.fallback).toBeUndefined();
      expect(send).toHaveBeenCalledTimes(late ? 1 : 2);
      expect(task.checkCompletion).not.toHaveBeenCalled();
      expect(stream).not.toHaveBeenCalled();
    }
  });

  it("binds the foreground window before Realtime and stops after selection when no control is available", async () => {
    const { task, actions, stream } = displayScenario();
    task.pickControl = vi.fn(async () => 0);
    const result = await runWindowsTask("Click Search", task);
    expect(actions()).toEqual([{ op: "desktop", action: "use", target: "W2", snapshot: 1 }]);
    expect(result).toMatchObject({ actionSent: true, reason: "controlUnclear", fallback: undefined });
    expect(task.pickControl).not.toHaveBeenCalled();
    expect(stream).not.toHaveBeenCalled();
  });

  it("never upgrades a bare UI Automation invoke to verified or retries it after Run", async () => {
    const { task, send, stream } = scenario();
    task.pickControl = async () => 1;
    send.mockResolvedValueOnce({ ok: true, list: { app: "Edge", pid: 123, window: "Inbox", snapshot: 7,
      elements: [{ ...button, enabled: true, id: "7:2" }] } }).mockResolvedValueOnce({ ok: true, verified: false });
    expect(await runWindowsTask("Click Send", task)).toMatchObject({ feedback: "unverified", actionSent: true, fallback: undefined });
    expect(send).toHaveBeenCalledTimes(2);
    expect(task.checkCompletion).not.toHaveBeenCalled();
    expect(stream).not.toHaveBeenCalled();
  });

  it.each(["How about switching to the Edge browser", "Open Microsoft Edge.", "切换到 Edge 浏览器", "让你帮我操作一下Edge吧,把Edge放到最前面", "Bring Edge to the front"])(
    "switches using the current window ID without consulting the planner: %s", async text => {
      const { task, stream, actions } = displayScenario('open "Start"');
      expect(await runWindowsTask(text, task)).toMatchObject({ feedback: "verified", turns: 0 });
      expect(actions()).toEqual([{ op: "desktop", action: "switch", target: "W2", snapshot: 1, windowOnly: true }]);
      expect(stream).not.toHaveBeenCalled();
      expect(task.checkCompletion).not.toHaveBeenCalled();
    });

  it("normalizes planner app aliases, but does not allow the planner to select an Outlook window", async () => {
    const { send, windows } = displayScenario();
    windows.push({ ...windows[1]!, id: "W8", app: "new Outlook", title: "" });
    const { list } = await send({ op: "list" });
    for (const command of ["switch Edge", "Microsoft Edge", "switch W2"])
      expect(desktopAction(command, list!, "")).toEqual({ action: "switch", target: "W2" });
    for (const command of ["use W8", "switch W8", "classic Outlook", "Outlook"])
      expect(desktopAction(command, list!, "")).toEqual({ error: "outlookOnly" });
  });

  it.each(["Help me open the Outlook", "Can you hop open the Outlook for me", "打开 Outlook"])(
    "asks which Outlook even when only one edition is running: %s", async text => {
      const { task, send, actions, stream, windows } = displayScenario();
      const original = send.getMockImplementation()!;
      windows.push({ ...windows[0]!, app: "classic Outlook", title: "", id: "W8" });
      send.mockImplementation(async cmd => {
        const r = await original(cmd);
        if (r.list) r.list.outlook = ["new Outlook", "classic Outlook"];
        return r;
      });
      expect(await runWindowsTask(text, task)).toMatchObject({ status: "asked", feedback: "chooseOutlook" });
      expect(actions()).toEqual([]);
      expect(send).toHaveBeenCalledWith(expect.objectContaining({ op: "list", outlook: true, overview: true }));
      expect(await runWindowsTask("Open new Outlook", task)).toMatchObject({ feedback: "verified" });
      expect(await runWindowsTask("切换到经典版 Outlook", task)).toMatchObject({ feedback: "verified" });
      expect(actions()).toEqual([
        { op: "desktop", action: "launch", name: "new Outlook", windowOnly: true, snapshot: 2 },
        { op: "desktop", action: "switch", target: "W8", windowOnly: true, snapshot: 3 },
      ]);
      expect(stream).not.toHaveBeenCalled();
    });

  it("does not launch on switch, guess between Outlook windows or read their controls", async () => {
    const { task, stream, actions, windows } = displayScenario();
    expect(await runWindowsTask("Switch to Microsoft Word", task)).toMatchObject({ reason: "noWindow" });
    expect(await runWindowsTask("Open Outlook", task)).toMatchObject({ reason: "unavailable" });
    windows.push(...["W6", "W7"].map(id => ({ ...windows[0]!, app: "new Outlook", title: "", id })));
    expect(await runWindowsTask("Open Outlook", task)).toMatchObject({ reason: "ambiguousOutlook" });
    expect(actions()).toEqual([]);
    expect(stream).not.toHaveBeenCalled();
  });

  it.each(["Open Edge and Excel side by side", "把 Edge 放在左边，Excel 放在右边", "把 Edge 和 Excel 并排显示"])(
    "opens missing apps and arranges the pair with a fresh snapshot per step: %s", async text => {
      const { task, send, stream, actions, windows } = displayScenario();
      const available = windows.splice(0);
      const original = send.getMockImplementation()!;
      send.mockImplementation(async cmd => {
        if (cmd.action === "launch") windows.push(available.find(w => w.app === cmd.name)!);
        return original(cmd);
      });
      expect(await runWindowsTask(text, task)).toMatchObject({ feedback: "verified" });
      expect(actions().map(c => [c.action, c.name ?? c.target, c.snapshot])).toEqual([
        ["launch", "Edge", 1], ["launch", "Excel", 2], ["left", "W2", 3], ["right", "W5", 4],
      ]);
      expect(stream).not.toHaveBeenCalled();
      expect(JSON.stringify(vi.mocked(task.log).mock.calls)).not.toMatch(/Regional sales|Book1|Edge|Excel/);
    });

  it("preflights both windows, stops on replacement or an unverified step and logs interrupted actions", async () => {
    const text = "Open Edge and Excel side by side";
    const ambiguous = displayScenario();
    ambiguous.windows.shift();
    ambiguous.windows.push({ ...ambiguous.windows[0]!, id: "W9" });
    expect(await runWindowsTask(text, ambiguous.task)).toMatchObject({ reason: "ambiguous", fallback: undefined });
    expect(ambiguous.actions()).toEqual([]);
    for (const outcome of ["changed", "unverified", "stopped"]) {
      const { send, task, windows, actions, stop } = displayScenario();
      const original = send.getMockImplementation()!;
      send.mockImplementation(async cmd => {
        if (cmd.action === "left") {
          if (outcome === "changed") windows[1]!.id = "W9";
          if (outcome === "unverified") return { ok: true, verified: false };
          if (outcome === "stopped") stop.abort();
        }
        return original(cmd);
      });
      const result = await runWindowsTask(text, task);
      expect(result.feedback).toBe(outcome === "stopped" ? null : outcome === "changed" ? "failed" : "unverified");
      expect(result.fallback).toBeUndefined();
      expect(actions()).toHaveLength(1);
      if (outcome === "stopped") expect(task.log).toHaveBeenCalledWith("windows.action", expect.objectContaining({ kind: "left", reason: "stopped" }));
    }
  });

  it("uses refreshed windows after each layout and selection, carries visible data to Excel, then confirms the exact table", async () => {
    const rows = [["Region", "Sales"], ["North", 120]];
    const { task, stream, actions } = displayScenario('open "left W2"\nopen "Start"', 'open "right W5"',
      'open "use W2"', 'open "use W5"', `office ${JSON.stringify({ app: "Excel", rows })}`);
    expect(await runWindowsTask("Put Edge and Excel side by side and copy the table into a workbook", task))
      .toMatchObject({ feedback: "verified", invalidate: "" });
    expect(actions()).toEqual([
      { op: "desktop", action: "left", target: "W2", snapshot: 1 },
      { op: "desktop", action: "right", target: "W5", snapshot: 2 },
      { op: "desktop", action: "use", target: "W2", snapshot: 3 },
      { op: "desktop", action: "use", target: "W5", snapshot: 4 },
      { op: "office", app: "Excel", rows, snapshot: 5 },
    ]);
    expect(stream.mock.calls.at(-1)![0].text).toContain("North");
    expect(stream.mock.calls.every(([turn]) => !turn.image)).toBe(true);
    expect(task.confirm).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/Regional sales.*→.*Book1.*North.*120/), "office");
    expect(JSON.stringify(vi.mocked(task.log).mock.calls)).not.toMatch(/North|Regional sales|Book1/);
    expect(vi.mocked(task.checkCompletion).mock.calls[0]![0].verifiedActions).toEqual([
      { action: "left", app: "Edge" }, { action: "right", app: "Excel" },
      { action: "selectWindow", app: "Edge" }, { action: "selectWindow", app: "Excel" },
      { action: "copyTableToNewUnsavedWorkbook", app: "Excel", rows: 2, columns: 2 },
    ]);
  });

  it("reviews a partial transfer read-only with the same evidence, never repeats the write or offers Codex", async () => {
    const request = "Copy three rows from Edge to Excel";
    const { task, actions, stream } = displayScenario('open "use W2"', 'open "use W5"',
      'office {"app":"Excel","rows":[["Region","Sales"],["North",120]]}', "missingData");
    vi.mocked(task.checkCompletion).mockResolvedValue({ complete: false, probability: 0.03 });
    expect(await runWindowsTask(request, task)).toMatchObject({ status: "failed", feedback: "unverified",
      reason: "missingData", fallback: undefined, actionSent: true });
    expect(actions().filter(c => c.op === "office")).toHaveLength(1);
    expect(task.checkCompletion).toHaveBeenCalledOnce();
    const review = stream.mock.calls.at(-1)![0];
    expect(review.text).toEqual(JSON.stringify(vi.mocked(task.checkCompletion).mock.calls[0]![0]));
    expect(review.text).not.toMatch(/Regional sales|North|120|Book1|W2|W5/);
    expect(review.image).toBeUndefined();
  });

  it("never executes a review, trusts a planner claim or sends typed values as evidence", async () => {
    const { task, actions, stream } = displayScenario('open "use W2"', 'type "Quarterly review"', 'done "Saved it"',
      'type "repeat"\ndone "Saved it"');
    vi.mocked(task.checkCompletion).mockResolvedValue({ complete: false, probability: 0.2 });
    const result = await runWindowsTask("Fill and save the draft", task);
    expect(result).toMatchObject({ feedback: "unverified", reason: "completionUnknown", fallback: undefined });
    expect(actions()).toHaveLength(2);
    expect(stream).toHaveBeenCalledTimes(4);
    expect(stream.mock.calls[3]![0].text).not.toMatch(/Quarterly|Regional sales|Saved it|North/);
    expect(result.text).not.toMatch(/Saved it|repeat/);
  });

  it("does not let a say line after a write bypass completion verification", async () => {
    const { task, actions } = displayScenario('open "use W2"', 'type "Quarterly review"', 'say "Saved it"');
    expect(await runWindowsTask("Fill and save the draft", task)).toMatchObject({ feedback: "unverified", text: "", fallback: undefined });
    expect(task.status).not.toHaveBeenCalledWith("Saved it");
    expect(actions()).toHaveLength(2);
  });

  it("fails closed on a checker outage and ignores late positive checks on cancellation", async () => {
    for (const cancel of [false, true]) {
      const { task, stream, actions, stop } = displayScenario('open "Edge"', 'done "Calculated"');
      vi.mocked(task.checkCompletion).mockImplementation(async () => {
        if (!cancel) throw new Error("private error");
        stop.abort();
        return { complete: true, probability: 1 };
      });
      const result = await runWindowsTask("Show Edge and calculate the total", task);
      expect(result).toMatchObject({ status: cancel ? "stopped" : "failed", feedback: cancel ? null : "unverified", fallback: undefined });
      expect(result.text).not.toMatch(/private error|Calculated/);
      expect(stream).toHaveBeenCalledTimes(2);
      expect(actions()).toHaveLength(1);
    }
  });

  it("does not let a checker override lost scope or an unverified window selection after a verified step", async () => {
    for (const reply of [{ ok: true, verified: true, scopeEnded: true }, { ok: true, verified: false }]) {
      const { task, send } = displayScenario('open "left W2"', 'open "use W5"');
      const original = send.getMockImplementation()!;
      send.mockImplementation(cmd => cmd.action === "use" ? Promise.resolve(reply) : original(cmd));
      expect(await runWindowsTask("Arrange Edge then edit Excel", task)).toMatchObject({ feedback: "unverified", fallback: undefined });
      expect(task.checkCompletion).not.toHaveBeenCalled();
    }
  });

  it("discards a late review when the user stops the task", async () => {
    const { task, stream, stop } = displayScenario('open "Edge"', 'done "Saved"');
    vi.mocked(task.checkCompletion).mockImplementation(async () => {
      stream.mockImplementationOnce(async (_turn, delta) => {
        stop.abort();
        delta("missingSave");
        return { usage: null, firstMs: 1, ms: 2 };
      });
      return { complete: false, probability: 0.02 };
    });
    expect(await runWindowsTask("Show Edge and save the page", task))
      .toMatchObject({ status: "stopped", feedback: null, text: "", fallback: undefined });
  });

  it("rejects missing table values, ragged data and formula strings without writing", async () => {
    for (const rows of [[["North", 125]], [[120, "North"]], [["North", "North"]], [["North"], ["Sales", 120]], [["=1+2"]]]) {
      const { task, actions } = displayScenario('open "use W2"', 'open "use W5"', `office ${JSON.stringify({ app: "Excel", rows })}`);
      expect(await runWindowsTask("Copy the table to a new workbook", task)).toMatchObject({ feedback: "failed" });
      expect(actions().some(c => c.op === "office")).toBe(false);
      expect(task.confirm).not.toHaveBeenCalled();
    }
  });

  it.each(["W8", "switch W8", "Windows Terminal", "Settings accounts", "https://example.org", "Edge --new-window"])(
    "will not send an unknown window, path or shell target to the executor: %s", async command => {
      const { task, actions } = displayScenario(`open "${command}"`);
      expect(await runWindowsTask("Open an app", task)).toMatchObject({ feedback: "failed" });
      expect(actions()).toEqual([]);
    });

  it("requires an unambiguous title even when the planner chooses an existing ID", async () => {
    for (const exact of [false, true]) {
      const { task, windows, actions } = displayScenario('open "switch W2"');
      windows.push({ ...windows[0]!, title: "Annual sales", id: "W7" });
      const result = await runWindowsTask(exact ? "Switch to Edge — Regional sales" : "Switch to Edge", task);
      expect(result.feedback).toBe(exact ? "verified" : "failed");
      expect(actions()).toHaveLength(exact ? 1 : 0);
    }
  });

  it("requires Run for Settings and never follows a denied or failed focus change with a write", async () => {
    const settings = displayScenario('open "Settings sound"');
    settings.task.confirm = vi.fn(async () => false);
    expect(await runWindowsTask("Open sound settings", settings.task)).toMatchObject({ feedback: "cancelled" });
    expect(settings.task.confirm).toHaveBeenCalledWith(expect.stringContaining("声音"), "open");
    expect(settings.actions()).toEqual([]);
    const switcher = displayScenario('open "switch W2"\ntype "wrong window"', 'type "wrong window"');
    const original = switcher.send.getMockImplementation()!;
    switcher.send.mockImplementation(cmd => cmd.op === "desktop" ? Promise.resolve({ ok: false, refused: "foreground" }) : original(cmd));
    expect(await runWindowsTask("Switch and type", { ...switcher.task, mode: "drive" })).toMatchObject({ feedback: "failed", pause: true });
    expect(switcher.actions()).toHaveLength(1);
    expect(switcher.task.confirm).not.toHaveBeenCalled();
  });

  it("allows an inactive target in auto, but waits for Run before keyboard input and pauses on refused focus", async () => {
    const { task, windows, send, actions } = displayScenario('open "use W2"', "press ctrl+f");
    windows[0]!.foreground = false;
    const original = send.getMockImplementation()!;
    send.mockImplementation(cmd => cmd.op === "act" ? Promise.resolve({ ok: false, refused: "foreground" }) : original(cmd));
    task.confirm = vi.fn(async () => {
      expect(actions().map(cmd => cmd.action)).toEqual(["use"]);
      return true;
    });
    expect(await runWindowsTask("Find text in Edge", { ...task, mode: "auto" })).toMatchObject({ pause: true, reason: "foreground" });
    expect(task.confirm).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/Regional sales.*control\+f/), "press");
    expect(actions()[1]).toMatchObject({ op: "act", activate: false, steps: [{ key: "f", mods: ["ctrl"] }] });
  });

  it("can launch from an empty display and only opens the requested Settings page after approval", async () => {
    const { task, windows, actions } = displayScenario('open "Edge"', 'open "Settings display"');
    windows.length = 0;
    expect(await runWindowsTask("Launch Edge then open display settings", task)).toMatchObject({ feedback: "verified" });
    expect(actions()).toEqual([{ op: "desktop", action: "launch", name: "Edge", snapshot: 1 },
      { op: "desktop", action: "settings", page: "display", snapshot: 2 }]);
    expect(task.confirm).toHaveBeenCalledTimes(1);
  });

  it.each(["guide", "dryRun"] as const)("only previews the next action in %s, including a proposed handoff", async (mode) => {
    for (const line of ['press #1', 'handoff "Run a project task"', 'open "Word"']) {
      const { task, send } = scenario(line);
      const result = await runWindowsTask("Show me how", { ...task, mode });
      expect(result.status).toBe("asked");
      expect(result.fallback).toBeUndefined();
      expect(send.mock.calls).toEqual([[{ op: "list", activate: false }]]);
      expect(result.feedback).toBeNull();
      expect(task.confirm).not.toHaveBeenCalled();
      expect(task.checkCompletion).not.toHaveBeenCalled();
      expect(task.guide).toHaveBeenCalledTimes(mode === "guide" && line === "press #1" ? 1 : 0);
    }
  });

  it("checks a risky button, aborts during confirmation and drops queued work", async () => {
    const { task, stop, send } = scenario('press #1\nopen "Notepad"');
    task.confirm = vi.fn(async () => { stop.abort(); return true; });
    expect(await runWindowsTask("Send my reply", task)).toMatchObject({ status: "stopped", feedback: null });
    expect(task.confirm).toHaveBeenCalledWith(expect.stringContaining("Send"), expect.any(String));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("stops after an ambiguous invoke without letting the planner retry or claim success", async () => {
    const { task, send, stream } = scenario("press #1", 'done "Sent"');
    vi.useFakeTimers();
    try {
      const result = runWindowsTask("Send my reply", task);
      await vi.runAllTimersAsync();
      expect(await result).toMatchObject({ status: "done", feedback: "unverified", text: "" });
      expect(send.mock.calls[1]?.[0]).toEqual({ op: "act", pid: 123, steps: [{ press: "Send" }], activate: false });
      expect(send).toHaveBeenCalledTimes(2);
      expect(stream).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });

  it("distinguishes an unsupported done claim from a read-only answer", async () => {
    const { task, send } = scenario('done "I clicked Send"');
    expect(await runWindowsTask("Send my reply", task)).toMatchObject({ feedback: "noAction", text: "", fallback: "noStep" });
    expect(send).toHaveBeenCalledTimes(1);
    const question = scenario('say "Inbox"');
    expect(await runWindowsTask("Which page?", question.task)).toMatchObject({ feedback: null, status: "asked", text: "Inbox", fallback: undefined });
  });

  it("requires every attempted step to be verified, including when the planner emits done immediately", async () => {
    vi.useFakeTimers();
    try {
      for (const verified of [true, false]) {
        const { task, send } = scenario('type #1 "Quarterly review"\ntype #1 "Annual review"\ndone "Written"', 'done "Written"');
        const draft = { ...button, name: "Draft", role: "AXTextField" };
        let actions = 0;
        send.mockImplementation(async cmd => cmd.op === "list"
          ? { ok: true, list: { app: "Notepad", pid: 33, window: "Draft", foreground: true, elements: [draft] } }
          : { ok: true, verified: ++actions === 2 || verified });
        const result = runWindowsTask("Update the draft", task);
        await vi.runAllTimersAsync();
        expect(await result).toMatchObject({ feedback: verified ? "verified" : "unverified", turns: verified ? 2 : 1 });
        expect(actions).toBe(verified ? 2 : 1);
        expect(task.checkCompletion).toHaveBeenCalledTimes(verified ? 1 : 0);
        expect(task.confirm).toHaveBeenCalledTimes(actions);
        expect(task.log).toHaveBeenCalledWith("windows.action", expect.objectContaining({ kind: "type", ok: true, verified }));
        expect(JSON.stringify(vi.mocked(task.log).mock.calls)).not.toMatch(/Quarterly|Annual|Draft/);
      }
    } finally { vi.useRealTimers(); }
  });

  it("stops on refusal without executing the queued command or trusting done", async () => {
    const { task, send, stream } = scenario('press #1\nopen "Word"\ndone "Sent"');
    send.mockResolvedValueOnce({ ok: true, list: { app: "Edge", pid: 123, window: "Inbox", elements: [button] } })
      .mockResolvedValueOnce({ ok: false, refused: "unsupported control" });
    const result = await runWindowsTask("Send my reply", task);
    expect(result).toMatchObject({ status: "failed", feedback: "failed", text: expect.stringContaining("不支持") });
    expect(task.log).toHaveBeenCalledWith("windows.action", { kind: "press", ok: false, verified: false, reason: "unsupported", ms: expect.any(Number) });
    expect(send).toHaveBeenCalledTimes(2);
    expect(stream).toHaveBeenCalledTimes(1);
  });

  it("does not confirm or operate a background target in foreground mode", async () => {
    const { task, send } = scenario("press #1");
    send.mockResolvedValueOnce({ ok: true, list: { app: "Edge", pid: 123, window: "Inbox", foreground: false, elements: [button] } });
    const result = await runWindowsTask("Send my reply", { ...task, mode: "drive" });
    expect(result).toMatchObject({ feedback: "failed", text: expect.stringContaining("前台") });
    expect(send.mock.calls).toEqual([[{ op: "list", activate: true }]]);
    expect(task.confirm).not.toHaveBeenCalled();
  });

  it("does not run anything on a declined or timed-out confirmation", async () => {
    const { task, send } = scenario('press #1\nopen "Word"');
    task.confirm = vi.fn(async () => false);
    expect(await runWindowsTask("Send my reply", task)).toMatchObject({ feedback: "cancelled" });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("does not let the planner open or switch a window under an existing grant", async () => {
    const { task, send } = scenario('open "Edge"', 'press #999\ndone "Sent"');
    const list = { app: "Edge", pid: 123, window: "Inbox", foreground: true, elements: [button] };
    send.mockImplementation(async cmd => cmd.op === "list" ? { ok: true, list } : { ok: true, verified: true });
    vi.useFakeTimers();
    try {
      const result = runWindowsTask("Open Edge and send my reply", { ...task, mode: "drive" });
      await vi.runAllTimersAsync();
      expect(await result).toMatchObject({ feedback: "failed" });
      expect(send.mock.calls.filter(([c]) => c.op !== "list")).toEqual([]);
    } finally { vi.useRealTimers(); }
  });

  it("retries only a provider read, sends an opaque control ID and shows the exact write locally", async () => {
    const { task, send } = scenario('type #2 "Project plan"');
    const field = { ...button, role: "AXTextField", name: "Title" };
    send.mockResolvedValueOnce({ ok: false, refused: "provider" })
      .mockResolvedValueOnce({ ok: true, list: { app: "Edge", pid: 123, window: "Form", snapshot: 4,
        elements: [{ ...field, id: "4:0" }, { ...field, id: "4:1" }] } });
    await runWindowsTask("Enter title", task);
    expect(task.confirm).toHaveBeenCalledWith(expect.stringContaining("Project plan"), expect.any(String));
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ snapshot: 4, steps: [{ press: "4:1" }, { type: "Project plan", replace: true }] }));
    expect(send).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(vi.mocked(task.log).mock.calls)).not.toMatch(/Project plan|Title|Form/);
  });

  it.each(["changed", "empty", "provider", "permission", "protected", "timeout"])("offers fallback only on safe read failures: %s", async reason => {
    const { task, send, stream } = scenario("press #1");
    send.mockResolvedValue(reason === "empty" ? { ok: true, list: { app: "Edge", window: "Inbox", pid: 3, elements: [] } } : { ok: false, refused: reason });
    const result = await runWindowsTask("Send", task);
    expect(result).toMatchObject({ status: "failed", feedback: "failed" });
    const retryable = reason === "empty" || reason === "provider";
    expect(result.fallback).toBe(retryable ? reason : undefined);
    expect(task.log).toHaveBeenCalledWith("windows.read", expect.objectContaining({ reason: reason === "permission" ? "protected" : reason }));
    expect(stream).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(retryable ? 2 : 1);
  });

  it("offers review on a missing target, no supported step or planning limit without executing any action", async () => {
    const missing = displayScenario();
    expect((await runWindowsTask("Switch to Word", missing.task)).fallback).toBe("noWindow");
    expect(missing.actions()).toEqual([]);
    for (const [line, reason] of [['handoff "unavailable"', "noStep"], ['note "Waiting"', "limit"]] as const) {
      const { task, actions } = displayScenario(...Array(12).fill(line));
      const result = await runWindowsTask("Export project notes to PDF", task);
      expect(result.fallback).toBe(reason);
      expect(result.text).not.toContain("unavailable");
      expect(actions()).toEqual([]);
    }
  });

  it("never offers a second executor after an attempted action, even selection, cancellation or an uncertain reply", async () => {
    for (const step of ['open "use W2"', 'open "switch W2"', 'open "left W2"']) {
      const { task, actions } = displayScenario(step, 'handoff "unavailable"');
      expect(await runWindowsTask("Export project notes", task)).toMatchObject({ actionSent: true, fallback: undefined });
      expect(actions()).toHaveLength(1);
    }
    const resumed = displayScenario('handoff "unavailable"');
    expect((await runWindowsTask("Continue", { ...resumed.task, priorAction: true })).fallback).toBeUndefined();
    const rejected = scenario("press #1");
    rejected.task.confirm = vi.fn(async () => false);
    expect(await runWindowsTask("Click Send", rejected.task)).toMatchObject({ feedback: "cancelled", fallback: undefined });
    for (const reply of [{ ok: false, refused: "provider" }, { ok: true, verified: false }]) {
      const setup = displayScenario('open "switch W2"');
      const original = setup.send.getMockImplementation()!;
      setup.send.mockImplementation(async cmd => cmd.op === "list" ? original(cmd) : reply);
      expect(await runWindowsTask("Switch to Edge", setup.task)).toMatchObject({ actionSent: true, fallback: undefined });
    }
  });

  it("does not convert parsing failures or arbitrary planner instructions into Codex work", async () => {
    const rejected = scenario("press #999", "press #999");
    expect(await runWindowsTask("Show current page", rejected.task)).toMatchObject({ status: "failed", fallback: undefined });
    const { task } = scenario('handoff "Review the project"');
    expect(await runWindowsTask("Review the project", task)).toMatchObject({ status: "failed", feedback: "refused", fallback: undefined });
  });

  it("narrows Office requests to literal data for new unsaved documents", () => {
    const excel = { app: "Excel", title: "Sales", labels: ["Q1", "Q2"], values: [240, 280], growth: true, chart: true };
    expect(officeRequest(JSON.stringify({ ...excel, path: "existing.xlsx" }))).toEqual(excel);
    expect(officeRequest('{"app":"Word","text":"Quarterly review","macro":"ignored"}')).toEqual({ app: "Word", text: "Quarterly review" });
    for (const changes of [{ labels: ["Q1"] }, { title: " =A1" }, { labels: ["@SUM(1)", "Q2"] }, { values: [1, "2"] }, { app: "PowerShell" }]) {
      expect(officeRequest(JSON.stringify({ ...excel, ...changes }))).toBeNull();
    }
    expect(officeRequest("{")).toBeNull();
  });
});
