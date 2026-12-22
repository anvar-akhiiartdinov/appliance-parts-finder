import { useCallback, useEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';

export interface Transform {
  x: number;
  y: number;
  k: number;
}

const IDENTITY: Transform = { x: 0, y: 0, k: 1 };

const MIN_K = 1;
const MAX_K = 6;
const DOUBLE_TAP_K = 2.5;

/**
 * A press that drifts further than this, or lasts longer, is a pan rather than
 * a selection. Without the distinction any pan whose finger happens to lift
 * over a hotspot silently selects that part.
 */
const TAP_SLOP_PX = 8;
const TAP_MAX_MS = 300;

/** Two taps closer together than this — in time and space — are a double-tap. */
const DOUBLE_TAP_MS = 300;
const DOUBLE_TAP_SLOP_PX = 24;

interface Pointer {
  x: number;
  y: number;
}

/** Keeps the transformed content overlapping the stage at every zoom level. */
function clamp(next: Transform, width: number, height: number): Transform {
  const k = Math.min(MAX_K, Math.max(MIN_K, next.k));
  return {
    k,
    x: Math.min(0, Math.max(width * (1 - k), next.x)),
    y: Math.min(0, Math.max(height * (1 - k), next.y)),
  };
}

/**
 * Scales about a point given in stage coordinates, so the content under the
 * finger (or under the midpoint of a pinch) stays under it.
 *
 * This assumes `transform-origin: 0 0` on the transformed element, which is
 * what makes the arithmetic this simple regardless of what it contains.
 */
function zoomAbout(prev: Transform, px: number, py: number, k: number): Transform {
  const ratio = k / prev.k;
  return { k, x: px - (px - prev.x) * ratio, y: py - (py - prev.y) * ratio };
}

/**
 * Pinch-zoom and pan for the diagram, driven by pointer events.
 *
 * Pointer capture is taken late, not on pointerdown: capturing retargets the
 * synthesised click to the stage, which would stop hotspot clicks firing at
 * all. So a press starts uncaptured — it might still be a tap — and capture is
 * claimed only once the gesture is *known* to be a drag or a pinch, at which
 * point the click is unwanted anyway. Without this a finger that strays
 * outside the stage (only ~58% of viewport height) aborts the gesture
 * mid-pan.
 */
export function usePanZoom(enabled: boolean, resetKey: string | null) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [transform, setTransform] = useState<Transform>(IDENTITY);

  const pointers = useRef(new Map<number, Pointer>());
  const press = useRef<{ x: number; y: number; at: number; moved: boolean } | null>(null);
  const pinch = useRef<{ distance: number; transform: Transform } | null>(null);
  const lastTap = useRef<{ x: number; y: number; at: number } | null>(null);
  // Read by the hotspot click handler to reject clicks that ended a pan.
  const tapped = useRef(false);

  // A new diagram starts fit to the stage rather than inheriting the last
  // diagram's zoom.
  useEffect(() => {
    setTransform(IDENTITY);
    pointers.current.clear();
    press.current = null;
    pinch.current = null;
  }, [resetKey]);

  /**
   * Claimed at the moment a press stops being a possible tap, so pointer
   * events keep arriving even when the finger leaves the stage.
   */
  const capture = useCallback((pointerId: number) => {
    const stage = stageRef.current;
    if (stage && !stage.hasPointerCapture(pointerId)) stage.setPointerCapture(pointerId);
  }, []);

  const stagePoint = useCallback((clientX: number, clientY: number) => {
    const rect = stageRef.current?.getBoundingClientRect();
    return rect ? { x: clientX - rect.left, y: clientY - rect.top } : { x: 0, y: 0 };
  }, []);

  const applyClamped = useCallback((next: Transform) => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return;
    setTransform(clamp(next, rect.width, rect.height));
  }, []);

  const endGesture = useCallback((event: ReactPointerEvent) => {
    pointers.current.delete(event.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
    if (pointers.current.size > 0) return;

    const started = press.current;
    press.current = null;
    if (!started) return;

    const isTap = !started.moved && Date.now() - started.at <= TAP_MAX_MS;
    tapped.current = isTap;
    if (!isTap) return;

    const previous = lastTap.current;
    const now = Date.now();
    const isDoubleTap =
      previous !== null &&
      now - previous.at <= DOUBLE_TAP_MS &&
      Math.hypot(started.x - previous.x, started.y - previous.y) <= DOUBLE_TAP_SLOP_PX;

    if (isDoubleTap) {
      lastTap.current = null;
      // A double-tap is a zoom gesture, not a selection.
      tapped.current = false;
      const point = stagePoint(started.x, started.y);
      setTransform((prev) => {
        const rect = stageRef.current?.getBoundingClientRect();
        if (!rect) return prev;
        const target = prev.k > MIN_K ? MIN_K : DOUBLE_TAP_K;
        return clamp(zoomAbout(prev, point.x, point.y, target), rect.width, rect.height);
      });
      return;
    }

    lastTap.current = { x: started.x, y: started.y, at: now };
  }, [stagePoint]);

  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });

    if (pointers.current.size === 1) {
      press.current = { x: event.clientX, y: event.clientY, at: Date.now(), moved: false };
      return;
    }

    if (pointers.current.size === 2) {
      // Two fingers down is never a tap, whatever the first one was doing.
      if (press.current) press.current.moved = true;
      for (const id of pointers.current.keys()) capture(id);
      const [a, b] = [...pointers.current.values()];
      pinch.current = { distance: Math.hypot(a.x - b.x, a.y - b.y), transform };
    }
  }, [capture, transform]);

  const onPointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const previous = pointers.current.get(event.pointerId);
    if (!previous) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });

    if (press.current && !press.current.moved) {
      const drift = Math.hypot(event.clientX - press.current.x, event.clientY - press.current.y);
      if (drift > TAP_SLOP_PX) {
        press.current.moved = true;
        capture(event.pointerId);
      }
    }

    if (pointers.current.size >= 2) {
      const start = pinch.current;
      if (!start) return;
      const [a, b] = [...pointers.current.values()];
      const distance = Math.hypot(a.x - b.x, a.y - b.y);
      if (start.distance === 0) return;
      const midpoint = stagePoint((a.x + b.x) / 2, (a.y + b.y) / 2);
      const k = Math.min(MAX_K, Math.max(MIN_K, start.transform.k * (distance / start.distance)));
      applyClamped(zoomAbout(start.transform, midpoint.x, midpoint.y, k));
      return;
    }

    // Single pointer: pan. Ignored at k=1, where clamping pins it anyway.
    setTransform((prev) => {
      const rect = stageRef.current?.getBoundingClientRect();
      if (!rect || prev.k === MIN_K) return prev;
      return clamp(
        { ...prev, x: prev.x + (event.clientX - previous.x), y: prev.y + (event.clientY - previous.y) },
        rect.width,
        rect.height,
      );
    });
  }, [applyClamped, capture, stagePoint]);

  /**
   * Only meaningful for a press still inside the tap window — anything that
   * has become a gesture holds pointer capture and will get its pointerup.
   */
  const onPointerLeave = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (stageRef.current?.hasPointerCapture(event.pointerId)) return;
    endGesture(event);
  }, [endGesture]);

  /** True when the gesture that just finished was a tap, not the end of a pan. */
  const wasTap = useCallback(() => tapped.current, []);

  const handlers = enabled
    ? {
        onPointerDown,
        onPointerMove,
        onPointerUp: endGesture,
        onPointerCancel: endGesture,
        onPointerLeave,
      }
    : {};

  return { transform, stageRef, handlers, wasTap };
}
