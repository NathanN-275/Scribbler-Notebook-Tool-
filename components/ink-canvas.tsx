"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent, type TouchEvent as ReactTouchEvent } from "react";
import { ClipboardPaste, Copy, RotateCw, Trash2 } from "lucide-react";
import type { EraserMode, Page, PaperType, Point, Stroke, TextBox } from "../lib/notebooks";
import { caughtByLasso, caughtPolygonByLasso, drawStroke, eraseStrokePoints, hitsStroke, pageHeight, pageWidth } from "../lib/ink";
import { boxCenter, hitsTextBox, resizeTextBox, selectionBounds, selectionTransform, textBoxCorners, transformBox, transformStroke, transformTextBox, type Bounds, type PageItems, type ResizeEdge, type SelectionTransform } from "../lib/selection";
import { textFontSize, textLineHeight, textPaddingX, textPaddingY } from "../lib/text";
import { paperStyle } from "./paper-controls";
import { shapePoints, type ShapeKind } from "../lib/shapes";

export type DrawingTool =
  | { type: "pen" | "pencil"; color: string; width: number }
  | { type: "shape"; kind: ShapeKind; color: string; width: number }
  | { type: "eraser"; radius: number; mode: EraserMode }
  | { type: "lasso" | "pan" | "text" };

export type EditOptions = { /** Edits sharing a key in quick succession form one undo step, e.g. typing in one text box. */ coalesce?: string };
type EditPage = (pageId: string, update: (page: Page) => Page, options?: EditOptions) => void;
type EraseGesture = { type: "erase"; radius: number; mode: EraserMode; edits: Map<string, Stroke[]> };
type TransformAction = "move" | "resize" | "rotate";
type TransformGesture = {
  type: "transform"; action: TransformAction; start: Point; ids: Set<string>; transform: SelectionTransform;
};
type Gesture = { pointerId: number; last: Point } & (
  | { type: "draw"; stroke: Stroke }
  | { type: "shape"; kind: ShapeKind; start: Point; stroke: Stroke }
  | EraseGesture
  | { type: "lasso"; boundary: Point[] }
  | TransformGesture
  | { type: "pan"; start: Point; scrollLeft: number; scrollTop: number }
);
type TouchZoomGesture = { distance: number; zoom: number; contentX: number; contentY: number };
type BoxResize = { pointerId: number; box: TextBox; edge: ResizeEdge; start: Point; undoKey: string };

/** A text box can't get smaller than one short line of text at its text scale. */
function minimumTextBoxSize(box: TextBox) {
  const scale = box.textScale ?? 1;
  return { width: (2 * textPaddingX + textFontSize * 2) * scale, height: (2 * textPaddingY + textFontSize * textLineHeight) * scale };
}

function boxResizeLimits(box: TextBox) {
  return { min: minimumTextBoxSize(box), max: { width: pageWidth, height: pageHeight } };
}

const textPlaceholder = "Type something…";
const pasteOffset = 24;

function boxStyle(box: Bounds, angle = 0): CSSProperties {
  return {
    left: `${box.x / pageWidth * 100}%`, top: `${box.y / pageHeight * 100}%`,
    width: `${box.width / pageWidth * 100}%`, height: `${box.height / pageHeight * 100}%`,
    transform: angle ? `rotate(${angle}rad)` : undefined,
  };
}

function applyErasure(strokes: Stroke[], eraser: EraseGesture) {
  return strokes.flatMap((stroke) => eraser.edits.get(stroke.id) ?? stroke);
}

function commitInkGesture(current: Gesture | null, pageId: string, onEdit: EditPage) {
  if (current?.type === "draw") {
    onEdit(pageId, (page) => ({ ...page, strokes: [...page.strokes, current.stroke] }));
  } else if (current?.type === "erase" && current.edits.size) {
    onEdit(pageId, (page) => ({ ...page, strokes: applyErasure(page.strokes, current) }));
  }
}

