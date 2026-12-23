import type { Camera } from './camera.ts';

const WHEEL_ZOOM = 0.0016;
/** A trackpad pinch arrives as small wheel steps with the control key set. */
const TRACKPAD_PINCH_ZOOM = 0.01;
/** A press that moves less than this is a tap. */
export const TAP_PIXELS = 6;
const LINE_PIXELS = 16;

export interface ControlEvents {
  /** The visitor started to move the view by hand. */
  onMove?(): void;
  /** A click or tap that did not turn into a drag. */
  onTap?(x: number, y: number): void;
}

/** Connects mouse, touch and wheel to the camera. Returns a function that disconnects them. */
export function attachControls(
  element: HTMLElement,
  camera: Camera,
  events: ControlEvents = {},
): () => void {
  const pointers = new Map<number, [number, number]>();
  let pressedAt: [number, number] = [0, 0];
  let isTap = false;
  let pinchDistance = 0;
  let pinchFov = 0;

  const seconds = (event: Event) => event.timeStamp / 1000;
  const place = (event: MouseEvent): [number, number] => {
    const box = element.getBoundingClientRect();
    return [event.clientX - box.left, event.clientY - box.top];
  };
  const spread = () => {
    const [a, b] = [...pointers.values()];
    return {
      distance: Math.max(1, Math.hypot(a[0] - b[0], a[1] - b[1])),
      middle: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] as const,
    };
  };

  /** Starts a new gesture with the fingers that are on the screen now. */
  const regrab = () => {
    if (pointers.size === 1) {
      camera.grab(...[...pointers.values()][0]);
    } else if (pointers.size === 2) {
      const { distance, middle } = spread();
      camera.grab(...middle);
      pinchDistance = distance;
      pinchFov = camera.fov;
    }
  };

  const onDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    element.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, place(event));
    pressedAt = place(event);
    isTap = pointers.size === 1;
    regrab();
  };

  const onPointerMove = (event: PointerEvent) => {
    if (!pointers.has(event.pointerId)) return;
    const [x, y] = place(event);
    pointers.set(event.pointerId, [x, y]);
    if (isTap && Math.hypot(x - pressedAt[0], y - pressedAt[1]) < TAP_PIXELS) return;
    isTap = false;
    events.onMove?.();
    if (pointers.size === 1) {
      camera.dragTo(x, y, seconds(event));
    } else if (pointers.size === 2) {
      const { distance, middle } = spread();
      camera.setFovAt((pinchFov * pinchDistance) / distance, ...middle);
      camera.dragTo(...middle, seconds(event));
    }
  };

  const onUp = (event: PointerEvent) => {
    if (!pointers.delete(event.pointerId)) return;
    if (pointers.size > 0) {
      regrab();
      return;
    }
    camera.release(seconds(event));
    if (isTap && event.type === 'pointerup') events.onTap?.(...place(event));
  };

  const onWheel = (event: WheelEvent) => {
    event.preventDefault();
    events.onMove?.();
    const pixels = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? event.deltaY * LINE_PIXELS : event.deltaY;
    const rate = event.ctrlKey ? TRACKPAD_PINCH_ZOOM : WHEEL_ZOOM;
    camera.zoomBy(Math.exp(pixels * rate), ...place(event));
  };

  element.style.touchAction = 'none';
  element.addEventListener('pointerdown', onDown);
  element.addEventListener('pointermove', onPointerMove);
  element.addEventListener('pointerup', onUp);
  element.addEventListener('pointercancel', onUp);
  element.addEventListener('wheel', onWheel, { passive: false });
  return () => {
    element.removeEventListener('pointerdown', onDown);
    element.removeEventListener('pointermove', onPointerMove);
    element.removeEventListener('pointerup', onUp);
    element.removeEventListener('pointercancel', onUp);
    element.removeEventListener('wheel', onWheel);
  };
}
