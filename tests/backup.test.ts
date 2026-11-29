import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { createLibraryBackup, inspectLibraryBackup, restoreLibraryBackup, validateBackup } from "../lib/backup";
import { defaultEditorSettings, moveNoteToTrash, readLibrary, saveNote, type Library } from "../lib/notebooks";
import { note, page, stroke } from "./fixtures";

async function backupFile(library: Library) {
  const blob = await createLibraryBackup(library, defaultEditorSettings);
  return new File([await blob.text()], "backup.scribbler");
}

describe("validateBackup", () => {
  const valid = () => ({
    format: "scribbler-backup", version: 1, backupId: "b", createdAt: "", folders: [], trash: [],
    editorSettings: {}, notes: [note({ pages: [page([stroke([[0, 0], [5, 5]])])] })],
  });

  it("accepts a well-formed backup", () => {
    expect(() => validateBackup(JSON.parse(JSON.stringify(valid())))).not.toThrow();
  });

  it("rejects strokes that would crash the editor", () => {
    const broken = valid();
    (broken.notes[0].pages[0].strokes[0] as unknown as { points: unknown }).points = "nope";
    expect(() => validateBackup(broken)).toThrow(/invalid/);
  });

  it("rejects trashed notes with malformed pages", () => {
    const broken = { ...valid(), trash: [{ id: "t", deletedAt: 1, note: { id: "t", name: "x", pages: [{ id: "p" }] } }] };
    expect(() => validateBackup(broken)).toThrow(/trashed note/);
  });
});

describe("restoreLibraryBackup", () => {
  it("doesn't re-add a note it reports as already restored", async () => {
    const original = await saveNote(note({ name: "Physics" }));
    const file = await backupFile({ folders: [], notes: [original], trash: [] });

    // Change the local copy so restoring is a conflict, then keep both versions.
    await saveNote({ ...original, name: "Physics (edited)" });
    let preview = await inspectLibraryBackup(file, await readLibrary());
    expect(preview.conflicts.map(({ id }) => id)).toEqual([original.id]);
    await restoreLibraryBackup(preview, { [original.id]: "both" }, false);

    // Trash the original, then restore the same backup again.
    await moveNoteToTrash(original.id);
    preview = await inspectLibraryBackup(file, await readLibrary());
    expect(preview.exactDuplicateIds).toContain(original.id);
    await restoreLibraryBackup(preview, {}, false);

    const library = await readLibrary();
    expect(library.notes.filter((item) => item.id === original.id)).toHaveLength(0);
    expect(library.trash.map((entry) => entry.id)).toContain(original.id);
  });
});
