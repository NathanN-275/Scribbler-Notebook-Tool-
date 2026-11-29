import { standardPaperSpacing } from "./paper";

export const paperTypes = ["plain", "lined", "graph", "dotted"] as const;
export type PaperType = (typeof paperTypes)[number];
export type Point = { x: number; y: number };
export type Stroke = {
  id: string;
  tool: "pen" | "pencil";
  color: string;
  width: number;
  points: Point[];
};
export type TextBox = {
  id: string; x: number; y: number; width: number; height: number; text: string;
  rotation?: number;
  textScale?: number;
};
export type Page = { id: string; strokes: Stroke[]; textBoxes: TextBox[]; background?: Blob };
export type StudyItem = {
  id: string;
  type: "flashcard" | "question";
  pageId: string;
  prompt: string;
  answer: string;
  createdAt: number;
  againCount?: number;
  gotItCount?: number;
  lastReviewedAt?: number;
};
export type Note = {
  id: string;
  restoredFromId?: string;
  name: string;
  folderId: string | null;
  paper: PaperType;
  paperSpacing: number;
  pages: Page[];
  tags?: string[];
  bookmarked?: boolean;
  studyItems?: StudyItem[];
  createdAt: number;
  updatedAt: number;
  /** Changes on every write, so a tab can tell whether anyone else saved since it last read the note. */
  revision?: string;
};
export type Folder = { id: string; name: string; createdAt: number };
export type DeletedNote = { id: string; deletedAt: number; note: Note };
export type Library = { folders: Folder[]; notes: Note[]; trash: DeletedNote[] };
export type EraserMode = "stroke" | "point";
export type EditorSettings = {
  id: "editor";
  customColors: string[];
  hiddenDefaultColors: string[];
  penWidth: number;
  pencilWidth: number;
  eraserRadius: number;
  eraserMode: EraserMode;
};

export const defaultEditorSettings: EditorSettings = {
  id: "editor", customColors: [], hiddenDefaultColors: [], penWidth: 4, pencilWidth: 2, eraserRadius: 16, eraserMode: "stroke",
};

export function storageFailureMessage(error: unknown, action: string) {
  const name = error && typeof error === "object" && "name" in error ? String(error.name) : "";
  if (name === "QuotaExceededError") {
    return `Browser storage is full, so Scribbler couldn’t ${action}. Create a backup, remove notes or imported pages you no longer need, then retry.`;
  }
  if (["SecurityError", "InvalidStateError", "NotAllowedError"].includes(name)) {
    return `Browser storage is unavailable, so Scribbler couldn’t ${action}. Allow this site to use local storage, then retry.`;
  }
  return `Scribbler couldn’t ${action} in this browser. Keep this tab open and retry; if it continues, create a backup before changing site data.`;
}

function normalizeNote(note: Note): Note {
  return {
    ...note,
    paperSpacing: note.paperSpacing ?? standardPaperSpacing,
    updatedAt: note.updatedAt ?? note.createdAt,
    pages: note.pages.map((page) => ({ ...page, textBoxes: page.textBoxes ?? [] })),
    tags: Array.isArray(note.tags) ? [...new Set(note.tags.filter((tag) => typeof tag === "string" && tag.trim()).map((tag) => tag.trim()))] : [],
    bookmarked: note.bookmarked === true,
    studyItems: Array.isArray(note.studyItems) ? note.studyItems.map((item) => ({ againCount: 0, gotItCount: 0, ...item })) : [],
  };
}

/** Marks a note as a new stored version. Call on every write to the notes store. */
export function stampRevision<T extends Note>(note: T): T {
  return { ...note, revision: crypto.randomUUID() };
}

let connection: Promise<IDBDatabase> | undefined;

/** Thrown when a note being saved no longer exists, usually because another tab moved it to Trash. */
export class NoteMissingError extends Error {
  constructor(readonly inTrash: boolean) {
    super(inTrash ? "This note was moved to Trash." : "This note no longer exists in this browser.");
    this.name = "NoteMissingError";
  }
}

