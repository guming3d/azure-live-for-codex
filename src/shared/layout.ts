// How the shared screen and the camera share the one video GPT-Live receives (owner, 2026-12-30: all three, by voice
// and by a button; picture-in-picture by default). The mixer draws them; this decides which and where.

/** pip: the main source fills the frame, the other is a small window bottom right. side: screen left, camera right.
 *  single: only the main source. */
export type VideoLayout = "pip" | "side" | "single";
export type VideoMain = "screen" | "camera";
export interface LayoutState { layout: VideoLayout; main: VideoMain }

export const DEFAULT_LAYOUT: LayoutState = { layout: "pip", main: "screen" };

export function cameraOnly(state?: LayoutState) {
  return state?.layout === "single" && state.main === "camera";
}

/** The button's order: picture-in-picture, swapped, side by side, the screen alone, the camera alone. */
const CYCLE: LayoutState[] = [
  { layout: "pip", main: "screen" },
  { layout: "pip", main: "camera" },
  { layout: "side", main: "screen" },
  { layout: "single", main: "screen" },
  { layout: "single", main: "camera" },
];
export function nextLayout(s: LayoutState): LayoutState {
  const i = CYCLE.findIndex((c) => c.layout === s.layout && c.main === s.main);
  return CYCLE[(i + 1) % CYCLE.length]!;
}

/** A spoken or typed command that is only a layout change ("并排", "看摄像头", "swap"), else null. The whole sentence
 *  must be the command: "看屏幕上这个报错" is a question about the screen, not "look at the screen". */
export function parseLayout(text: string, now: LayoutState): LayoutState | null {
  const t = text.toLowerCase().replace(/[\s,.!?;:，。！？；：、"'“”‘’]/g, "").replace(/^(请|帮我|麻烦)/, "").replace(/(吧|一下|好吗|呀|啊)$/, "");
  if (/^(画中画|小窗(模式)?|pictureinpicture|pip)$/.test(t)) return { layout: "pip", main: now.main };
  if (/^((左右)?并排(显示)?|分屏|sidebyside)$/.test(t)) return { layout: "side", main: "screen" };
  if (/^(对调|互换|换过来|换一换|swap|swapthem)$/.test(t)) return { layout: now.layout === "side" ? "pip" : now.layout, main: now.main === "screen" ? "camera" : "screen" };
  if (/^(只看|只共享|只要)(屏幕|桌面|画面)$|^(screenonly|justthescreen|onlythescreen)$/.test(t)) return { layout: "single", main: "screen" };
  if (/^(只看|只共享|只要)(摄像头|镜头|我)$|^(cameraonly|justthecamera|onlythecamera)$/.test(t)) return { layout: "single", main: "camera" };
  if (/^(看|看看)?(摄像头|镜头|我手里(这个|的东西)?)$|^(lookatthecamera|lookatme)$/.test(t)) return { layout: now.layout === "single" ? "single" : "pip", main: "camera" };
  if (/^(看|看看)(屏幕|桌面)$|^(lookatthescreen)$/.test(t)) return { layout: now.layout === "single" ? "single" : "pip", main: "screen" };
  return null;
}

/** One line for GPT-Live about what is where in the picture now, so it knows the screen from the camera. */
export function layoutNote(s: LayoutState, camera: boolean, screen: boolean, zh: boolean): string {
  if (!camera || !screen) return "";
  const en = s.layout === "pip"
    ? (s.main === "screen" ? "The picture is the user's screen; the small window at the bottom right is their camera." : "The picture is the user's camera; the small window at the bottom right is their screen.")
    : s.layout === "side" ? "The left half of the picture is the user's screen, the right half their camera."
    : s.main === "screen" ? "The picture is the user's screen only." : "The picture is the user's camera only.";
  const cn = s.layout === "pip"
    ? (s.main === "screen" ? "画面是用户的屏幕，右下角的小窗是用户的摄像头。" : "画面是用户的摄像头，右下角的小窗是用户的屏幕。")
    : s.layout === "side" ? "画面左半边是用户的屏幕，右半边是用户的摄像头。"
    : s.main === "screen" ? "画面只有用户的屏幕。" : "画面只有用户的摄像头。";
  return zh ? cn : en;
}

/** The layout's name, for the button's tooltip. */
export function layoutName(s: { layout: string; main: string }, zh: boolean): string {
  const key = `${s.layout}/${s.main}`;
  const names: Record<string, [string, string]> = {
    "pip/screen": ["画中画：屏幕为主", "Picture-in-picture: the screen"],
    "pip/camera": ["画中画：摄像头为主", "Picture-in-picture: the camera"],
    "side/screen": ["并排", "Side by side"],
    "side/camera": ["并排", "Side by side"],
    "single/screen": ["只看屏幕", "The screen only"],
    "single/camera": ["只看摄像头", "The camera only"],
  };
  const n = names[key] ?? names["pip/screen"]!;
  return zh ? n[0] : n[1];
}

/** The icon and the short name the button shows for a layout. */
export function layoutBadge(s: { layout: string; main: string }, zh: boolean): { icon: string; label: string } {
  const key = `${s.layout}/${s.main}`;
  const m: Record<string, [string, string, string]> = {
    "pip/screen": ["layout", "画中画·屏幕", "PiP · screen"],
    "pip/camera": ["layout-pip-camera", "画中画·摄像头", "PiP · camera"],
    "side/screen": ["layout-side", "并排", "Side by side"],
    "side/camera": ["layout-side", "并排", "Side by side"],
    "single/screen": ["monitor", "只看屏幕", "Screen only"],
    "single/camera": ["camera", "只看摄像头", "Camera only"],
  };
  const v = m[key] ?? m["pip/screen"]!;
  return { icon: v[0], label: zh ? v[1] : v[2] };
}
