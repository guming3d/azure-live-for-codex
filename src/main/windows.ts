import { readFileSync, statSync } from "node:fs";
import { basename, dirname, join, win32 } from "node:path";
import { parseEnv } from "node:util";
import type { Settings } from "../shared/types";
import { tr } from "../shared/i18n";
import { WINDOWS_SHORTCUTS } from "../shared/platform";

function isFile(file: string): boolean {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

/** Read only the Azure key, never a selected project's .env or the launcher's working directory. */
export function windowsFileKey(appDir: string, keyEnv: string, env: NodeJS.ProcessEnv): string | null {
  if (keyEnv !== "AZURE_OPENAI_API_KEY" || env[keyEnv]) return null;
  try {
    let file = join(appDir, ".env");
    // A local Forge build runs from <checkout>\out\<app>-win32-x64.
    const parent = dirname(appDir);
    if (!isFile(file) && basename(parent) === "out") {
      const root = dirname(parent);
      const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
      if (pkg.name !== "azure-live-for-codex") return null;
      file = join(root, ".env");
    }
    return parseEnv(readFileSync(file, "utf8"))[keyEnv]?.trim() || null;
  } catch {
    return null;
  }
}

/** Launch native CLI executables directly; never pass a path from Settings to a command shell. */
export function findWindowsCli(name: string, override: string, envPath: string | undefined, exists = isFile): string | null {
  const usable = (p: string) => win32.isAbsolute(p) && /\.exe$/i.test(p) && exists(p);
  if (override) return usable(override) ? override : null;
  for (const entry of (envPath ?? "").split(win32.delimiter)) {
    const dir = entry.trim().replace(/^"(.*)"$/, "$1");
    if (!win32.isAbsolute(dir)) continue;
    const candidate = win32.join(dir, `${name}.exe`);
    if (usable(candidate)) return candidate;
  }
  return null;
}

export function windowsSettings(settings: Settings): Settings {
  return {
    ...settings, allowComputerUse: false, skydiveDirectClick: false, maskPasswordApps: false, backend: "codex",
    windowsControl: settings.windowsControl === "ask" ? "ask" : "never",
    skydiveShortcut: WINDOWS_SHORTCUTS.find((s) => s === settings.skydiveShortcut) ?? WINDOWS_SHORTCUTS[0],
    skydiveRealtimeModel: "",
    skydiveActMode: (["background", "drive", "dryRun", "guide"] as const).find((m) => m === settings.skydiveActMode) ?? "background",
  };
}

export function windowsSetupProblems(foundCli: boolean, foundConfig: boolean, missingKey: string | null): string[] {
  const problems: string[] = [];
  if (!foundCli) problems.push(tr("找不到 codex.exe。请安装 Windows 版 Codex CLI，或在设置里填写 codex.exe 的完整路径。", "Install the native Windows Codex CLI or set the full path to codex.exe in Settings."));
  if (!foundConfig) problems.push(tr("未找到 Codex 配置。请在 %USERPROFILE%\\.codex 或 CODEX_HOME 下的 config.toml 中配置 Azure provider。", "Configure an Azure provider in config.toml under %USERPROFILE%\\.codex or CODEX_HOME."));
  if (missingKey === "AZURE_OPENAI_API_KEY") {
    problems.push(tr(`请在 .env 文件或 Windows 用户环境变量中设置 ${missingKey}，然后重启应用。`, `Set ${missingKey} in .env or as a Windows user environment variable, then restart the app.`));
  } else if (missingKey) {
    problems.push(tr(`请设置 Windows 用户环境变量 ${missingKey}，然后重新启动应用。`, `Set the Windows user environment variable ${missingKey}, then restart the app.`));
  }
  return problems;
}
