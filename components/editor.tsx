"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import { BookOpen, Bookmark, BookMarked, Check, ChevronLeft, ChevronRight, Copy, Download, Eraser, FileText, Hand, Keyboard, Lasso, Pencil, PenTool, Plus, Redo2, Settings, Shapes, Sparkles, Trash2, Type, Undo2, Upload, X, ZoomIn, ZoomOut } from "lucide-react";
import { defaultEditorSettings, isNoteInTrash, mergeNote, newPage, nextUntitledNoteName, NoteMissingError, readEditorSettings, readLibrary, readNote, restoreTrashedNote, saveEditorSettings, saveNote, saveNoteMerged, storageFailureMessage, subscribeToLibraryChanges, type EditorSettings, type Note, type Page, type PaperType, type StudyItem } from "../lib/notebooks";
import { downloadBlob, makePdf, prepareFilePages, renderPageBlob } from "../lib/files";
import { InkCanvas, type DrawingTool, type EditOptions } from "./ink-canvas";
import type { PageItems } from "../lib/selection";
import { InkPalette } from "./ink-palette";
import { PaperControls, PaperPreview } from "./paper-controls";
import type { ShapeKind } from "../lib/shapes";

const tools = [
  { id: "pan", label: "Pan", Icon: Hand },
  { id: "pen", label: "Pen", Icon: PenTool },
  { id: "pencil", label: "Pencil", Icon: Pencil },
  { id: "shape", label: "Shapes", Icon: Shapes },
  { id: "text", label: "Text", Icon: Type },
  { id: "eraser", label: "Eraser", Icon: Eraser },
  { id: "lasso", label: "Lasso", Icon: Lasso },
] as const;
const colors = [
  { name: "Charcoal", value: "#24332d" },
  { name: "Forest", value: "#287556" },
  { name: "Blue", value: "#3768af" },
  { name: "Red", value: "#ae4547" },
  { name: "Purple", value: "#7753a5" },
];
const sizeLabels = ["Fine", "Medium", "Bold"];
const sizeWidths = [2, 4, 8];
const eraserRadii = [8, 16, 28];

function availableSwatches(settings: EditorSettings) {
  return [
    ...colors.filter((color) => !settings.hiddenDefaultColors.includes(color.value)),
    ...settings.customColors.filter((value) => !colors.some((color) => color.value === value))
      .map((value) => ({ name: `Custom color ${value}`, value })),
  ];
}

type Tool = (typeof tools)[number]["id"];
type ToolShortcuts = Record<Tool, string>;
const defaultToolShortcuts: ToolShortcuts = { pen: "q", pencil: "w", shape: "u", eraser: "e", text: "r", pan: "t", lasso: "y" };
const toolShortcutsStorageKey = "scribbler-tool-shortcuts:v1";
type SizedTool = "pen" | "pencil" | "shape" | "eraser";
type PaperSettings = Pick<Note, "paper" | "paperSpacing">;
type PageSnapshot = Pick<Page, "strokes" | "textBoxes">;
type History = { undo: PageSnapshot[]; redo: PageSnapshot[] };
type PreparedPage = { id: string; filename: string; pageNumber: number; background: Blob };
type SaveWaiter = { resolve: () => void; reject: (error: unknown) => void };
type SaveQueue = { running: boolean; pending?: Note; waiters: SaveWaiter[] };
/** Consecutive edits with the same coalesce key share one undo step until the user pauses this long. */
const coalesceWindowMs = 1200;

function ToolButton({ label, children, active, onClick, disabled }: {
  label: string; children: ReactNode; active?: boolean; onClick: () => void; disabled?: boolean;
}) {
  return <button type="button" className={active ? "editor-tool active" : "editor-tool"} aria-label={label} data-tooltip={label}
    aria-pressed={active} onClick={onClick} disabled={disabled}>{children}</button>;
}

function BlobPreview({ blob, label }: { blob: Blob; label: string }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    // An object URL is an external resource: create it here so it can be revoked on cleanup.
    const objectUrl = URL.createObjectURL(blob);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [blob]);
  return url ? <img src={url} alt={label} /> : <span className="page-thumbnail-loading" />;
}

function NotePagePreview({ paper, paperSpacing, page, label, resolution = 2 }: { paper: PaperType; paperSpacing: number; page: Page; label: string; resolution?: number }) {
  const [blob, setBlob] = useState<Blob>();
  useEffect(() => {
    let active = true;
    // Wait for a pause so the page being drawn on isn't re-rendered on every stroke.
    const timer = window.setTimeout(() => {
      renderPageBlob({ paper, paperSpacing }, page, resolution).then((rendered) => { if (active) setBlob(rendered); }).catch(() => undefined);
    }, blob ? 400 : 0);
    return () => { active = false; window.clearTimeout(timer); };
    // `blob` only picks the delay; re-running when it changes would render twice.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paper, paperSpacing, page, resolution]);
  return blob ? <BlobPreview blob={blob} label={label} /> : <span className="page-thumbnail-loading" />;
}

function dateText(timestamp: number) {
  return new Date(timestamp).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });
}

