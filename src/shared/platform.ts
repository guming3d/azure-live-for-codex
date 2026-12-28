export function capabilitiesFor(platform: NodeJS.Platform) {
  const windows = platform === "win32";
  return {
    windows,
    skydive: true,
    desktopSharing: true,
    systemPicker: !windows,
  } as const;
}

export const WINDOWS_SHORTCUTS = ["Control+Alt+Space", "Control+Shift+Space", "Control+Alt+S"] as const;

export function folderName(cwd: string, windows: boolean): string {
  return cwd.split(windows ? /[\\/]/ : "/").filter(Boolean).pop() ?? cwd;
}