export function InkCanvas({ page, pageNumber, paper, paperSpacing, tool, zoom, clipboard, toolShortcuts, onCopy, onEdit, onZoomChange }: {
  page: Page;
  pageNumber: number;
  paper: PaperType;
  paperSpacing: number;
  tool: DrawingTool;
  zoom: number;
  clipboard?: PageItems;
  toolShortcuts: Record<"pen" | "pencil" | "shape" | "eraser" | "text" | "pan" | "lasso", string>;
  onCopy: (items: PageItems) => void;
  onEdit: EditPage;
  onZoomChange: (zoom: number) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  /** Committed strokes drawn once, so live drawing only paints the stroke in progress on top. */
  const inkLayer = useRef<{ canvas: HTMLCanvasElement; strokes?: Stroke[]; selected?: Set<string> }>(undefined);
  const scroll = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const touchZoomGesture = useRef<TouchZoomGesture | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [preview, setPreview] = useState<SelectionTransform>();
  const boxResize = useRef<BoxResize>(undefined);
  /** A box that was just resized; after it re-renders at its new width it grows if its text no longer fits. */
  const boxToFit = useRef<{ id: string; undoKey: string }>(undefined);
  /** Counts drags so each one is its own undo step, while its follow-up height fit joins it. */
  const resizeCount = useRef(0);
  const [boxPreview, setBoxPreview] = useState<{ id: string; bounds: Bounds }>();
  const pendingFocusBoxId = useRef<string>(undefined);
  const [, requestRender] = useReducer((count: number) => count + 1, 0);
  const [selectionTool, setSelectionTool] = useState(tool.type);
  if (selectionTool !== tool.type) {
    // Switching tools clears the selection; adjust during render instead of in an effect.
    setSelectionTool(tool.type);
    setSelectedIds([]);
  }
  const selectable = tool.type === "lasso" || tool.type === "pan";
  const activeShape = tool.type === "shape" ? tool.kind : undefined;
  const selection = useMemo(() => {
    const ids = new Set(selectable ? selectedIds : []);
    return {
      strokes: tool.type === "lasso" ? page.strokes.filter((stroke) => ids.has(stroke.id)) : [],
      textBoxes: page.textBoxes.filter((box) => ids.has(box.id)),
    };
  }, [page, selectable, selectedIds, tool.type]);
  const selected = useMemo(() => new Set([...selection.strokes, ...selection.textBoxes].map((item) => item.id)), [selection]);
  const bounds = useMemo(() => selectionBounds(selection), [selection]);
  const backgroundUrl = useMemo(() => page.background ? URL.createObjectURL(page.background) : undefined, [page.background]);

  useEffect(() => () => { if (backgroundUrl) URL.revokeObjectURL(backgroundUrl); }, [backgroundUrl]);

  useLayoutEffect(() => {
    const boxId = pendingFocusBoxId.current;
    if (!boxId) return;
    pendingFocusBoxId.current = undefined;
    canvas.current?.parentElement?.querySelector<HTMLTextAreaElement>(`textarea[data-text-box="${boxId}"]`)?.focus();
  });

  useLayoutEffect(() => {
    const pending = boxToFit.current;
    if (!pending) return;
    boxToFit.current = undefined;
    const boxId = pending.id;
    const element = canvas.current?.parentElement?.querySelector<HTMLElement>(`[data-box-id="${boxId}"] :is(textarea, .text-box-content)`);
    const layer = element?.closest<HTMLElement>(".text-layer");
    const box = page.textBoxes.find((item) => item.id === boxId);
    if (!element || !layer?.clientHeight || !box || element.scrollHeight <= element.clientHeight + 1) return;
    const borders = element.offsetHeight - element.clientHeight;
    const needed = Math.ceil((element.scrollHeight + borders) * pageHeight / layer.clientHeight);
    updateTextBox(boxId, { height: Math.min(Math.max(box.height, needed), Math.max(box.height, pageHeight - box.y)) }, { coalesce: pending.undoKey });
  });

  useEffect(() => {
    const pageId = page.id;
    return () => {
      commitInkGesture(gesture.current, pageId, onEdit);
      gesture.current = null;
    };
  }, [onEdit, page.id]);

  const deleteSelection = useCallback(() => {
    if (!selected.size || gesture.current) return;
    onEdit(page.id, (current) => ({
      ...current,
      strokes: current.strokes.filter((stroke) => !selected.has(stroke.id)),
      textBoxes: current.textBoxes.filter((box) => !selected.has(box.id)),
    }));
    setSelectedIds([]);
  }, [onEdit, page.id, selected]);

  const copySelection = useCallback(() => {
    if (selected.size && !gesture.current) onCopy(selection);
  }, [onCopy, selected, selection]);

  const pasteSelection = useCallback(() => {
    if (!clipboard || gesture.current) return;
    const copiedBounds = selectionBounds(clipboard);
    if (!copiedBounds) return;
    const offset = {
      x: Math.max(-copiedBounds.x, Math.min(pasteOffset, pageWidth - copiedBounds.x - copiedBounds.width)),
      y: Math.max(-copiedBounds.y, Math.min(pasteOffset, pageHeight - copiedBounds.y - copiedBounds.height)),
    };
    const transform = { ...selectionTransform({ x: 0, y: 0 }), offset };
    const strokes = clipboard.strokes.map((stroke) => ({ ...transformStroke(stroke, transform), id: crypto.randomUUID() }));
    const textBoxes = clipboard.textBoxes.map((box) => ({ ...transformTextBox(box, transform), id: crypto.randomUUID() }));
    onEdit(page.id, (current) => ({ ...current, strokes: [...current.strokes, ...strokes], textBoxes: [...current.textBoxes, ...textBoxes] }));
    setSelectedIds([...strokes, ...textBoxes].map((item) => item.id));
  }, [clipboard, onEdit, page.id]);

  function applySelectionTransform(ids: Set<string>, transform: SelectionTransform) {
    if (transform.scale === 1 && !transform.angle && !transform.offset.x && !transform.offset.y) return;
    onEdit(page.id, (current) => ({
      ...current,
      strokes: current.strokes.map((stroke) => ids.has(stroke.id) ? transformStroke(stroke, transform) : stroke),
      textBoxes: current.textBoxes.map((box) => ids.has(box.id) ? transformTextBox(box, transform) : box),
    }));
  }

  useEffect(() => {
    if (!selectable) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || gesture.current || !(event.target instanceof HTMLElement) ||
        event.target.closest("input, textarea, select, [contenteditable], dialog")) return;
      if ((event.key === "Backspace" || event.key === "Delete") && selected.size) {
        event.preventDefault();
        deleteSelection();
      } else if (event.key === "Escape") setSelectedIds([]);
      else if (tool.type === "lasso" && (event.metaKey || event.ctrlKey)) {
        const key = event.key.toLowerCase();
        if (key === "c" && selected.size && !window.getSelection()?.toString()) {
          event.preventDefault();
          copySelection();
        } else if (key === "v" && clipboard) {
          event.preventDefault();
          pasteSelection();
        }
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [clipboard, copySelection, deleteSelection, pasteSelection, selectable, selected.size, tool.type]);

  const paint = useCallback(() => {
    const element = canvas.current;
    const ctx = element?.getContext("2d");
    if (!element || !ctx) return;
    const current = gesture.current;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, element.width, element.height);
    if (current?.type === "erase" || current?.type === "transform") {
      // These gestures change committed strokes, so draw everything directly.
      ctx.setTransform(element.width / pageWidth, 0, 0, element.height / pageHeight, 0, 0);
      const strokes = current.type === "erase" ? applyErasure(page.strokes, current) : page.strokes;
      for (const stroke of strokes) {
        const displayed = current.type === "transform" && current.ids.has(stroke.id) ? transformStroke(stroke, current.transform) : stroke;
        drawStroke(ctx, displayed, selected.has(stroke.id));
      }
    } else {
      const layer = inkLayer.current ?? { canvas: document.createElement("canvas") };
      inkLayer.current = layer;
      if (layer.canvas.width !== element.width || layer.canvas.height !== element.height || layer.strokes !== page.strokes || layer.selected !== selected) {
        layer.canvas.width = element.width;
        layer.canvas.height = element.height;
        const layerCtx = layer.canvas.getContext("2d");
        if (layerCtx) {
          layerCtx.setTransform(element.width / pageWidth, 0, 0, element.height / pageHeight, 0, 0);
          layerCtx.clearRect(0, 0, pageWidth, pageHeight);
          for (const stroke of page.strokes) drawStroke(layerCtx, stroke, selected.has(stroke.id));
        }
        layer.strokes = page.strokes;
        layer.selected = selected;
      }
      ctx.drawImage(layer.canvas, 0, 0);
      ctx.setTransform(element.width / pageWidth, 0, 0, element.height / pageHeight, 0, 0);
    }
    if (current?.type === "draw") drawStroke(ctx, current.stroke, false);
    if (current?.type === "shape") drawStroke(ctx, current.stroke, false);
    if (current?.type === "lasso") {
      ctx.beginPath();
      current.boundary.forEach((point, index) => index === 0 ? ctx.moveTo(point.x, point.y) : ctx.lineTo(point.x, point.y));
      ctx.closePath();
      ctx.fillStyle = "rgba(59, 133, 98, .12)";
      ctx.fill();
      ctx.strokeStyle = "#397c5a";
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }, [page, selected]);

  useEffect(() => {
    if (gesture.current?.type === "shape") { gesture.current = null; paint(); }
  }, [tool.type, activeShape, paint]);

  useEffect(() => {
    function cancelShape(event: KeyboardEvent) {
      if (event.key !== "Escape" || gesture.current?.type !== "shape") return;
      event.preventDefault();
      gesture.current = null;
      paint();
    }
    window.addEventListener("keydown", cancelShape);
    return () => window.removeEventListener("keydown", cancelShape);
  }, [paint]);

  useLayoutEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const resize = () => {
      const { width, height } = element.getBoundingClientRect();
      const scale = window.devicePixelRatio || 1;
      const nextWidth = Math.max(1, Math.round(width * scale));
      const nextHeight = Math.max(1, Math.round(height * scale));
      if (element.width !== nextWidth) element.width = nextWidth;
      if (element.height !== nextHeight) element.height = nextHeight;
      paint();
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    return () => observer.disconnect();
  }, [paint]);

  function pointOnPage(event: PointerEvent<HTMLElement>, clamp = true): Point {
    const rect = canvas.current!.getBoundingClientRect();
    const x = (event.clientX - rect.left) * pageWidth / rect.width;
    const y = (event.clientY - rect.top) * pageHeight / rect.height;
    return clamp ? { x: Math.max(0, Math.min(pageWidth, x)), y: Math.max(0, Math.min(pageHeight, y)) } : { x, y };
  }

  function beginTouchZoom(event: ReactTouchEvent<HTMLDivElement>) {
    if (event.touches.length !== 2) return;
    const [first, second] = [event.touches[0], event.touches[1]];
    const centerX = (first.clientX + second.clientX) / 2;
    const centerY = (first.clientY + second.clientY) / 2;
    const rect = event.currentTarget.getBoundingClientRect();
    gesture.current = null;
    setPreview(undefined);
    paint();
    const distance = Math.hypot(first.clientX - second.clientX, first.clientY - second.clientY);
    touchZoomGesture.current = {
      distance: Math.max(1, distance), zoom,
      contentX: (centerX - rect.left + event.currentTarget.scrollLeft) / zoom,
      contentY: (centerY - rect.top + event.currentTarget.scrollTop) / zoom,
    };
  }

  function updateTouchZoom(event: ReactTouchEvent<HTMLDivElement>) {
    const initial = touchZoomGesture.current;
    if (!initial || event.touches.length !== 2) return;
    const [first, second] = [event.touches[0], event.touches[1]];
    const centerX = (first.clientX + second.clientX) / 2;
    const centerY = (first.clientY + second.clientY) / 2;
    const rect = event.currentTarget.getBoundingClientRect();
    const distance = Math.hypot(first.clientX - second.clientX, first.clientY - second.clientY);
    const nextZoom = Math.max(.5, Math.min(2, Math.round(initial.zoom * distance / initial.distance * 10) / 10));
    onZoomChange(nextZoom);
    event.currentTarget.scrollLeft = initial.contentX * nextZoom - (centerX - rect.left);
    event.currentTarget.scrollTop = initial.contentY * nextZoom - (centerY - rect.top);
  }

  function endTouchZoom(event: ReactTouchEvent<HTMLDivElement>) {
    if (event.touches.length < 2) touchZoomGesture.current = null;
  }

  function startTransform(event: PointerEvent<HTMLElement>, action: TransformAction, ids: Set<string>, origin: Point) {
    if (!event.isPrimary || event.button !== 0 || gesture.current) return;
    const start = pointOnPage(event, false);
    event.currentTarget.setPointerCapture(event.pointerId);
    gesture.current = { pointerId: event.pointerId, last: start, type: "transform", action, start, ids, transform: selectionTransform(origin) };
  }

  function eraseBetween(from: Point, to: Point, eraser: EraseGesture) {
    for (const stroke of page.strokes) {
      if (eraser.mode === "stroke") {
        if (!eraser.edits.has(stroke.id) && hitsStroke(stroke, from, to, eraser.radius)) eraser.edits.set(stroke.id, []);
        continue;
      }

      const fragments = eraser.edits.get(stroke.id) ?? [stroke];
      let changed = false;
      const remaining = fragments.flatMap((fragment) => {
        const trimmed = eraseStrokePoints(fragment, from, to, eraser.radius);
        if (!trimmed) return fragment;
        changed = true;
        return trimmed;
      });
      if (changed) eraser.edits.set(stroke.id, remaining);
    }
  }

  function startGesture(event: PointerEvent<HTMLCanvasElement>) {
    if (!event.isPrimary || event.button !== 0 || gesture.current) return;
    const point = pointOnPage(event);
    const base = { pointerId: event.pointerId, last: point };
    if (tool.type === "text") {
      const empty = page.textBoxes.findLast((box) => !box.text.trim());
      const width = empty?.width ?? 260;
      const height = empty?.height ?? 78;
      const position = { x: Math.max(0, Math.min(point.x, pageWidth - width)), y: Math.max(0, Math.min(point.y, pageHeight - height)) };
      const box: TextBox = { id: crypto.randomUUID(), ...position, width, height, text: "" };
      if (empty) updateTextBox(empty.id, position);
      else onEdit(page.id, (current) => ({ ...current, textBoxes: [...current.textBoxes, box] }));
      pendingFocusBoxId.current = empty?.id ?? box.id;
      requestRender();
      return;
    }
    const hitBox = page.textBoxes.findLast((box) => hitsTextBox(box, point));
    if (tool.type === "pan" && hitBox) {
      setSelectedIds([hitBox.id]);
      startTransform(event, "move", new Set([hitBox.id]), point);
      return;
    }
    if (tool.type === "lasso" && (hitBox && selected.has(hitBox.id) ||
      selection.strokes.some((stroke) => hitsStroke(stroke, point, point, 12)))) {
      startTransform(event, "move", selected, point);
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    if (tool.type === "pen" || tool.type === "pencil") {
      gesture.current = { ...base, type: "draw", stroke: { id: crypto.randomUUID(), tool: tool.type, color: tool.color, width: tool.width, points: [point] } };
    } else if (tool.type === "shape") {
      gesture.current = { ...base, type: "shape", kind: tool.kind, start: point,
        stroke: { id: crypto.randomUUID(), tool: "pen", color: tool.color, width: tool.width, points: [] } };
    } else if (tool.type === "eraser") {
      const eraser = { ...base, type: "erase" as const, radius: tool.radius, mode: tool.mode, edits: new Map<string, Stroke[]>() };
      eraseBetween(point, point, eraser);
      gesture.current = eraser;
    } else if (tool.type === "pan") {
      setSelectedIds([]);
      gesture.current = { ...base, type: "pan", start: { x: event.clientX, y: event.clientY }, scrollLeft: scroll.current?.scrollLeft ?? 0, scrollTop: scroll.current?.scrollTop ?? 0 };
    } else if (tool.type === "lasso") {
      setSelectedIds([]);
      gesture.current = { ...base, type: "lasso", boundary: [point] };
    }
    paint();
  }

  function updateGesture(event: PointerEvent<HTMLElement>) {
    const current = gesture.current;
    if (!current || current.pointerId !== event.pointerId) return;
    const point = pointOnPage(event, current.type !== "transform");
    if (current.type === "pan") {
      if (scroll.current) {
        scroll.current.scrollLeft = current.scrollLeft - (event.clientX - current.start.x);
        scroll.current.scrollTop = current.scrollTop - (event.clientY - current.start.y);
      }
      current.last = point;
      return;
    }
    if (point.x === current.last.x && point.y === current.last.y) return;
    if (current.type === "draw") current.stroke.points.push(point);
    if (current.type === "shape") current.stroke.points = shapePoints(current.kind, current.start, point);
    if (current.type === "lasso") current.boundary.push(point);
    if (current.type === "erase") eraseBetween(current.last, point, current);
    if (current.type === "transform") {
      const { origin } = current.transform;
      const start = { x: current.start.x - origin.x, y: current.start.y - origin.y };
      const next = { x: point.x - origin.x, y: point.y - origin.y };
      const transform = selectionTransform(origin);
      if (current.action === "move") transform.offset = { x: point.x - current.start.x, y: point.y - current.start.y };
      else if (current.action === "rotate") transform.angle = Math.atan2(next.y, next.x) - Math.atan2(start.y, start.x);
      else {
        const projectedScale = (next.x * start.x + next.y * start.y) / (start.x ** 2 + start.y ** 2);
        transform.scale = Math.max(0.2, Math.min(5, projectedScale));
      }
      current.transform = transform;
      setPreview(transform);
    }
    current.last = point;
    paint();
  }

  function finishGesture(event: PointerEvent<HTMLElement>, cancel = false) {
    const current = gesture.current;
    if (!current || current.pointerId !== event.pointerId) return;
    if (!cancel) updateGesture(event);
    gesture.current = null;
    if (current.type === "transform") setPreview(undefined);
    commitInkGesture(current, page.id, onEdit);
    if (!cancel) {
      if (current.type === "shape" && current.stroke.points.length) {
        onEdit(page.id, (currentPage) => ({ ...currentPage, strokes: [...currentPage.strokes, current.stroke] }));
      }
      if (current.type === "lasso" && current.boundary.length >= 3) {
        setSelectedIds([
          ...page.strokes.filter((stroke) => caughtByLasso(stroke, current.boundary)).map((stroke) => stroke.id),
          ...page.textBoxes.filter((box) => caughtPolygonByLasso(textBoxCorners(box), current.boundary)).map((box) => box.id),
        ]);
      } else if (current.type === "lasso" && current.boundary.length === 1) {
        const hit = page.textBoxes.findLast((box) => hitsTextBox(box, current.last)) ??
          page.strokes.findLast((stroke) => hitsStroke(stroke, current.last, current.last, 12));
        if (hit) setSelectedIds([hit.id]);
      }
      if (current.type === "transform") applySelectionTransform(current.ids, current.transform);
    }
    paint();
  }

  function updateTextBox(id: string, update: Partial<TextBox>, options?: EditOptions) {
    onEdit(page.id, (data) => {
      const box = data.textBoxes.find((item) => item.id === id);
      if (!box || Object.entries(update).every(([key, value]) => box[key as keyof TextBox] === value)) return data;
      return { ...data, textBoxes: data.textBoxes.map((item) => item.id === id ? { ...item, ...update } : item) };
    }, options);
  }

  function startBoxResize(event: PointerEvent<HTMLElement>, box: TextBox, edge: ResizeEdge) {
    if (!event.isPrimary || event.button !== 0 || boxResize.current || gesture.current) return;
    // Keep focus in the text box being edited and stop the canvas from starting a stroke.
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    resizeCount.current += 1;
    boxResize.current = { pointerId: event.pointerId, box, edge, start: pointOnPage(event, false), undoKey: `resize:${box.id}:${resizeCount.current}` };
  }

  function updateBoxResize(event: PointerEvent<HTMLElement>) {
    const current = boxResize.current;
    if (!current || current.pointerId !== event.pointerId) return;
    const point = pointOnPage(event, false);
    const { min, max } = boxResizeLimits(current.box);
    const bounds = resizeTextBox(current.box, current.edge, { x: point.x - current.start.x, y: point.y - current.start.y }, min, max);
    setBoxPreview({ id: current.box.id, bounds });
  }

  function finishBoxResize(event: PointerEvent<HTMLElement>, cancel = false) {
    const current = boxResize.current;
    if (!current || current.pointerId !== event.pointerId) return;
    boxResize.current = undefined;
    setBoxPreview(undefined);
    if (cancel) return;
    const point = pointOnPage(event, false);
    const { min, max } = boxResizeLimits(current.box);
    boxToFit.current = { id: current.box.id, undoKey: current.undoKey };
    updateTextBox(current.box.id, resizeTextBox(current.box, current.edge, { x: point.x - current.start.x, y: point.y - current.start.y }, min, max), { coalesce: current.undoKey });
    requestRender();
  }

  function keyboardBoxResize(event: ReactKeyboardEvent<HTMLButtonElement>, box: TextBox) {
    const step = event.shiftKey ? 40 : 10;
    const delta = event.key === "ArrowRight" ? { x: step, y: 0 } : event.key === "ArrowLeft" ? { x: -step, y: 0 } :
      event.key === "ArrowDown" ? { x: 0, y: step } : event.key === "ArrowUp" ? { x: 0, y: -step } : undefined;
    if (!delta) return;
    event.preventDefault();
    const angle = box.rotation ?? 0;
    // Arrow keys work along the box's own axes, so turn them into a page-space movement.
    const pageDelta = { x: delta.x * Math.cos(angle) - delta.y * Math.sin(angle), y: delta.x * Math.sin(angle) + delta.y * Math.cos(angle) };
    const { min, max } = boxResizeLimits(box);
    // Holding or tapping an arrow key in quick succession is one undo step.
    const undoKey = `resize-keys:${box.id}`;
    boxToFit.current = { id: box.id, undoKey };
    updateTextBox(box.id, resizeTextBox(box, "se", pageDelta, min, max), { coalesce: undoKey });
    requestRender();
  }

  /** Grows a box downward while typing so new lines stay visible; it never shrinks on its own. */
  function changeText(input: HTMLTextAreaElement, box: TextBox) {
    const layer = input.closest<HTMLElement>(".text-layer");
    const update: Partial<TextBox> = { text: input.value };
    if (layer?.clientHeight && input.scrollHeight > input.clientHeight + 1) {
      const borders = input.offsetHeight - input.clientHeight;
      const needed = (input.scrollHeight + borders) * pageHeight / layer.clientHeight;
      update.height = Math.min(Math.max(box.height, Math.ceil(needed)), Math.max(box.height, pageHeight - box.y));
    }
    updateTextBox(box.id, update, { coalesce: `text:${box.id}` });
  }

  function keyboardTransform(event: ReactKeyboardEvent<HTMLButtonElement>, action: "resize" | "rotate", origin: Point) {
    const direction = ["ArrowUp", "ArrowRight", "+"].includes(event.key) ? 1 :
      ["ArrowDown", "ArrowLeft", "-"].includes(event.key) ? -1 : 0;
    if (!direction) return;
    event.preventDefault();
    if (gesture.current) return;
    const transform = selectionTransform(origin);
    if (action === "resize") transform.scale = direction > 0 ? 1.1 : 1 / 1.1;
    else transform.angle = direction * Math.PI / 12;
    applySelectionTransform(selected, transform);
  }

  const frame = bounds && {
    x: bounds.x - Math.max(8, (60 - bounds.width) / 2),
    y: bounds.y - Math.max(8, (60 - bounds.height) / 2),
    width: Math.max(60, bounds.width + 16),
    height: Math.max(60, bounds.height + 16),
  };
  const displayedFrame = frame && preview ? transformBox(frame, preview) : frame;

  return <>
    {tool.type === "lasso" && <div className="lasso-bar">
      <span aria-live="polite">{selected.size ? `${selected.size} selected · Drag handles to resize or rotate` : "Draw around strokes or text boxes to select them."}</span>
      {selected.size > 0 && <button type="button" className="editor-tool" aria-label="Copy selection" title="Copy selection" onClick={copySelection}><Copy size={18} /></button>}
      {clipboard && <button type="button" className="editor-tool" aria-label="Paste selection" title="Paste selection" onClick={pasteSelection}><ClipboardPaste size={18} /></button>}
      {selected.size > 0 && <button type="button" className="editor-tool" aria-label="Delete selected objects" title="Delete selected objects" onClick={deleteSelection}><Trash2 size={18} /></button>}
    </div>}
    <div ref={scroll} className="paper-scroll" onTouchStart={beginTouchZoom} onTouchMove={updateTouchZoom} onTouchEnd={endTouchZoom} onTouchCancel={endTouchZoom}>
      <div className="paper-zoom" style={{ "--zoom": zoom } as CSSProperties}>
        <div className={`editor-paper ${paper}`} style={paperStyle(paperSpacing)}>
          {backgroundUrl && <img className="page-background" src={backgroundUrl} alt="Imported page background" />}
          <canvas ref={canvas} className={`ink-canvas tool-${tool.type}`} role="application" tabIndex={0} aria-label={`Drawing surface, page ${pageNumber}. Press ${toolShortcuts.pen.toUpperCase()} for pen, ${toolShortcuts.pencil.toUpperCase()} for pencil, ${toolShortcuts.shape.toUpperCase()} for shapes, ${toolShortcuts.eraser.toUpperCase()} for eraser, ${toolShortcuts.text.toUpperCase()} for text, ${toolShortcuts.pan.toUpperCase()} for pan, or ${toolShortcuts.lasso.toUpperCase()} for lasso.`}
            onPointerDown={startGesture} onPointerMove={updateGesture} onPointerUp={(event) => finishGesture(event)}
            onPointerCancel={(event) => finishGesture(event, true)} onLostPointerCapture={(event) => finishGesture(event, true)} />
          <div className={`text-layer ${tool.type === "text" ? "text-editing" : ""}`}>
            {page.textBoxes.map((box) => {
              const isSelected = selected.has(box.id);
              const transformed = preview && isSelected ? transformTextBox(box, preview) : box;
              const resizing = boxPreview?.id === box.id;
              const displayed = resizing ? { ...transformed, ...boxPreview.bounds } : transformed;
              const empty = !box.text.trim();
              // Resize handles show on text boxes while typing, and on the one box the Pan tool has selected.
              const resizable = tool.type === "text" || (tool.type === "pan" && isSelected && selected.size === 1);
              return <div key={box.id} data-box-id={box.id}
                className={`text-box${isSelected ? " text-selected" : ""}${empty ? " text-empty" : ""}${resizing ? " text-resizing" : ""}`}
                style={{ ...boxStyle(displayed, displayed.rotation), "--text-scale": displayed.textScale ?? 1 } as CSSProperties}>
                {tool.type === "text" ? <textarea data-text-box={box.id} aria-label={`Text box on page ${pageNumber}`} placeholder={textPlaceholder} value={box.text}
                  onChange={(event) => changeText(event.currentTarget, box)} /> : <div className="text-box-content">{empty ? textPlaceholder : box.text}</div>}
                {resizable && <>
                  <span className="text-box-handle text-box-handle-e" aria-hidden="true"
                    onPointerDown={(event) => startBoxResize(event, box, "e")} onPointerMove={updateBoxResize} onPointerUp={(event) => finishBoxResize(event)}
                    onPointerCancel={(event) => finishBoxResize(event, true)} onLostPointerCapture={(event) => finishBoxResize(event, true)} />
                  <span className="text-box-handle text-box-handle-s" aria-hidden="true"
                    onPointerDown={(event) => startBoxResize(event, box, "s")} onPointerMove={updateBoxResize} onPointerUp={(event) => finishBoxResize(event)}
                    onPointerCancel={(event) => finishBoxResize(event, true)} onLostPointerCapture={(event) => finishBoxResize(event, true)} />
                  <button type="button" className="text-box-handle text-box-handle-se" aria-label="Resize text box"
                    title="Drag to resize, or use the arrow keys" onKeyDown={(event) => keyboardBoxResize(event, box)}
                    onPointerDown={(event) => startBoxResize(event, box, "se")} onPointerMove={updateBoxResize} onPointerUp={(event) => finishBoxResize(event)}
                    onPointerCancel={(event) => finishBoxResize(event, true)} onLostPointerCapture={(event) => finishBoxResize(event, true)} />
                </>}
              </div>;
            })}
          </div>
          {tool.type === "lasso" && frame && displayedFrame && <div className="selection-frame" style={boxStyle(displayedFrame, preview?.angle)}>
            <button type="button" className="selection-handle selection-rotate" aria-label="Rotate selection" title="Drag to rotate or use arrow keys"
              onPointerDown={(event) => startTransform(event, "rotate", selected, boxCenter(frame))}
              onPointerMove={updateGesture} onPointerUp={(event) => finishGesture(event)}
              onPointerCancel={(event) => finishGesture(event, true)} onLostPointerCapture={(event) => finishGesture(event, true)}
              onKeyDown={(event) => keyboardTransform(event, "rotate", boxCenter(frame))}><RotateCw size={13} /></button>
            <button type="button" className="selection-handle selection-resize" aria-label="Resize selection" title="Drag to resize or use arrow keys"
              onPointerDown={(event) => startTransform(event, "resize", selected, frame)}
              onPointerMove={updateGesture} onPointerUp={(event) => finishGesture(event)}
              onPointerCancel={(event) => finishGesture(event, true)} onLostPointerCapture={(event) => finishGesture(event, true)}
              onKeyDown={(event) => keyboardTransform(event, "resize", frame)} />
          </div>}
        </div>
      </div>
    </div>
  </>;
}
