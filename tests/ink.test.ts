import { describe, expect, it } from "vitest";
import { caughtByLasso, eraseStrokePoints, hitsStroke } from "../lib/ink";
import { shapePoints } from "../lib/shapes";
import { stroke } from "./fixtures";

describe("hitsStroke", () => {
  it("detects an eraser path that crosses a stroke", () => {
    const line = stroke([[0, 50], [100, 50]]);
    expect(hitsStroke(line, { x: 50, y: 0 }, { x: 50, y: 100 }, 1)).toBe(true);
    expect(hitsStroke(line, { x: 200, y: 0 }, { x: 200, y: 100 }, 1)).toBe(false);
  });
});

describe("eraseStrokePoints", () => {
  it("splits a stroke where the eraser passes through the middle", () => {
    const line = stroke([[0, 50], [100, 50]]);
    const pieces = eraseStrokePoints(line, { x: 50, y: 0 }, { x: 50, y: 100 }, 5);
    expect(pieces).toHaveLength(2);
    expect(pieces![0].id).toBe(line.id);
    expect(pieces![0].points.at(-1)!.x).toBeLessThan(50);
    expect(pieces![1].points[0].x).toBeGreaterThan(50);
  });

  it("leaves a stroke the eraser misses untouched", () => {
    expect(eraseStrokePoints(stroke([[0, 50], [100, 50]]), { x: 0, y: 500 }, { x: 100, y: 500 }, 5)).toBeUndefined();
  });

  it("removes a dot entirely", () => {
    expect(eraseStrokePoints(stroke([[10, 10]]), { x: 10, y: 10 }, { x: 10, y: 10 }, 5)).toEqual([]);
  });
});

describe("caughtByLasso", () => {
  const square = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }];
  it("selects strokes inside or crossing the lasso", () => {
    expect(caughtByLasso(stroke([[40, 40], [60, 60]]), square)).toBe(true);
    expect(caughtByLasso(stroke([[50, 50], [300, 50]]), square)).toBe(true);
    expect(caughtByLasso(stroke([[200, 200], [300, 300]]), square)).toBe(false);
  });
});

describe("shapePoints", () => {
  it("closes rectangles and ignores tiny drags", () => {
    const points = shapePoints("rectangle", { x: 10, y: 10 }, { x: 50, y: 30 });
    expect(points).toHaveLength(5);
    expect(points[0]).toEqual(points[4]);
    expect(shapePoints("line", { x: 10, y: 10 }, { x: 11, y: 10 })).toEqual([]);
  });

  it("keeps circles on the page", () => {
    const points = shapePoints("circle", { x: 20, y: 500 }, { x: 300, y: 500 });
    expect(Math.min(...points.map((point) => point.x))).toBeGreaterThanOrEqual(-1e-9);
  });
});
