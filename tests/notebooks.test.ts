import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { mergeNote, moveNoteToTrash, moveNotesToFolder, NoteMissingError, readNote, saveNote, saveNoteMerged } from "../lib/notebooks";
import { note, page, stroke } from "./fixtures";

describe("mergeNote", () => {
  it("keeps another tab's rename and folder move while applying this tab's page edits", () => {
    const base = note();
    const local = { ...base, pages: [page([stroke([[0, 0], [10, 10]])], base.pages[0].id)] };
    const stored = { ...base, name: "Calc 101", folderId: "folder-1", updatedAt: 5 };
    const merged = mergeNote(base, local, stored);
    expect(merged.name).toBe("Calc 101");
    expect(merged.folderId).toBe("folder-1");
    expect(merged.pages).toBe(local.pages);
  });

  it("lets this tab's own rename win", () => {
    const base = note();
    expect(mergeNote(base, { ...base, name: "Mine" }, { ...base, name: "Theirs" }).name).toBe("Mine");
  });

  it("takes pages from storage when only another tab drew", () => {
    const base = note();
    const stored = { ...base, pages: [page([stroke([[1, 1], [2, 2]])])] };
    expect(mergeNote(base, { ...base, bookmarked: true }, stored).pages).toBe(stored.pages);
  });

  it("merges study items item by item", () => {
    const shared = { id: "a", type: "flashcard" as const, pageId: "p", prompt: "Q", answer: "A", createdAt: 1, againCount: 0, gotItCount: 0 };
    const added = { ...shared, id: "b", prompt: "New" };
    const base = note({ studyItems: [shared] });
    const local = { ...base, studyItems: [shared, added] };
    const stored = { ...base, studyItems: [{ ...shared, gotItCount: 1 }] };
    expect(mergeNote(base, local, stored).studyItems).toEqual([{ ...shared, gotItCount: 1 }, added]);
  });
});

describe("saveNoteMerged", () => {
  let base: Awaited<ReturnType<typeof saveNote>>;
  beforeEach(async () => { base = await saveNote(note()); });

  it("writes this tab's version when nobody else saved", async () => {
    const local = { ...base, pages: [page([stroke([[0, 0], [5, 5]])], base.pages[0].id)] };
    const saved = await saveNoteMerged(base, local);
    expect(saved.pages).toBe(local.pages);
    expect(saved.revision).not.toBe(base.revision);
    expect((await readNote(base.id))!.pages[0].strokes).toHaveLength(1);
  });

  it("does not undo a folder move made in another tab", async () => {
    await moveNotesToFolder([base.id], "folder-1");
    const local = { ...base, pages: [page([stroke([[0, 0], [5, 5]])], base.pages[0].id)] };
    await saveNoteMerged(base, local);
    const stored = (await readNote(base.id))!;
    expect(stored.folderId).toBe("folder-1");
    expect(stored.pages[0].strokes).toHaveLength(1);
  });

  it("refuses to re-create a note that another tab moved to Trash", async () => {
    await moveNoteToTrash(base.id);
    const error = await saveNoteMerged(base, { ...base, name: "Edited" }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(NoteMissingError);
    expect((error as NoteMissingError).inTrash).toBe(true);
    expect(await readNote(base.id)).toBeUndefined();
  });
});
