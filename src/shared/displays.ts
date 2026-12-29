import type { CaptureSource } from "./types";

/** The screen to share: the one on the display the capsule is on, else the first one (SkyLive, 2026-12-29). */
export function pickScreen(screens: CaptureSource[], displayId?: string): CaptureSource | undefined {
  return screens.find((s) => displayId !== undefined && s.displayId === displayId) ?? screens[0];
}
