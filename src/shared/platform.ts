export function capabilitiesFor(platform: NodeJS.Platform) {
  const windows = platform === "win32";
  return {
    windows,
    skydive: !windows,
    desktopSharing: !windows,
    systemPicker: !windows,
  } as const;
}

export function folderName(cwd: string, windows: boolean): string {
  return cwd.split(windows ? /[\\/]/ : "/").filter(Boolean).pop() ?? cwd;
}
