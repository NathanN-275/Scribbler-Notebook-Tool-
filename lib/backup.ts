import { announceLibraryChange, defaultEditorSettings, openDatabase, paperTypes, stampRevision, type EditorSettings, type Folder, type Library, type Note, type Page } from "./notebooks";

export type BackupPage = Omit<Page, "background"> & { background?: string };
export type BackupNote = Omit<Note, "pages"> & { pages: BackupPage[] };
export type LibraryBackup = {
  format: "scribbler-backup";
  version: 1;
  backupId: string;
  createdAt: string;
  folders: Folder[];
  notes: BackupNote[];
  trash?: Array<{ id: string; deletedAt: number; note: BackupNote }>;
  editorSettings: EditorSettings;
};
export type RestoreChoice = "local" | "backup" | "both";
export type RestorePreview = {
  backup: LibraryBackup;
  additions: number;
  trashAdditions: number;
  exactDuplicates: number;
  exactDuplicateIds: string[];
  conflicts: Array<{ id: string; name: string }>;
};

function bytesToBase64(bytes: Uint8Array) {
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

function base64ToBytes(value: string) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

async function blobToDataUrl(blob: Blob) {
  return `data:${blob.type || "application/octet-stream"};base64,${bytesToBase64(new Uint8Array(await blob.arrayBuffer()))}`;
}

function dataUrlToBlob(value: string) {
  const match = /^data:([^;,]+)?;base64,([\s\S]*)$/.exec(value);
  if (!match) throw new Error("A page image in this backup is invalid.");
  return new Blob([base64ToBytes(match[2])], { type: match[1] || "application/octet-stream" });
}

async function encodeNote(note: Note): Promise<BackupNote> {
  return {
    ...note,
    pages: await Promise.all(note.pages.map(async ({ background, ...page }) => ({
      ...page,
      ...(background ? { background: await blobToDataUrl(background) } : {}),
    }))),
  };
}

async function decodeNote(note: BackupNote): Promise<Note> {
  return {
    ...note,
    pages: note.pages.map(({ background, ...page }) => ({
      ...page,
      ...(background ? { background: dataUrlToBlob(background) } : {}),
    })),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const isFiniteNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const isOptional = <T>(value: unknown, check: (item: unknown) => item is T) => value === undefined || check(value);

function isPoint(value: unknown) {
  return isRecord(value) && isFiniteNumber(value.x) && isFiniteNumber(value.y);
}

function isStroke(value: unknown) {
  return isRecord(value) && typeof value.id === "string" && (value.tool === "pen" || value.tool === "pencil") &&
    typeof value.color === "string" && isFiniteNumber(value.width) && Array.isArray(value.points) && value.points.every(isPoint);
}

function isTextBox(value: unknown) {
  return isRecord(value) && typeof value.id === "string" && typeof value.text === "string" &&
    [value.x, value.y, value.width, value.height].every(isFiniteNumber) &&
    isOptional(value.rotation, isFiniteNumber) && isOptional(value.textScale, isFiniteNumber);
}

function isBackupPage(value: unknown) {
  return isRecord(value) && typeof value.id === "string" && Array.isArray(value.strokes) && value.strokes.every(isStroke) &&
    Array.isArray(value.textBoxes) && value.textBoxes.every(isTextBox) && (value.background === undefined || typeof value.background === "string");
}

function isStudyItem(value: unknown) {
  return isRecord(value) && typeof value.id === "string" && (value.type === "flashcard" || value.type === "question") &&
    typeof value.pageId === "string" && typeof value.prompt === "string" && typeof value.answer === "string" && isFiniteNumber(value.createdAt);
}

/** Checks everything the editor and library read, so a damaged or hand-edited backup can't store notes that crash them. */
function isBackupNote(value: unknown) {
  return isRecord(value) && typeof value.id === "string" && typeof value.name === "string" && isFiniteNumber(value.createdAt) &&
    (value.folderId === null || value.folderId === undefined || typeof value.folderId === "string") &&
    paperTypes.includes(value.paper as Note["paper"]) && isOptional(value.paperSpacing, isFiniteNumber) && isOptional(value.updatedAt, isFiniteNumber) &&
    Array.isArray(value.pages) && value.pages.length > 0 && value.pages.every(isBackupPage) &&
    (value.tags === undefined || (Array.isArray(value.tags) && value.tags.every((tag) => typeof tag === "string"))) &&
    (value.studyItems === undefined || (Array.isArray(value.studyItems) && value.studyItems.every(isStudyItem)));
}

export function validateBackup(value: unknown): LibraryBackup {
  if (!isRecord(value) || value.format !== "scribbler-backup" || value.version !== 1 || typeof value.backupId !== "string" ||
    !Array.isArray(value.folders) || !Array.isArray(value.notes) || (value.trash !== undefined && !Array.isArray(value.trash)) || !isRecord(value.editorSettings)) {
    throw new Error("This file is not a supported Scribbler backup.");
  }
  if (!value.folders.every((item) => isRecord(item) && typeof item.id === "string" && typeof item.name === "string" && typeof item.createdAt === "number")) {
    throw new Error("A folder in this backup is invalid.");
  }
  if (!value.notes.every(isBackupNote)) {
    throw new Error("A note or page in this backup is invalid.");
  }
  if (value.trash && !value.trash.every((entry) => isRecord(entry) && typeof entry.id === "string" && isFiniteNumber(entry.deletedAt) &&
    isBackupNote(entry.note) && (entry.note as Record<string, unknown>).id === entry.id)) {
    throw new Error("A trashed note in this backup is invalid.");
  }
  const settings = { ...defaultEditorSettings, ...value.editorSettings, id: "editor" as const };
  return {
    format: "scribbler-backup",
    version: 1,
    backupId: value.backupId,
    createdAt: typeof value.createdAt === "string" ? value.createdAt : new Date().toISOString(),
    folders: value.folders as Folder[],
    notes: value.notes as BackupNote[],
    trash: (value.trash ?? []) as Array<{ id: string; deletedAt: number; note: BackupNote }>,
    editorSettings: settings,
  };
}

async function canonicalNote(note: Note | BackupNote) {
  const pageIndexes = new Map(note.pages.map((page, index) => [page.id, index]));
  const encoded = await Promise.all(note.pages.map(async ({ id: _pageId, ...page }) => {
    const { background, ...content } = page;
    return {
      ...content,
      strokes: page.strokes.map(({ id: _strokeId, ...stroke }) => stroke),
      textBoxes: page.textBoxes.map(({ id: _boxId, ...box }) => box),
      ...(background instanceof Blob ? { background: await blobToDataUrl(background) } : background ? { background } : {}),
    };
  }));
  // `revision` changes on every save, so it says nothing about whether two notes have the same content.
  const { id, restoredFromId, revision: _revision, ...content } = note as Note;
  const studyItems = (note.studyItems ?? []).map(({ id: _itemId, pageId, ...item }) => ({ ...item, pageId: `page-${pageIndexes.get(pageId) ?? pageId}` }));
  return JSON.stringify({ ...content, id: restoredFromId ?? id, tags: note.tags ?? [], bookmarked: note.bookmarked ?? false, studyItems, pages: encoded });
}

export async function createLibraryBackup(library: Library, editorSettings: EditorSettings): Promise<Blob> {
  const backup: LibraryBackup = {
    format: "scribbler-backup",
    version: 1,
    backupId: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    folders: library.folders,
    notes: await Promise.all(library.notes.map(encodeNote)),
    trash: await Promise.all(library.trash.map(async (entry) => ({ ...entry, note: await encodeNote(entry.note) }))),
    editorSettings,
  };
  return new Blob([JSON.stringify(backup)], { type: "application/vnd.scribbler.backup+json" });
}

export async function inspectLibraryBackup(file: File, library: Library): Promise<RestorePreview> {
  let decoded: unknown;
  try {
    decoded = JSON.parse(await file.text());
  } catch {
    throw new Error("Couldn’t read this file. Choose a Scribbler backup and try again.");
  }
  const backup = validateBackup(decoded);
  const currentById = new Map(library.notes.map((note) => [note.id, note]));
  const currentTrashById = new Map(library.trash.map((entry) => [entry.id, entry]));
  const conflicts: RestorePreview["conflicts"] = [];
  const exactDuplicateIds: string[] = [];
  let additions = 0;
  let exactDuplicates = 0;
  for (const note of backup.notes) {
    const existing = currentById.get(note.id);
    const archivedCopies = library.notes.filter((candidate) => candidate.restoredFromId === note.id);
    const archivedContent = await canonicalNote(note);
    let matchingCopy = false;
    for (const copy of archivedCopies) {
      if (await canonicalNote(copy) === archivedContent) { matchingCopy = true; break; }
    }
    if (matchingCopy) { exactDuplicates += 1; exactDuplicateIds.push(note.id); continue; }
    // (Restore skips every ID in exactDuplicateIds, so a copy restored earlier with "Keep both" isn't added again.)
    if (existing) {
      if (await canonicalNote(existing) === await canonicalNote(note)) { exactDuplicates += 1; exactDuplicateIds.push(note.id); }
      else conflicts.push({ id: note.id, name: note.name });
      continue;
    }
    if (currentTrashById.has(note.id)) {
      conflicts.push({ id: note.id, name: note.name });
      continue;
    }
    if (archivedCopies.length) conflicts.push({ id: note.id, name: note.name });
    else additions += 1;
  }
  const currentTrashIds = new Set(library.trash.map((entry) => entry.id));
  const trashAdditions = (backup.trash ?? []).filter((entry) => !currentTrashIds.has(entry.id) && !currentById.has(entry.id)).length;
  return { backup, additions, trashAdditions, exactDuplicates, exactDuplicateIds, conflicts };
}

function cloneWithNewIds(note: Note): Note {
  const pageIds = new Map(note.pages.map((page) => [page.id, crypto.randomUUID()]));
  return {
    ...note,
    id: crypto.randomUUID(),
    restoredFromId: note.id,
    pages: note.pages.map((page) => ({
      ...page,
      id: pageIds.get(page.id)!,
      strokes: page.strokes.map((stroke) => ({ ...stroke, id: crypto.randomUUID() })),
      textBoxes: page.textBoxes.map((box) => ({ ...box, id: crypto.randomUUID() })),
    })),
    studyItems: note.studyItems?.map((item) => ({ ...item, id: crypto.randomUUID(), pageId: pageIds.get(item.pageId) ?? item.pageId })),
  };
}

export async function restoreLibraryBackup(
  preview: RestorePreview,
  choices: Record<string, RestoreChoice>,
  restoreEditorSettings: boolean,
) {
  const imported = await Promise.all(preview.backup.notes.map(decodeNote));
  const importedTrash = await Promise.all((preview.backup.trash ?? []).map(async (entry) => ({ ...entry, note: await decodeNote(entry.note) })));
  const importedById = new Map(imported.map((note) => [note.id, note]));
  const exactIds = new Set(preview.exactDuplicateIds);
  const conflictIds = new Set(preview.conflicts.map(({ id }) => id));

  // Use the shared connection: it creates the object stores if this browser has never opened the library.
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const stores = restoreEditorSettings ? ["folders", "notes", "trash", "settings"] : ["folders", "notes", "trash"];
    const transaction = db.transaction(stores, "readwrite");
    const folderStore = transaction.objectStore("folders");
    const noteStore = transaction.objectStore("notes");
    const trashStore = transaction.objectStore("trash");
    const localFolderIds = new Set<string>();
    const localNoteIds = new Set<string>();
    const localTrashIds = new Set<string>();
    let foldersRead = false;
    let notesRead = false;
    let trashRead = false;
    const writeWhenReady = () => {
      if (!foldersRead || !notesRead || !trashRead) return;
      for (const folder of preview.backup.folders) {
        if (!localFolderIds.has(folder.id)) folderStore.put(folder);
      }
      for (const note of importedById.values()) {
        if (exactIds.has(note.id)) continue;
        if (!localNoteIds.has(note.id) && !conflictIds.has(note.id)) {
          noteStore.put(stampRevision(note));
          continue;
        }
        const choice = choices[note.id];
        if (choice === "backup") {
          noteStore.put(stampRevision(note));
          if (localTrashIds.has(note.id)) trashStore.delete(note.id);
        }
        else if (choice === "both") noteStore.put(stampRevision(cloneWithNewIds(note)));
      }
      for (const entry of importedTrash) {
        if (!localNoteIds.has(entry.id) && !importedById.has(entry.id) && !localTrashIds.has(entry.id)) {
          trashStore.put(entry);
          localTrashIds.add(entry.id);
        }
      }
      if (restoreEditorSettings) transaction.objectStore("settings").put({ ...preview.backup.editorSettings, id: "editor" });
    };
    const folderRequest = folderStore.getAllKeys();
    folderRequest.onsuccess = () => { folderRequest.result.forEach((id) => localFolderIds.add(String(id))); foldersRead = true; writeWhenReady(); };
    const noteRequest = noteStore.getAllKeys();
    noteRequest.onsuccess = () => { noteRequest.result.forEach((id) => localNoteIds.add(String(id))); notesRead = true; writeWhenReady(); };
    const trashRequest = trashStore.getAllKeys();
    trashRequest.onsuccess = () => { trashRequest.result.forEach((id) => localTrashIds.add(String(id))); trashRead = true; writeWhenReady(); };
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("Couldn’t restore this backup."));
    transaction.onabort = () => reject(transaction.error ?? new Error("Couldn’t restore this backup."));
  });
  announceLibraryChange();
}
