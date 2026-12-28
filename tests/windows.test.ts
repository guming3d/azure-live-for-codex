import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { findWindowsCli, windowsFileKey } from "../src/main/windows";
import { WindowPicker } from "../src/main/windowPicker";
import { officeRequest, runWindowsTask, type WindowsTask } from "../src/main/skydive/windowsPlanner";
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

describe("Windows Skydive planner", () => {
  const button = { name: "Send", role: "AXButton", x: 90, y: 60, w: 24, h: 16 };
  function scenario(...turns: string[]) {
    const stop = new AbortController();
    const send = vi.fn<WindowsTask["send"]>(async (cmd) => cmd.op === "list"
      ? { ok: true, list: { app: "Edge", pid: 123, window: "Inbox", elements: [button] } }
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

  it.each(["guide", "dryRun"] as const)("only previews the next action in %s, including a proposed handoff", async (mode) => {
    for (const line of ['press #1', 'handoff "Run a project task"', 'open "Word"']) {
      const { task, send } = scenario(line);
      const result = await runWindowsTask("Show me how", { ...task, mode });
      expect(result.status).toBe("asked");
      expect(send.mock.calls).toEqual([[{ op: "list" }]]);
      expect(task.confirm).not.toHaveBeenCalled();
      expect(task.guide).toHaveBeenCalledTimes(mode === "guide" && line === "press #1" ? 1 : 0);
    }
  });

  it("checks a risky button, aborts during confirmation and drops queued work", async () => {
    const { task, stop, send } = scenario('press #1\nopen "Notepad"');
    task.confirm = vi.fn(async () => { stop.abort(); return true; });
    expect((await runWindowsTask("Send my reply", task)).status).toBe("stopped");
    expect(task.confirm).toHaveBeenCalledWith(expect.stringContaining("Send"), expect.any(String));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("runs a confirmed UIA action against the listed PID without activating the app, then rereads it", async () => {
    const { task, send, stream } = scenario("press #1", 'done "Sent"');
    vi.useFakeTimers();
    try {
      const result = runWindowsTask("Send my reply", task);
      await vi.runAllTimersAsync();
      expect(await result).toMatchObject({ status: "done", text: "Sent" });
      expect(send.mock.calls[1]?.[0]).toEqual({ op: "act", pid: 123, steps: [{ press: "Send" }], activate: false });
      expect(send.mock.calls[2]?.[0]).toEqual({ op: "list" });
      expect(stream.mock.calls[1]?.[0].text).toContain("press #1 → ok");
    } finally { vi.useRealTimers(); }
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