const changeChannelName = "scribbler-library";
let changeChannel: BroadcastChannel | null | undefined;

function channel() {
  if (changeChannel === undefined) {
    changeChannel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(changeChannelName);
  }
  return changeChannel;
}

/** Tell other tabs that these notes (or the library as a whole) changed. */
function announce(noteIds?: Iterable<string>) {
  try { channel()?.postMessage({ noteIds: noteIds ? [...noteIds] : null }); }
  catch { /* Other tabs refresh on their next read. */ }
}

/** Calls back with changed note IDs, or null when the whole library may have changed. Messages come from other tabs only. */
export function subscribeToLibraryChanges(callback: (noteIds: string[] | null) => void) {
  if (typeof BroadcastChannel === "undefined") return () => undefined;
  const listener = new BroadcastChannel(changeChannelName);
  listener.onmessage = (event: MessageEvent<{ noteIds: string[] | null }>) => callback(event.data?.noteIds ?? null);
  return () => listener.close();
}

export function openDatabase() {
  connection ??= new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open("scribbler", 3);
    open.onupgradeneeded = () => {
      const db = open.result;
      if (!db.objectStoreNames.contains("folders")) db.createObjectStore("folders", { keyPath: "id" });
      if (!db.objectStoreNames.contains("notes")) db.createObjectStore("notes", { keyPath: "id" });
      if (!db.objectStoreNames.contains("settings")) db.createObjectStore("settings", { keyPath: "id" });
      if (!db.objectStoreNames.contains("trash")) db.createObjectStore("trash", { keyPath: "id" });
    };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      db.onversionchange = () => {
        db.close();
        connection = undefined;
      };
      resolve(db);
    };
  }).catch((error) => {
    connection = undefined;
    throw error;
  });
  return connection;
}

function read<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function readLibrary(): Promise<Library> {
  const db = await openDatabase();
  const transaction = db.transaction(["folders", "notes", "trash"], "readonly");
  const [folders, notes, trash] = await Promise.all([
    read<Folder[]>(transaction.objectStore("folders").getAll()),
    read<Note[]>(transaction.objectStore("notes").getAll()),
    read<DeletedNote[]>(transaction.objectStore("trash").getAll()),
  ]);
  return {
    folders: folders.sort((a, b) => a.name.localeCompare(b.name)),
    notes: notes.map(normalizeNote).sort((a, b) => b.createdAt - a.createdAt),
    trash: trash.map((entry) => ({ ...entry, note: normalizeNote(entry.note) })).sort((a, b) => b.deletedAt - a.deletedAt),
  };
}

export async function isNoteInTrash(id: string) {
  const db = await openDatabase();
  return (await read(db.transaction("trash").objectStore("trash").getKey(id))) !== undefined;
}

export async function readNote(id: string) {
  const db = await openDatabase();
  const note = await read<Note | undefined>(db.transaction("notes").objectStore("notes").get(id));
  return note ? normalizeNote(note) : undefined;
}

async function write(store: "notes" | "folders" | "settings", item: Note | Folder | EditorSettings) {
  const db = await openDatabase();
  return new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(store, "readwrite");
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
    transaction.objectStore(store).put(item);
  });
}

/** Returns a copy of the note marked as edited now. */
export function touchNote<T extends Note>(note: T): T {
  return { ...note, updatedAt: Date.now() };
}

export async function saveNote(note: Note) {
  const stored = stampRevision(normalizeNote(note));
  await write("notes", stored);
  announce([note.id]);
  return stored;
}

