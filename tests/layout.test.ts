import { describe, expect, it } from "vitest";
import { DEFAULT_LAYOUT, layoutNote, nextLayout, parseLayout } from "../src/shared/layout";

describe("video layouts (screen + camera in one picture)", () => {
  it("defaults to picture-in-picture with the screen as the main picture", () => {
    expect(DEFAULT_LAYOUT).toEqual({ layout: "pip", main: "screen" });
  });
  it("the button goes round: pip, swapped, side by side, screen only, camera only, back to pip", () => {
    let s = DEFAULT_LAYOUT;
    const seen = [s];
    for (let i = 0; i < 5; i++) seen.push((s = nextLayout(s)));
    expect(seen.map((x) => `${x.layout}/${x.main}`)).toEqual(["pip/screen", "pip/camera", "side/screen", "single/screen", "single/camera", "pip/screen"]);
  });
  it("voice: short commands, in Chinese or English", () => {
    expect(parseLayout("并排", DEFAULT_LAYOUT)).toEqual({ layout: "side", main: "screen" });
    expect(parseLayout("看摄像头。", DEFAULT_LAYOUT)).toEqual({ layout: "pip", main: "camera" });
    expect(parseLayout("对调一下", DEFAULT_LAYOUT)).toEqual({ layout: "pip", main: "camera" });
    expect(parseLayout("只看屏幕", { layout: "pip", main: "camera" })).toEqual({ layout: "single", main: "screen" });
    expect(parseLayout("Picture in picture", { layout: "side", main: "screen" })).toEqual({ layout: "pip", main: "screen" });
    expect(parseLayout("Look at the camera", DEFAULT_LAYOUT)).toEqual({ layout: "pip", main: "camera" });
  });
  it("a question about the screen is not a layout command", () => {
    expect(parseLayout("看屏幕上这个报错是什么意思", DEFAULT_LAYOUT)).toBeNull();
    expect(parseLayout("帮我把这两个文件并排放", DEFAULT_LAYOUT)).toBeNull();
    expect(parseLayout("What is on the screen?", DEFAULT_LAYOUT)).toBeNull();
  });
  it("tells GPT-Live what is where, only when both are shared", () => {
    expect(layoutNote(DEFAULT_LAYOUT, true, true, true)).toContain("右下角的小窗是用户的摄像头");
    expect(layoutNote({ layout: "side", main: "screen" }, true, true, false)).toContain("left half");
    expect(layoutNote(DEFAULT_LAYOUT, false, true, true)).toBe("");
  });
});
