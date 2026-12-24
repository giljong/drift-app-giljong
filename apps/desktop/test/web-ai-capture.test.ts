import { describe, expect, it, vi } from "vitest";
vi.mock("electron", () => ({ nativeImage: {}, webContents: {} }));
import { whiteUnder } from "../electron/web-ai";

describe("whiteUnder", () => {
  it("puts white behind transparent pixels and leaves opaque ones alone", () => {
    const px = whiteUnder(Buffer.from([0, 0, 0, 0, 10, 20, 30, 255, 0, 0, 0, 128]));
    expect([...px]).toEqual([255, 255, 255, 255, 10, 20, 30, 255, 127, 127, 127, 255]);
  });
});
