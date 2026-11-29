import type { Note, Page, Stroke } from "../lib/notebooks";

export function stroke(points: Array<[number, number]>, id = crypto.randomUUID()): Stroke {
  return { id, tool: "pen", color: "#24332d", width: 4, points: points.map(([x, y]) => ({ x, y })) };
}

export function page(strokes: Stroke[] = [], id = crypto.randomUUID()): Page {
  return { id, strokes, textBoxes: [] };
}

export function note(overrides: Partial<Note> = {}): Note {
  return {
    id: crypto.randomUUID(), name: "Calculus", folderId: null, paper: "lined", paperSpacing: 2,
    pages: [page()], tags: [], bookmarked: false, studyItems: [], createdAt: 1, updatedAt: 1, ...overrides,
  };
}
