import { describe, expect, it } from "vitest";
import { pickScreen } from "../src/shared/displays";

const s = (id: string, displayId?: string) => ({ id, name: id, kind: "screen" as const, thumbnail: "", ...(displayId ? { displayId } : {}) });

describe("pickScreen (the shared screen follows the capsule's display)", () => {
  it("picks the screen of the capsule's display", () => {
    expect(pickScreen([s("screen:1", "1"), s("screen:2", "2")], "2")?.id).toBe("screen:2");
  });
  it("falls back to the first screen when that display is not listed, or none was given", () => {
    expect(pickScreen([s("screen:1", "1"), s("screen:2", "2")], "9")?.id).toBe("screen:1");
    expect(pickScreen([s("screen:1", "1")])?.id).toBe("screen:1");
    expect(pickScreen([], "1")).toBeUndefined();
  });
});