function sameValue(a: unknown, b: unknown) {
  if (Object.is(a, b)) return true;
  if (a instanceof Blob || b instanceof Blob) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

function mergeStudyItems(base: StudyItem[], local: StudyItem[], stored: StudyItem[]) {
  const baseById = new Map(base.map((item) => [item.id, item]));
  const localById = new Map(local.map((item) => [item.id, item]));
  const merged = stored
    .filter((item) => !baseById.has(item.id) || localById.has(item.id))
    .map((item) => {
      const mine = localById.get(item.id);
      const original = baseById.get(item.id);
      return mine && original && !sameValue(mine, original) ? mine : item;
    });
  const storedIds = new Set(stored.map((item) => item.id));
  return [...merged, ...local.filter((item) => !baseById.has(item.id) && !storedIds.has(item.id))];
}

/**
 * Three-way merge of one note. `base` is the version this tab last read or wrote, `local` holds this tab's
 * edits, and `stored` is what is in the database now. Fields this tab changed win; everything else keeps the
 * stored value, so a rename, move, or tag change made in another tab survives this tab's next save.
 */
export function mergeNote(base: Note, local: Note, stored: Note): Note {
  const merged: Record<string, unknown> = { ...stored };
  const keys = new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(stored)]);
  for (const key of keys) {
    if (key === "id" || key === "updatedAt" || key === "studyItems") continue;
    const mine = (local as Record<string, unknown>)[key];
    const original = (base as Record<string, unknown>)[key];
    // Page edits always replace the pages array, so identity is enough and avoids serializing every stroke.
    const changed = key === "pages" ? mine !== original : !sameValue(mine, original);
    if (changed) {
      if (mine === undefined) delete merged[key];
      else merged[key] = mine;
    }
  }
  merged.studyItems = mergeStudyItems(base.studyItems ?? [], local.studyItems ?? [], stored.studyItems ?? []);
  merged.updatedAt = Math.max(local.updatedAt, stored.updatedAt);
  return merged as Note;
}

/**
 * Saves an open note without overwriting changes another tab made since `base` was read.
 * Resolves with the note as stored. Rejects with NoteMissingError instead of re-creating a deleted note.
 */
export async function saveNoteMerged(base: Note, local: Note): Promise<Note> {
  const db = await openDatabase();
  const saved = await new Promise<Note>((resolve, reject) => {
    const transaction = db.transaction(["notes", "trash"], "readwrite");
    const noteStore = transaction.objectStore("notes");
    let result: Note | undefined;
    let missing: NoteMissingError | undefined;
    const request = noteStore.get(local.id);
    request.onsuccess = () => {
      const stored = request.result as Note | undefined;
      if (stored) {
        const current = normalizeNote(stored);
        // Nobody else wrote since `base` was read, so this tab's version is the whole truth.
        const untouched = current.revision !== undefined && current.revision === base.revision;
        // Return the merged object itself (not a normalized copy) so unchanged pages keep their identity.
        result = stampRevision(untouched ? local : mergeNote(base, local, current));
        noteStore.put(normalizeNote(result));
        return;
      }
      const trashRequest = transaction.objectStore("trash").getKey(local.id);
      trashRequest.onsuccess = () => {
        missing = new NoteMissingError(trashRequest.result !== undefined);
        transaction.abort();
      };
    };
    transaction.oncomplete = () => result ? resolve(result) : reject(new Error("Couldn’t save this note."));
    transaction.onabort = () => reject(missing ?? transaction.error ?? new Error("Couldn’t save this note."));
  });
  announce([saved.id]);
  return saved;
}

export async function readEditorSettings(): Promise<EditorSettings> {
  const db = await openDatabase();
  const settings = await read<EditorSettings | undefined>(db.transaction("settings").objectStore("settings").get("editor"));
  return { ...defaultEditorSettings, ...settings };
}

export function saveEditorSettings(settings: EditorSettings) {
  return write("settings", settings);
}

export function nextUntitledNoteName(notes: Note[], date = new Date()) {
  const dateKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  const pattern = new RegExp(`^Untitled Note (\\d{3}) ${dateKey}$`);
  const next = notes.reduce((maximum, note) => Math.max(maximum, Number(pattern.exec(note.name)?.[1] ?? 0)), 0) + 1;
  return `Untitled Note ${String(next).padStart(3, "0")} ${dateKey}`;
}

export async function saveFolder(folder: Folder) {
  await write("folders", folder);
  announce([]);
}

