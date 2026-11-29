import { describe, expect, it } from "vitest";
import type { TextBox } from "../lib/notebooks";
import { resizeTextBox, textBoxCorners } from "../lib/selection";

const box = (overrides: Partial<TextBox> = {}): TextBox => ({ id: "t", x: 100, y: 100, width: 200, height: 80, text: "hi", ...overrides });
const min = { width: 40, height: 37 };
const max = { width: 800, height: 1040 };

describe("resizeTextBox", () => {
  it("widens from the right edge without moving the top-left corner", () => {
    expect(resizeTextBox(box(), "e", { x: 50, y: 30 }, min, max)).toEqual({ x: 100, y: 100, width: 250, height: 80 });
  });

  it("grows both ways from the corner", () => {
    expect(resizeTextBox(box(), "se", { x: -20, y: 40 }, min, max)).toEqual({ x: 100, y: 100, width: 180, height: 120 });
  });

  it("stops at the minimum and maximum sizes", () => {
    expect(resizeTextBox(box(), "se", { x: -500, y: -500 }, min, max)).toMatchObject({ width: 40, height: 37 });
    expect(resizeTextBox(box(), "e", { x: 5000, y: 0 }, min, max).width).toBe(800);
  });

  it("follows a rotated box's own axes and keeps its top-left corner in place", () => {
    const rotated = box({ rotation: Math.PI / 2 });
    // Rotated a quarter turn, the box's width runs down the page.
    const resized = resizeTextBox(rotated, "e", { x: 0, y: 60 }, min, max);
    expect(resized.width).toBeCloseTo(260);
    expect(resized.height).toBeCloseTo(80);
    const [before] = textBoxCorners(rotated);
    const [after] = textBoxCorners({ ...rotated, ...resized });
    expect(after.x).toBeCloseTo(before.x);
    expect(after.y).toBeCloseTo(before.y);
  });
});
