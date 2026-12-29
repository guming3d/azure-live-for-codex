import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { findWindowsCli, windowsFileKey } from "../src/main/windows";
import { WindowPicker } from "../src/main/windowPicker";
import { WindowsControl, type ControlScope } from "../src/main/skydive/windowsControl";
import { officeRequest, runWindowsTask, type WindowsTask } from "../src/main/skydive/windowsPlanner";
import { desktopAction, type WindowsList } from "../src/main/skydive/windowsDesktop";
import { appRequest, outlookChoice, projectDetail, windowsIntent, windowsRequest } from "../src/main/skydive/windowsAppCommands";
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

  it("parses only the Azure key without overriding the provider or importing other variables", () => {
    const root = fixture();
    const env = { PATH: "original" };
    writeFileSync(join(root, ".env"), `PATH=ignored\r\nOTHER_KEY=ignored\r\n${key}="quoted#value=" # comment\r\n`);
    expect(windowsFileKey(root, key, env)).toBe("quoted#value=");
    expect(env).toEqual({ PATH: "original" });
    expect(windowsFileKey(root, key, { [key]: "existing" })).toBeNull();
    expect(windowsFileKey(root, "OTHER_KEY", env)).toBeNull();
  });

  it("uses the checkout only for this app's local build and respects an adjacent .env", () => {
    const root = fixture();
    const appDir = join(root, "out", "Azure Live for Codex-win32-x64");
    mkdirSync(appDir, { recursive: true });
    writeFileSync(join(root, ".env"), `${key}=checkout`);
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "another-app" }));
    expect(windowsFileKey(appDir, key, {})).toBeNull();
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "azure-live-for-codex" }));
    expect(windowsFileKey(appDir, key, {})).toBe("checkout");
    writeFileSync(join(appDir, ".env"), `${key}="   "`);
    expect(windowsFileKey(appDir, key, {})).toBeNull();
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
  const request = { text: "Type the new title", delegationId: "d" };
  const targets = [{ id: "a", app: "Edge", title: "Same" }, { id: "b", app: "Edge", title: "Same" }];
  function setup() {
    const scope: ControlScope = { capture: { session: "call", display: 1, source: "screen", label: "Display 1" }, mode: "background" };
    const send = vi.fn(async (_cmd: Record<string, unknown>) => ({ ok: true, targets }));
    const revoke = vi.fn((_reason: string) => { control.invalidate(); });
    const control = new WindowsControl({ send, scope: () => scope, revoke, changed: vi.fn(), show: vi.fn(), log: vi.fn() });
    onTestFinished(() => control.invalidate());
    return { control, scope, send, revoke };
  }

  it("only discovers metadata before consent, binds the chosen duplicate once and rejects replay", async () => {
    const { control, send } = setup();
    await control.ask(request);
    const id = control.prompt!.id;
    await control.ask({ ...request, text: "yes" });
    await control.decide({ id: "stale", choice: "session", target: "a" });
    expect(send.mock.calls).toEqual([[{ op: "discover", scope: id, mode: "background" }]]);
    const choice = { id, choice: "once", target: "b" } as const;
    expect(await Promise.all([control.decide(choice), control.decide(choice)])).toEqual([request, undefined]);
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

describe("Windows request routing", () => {
  it("recognizes coding delegation and its follow-ups without treating a desktop command as an amendment", () => {
    expect(windowsRequest("帮我创建一个编程的任务发给Codex")).toEqual({ kind: "project", needsDetails: true });
    expect(windowsRequest("Give Codex a coding task")).toEqual({ kind: "project", needsDetails: true });
    expect(windowsRequest("请把这个编程任务交给 Codex：用 Python 递归计算 1 到 100 的和。")).toEqual({ kind: "project", needsDetails: false });
    expect(windowsRequest("Ask Codex to review the project")).toEqual({ kind: "project", needsDetails: false });
    for (const fragment of ["就写一个递归的程序就行,很简单", "就用Python吧", ",然后从1到100", "Use Python"]) expect(projectDetail(fragment)).toBe(true);
    for (const unrelated of ["对", "切换到 Edge", "然后打开 Edge", "Open File Explorer", "怎么打开项目？"]) expect(projectDetail(unrelated)).toBe(false);
  });

  it("keeps edition choices separate from standalone requests and preserves switch vs open", () => {
    expect(appRequest("新版")).toBeUndefined();
    expect(outlookChoice("新版。", "open")).toEqual({ kind: "open", name: "new Outlook" });
    expect(outlookChoice("Classic", "switch")).toEqual({ kind: "switch", name: "classic Outlook" });
    expect(outlookChoice("新版，然后发邮件", "open")).toBeUndefined();
    expect(windowsRequest("你能确认你和Codex的连接是好的吗,帮我通过Codex打开一下Terminal").kind).toBe("terminal");
    expect(windowsRequest("Is Codex connected?").kind).toBe("status");
  });

  it("allows a Codex proposal only for the original, complete, locally recognized app action", () => {
    const r = windowsRequest("你通过Codex来让我打开Outlook嘛");
    expect(r).toEqual({ kind: "assisted", app: { kind: "open", name: "Outlook" } });
    if (r.kind !== "assisted") throw Error("Expected an app proposal");
    expect(matchesProposal('{"command":"open Outlook"}', r.app)).toBe(true);
    for (const reply of ['{"command":"open new Outlook"}', '{"command":"switch to Outlook"}', '{"command":"open Edge"}',
      '{"command":"open Outlook","then":"send"}', '{"command":"open Outlook and read mail"}', "open Outlook"])
      expect(matchesProposal(reply, r.app)).toBe(false);
    expect(matchesProposal('{"command":"put Excel and Edge side by side"}', { kind: "pair", left: "Edge", right: "Excel" })).toBe(false);
    expect(windowsRequest("Use Codex to open Outlook and read my messages").kind).toBe("outlookOnly");
    expect(windowsRequest("Use Codex to open Edge --new-window").kind).toBe("unsupportedCodex");
    expect(windowsRequest("Don't open Edge via Codex").kind).toBe("conversation");
    expect(appRequest("操作一下 Excel，把 Edge 放到最前面")).toBeUndefined();
  });

  it.each([
    "What kind of action you can take", "So you cannot controlling the mouse Mm my desktop",
    "I do not see Outlook open, but see some terminal commands opening", ", Excel",
    "How do I open Edge?", "Don't open Excel", "你能操作鼠标吗？", "怎么打开 Outlook？",
  ])("keeps conversation or a fragment out of the desktop queue: %s", text => {
    expect(windowsIntent(text)).toBe("conversation");
  });

  it("does not reduce a compound task, mail operation, file or shell argument to an app command", () => {
    expect(windowsIntent("Open the Data Sorted Enriched Excel file")).toBe("workbook");
    expect(windowsIntent("打开销售报表.xlsx")).toBe("workbook");
    expect(windowsIntent("Open Outlook and read my messages")).toBe("outlookOnly");
    for (const text of ["Open Edge --new-window", "Open cmd.exe", "Open Excel and delete rows", "打开 Edge，然后输入网址"])
      expect(appRequest(text)).toBeUndefined();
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

  it.each(["How about switching to the Edge browser", "Open Microsoft Edge.", "切换到 Edge 浏览器", "让你帮我操作一下Edge吧,把Edge放到最前面", "Bring Edge to the front"])(
    "switches using the current window ID without consulting the planner: %s", async text => {
      const { task, stream, actions } = displayScenario('open "Start"');
      expect(await runWindowsTask(text, task)).toMatchObject({ feedback: "verified", turns: 0 });
      expect(actions()).toEqual([{ op: "desktop", action: "switch", target: "W2", snapshot: 1, windowOnly: true }]);
      expect(stream).not.toHaveBeenCalled();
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
    expect(await runWindowsTask(text, ambiguous.task)).toMatchObject({ reason: "ambiguous" });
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
      expect(send.mock.calls).toEqual([[{ op: "list", activate: false }]]);
      expect(result.feedback).toBeNull();
      expect(task.confirm).not.toHaveBeenCalled();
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
    expect(await runWindowsTask("Send my reply", task)).toMatchObject({ feedback: "noAction", text: "" });
    expect(send).toHaveBeenCalledTimes(1);
    const question = scenario('say "Inbox"');
    expect(await runWindowsTask("Which page?", question.task)).toMatchObject({ feedback: null, status: "asked", text: "Inbox" });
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
    expect(task.log).toHaveBeenCalledWith("windows.action", { kind: "press", ok: false, verified: false, reason: "unsupported" });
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

  it.each(["changed", "empty", "protected", "timeout"])("reports %s without planning, screenshots or fallback", async reason => {
    const { task, send, stream } = scenario("press #1");
    send.mockResolvedValue(reason === "empty" ? { ok: true, list: { app: "Edge", window: "Inbox", pid: 3, elements: [] } } : { ok: false, refused: reason });
    expect(await runWindowsTask("Send", task)).toMatchObject({ status: "failed", feedback: "failed" });
    expect(task.log).toHaveBeenCalledWith("windows.read", expect.objectContaining({ reason }));
    expect(stream).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(reason === "empty" ? 2 : 1);
  });

  it("does not convert parsing failures into Codex work", async () => {
    const rejected = scenario("press #999", "press #999");
    expect((await runWindowsTask("Show current page", rejected.task)).status).toBe("failed");
    const { task } = scenario('handoff "Review the project"');
    expect((await runWindowsTask("Review the project", task)).status).toBe("handoff");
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