export async function moveNotesToFolder(noteIds: string[], folderId: string | null) {
  const db = await openDatabase();
  return new Promise<void>((resolve, reject) => {
    const transaction = db.transaction("notes", "readwrite");
    const store = transaction.objectStore("notes");
    const updatedAt = Date.now();
    for (const id of new Set(noteIds)) {
      const request = store.get(id);
      request.onsuccess = () => {
        if (request.result) store.put(stampRevision({ ...request.result, folderId, updatedAt }));
      };
    }
    transaction.oncomplete = () => { announce(noteIds); resolve(); };
    transaction.onabort = () => reject(transaction.error ?? new Error("Couldn’t move these notes."));
    transaction.onerror = () => reject(transaction.error ?? new Error("Couldn’t move these notes."));
  });
}

export async function deleteFolderAndUnfileNotes(folderId: string) {
  const db = await openDatabase();
  return new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(["folders", "notes"], "readwrite");
    const folderStore = transaction.objectStore("folders");
    const noteStore = transaction.objectStore("notes");
    const request = noteStore.getAll();
    const moved: string[] = [];
    request.onsuccess = () => {
      for (const note of request.result as Note[]) {
        if (note.folderId === folderId) { noteStore.put(stampRevision({ ...note, folderId: null, updatedAt: Date.now() })); moved.push(note.id); }
      }
      folderStore.delete(folderId);
    };
    transaction.oncomplete = () => { announce(moved); resolve(); };
    transaction.onabort = () => reject(transaction.error ?? new Error("Couldn’t delete this folder."));
    transaction.onerror = () => reject(transaction.error ?? new Error("Couldn’t delete this folder."));
  });
}

export async function moveNoteToTrash(noteId: string) {
  const db = await openDatabase();
  return new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(["notes", "trash"], "readwrite");
    const noteStore = transaction.objectStore("notes");
    const request = noteStore.get(noteId);
    request.onsuccess = () => {
      if (!request.result) { transaction.abort(); return; }
      transaction.objectStore("trash").put({ id: noteId, deletedAt: Date.now(), note: request.result as Note });
      noteStore.delete(noteId);
    };
    transaction.oncomplete = () => { announce([noteId]); resolve(); };
    transaction.onabort = () => reject(transaction.error ?? new Error("Couldn’t move this note to Trash."));
    transaction.onerror = () => reject(transaction.error ?? new Error("Couldn’t move this note to Trash."));
  });
}

export async function restoreTrashedNote(noteId: string) {
  const db = await openDatabase();
  return new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(["notes", "trash"], "readwrite");
    const trashStore = transaction.objectStore("trash");
    const request = trashStore.get(noteId);
    request.onsuccess = () => {
      if (!request.result) { transaction.abort(); return; }
      const entry = request.result as DeletedNote;
      transaction.objectStore("notes").put(stampRevision(entry.note));
      trashStore.delete(noteId);
    };
    transaction.oncomplete = () => { announce([noteId]); resolve(); };
    transaction.onabort = () => reject(transaction.error ?? new Error("Couldn’t restore this note."));
    transaction.onerror = () => reject(transaction.error ?? new Error("Couldn’t restore this note."));
  });
}

export async function emptyTrash() {
  const db = await openDatabase();
  return new Promise<void>((resolve, reject) => {
    const transaction = db.transaction("trash", "readwrite");
    transaction.objectStore("trash").clear();
    transaction.oncomplete = () => { announce(); resolve(); };
    transaction.onabort = () => reject(transaction.error ?? new Error("Couldn’t empty Trash."));
    transaction.onerror = () => reject(transaction.error ?? new Error("Couldn’t empty Trash."));
  });
}

/** Lets other modules that write to the library (such as backup restore) notify other tabs. */
export function announceLibraryChange(noteIds?: Iterable<string>) {
  announce(noteIds);
}

export function newPage(): Page {
  return { id: crypto.randomUUID(), strokes: [], textBoxes: [] };
}
