import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { findWindowsCli, windowsFileKey } from "../src/main/windows";
import { WindowPicker } from "../src/main/windowPicker";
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

describe("Windows window-only sharing", () => {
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
});