export function NoteEditor({ noteId }: { noteId: string }) {
  const [shapeKind, setShapeKind] = useState<ShapeKind>("line");
  const [note, setNote] = useState<Note | null>();
  const [loadError, setLoadError] = useState(false);
  const [loadRequest, setLoadRequest] = useState(0);
  const [saveStatus, setSaveStatus] = useState<"saved" | "saving" | "error">("saved");
  const [saveErrorMessage, setSaveErrorMessage] = useState("");
  const [pageIndex, setPageIndex] = useState(0);
  const [clipboard, setClipboard] = useState<PageItems>();
  const [tool, setTool] = useState<Tool>("pen");
  const [inkColors, setInkColors] = useState({ pen: colors[0].value, pencil: colors[0].value });
  const [settings, setSettings] = useState(defaultEditorSettings);
  const [settingsError, setSettingsError] = useState(false);
  // The toolbar waits for stored settings so saved colors and sizes don't replace the defaults after first paint.
  const [settingsReady, setSettingsReady] = useState(false);
  const [settingsErrorMessage, setSettingsErrorMessage] = useState("");
  const [widthSlider, setWidthSlider] = useState<{ tool: SizedTool; preset: number }>();
  const [aiOpen, setAiOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [toolShortcuts, setToolShortcuts] = useState<ToolShortcuts>(defaultToolShortcuts);
  const [shortcutsLoaded, setShortcutsLoaded] = useState(false);
  const [shortcutError, setShortcutError] = useState("");
  const [zoom, setZoom] = useState(1);
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const [renameError, setRenameError] = useState("");
  const [renameBusy, setRenameBusy] = useState(false);
  const [paperDraft, setPaperDraft] = useState<PaperSettings>();
  const [uploadPages, setUploadPages] = useState<PreparedPage[]>([]);
  const [uploadSelection, setUploadSelection] = useState<string[]>([]);
  const [uploadErrors, setUploadErrors] = useState<string[]>([]);
  const [uploadBusy, setUploadBusy] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{ filename: string; done: number; total: number }>();
  const [missingNote, setMissingNote] = useState<{ inTrash: boolean }>();
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [exportSelection, setExportSelection] = useState<string[]>([]);
  const [exportBusy, setExportBusy] = useState(false);
  const [fileActionError, setFileActionError] = useState("");
  const [studyItemOpen, setStudyItemOpen] = useState(false);
  const [studyItemType, setStudyItemType] = useState<StudyItem["type"]>("flashcard");
  const [studyPrompt, setStudyPrompt] = useState("");
  const [studyAnswer, setStudyAnswer] = useState("");
  const [studyItemError, setStudyItemError] = useState("");
  const [pageToDelete, setPageToDelete] = useState<string>();
  const [deletedPage, setDeletedPage] = useState<{ page: Page; index: number }>();
  const [draggedPageId, setDraggedPageId] = useState<string>();
  const histories = useRef(new Map<string, History>());
  const lastCoalesce = useRef<{ key: string; at: number }>(undefined);
  const saveQueue = useRef<SaveQueue>({ running: false, waiters: [] });
  /** The version of this note last read from or written to storage, used to merge with other tabs. */
  const baseRef = useRef<Note>(undefined);
  const noteRef = useRef<Note | null | undefined>(undefined);
  const eraserDialog = useRef<HTMLDialogElement>(null);
  const paperDialog = useRef<HTMLDialogElement>(null);
  const uploadInput = useRef<HTMLInputElement>(null);
  const renameDialog = useRef<HTMLDialogElement>(null);
  const uploadDialog = useRef<HTMLDialogElement>(null);
  const exportDialog = useRef<HTMLDialogElement>(null);
  const deletePageDialog = useRef<HTMLDialogElement>(null);
  const studyItemDialog = useRef<HTMLDialogElement>(null);
  const shortcutsDialog = useRef<HTMLDialogElement>(null);
  const undoPageTimer = useRef<number | undefined>(undefined);
  const page: Page | undefined = note?.pages[pageIndex];
  noteRef.current = note;
  const history = page && histories.current.get(page.id);
  const colorTool = tool === "shape" ? "pen" : tool;
  const sizedTool: SizedTool | null = tool === "shape" ? "shape" : tool === "pen" || tool === "pencil" || tool === "eraser" ? tool : null;
  const sizeKey = tool === "eraser" ? "eraserRadius" : tool === "pencil" ? "pencilWidth" : "penWidth";
  const size = settings[sizeKey];
  const presets = tool === "eraser" ? eraserRadii : sizeWidths;
  const sizeSliderOpen = widthSlider && widthSlider.tool === sizedTool;
  const activePreset = sizeSliderOpen ? widthSlider.preset :
    presets.reduce((closest, preset) => Math.abs(preset - size) < Math.abs(closest - size) ? preset : closest);
  const drawingTool: DrawingTool = tool === "pen" || tool === "pencil"
    ? { type: tool, color: inkColors[tool], width: size }
    : tool === "shape" ? { type: tool, kind: shapeKind, color: inkColors.pen, width: size }
    : tool === "eraser" ? { type: tool, radius: size, mode: settings.eraserMode }
      : { type: tool };

  useEffect(() => {
    let active = true;
    readNote(noteId).then((stored) => {
      if (!active) return;
      baseRef.current = stored;
      setNote(stored ?? null);
      const pageId = new URLSearchParams(window.location.search).get("page");
      const linkedPageIndex = stored?.pages.findIndex((item) => item.id === pageId) ?? -1;
      setPageIndex(linkedPageIndex >= 0 ? linkedPageIndex : 0);
    }, () => { if (active) setLoadError(true); });
    readEditorSettings().then((stored) => {
      if (!active) return;
      setSettings(stored);
      const fallback = availableSwatches(stored)[0]?.value ?? colors[0].value;
      setInkColors({ pen: fallback, pencil: fallback });
      setSettingsReady(true);
    }, (error) => {
      if (!active) return;
      setSettingsReady(true);
      setSettingsError(true);
      setSettingsErrorMessage(storageFailureMessage(error, "load your editor settings"));
    });
    return () => { active = false; };
  }, [noteId, loadRequest]);

  useEffect(() => {
    let candidate = { ...defaultToolShortcuts };
    try {
      const stored = window.localStorage.getItem(toolShortcutsStorageKey);
      if (stored) {
        const parsed = JSON.parse(stored) as Partial<ToolShortcuts>;
        for (const { id } of tools) {
          const value = parsed[id];
          if (typeof value === "string" && /^[a-z0-9]$/i.test(value)) candidate[id] = value.toLowerCase();
        }
        if (new Set(Object.values(candidate)).size !== tools.length) candidate = { ...defaultToolShortcuts };
      }
    } catch {
      // Keep usable defaults when browser storage is unavailable or malformed.
    }
    setToolShortcuts(candidate);
    setShortcutsLoaded(true);
  }, []);

  useEffect(() => {
    if (!shortcutsLoaded) return;
    try { window.localStorage.setItem(toolShortcutsStorageKey, JSON.stringify(toolShortcuts)); }
    catch { /* The editor still works for this visit when preferences cannot persist. */ }
  }, [shortcutsLoaded, toolShortcuts]);

  function changeToolShortcut(toolId: Tool, rawValue: string) {
    const value = rawValue.trim().toLowerCase();
    if (!/^[a-z0-9]$/.test(value)) {
      setShortcutError("Choose one letter or number for each tool shortcut.");
      return;
    }
    const collision = tools.find(({ id }) => id !== toolId && toolShortcuts[id] === value);
    if (collision) {
      setShortcutError(`${value.toUpperCase()} is already assigned to ${collision.label}.`);
      return;
    }
    setShortcutError("");
    setToolShortcuts((current) => ({ ...current, [toolId]: value }));
  }

  useEffect(() => {
    if (!renameOpen || !renameDialog.current || renameDialog.current.open) return;
    renameDialog.current.showModal();
    renameDialog.current.querySelector<HTMLInputElement>("input[name=note-name]")?.focus();
  }, [renameOpen]);

  useEffect(() => {
    if (!uploadPages.length || !uploadDialog.current || uploadDialog.current.open) return;
    uploadDialog.current.showModal();
  }, [uploadPages, uploadErrors]);

  useEffect(() => {
    if (!exportSelection.length || !exportDialog.current || exportDialog.current.open) return;
    exportDialog.current.showModal();
  }, [exportSelection]);

  useEffect(() => {
    if (!pageToDelete || !deletePageDialog.current || deletePageDialog.current.open) return;
    deletePageDialog.current.showModal();
  }, [pageToDelete]);

  useEffect(() => () => window.clearTimeout(undoPageTimer.current), []);

  useEffect(() => {
    if (studyItemOpen && studyItemDialog.current && !studyItemDialog.current.open) studyItemDialog.current.showModal();
  }, [studyItemOpen]);

  useEffect(() => {
    if (shortcutsOpen && shortcutsDialog.current && !shortcutsDialog.current.open) shortcutsDialog.current.showModal();
  }, [shortcutsOpen]);

  const markMissing = useCallback((inTrash: boolean) => {
    setMissingNote({ inTrash });
    setSaveStatus("error");
    setSaveErrorMessage(inTrash
      ? "This note was moved to Trash in another tab, so changes here won’t be saved. Restore it to keep editing."
      : "This note was deleted in another tab, so changes here won’t be saved. Restore it to keep editing.");
  }, []);

  useEffect(() => subscribeToLibraryChanges((noteIds) => {
    if (noteIds && !noteIds.includes(noteId)) return;
    const queue = saveQueue.current;
    // A save in progress merges with storage itself; this tab's own writes echo back here and are skipped below.
    if (queue.running || queue.pending || !baseRef.current) return;
    void readNote(noteId).then(async (stored) => {
      const base = baseRef.current;
      const local = noteRef.current;
      if (!base || !local || saveQueue.current.running || saveQueue.current.pending) return;
      if (!stored) { markMissing(await isNoteInTrash(noteId)); return; }
      if (stored.revision && stored.revision === base.revision) return;
      const rebased = mergeNote(base, local, stored);
      baseRef.current = stored;
      noteRef.current = rebased;
      setNote(rebased);
      setMissingNote(undefined);
    }).catch(() => undefined);
  }), [markMissing, noteId]);

  useEffect(() => {
    if (saveStatus === "saved") return;
    function warn(event: BeforeUnloadEvent) { event.preventDefault(); event.returnValue = true; }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [saveStatus]);

  /**
   * Writes the newest version of the note. Only one write runs at a time; edits made meanwhile collapse into
   * a single follow-up write. Each write merges with storage so changes from other tabs are kept.
   */
  const drainSaves = useCallback(async () => {
    const queue = saveQueue.current;
    if (queue.running) return;
    queue.running = true;
    let failed = false;
    while (queue.pending) {
      const local = queue.pending;
      const waiters = queue.waiters;
      queue.pending = undefined;
      queue.waiters = [];
      try {
        const stored = await saveNoteMerged(baseRef.current ?? local, local);
        baseRef.current = stored;
        if (queue.pending) {
          // Newer edits are waiting: carry them onto what was just stored.
          const rebased = mergeNote(local, queue.pending, stored);
          if (noteRef.current === queue.pending) { noteRef.current = rebased; setNote(rebased); }
          queue.pending = rebased;
        } else if (noteRef.current === local) {
          noteRef.current = stored;
          setNote(stored);
        }
        waiters.forEach((waiter) => waiter.resolve());
      } catch (error) {
        failed = true;
        const rejected = [...waiters, ...queue.waiters];
        queue.pending = undefined;
        queue.waiters = [];
        if (error instanceof NoteMissingError) markMissing(error.inTrash);
        else { setSaveStatus("error"); setSaveErrorMessage(storageFailureMessage(error, "save this note")); }
        rejected.forEach((waiter) => waiter.reject(error));
      }
    }
    queue.running = false;
    if (!failed) { setSaveStatus("saved"); setSaveErrorMessage(""); }
  }, [markMissing]);

  const persist = useCallback((updated: Note) => {
    const saved = { ...updated, updatedAt: Date.now() };
    noteRef.current = saved;
    setNote(saved);
    setSaveStatus("saving");
    return new Promise<void>((resolve, reject) => {
      const queue = saveQueue.current;
      queue.pending = saved;
      queue.waiters.push({ resolve, reject });
      void drainSaves();
    });
  }, [drainSaves]);

  async function restoreMissingNote() {
    const local = noteRef.current;
    if (!local || restoreBusy) return;
    setRestoreBusy(true);
    try {
      if (await isNoteInTrash(local.id)) {
        await restoreTrashedNote(local.id);
        const restored = await readNote(local.id);
        if (restored) baseRef.current = restored;
      } else {
        baseRef.current = await saveNote(local);
      }
      setMissingNote(undefined);
      await persist(local);
    } catch (error) {
      if (!(error instanceof NoteMissingError)) setSaveErrorMessage(storageFailureMessage(error, "restore this note"));
    } finally { setRestoreBusy(false); }
  }

  const editPage = useCallback((pageId: string, update: (current: Page) => Page, options?: EditOptions) => {
    const currentNote = noteRef.current;
    const currentPage = currentNote?.pages.find((item) => item.id === pageId);
    if (!currentNote || !currentPage) return;
    const before: PageSnapshot = { strokes: currentPage.strokes, textBoxes: currentPage.textBoxes };
    const existing = histories.current.get(pageId) ?? { undo: [], redo: [] };
    const updatedPage = update(currentPage);
    const changed = updatedPage.strokes !== currentPage.strokes || updatedPage.textBoxes !== currentPage.textBoxes;
    if (!changed) return;
    const now = Date.now();
    const key = options?.coalesce && `${pageId}:${options.coalesce}`;
    const previous = lastCoalesce.current;
    const continuing = key && previous?.key === key && now - previous.at < coalesceWindowMs && existing.undo.length > 0;
    lastCoalesce.current = key ? { key, at: now } : undefined;
    histories.current.set(pageId, { undo: continuing ? existing.undo : [...existing.undo, before].slice(-60), redo: [] });
    void persist({ ...currentNote, pages: currentNote.pages.map((current) => current.id === pageId ? updatedPage : current) }).catch(() => undefined);
  }, [persist]);

  const stepHistory = useCallback((direction: "undo" | "redo") => {
    if (!note || !page) return;
    const entry = histories.current.get(page.id);
    const target = entry?.[direction].pop();
    if (!entry || !target) return;
    lastCoalesce.current = undefined;
    const current: PageSnapshot = { strokes: page.strokes, textBoxes: page.textBoxes };
    entry[direction === "undo" ? "redo" : "undo"].push(current);
    void persist({ ...note, pages: note.pages.map((item) => item.id === page.id ? { ...item, ...target } : item) }).catch(() => undefined);
  }, [note, page, persist]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || !(event.target instanceof HTMLElement) || event.target.closest("input, textarea, select, [contenteditable], dialog")) return;
      const key = event.key.toLowerCase();
      const command = event.metaKey || event.ctrlKey;
      if (command && ["z", "y"].includes(key)) {
        if (!page) return;
        event.preventDefault();
        stepHistory(event.shiftKey || key === "y" ? "redo" : "undo");
      } else if (command && ["+", "=", "add"].includes(key)) {
        event.preventDefault();
        setZoom((value) => Math.min(2, Math.round((value + .1) * 10) / 10));
      } else if (command && ["-", "subtract"].includes(key)) {
        event.preventDefault();
        setZoom((value) => Math.max(.5, Math.round((value - .1) * 10) / 10));
      } else if (command && key === "0") {
        event.preventDefault();
        setZoom(1);
      } else if ((event.key === "PageUp" || (command && event.key === "ArrowLeft")) && pageIndex > 0) {
        event.preventDefault();
        setPageIndex((current) => Math.max(0, current - 1));
      } else if ((event.key === "PageDown" || (command && event.key === "ArrowRight")) && note && pageIndex < note.pages.length - 1) {
        event.preventDefault();
        setPageIndex((current) => Math.min((noteRef.current?.pages.length ?? 1) - 1, current + 1));
      } else if (event.key === "?") {
        event.preventDefault();
        setShortcutsOpen(true);
      } else if (!command && !event.altKey) {
        const shortcutTool = Object.fromEntries(Object.entries(toolShortcuts).map(([id, shortcut]) => [shortcut, id])) as Record<string, Tool>;
        const nextTool = shortcutTool[key];
        if (nextTool) { event.preventDefault(); setTool(nextTool); setWidthSlider(undefined); }
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [note, page, pageIndex, stepHistory, toolShortcuts]);

  function addPage() {
    if (!note) return;
    const pageItem = newPage();
    void persist({ ...note, pages: [...note.pages, pageItem] }).then(() => setPageIndex(note.pages.length)).catch(() => undefined);
  }

  function openStudyItem() {
    setStudyItemType("flashcard");
    setStudyPrompt("");
    setStudyAnswer("");
    setStudyItemError("");
    setStudyItemOpen(true);
  }

  async function submitStudyItem(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!note || !page) return;
    const prompt = studyPrompt.trim();
    const answer = studyAnswer.trim();
    if (!prompt || !answer) { setStudyItemError("Add both sides before saving."); return; }
    const item: StudyItem = { id: crypto.randomUUID(), type: studyItemType, pageId: page.id, prompt, answer, createdAt: Date.now(), againCount: 0, gotItCount: 0 };
    setStudyItemError("");
    try {
      await persist({ ...note, studyItems: [...(note.studyItems ?? []), item] });
      studyItemDialog.current?.close();
      setStudyItemOpen(false);
    } catch {
      setStudyItemError("Couldn’t save this study item. Keep this note open and try again.");
    }
  }

  function reorderPages(sourceId: string, targetId: string) {
    const current = noteRef.current;
    if (!current || sourceId === targetId) return;
    const from = current.pages.findIndex((item) => item.id === sourceId);
    const to = current.pages.findIndex((item) => item.id === targetId);
    if (from < 0 || to < 0) return;
    const pages = [...current.pages];
    const [moved] = pages.splice(from, 1);
    pages.splice(to, 0, moved);
    const selectedId = page?.id;
    void persist({ ...current, pages }).then(() => {
      if (selectedId) setPageIndex(pages.findIndex((item) => item.id === selectedId));
    }).catch(() => undefined);
  }

  function duplicatePage() {
    const current = noteRef.current;
    const source = current?.pages.find((item) => item.id === page?.id);
    if (!current || !source) return;
    const duplicate: Page = {
      ...source,
      id: crypto.randomUUID(),
      strokes: source.strokes.map((stroke) => ({ ...stroke, id: crypto.randomUUID(), points: stroke.points.map((point) => ({ ...point })) })),
      textBoxes: source.textBoxes.map((box) => ({ ...box, id: crypto.randomUUID() })),
    };
    const pages = [...current.pages];
    const index = pages.findIndex((item) => item.id === source.id) + 1;
    pages.splice(index, 0, duplicate);
    void persist({ ...current, pages }).then(() => setPageIndex(index)).catch(() => undefined);
  }

  function confirmPageDelete() {
    const current = noteRef.current;
    if (!current || current.pages.length <= 1 || !pageToDelete) return;
    const index = current.pages.findIndex((item) => item.id === pageToDelete);
    if (index < 0) return;
    const [removed] = current.pages.slice(index, index + 1);
    const pages = current.pages.filter((item) => item.id !== pageToDelete);
    window.clearTimeout(undoPageTimer.current);
    setDeletedPage({ page: removed, index });
    undoPageTimer.current = window.setTimeout(() => setDeletedPage(undefined), 8000);
    void persist({ ...current, pages }).then(() => setPageIndex(Math.min(index, pages.length - 1))).catch(() => undefined);
    deletePageDialog.current?.close();
  }

  function undoPageDelete() {
    const current = noteRef.current;
    if (!current || !deletedPage) return;
    const pages = [...current.pages];
    const index = Math.min(deletedPage.index, pages.length);
    pages.splice(index, 0, deletedPage.page);
    window.clearTimeout(undoPageTimer.current);
    setDeletedPage(undefined);
    void persist({ ...current, pages }).then(() => setPageIndex(index)).catch(() => undefined);
  }

  async function saveSettings(updated: EditorSettings) {
    setSettings(updated);
    setSettingsError(false);
    setSettingsErrorMessage("");
    try { await saveEditorSettings(updated); setSettingsError(false); }
    catch (error) { setSettingsError(true); setSettingsErrorMessage(storageFailureMessage(error, "save your editor settings")); }
  }

  function selectColor(value: string) {
    if (tool !== "pen" && tool !== "pencil") return;
    setInkColors((current) => ({ ...current, [tool]: value }));
  }

  function addColor(value: string) {
    if (settings.hiddenDefaultColors.includes(value)) {
      void saveSettings({ ...settings, hiddenDefaultColors: settings.hiddenDefaultColors.filter((color) => color !== value) });
    } else if (!availableSwatches(settings).some((color) => color.value === value)) {
      void saveSettings({ ...settings, customColors: [...settings.customColors, value] });
    }
    selectColor(value);
  }

  function removeColors(value?: string) {
    const hidden = colors.filter((color) => !value || color.value === value).map((color) => color.value);
    const updated = {
      ...settings,
      hiddenDefaultColors: [...new Set([...settings.hiddenDefaultColors, ...hidden])],
      customColors: value ? settings.customColors.filter((color) => color !== value) : [],
    };
    const remaining = availableSwatches(updated);
    const fallback = remaining[0]?.value ?? colors[0].value;
    setInkColors((current) => ({
      pen: remaining.some((color) => color.value === current.pen) ? current.pen : fallback,
      pencil: remaining.some((color) => color.value === current.pencil) ? current.pencil : fallback,
    }));
    void saveSettings(updated);
  }

  function submitPaper(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const current = noteRef.current;
    if (!current || !paperDraft) return;
    if (paperDraft.paper !== current.paper || paperDraft.paperSpacing !== current.paperSpacing) {
      void persist({ ...current, ...paperDraft }).catch(() => undefined);
    }
    paperDialog.current?.close();
  }

  async function submitRename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!note || renameBusy) return;
    setRenameBusy(true);
    setRenameError("");
    try {
      const entered = renameValue.trim();
      const name = entered || nextUntitledNoteName((await readLibrary()).notes.filter((item) => item.id !== note.id));
      await persist({ ...note, name });
      renameDialog.current?.close();
    } catch {
      setRenameError("Couldn’t save the new note name. Try again.");
    } finally { setRenameBusy(false); }
  }

  async function uploadFiles(files: FileList | null) {
    if (!files?.length) return;
    setFileActionError("");
    setUploadPages([]);
    setUploadErrors([]);
    setUploadSelection([]);
    const prepared: PreparedPage[] = [];
    const errors: string[] = [];
    try {
      for (const file of Array.from(files)) {
        try {
          setUploadProgress({ filename: file.name, done: 0, total: 0 });
          const { pages: blobs, skipped } = await prepareFilePages(file, (done, total) => setUploadProgress({ filename: file.name, done, total }));
          blobs.forEach((background, index) => prepared.push({ id: crypto.randomUUID(), filename: file.name, pageNumber: index + 1, background }));
          if (skipped) errors.push(`${file.name}: only the first ${blobs.length} pages were prepared; ${skipped} more ${skipped === 1 ? "page was" : "pages were"} left out. Split the file to add the rest.`);
        } catch (error) {
          errors.push(`${file.name}: ${error instanceof Error ? error.message : "Couldn’t read this file."}`);
        }
      }
    } finally { setUploadProgress(undefined); }
    setUploadPages(prepared);
    setUploadErrors(errors);
    setUploadSelection(prepared.map((item) => item.id));
    if (!prepared.length) setFileActionError(errors.length ? errors.join(" ") : "Choose a PDF, DOCX, PNG, or JPEG file under 20 MB.");
  }

  async function confirmUpload() {
    if (!note || !uploadSelection.length || uploadBusy) return;
    setUploadBusy(true);
    try {
      const selected = uploadPages.filter((item) => uploadSelection.includes(item.id));
      const imported: Page[] = selected.map((item) => ({ id: item.id, strokes: [], textBoxes: [], background: item.background }));
      await persist({ ...note, pages: [...note.pages, ...imported] });
      setPageIndex(note.pages.length);
      uploadDialog.current?.close();
      setUploadPages([]);
      setUploadSelection([]);
    } catch {
      noteRef.current = note;
      setNote(note);
      setFileActionError("Couldn’t store these pages in this browser. Free browser storage and try again.");
    } finally { setUploadBusy(false); }
  }

  function openExport() {
    if (!note) return;
    setFileActionError("");
    setExportSelection(note.pages.map((item) => item.id));
  }

  async function confirmExport() {
    if (!note || !exportSelection.length || exportBusy) return;
    setExportBusy(true);
    setFileActionError("");
    try {
      const selected = note.pages.filter((item) => exportSelection.includes(item.id));
      const pdf = await makePdf(note, selected);
      const filename = `${note.name.replace(/[\\/:*?"<>|]/g, "-") || "Untitled Note"}.pdf`;
      downloadBlob(pdf, filename);
      exportDialog.current?.close();
    } catch {
      setFileActionError("Couldn’t create the PDF. Keep this note open and try again.");
    } finally { setExportBusy(false); }
  }

  if (loadError || !note || !page || !settingsReady) {
    return <main className="editor-state">
      <Link href="/library" className="button button-outline"><BookOpen size={18} /> Library</Link>
      {loadError ? <div className="state-box" role="alert"><p>Couldn’t load this note from browser storage.</p>
        <button className="button button-outline" onClick={() => { setLoadError(false); setLoadRequest(loadRequest + 1); }}>Retry</button>
      </div> : note === null ? <p>This note couldn’t be found in this browser.</p> : <p role="status">Loading your note…</p>}
    </main>;
  }

  const selectedForExport = note.pages.filter((item) => exportSelection.includes(item.id));
  return <div className="editor">
    <header className="editor-topbar">
      <Link href="/library" className="editor-back" aria-label="Library"><BookOpen size={18} /><span>Library</span></Link>
      <button type="button" className="editor-title" onClick={() => { setRenameValue(note.name); setRenameError(""); setRenameOpen(true); }} aria-label={`Rename note ${note.name}`}>
        <FileText size={16} /><h1>{note.name}</h1>
      </button>
      <div className="editor-top-actions">
        <span className="save-indicator" role="status">{saveStatus === "saved" ? <><Check size={15} /><span>Saved</span></> : saveStatus === "saving" ? "Saving…" : "Unsaved"}</span>
        <button type="button" className={note.bookmarked ? "file-action saved-bookmark" : "file-action"} aria-label={note.bookmarked ? "Remove note bookmark" : "Bookmark note"} aria-pressed={!!note.bookmarked} data-tooltip={note.bookmarked ? "Bookmarked" : "Bookmark note"} onClick={() => void persist({ ...note, bookmarked: !note.bookmarked })}><Bookmark size={17} fill={note.bookmarked ? "currentColor" : "none"} /></button>
        <button type="button" className="file-action" disabled={!!uploadProgress} onClick={() => uploadInput.current?.click()} aria-label="Upload pages" data-tooltip="Upload"><Upload size={17} /><span>Upload</span></button>
        <button type="button" className="file-action" onClick={openExport} aria-label="Export PDF" data-tooltip="Export PDF"><Download size={17} /><span>Export</span></button>
        <button type="button" className="file-action shortcut-help-button" aria-label="Keyboard shortcuts" aria-haspopup="dialog" onClick={() => setShortcutsOpen(true)} data-tooltip="Keyboard shortcuts"><Keyboard size={17} /><span>Shortcuts</span></button>
        <input ref={uploadInput} hidden type="file" multiple accept=".pdf,.docx,.png,.jpg,.jpeg,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,image/png,image/jpeg"
          onChange={(event) => { void uploadFiles(event.currentTarget.files); event.currentTarget.value = ""; }} />
        <button type="button" className="assistant-toggle" aria-label="AI tutor" aria-expanded={aiOpen} aria-controls={aiOpen ? "ai-panel" : undefined} onClick={() => setAiOpen(!aiOpen)}><Sparkles size={17} /><span>AI tutor</span></button>
      </div>
    </header>
    <div className="editor-toolbar" role="group" aria-label="Drawing tools">
      <div className="tool-group">
        {tools.map(({ id, label, Icon }) => <ToolButton key={id} label={label} active={tool === id} onClick={() => {
          if (id === "eraser" && tool === "eraser") {
            eraserDialog.current?.showModal();
            return;
          }
          setTool(id);
          setWidthSlider(undefined);
        }}><Icon size={20} /></ToolButton>)}
      </div>
      {tool === "shape" && <label className="shape-picker">Shape
        <select aria-label="Shape type" value={shapeKind} onChange={(event) => setShapeKind(event.target.value as ShapeKind)}>
          <option value="line">Line</option><option value="rectangle">Rectangle</option><option value="circle">Circle</option>
        </select><span className="shape-hint">{shapeKind === "circle" ? "Drag from center to edge" : shapeKind === "rectangle" ? "Drag between opposite corners" : "Drag between endpoints"}</span>
      </label>}
      {(colorTool === "pen" || colorTool === "pencil") && <InkPalette tool={tool === "shape" ? "shape" : colorTool} swatches={availableSwatches(settings)} selected={inkColors[colorTool]}
        onSelect={selectColor} onSave={addColor} onRemove={removeColors} />}
      {sizedTool && <div className="tool-group size-buttons" role="group" aria-label={`${sizedTool} sizes`}>
        {presets.map((preset, index) => <ToolButton key={preset} label={`${sizeLabels[index]} ${sizedTool}`} active={activePreset === preset} onClick={() => {
          if (activePreset === preset) {
            setWidthSlider(sizeSliderOpen ? undefined : { tool: sizedTool, preset });
          } else {
            void saveSettings({ ...settings, [sizeKey]: preset });
            setWidthSlider(undefined);
          }
        }}><span className="size-dot" style={{ "--dot-size": `${5 + (sizedTool !== "eraser" && activePreset === preset ? size : index * 4)}px` } as React.CSSProperties} /></ToolButton>)}
      </div>}
      {sizedTool && sizeSliderOpen && <label className="width-slider">{size}px
        <input type="range" min={tool === "eraser" ? 8 : 1} max={tool === "eraser" ? 28 : 20} step="1" value={size}
          aria-label={tool === "eraser" ? "Eraser size" : `${tool} width`} aria-valuetext={`${size} pixels`}
          onChange={(event) => void saveSettings({ ...settings, [sizeKey]: event.currentTarget.valueAsNumber })} />
      </label>}
      <div className="tool-group history-buttons">
        <ToolButton label="Undo" disabled={!history?.undo.length} onClick={() => stepHistory("undo")}><Undo2 size={20} /></ToolButton>
        <ToolButton label="Redo" disabled={!history?.redo.length} onClick={() => stepHistory("redo")}><Redo2 size={20} /></ToolButton>
      </div>
      <div className="tool-group">
        <button type="button" className="editor-tool" aria-label="Paper settings" aria-haspopup="dialog" data-tooltip="Paper settings" onClick={() => {
          setPaperDraft({ paper: note.paper, paperSpacing: note.paperSpacing });
          paperDialog.current?.showModal();
        }}><Settings size={20} /></button>
      </div>
      <div className="zoom-controls" role="group" aria-label="Page zoom">
        <button type="button" aria-label="Zoom out" data-tooltip="Zoom out" disabled={zoom <= .5} onClick={() => setZoom((value) => Math.max(.5, Math.round((value - .1) * 10) / 10))}><ZoomOut size={19} /></button>
        <span>{Math.round(zoom * 100)}%</span>
        <button type="button" aria-label="Zoom in" data-tooltip="Zoom in" disabled={zoom >= 2} onClick={() => setZoom((value) => Math.min(2, Math.round((value + .1) * 10) / 10))}><ZoomIn size={19} /></button>
      </div>
    </div>
    {uploadProgress && <div className="save-error upload-progress" role="status">
      Preparing {uploadProgress.filename}{uploadProgress.total ? ` · page ${uploadProgress.done} of ${uploadProgress.total}` : "…"}
    </div>}
    {(saveStatus === "error" || settingsError || fileActionError) && <div className="save-error" role="alert">
      {fileActionError || (saveStatus === "error" ? saveErrorMessage : settingsErrorMessage)}
      {saveStatus === "error" && (missingNote
        ? <button type="button" className="button button-outline" disabled={restoreBusy} onClick={() => void restoreMissingNote()}>{restoreBusy ? "Restoring…" : "Restore note"}</button>
        : <button type="button" className="button button-outline" onClick={() => void persist(note).catch(() => undefined)}>Retry save</button>)}
      {fileActionError && <button type="button" className="icon-button" aria-label="Dismiss" onClick={() => setFileActionError("")}><X size={16} /></button>}
    </div>}
    <div className="editor-body">
      <main className="editor-workspace">
        <InkCanvas key={page.id} page={page} pageNumber={pageIndex + 1} paper={note.paper} paperSpacing={note.paperSpacing}
          tool={drawingTool} zoom={zoom} clipboard={clipboard} toolShortcuts={toolShortcuts} onCopy={setClipboard} onEdit={editPage} onZoomChange={setZoom} />
        <nav className="page-thumbnails" aria-label="Page thumbnails">
          <div className="page-thumbnail-strip">
            {note.pages.map((item, index) => <div className="page-thumbnail-card" key={item.id}
              draggable
              onDragStart={(event) => { event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", item.id); setDraggedPageId(item.id); }}
              onDragEnd={() => setDraggedPageId(undefined)}
              onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = "move"; }}
              onDrop={(event) => { event.preventDefault(); reorderPages(event.dataTransfer.getData("text/plain") || draggedPageId || "", item.id); setDraggedPageId(undefined); }}>
              <button type="button" className={page.id === item.id ? "page-thumbnail current" : "page-thumbnail"}
                aria-label={`Go to page ${index + 1}`} aria-current={page.id === item.id ? "page" : undefined}
                onClick={() => setPageIndex(index)}>
                <NotePagePreview paper={note.paper} paperSpacing={note.paperSpacing} page={item} label="" resolution={0.35} />
                <span>Page {index + 1}</span>
              </button>
              <div className="page-thumbnail-actions" aria-label={`Reorder page ${index + 1}`}>
                <button type="button" aria-label={`Move page ${index + 1} earlier`} title="Move earlier" disabled={index === 0} onClick={() => reorderPages(item.id, note.pages[index - 1].id)}><ChevronLeft size={14} /></button>
                <button type="button" aria-label={`Move page ${index + 1} later`} title="Move later" disabled={index === note.pages.length - 1} onClick={() => reorderPages(item.id, note.pages[index + 1].id)}><ChevronRight size={14} /></button>
              </div>
            </div>)}
          </div>
        </nav>
        {deletedPage && <div className="page-undo" role="status" aria-live="polite">
          <span>Page {deletedPage.index + 1} deleted.</span><button type="button" onClick={undoPageDelete}>Undo</button>
        </div>}
        <nav className="editor-pagination" aria-label="Note pages">
          <ToolButton label="Previous page" disabled={pageIndex === 0} onClick={() => setPageIndex(pageIndex - 1)}><ChevronLeft size={20} /></ToolButton>
          <span aria-live="polite">Page {pageIndex + 1} of {note.pages.length}</span>
          <ToolButton label="Next page" disabled={pageIndex + 1 === note.pages.length} onClick={() => setPageIndex(pageIndex + 1)}><ChevronRight size={20} /></ToolButton>
          <button type="button" className="page-action" onClick={duplicatePage}><Copy size={16} /> Duplicate</button>
          <button type="button" className="page-action page-delete-action" disabled={note.pages.length <= 1} onClick={() => setPageToDelete(page.id)}><Trash2 size={16} /> Delete</button>
          <button type="button" className="page-action" onClick={openStudyItem}><BookMarked size={16} /> Add study item{note.studyItems?.filter((item) => item.pageId === page.id).length ? ` (${note.studyItems.filter((item) => item.pageId === page.id).length})` : ""}</button>
          <button type="button" className="add-page" onClick={addPage}><Plus size={18} /> Add page</button>
        </nav>
      </main>
      {aiOpen && <aside className="ai-panel" id="ai-panel" aria-labelledby="ai-title">
        <div className="ai-panel-title"><Sparkles size={19} /><h2 id="ai-title">AI tutor</h2>
          <ToolButton label="Close AI tutor" onClick={() => setAiOpen(false)}><X size={19} /></ToolButton>
        </div>
        <div className="ai-empty"><strong>Coming later</strong><p>The tutor will help you work through handwritten problems, get hints, and practice.</p></div>
      </aside>}
    </div>
    <dialog ref={paperDialog} className="create-dialog create-note-dialog" aria-labelledby="paper-title">
      <form onSubmit={submitPaper}>
        <div className="dialog-header"><h2 id="paper-title">Paper settings</h2>
          <button type="button" className="icon-button" aria-label="Close paper settings" onClick={() => paperDialog.current?.close()}><X size={21} /></button>
        </div>
        {paperDraft && <div className="create-note-layout">
          <div className="create-note-options">
            <PaperControls paper={paperDraft.paper} spacing={paperDraft.paperSpacing}
              onPaperChange={(paper) => setPaperDraft({ ...paperDraft, paper })}
              onSpacingChange={(paperSpacing) => setPaperDraft({ ...paperDraft, paperSpacing })} />
          </div>
          <PaperPreview paper={paperDraft.paper} spacing={paperDraft.paperSpacing} />
        </div>}
        <div className="dialog-actions">
          <button type="button" className="button button-outline" onClick={() => paperDialog.current?.close()}>Cancel</button>
          <button className="button button-primary">Save paper settings</button>
        </div>
      </form>
    </dialog>
    <dialog ref={studyItemDialog} className="create-dialog study-item-dialog" aria-labelledby="study-item-title" onClose={() => setStudyItemOpen(false)}>
      <form onSubmit={(event) => void submitStudyItem(event)}>
        <div className="dialog-header"><div><h2 id="study-item-title">Add study item</h2><p>Linked to page {pageIndex + 1} of “{note.name}”.</p></div>
          <button type="button" className="icon-button" aria-label="Close" onClick={() => studyItemDialog.current?.close()}><X size={21} /></button></div>
        <label className="field">Type
          <select value={studyItemType} onChange={(event) => setStudyItemType(event.currentTarget.value as StudyItem["type"])}><option value="flashcard">Flashcard</option><option value="question">Practice question</option></select>
        </label>
        <label className="field">{studyItemType === "flashcard" ? "Front" : "Question"}<textarea value={studyPrompt} rows={3} maxLength={1200} required onChange={(event) => setStudyPrompt(event.currentTarget.value)} placeholder={studyItemType === "flashcard" ? "Term, idea, or prompt" : "Write a short-answer practice question"} /></label>
        <label className="field">{studyItemType === "flashcard" ? "Back" : "Answer"}<textarea value={studyAnswer} rows={3} maxLength={2400} required onChange={(event) => setStudyAnswer(event.currentTarget.value)} placeholder={studyItemType === "flashcard" ? "Definition or explanation" : "Write the answer you want to practice"} /></label>
        <button type="button" className="button button-outline ai-draft-placeholder" disabled title="AI drafting is planned for a later update"><Sparkles size={16} /> Draft with AI · coming soon</button>
        {studyItemError && <p className="error-text" role="alert">{studyItemError}</p>}
        <div className="dialog-actions"><button type="button" className="button button-outline" onClick={() => studyItemDialog.current?.close()}>Cancel</button><button className="button button-primary">Save study item</button></div>
      </form>
    </dialog>
    <dialog ref={shortcutsDialog} className="create-dialog shortcuts-dialog" aria-labelledby="shortcuts-title" onClose={() => setShortcutsOpen(false)}>
      <div className="dialog-header"><h2 id="shortcuts-title">Keyboard shortcuts</h2><button type="button" className="icon-button" aria-label="Close keyboard shortcuts" onClick={() => shortcutsDialog.current?.close()}><X size={21} /></button></div>
      <dl className="shortcut-list">
        <div><dt>Undo / redo</dt><dd><kbd>⌘/Ctrl Z</kbd> · <kbd>⌘/Ctrl Shift Z</kbd></dd></div>
        <div><dt>Copy / paste selection</dt><dd><kbd>⌘/Ctrl C</kbd> · <kbd>⌘/Ctrl V</kbd> in Lasso</dd></div>
        <div><dt>Previous / next page</dt><dd><kbd>Page Up</kbd> · <kbd>Page Down</kbd> (or <kbd>⌘/Ctrl ←/→</kbd>)</dd></div>
        <div><dt>Zoom in / out / reset</dt><dd><kbd>⌘/Ctrl +</kbd> · <kbd>⌘/Ctrl −</kbd> · <kbd>⌘/Ctrl 0</kbd></dd></div>
        <div><dt>Open this guide</dt><dd><kbd>?</kbd></dd></div>
      </dl>
      <fieldset className="tool-shortcut-settings">
        <legend>Tool shortcuts</legend>
        <p>Choose one letter or number per tool. Changes are saved in this browser.</p>
        <div className="tool-shortcut-grid">{tools.map(({ id, label }) => <label key={id} className="tool-shortcut-field">{label}
          <input aria-label={`${label} shortcut`} value={toolShortcuts[id].toUpperCase()} maxLength={1} onFocus={(event) => event.currentTarget.select()} onChange={(event) => changeToolShortcut(id, event.currentTarget.value)} />
        </label>)}</div>
        {shortcutError && <p className="error-text" role="alert">{shortcutError}</p>}
        <button type="button" className="button button-outline" onClick={() => { setToolShortcuts(defaultToolShortcuts); setShortcutError(""); }}>Reset tool shortcuts</button>
      </fieldset>
      <p className="shortcut-note">Undo, page, and zoom shortcuts are fixed. Tool shortcuts pause while you type or a dialog is open.</p>
      <div className="dialog-actions"><button type="button" className="button button-primary" onClick={() => shortcutsDialog.current?.close()}>Done</button></div>
    </dialog>
    <dialog ref={deletePageDialog} className="create-dialog" aria-labelledby="delete-page-title" onClose={() => setPageToDelete(undefined)}>
      <div className="dialog-header"><h2 id="delete-page-title">Delete page?</h2>
        <button type="button" className="icon-button" aria-label="Close" onClick={() => deletePageDialog.current?.close()}><X size={21} /></button></div>
      <p>This removes page {note.pages.findIndex((item) => item.id === pageToDelete) + 1} from “{note.name}”. You can undo for a few seconds after deleting it.</p>
      <div className="dialog-actions"><button type="button" className="button button-outline" onClick={() => deletePageDialog.current?.close()}>Cancel</button>
        <button type="button" className="button button-primary page-delete-confirm" onClick={confirmPageDelete}>Delete page</button></div>
    </dialog>
    <dialog ref={eraserDialog} className="create-dialog" aria-labelledby="eraser-title">
      <div className="dialog-header"><h2 id="eraser-title">Eraser mode</h2>
        <button type="button" className="icon-button" aria-label="Close eraser settings" onClick={() => eraserDialog.current?.close()}><X size={21} /></button>
      </div>
      <div className="eraser-options" role="group" aria-label="Eraser modes">
        <button type="button" className="button button-outline" aria-pressed={settings.eraserMode === "stroke"} onClick={() => {
          void saveSettings({ ...settings, eraserMode: "stroke" });
          eraserDialog.current?.close();
        }}><strong>Stroke eraser</strong><span>Erase an entire stroke.</span></button>
        <button type="button" className="button button-outline" aria-pressed={settings.eraserMode === "point"} onClick={() => {
          void saveSettings({ ...settings, eraserMode: "point" });
          eraserDialog.current?.close();
        }}><strong>Point eraser</strong><span>Erase only the part you touch.</span></button>
      </div>
    </dialog>
    <dialog ref={renameDialog} className="create-dialog rename-dialog" aria-labelledby="rename-title" onClose={() => setRenameOpen(false)}>
      <form onSubmit={submitRename}>
        <div className="dialog-header"><h2 id="rename-title">Note details</h2>
          <button type="button" className="icon-button" aria-label="Close" onClick={() => renameDialog.current?.close()}><X size={21} /></button>
        </div>
        <label className="field">Note name
          <input name="note-name" value={renameValue} maxLength={80} onChange={(event) => setRenameValue(event.currentTarget.value)} />
        </label>
        <dl className="note-metadata"><div><dt>Created</dt><dd>{dateText(note.createdAt)}</dd></div><div><dt>Last edited</dt><dd>{dateText(note.updatedAt)}</dd></div><div><dt>Pages</dt><dd>{note.pages.length}</dd></div></dl>
        {renameError && <p className="error-text" role="alert">{renameError}</p>}
        <div className="dialog-actions"><button type="button" className="button button-outline" disabled={renameBusy} onClick={() => renameDialog.current?.close()}>Cancel</button>
          <button className="button button-primary" disabled={renameBusy}>{renameBusy ? "Saving…" : "Save"}</button></div>
      </form>
    </dialog>
    <dialog ref={uploadDialog} className="page-picker-dialog" aria-labelledby="upload-title" onClose={() => { setUploadPages([]); setUploadErrors([]); }}>
      <div className="dialog-header"><div><h2 id="upload-title">Add pages</h2><p>Select the document pages to add to this note.</p></div>
        <button type="button" className="icon-button" aria-label="Close" onClick={() => uploadDialog.current?.close()}><X size={21} /></button></div>
      {uploadErrors.length > 0 && <div className="upload-errors" role="alert">{uploadErrors.map((error) => <p key={error}>{error}</p>)}</div>}
      {uploadPages.length > 0 && <>
        <div className="picker-actions"><button type="button" onClick={() => setUploadSelection(uploadPages.map((item) => item.id))}>Select all</button><button type="button" onClick={() => setUploadSelection([])}>Clear</button>
          <span>{uploadSelection.length} of {uploadPages.length} pages</span></div>
        <div className="page-picker-grid">{uploadPages.map((item) => <label className="page-picker-item" key={item.id}>
          <input type="checkbox" checked={uploadSelection.includes(item.id)} onChange={(event) => {
            const checked = event.currentTarget.checked;
            setUploadSelection((current) => checked ? [...current, item.id] : current.filter((id) => id !== item.id));
          }} />
          <BlobPreview blob={item.background} label={`${item.filename}, page ${item.pageNumber}`} />
          <span>{item.filename} · {item.pageNumber}</span>
        </label>)}</div>
      </>}
      <p className="file-limit-note">PDF, DOCX, PNG, or JPEG · up to 20 MB per file</p>
      <div className="dialog-actions"><button type="button" className="button button-outline" onClick={() => uploadDialog.current?.close()}>Cancel</button>
        {uploadPages.length > 0 && <button type="button" className="button button-primary" disabled={!uploadSelection.length || uploadBusy} onClick={() => void confirmUpload()}>{uploadBusy ? "Adding…" : `Add ${uploadSelection.length} pages`}</button>}</div>
    </dialog>
    <dialog ref={exportDialog} className="page-picker-dialog" aria-labelledby="export-title" onClose={() => setExportSelection([])}>
      <div className="dialog-header"><div><h2 id="export-title">Export PDF</h2><p>Choose the pages to include.</p></div>
        <button type="button" className="icon-button" aria-label="Close" onClick={() => exportDialog.current?.close()}><X size={21} /></button></div>
      <div className="picker-actions"><button type="button" onClick={() => setExportSelection(note.pages.map((item) => item.id))}>Select all</button><button type="button" onClick={() => setExportSelection([])}>Clear</button>
        <span>{selectedForExport.length} of {note.pages.length} pages</span></div>
      <div className="page-picker-grid">{note.pages.map((item, index) => <label className="page-picker-item" key={item.id}>
        <input type="checkbox" checked={exportSelection.includes(item.id)} onChange={(event) => {
          const checked = event.currentTarget.checked;
          setExportSelection((current) => checked ? [...current, item.id] : current.filter((id) => id !== item.id));
        }} />
        <NotePagePreview paper={note.paper} paperSpacing={note.paperSpacing} page={item} label={`Page ${index + 1}`} resolution={0.6} />
        <span>Page {index + 1}</span>
      </label>)}</div>
      <div className="dialog-actions"><button type="button" className="button button-outline" onClick={() => exportDialog.current?.close()}>Cancel</button>
        <button type="button" className="button button-primary" disabled={!exportSelection.length || exportBusy} onClick={() => void confirmExport()}>{exportBusy ? "Preparing…" : `Download ${exportSelection.length} pages`}</button></div>
    </dialog>
  </div>;
}
