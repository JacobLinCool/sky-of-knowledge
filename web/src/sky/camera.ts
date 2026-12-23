import {
  angleBetween,
  conjugate,
  fromRotationVector,
  length,
  multiply,
  normaliseQuat,
  rotate,
  scale,
  turnBetween,
  type Quat,
  type Vec3,
} from './vec.ts';

export const DEFAULT_FOV = 60;
export const MIN_FOV = 5;
const WIDEST_FOV = 100;
/** Below this radius a star flickers as it crosses pixel boundaries. */
export const MIN_STEADY_RADIUS = 1.5;

const DEGREES = 180 / Math.PI;
const INERTIA_SECONDS = 0.35;
const INERTIA_SAMPLE_SECONDS = 0.08;
const ZOOM_SECONDS = 0.09;
/** A steered glide that is given up comes to rest in this time. */
const REST_SECONDS = 1;

/** Degrees per second. In a slower view, few stars pass the same point of the screen within a second. */
export const SLOW_SPEED = 4.5;
/** The sky rushes past from this many times the slow speed on. */
const RUSH_SPEED = 1.4;
/** `rush` takes this long from 0 to 1, so that what depends on it does not flash itself. */
export const RUSH_SECONDS = 0.35;
/** The speed is averaged over about this time, because a pointer does not move in every frame. */
const SPEED_SECONDS = 0.08;

export interface Viewport {
  /** CSS pixels. */
  width: number;
  height: number;
  /** Device pixels per CSS pixel. */
  pixelRatio: number;
}

/** CSS pixels per radian at the centre of the screen, for the stereographic projection. */
export function pixelsPerRadian(height: number, fov: number): number {
  return height / (4 * Math.tan(fov / DEGREES / 4));
}

/** The widest view that still gives a star of this radius a steady size on screen. */
export function widestFov(viewport: Viewport, brightRadius: number): number {
  const deviceHeight = viewport.height * viewport.pixelRatio;
  const limit = 4 * Math.atan((deviceHeight * brightRadius) / (4 * MIN_STEADY_RADIUS)) * DEGREES;
  return Math.max(MIN_FOV, Math.min(WIDEST_FOV, limit));
}

interface Glide {
  from: Quat;
  to: Vec3;
  /** What is left of the movement from before the glide. */
  drift: Vec3;
  fromFov: number;
  toFov: number;
  /** Extra zoom-out at the middle of a long trip, as a natural logarithm. */
  lift: number;
  seconds: number;
  elapsed: number;
  isSteered: boolean;
}

/**
 * The viewer stands at the centre of the unit sphere. The camera looks along -z in its own space, with
 * +x to the right and +y up. Screen positions are CSS pixels from the top left corner.
 */
export class Camera {
  orientation: Quat = [0, 0, 0, 1];
  fov = DEFAULT_FOV;
  maxFov = WIDEST_FOV;
  viewport: Viewport = { width: 1, height: 1, pixelRatio: 1 };
  /** Up to this many degrees per second, `rush` stays 0. */
  slowSpeed = SLOW_SPEED;

  private targetFov = DEFAULT_FOV;
  private zoomAt: [number, number] | null = null;
  private grabbed: Vec3 | null = null;
  private recentTurns: { time: number; turn: Vec3 }[] = [];
  private spin: Vec3 = [0, 0, 0];
  /** `steer` was called since the last update. */
  private steered = false;
  private glide: Glide | null = null;
  private changed = true;
  /** The view at the last update, and how fast it has moved lately, in degrees per second. */
  private last = { orientation: this.orientation, fov: this.fov };
  private speed = 0;
  private currentRush = 0;

  setViewport(viewport: Viewport, brightRadius: number): void {
    this.viewport = viewport;
    this.maxFov = widestFov(viewport, brightRadius);
    this.fov = this.clampFov(this.fov);
    this.targetFov = this.clampFov(this.targetFov);
    this.changed = true;
  }

  /** CSS pixels per radian at the screen centre. This is the smallest scale anywhere on screen. */
  get scale(): number {
    return pixelsPerRadian(this.viewport.height, this.fov);
  }

  get direction(): Vec3 {
    return rotate(this.orientation, [0, 0, -1]);
  }

  /** 0 while the view stands still or moves slowly, 1 while the sky rushes past, whatever moves it. */
  get rush(): number {
    return this.currentRush;
  }

  /** True while the camera would keep moving without further input. */
  get moving(): boolean {
    return this.glide !== null || length(this.spin) > 0 || this.targetFov !== this.fov;
  }

  /** The sky direction under a screen position. */
  directionAt(x: number, y: number): Vec3 {
    const k = 1 / (2 * this.scale);
    const px = (x - this.viewport.width / 2) * k;
    const py = (this.viewport.height / 2 - y) * k;
    const a = px * px + py * py;
    const m = 1 / (1 + a);
    return rotate(this.orientation, [2 * px * m, 2 * py * m, (a - 1) * m]);
  }

  /** The screen position of a sky direction. Points far behind the viewer land far off screen. */
  project(direction: Vec3): [x: number, y: number] {
    const c = rotate(conjugate(this.orientation), direction);
    const k = (2 * this.scale) / Math.max(1 - c[2], 1e-6);
    return [this.viewport.width / 2 + c[0] * k, this.viewport.height / 2 - c[1] * k];
  }

  /** Whether a sky direction is on the screen. */
  shows(direction: Vec3): boolean {
    const [x, y] = this.project(direction);
    return x >= 0 && x <= this.viewport.width && y >= 0 && y <= this.viewport.height;
  }

  /** Where a sky direction lies as seen from the middle of the screen, in degrees clockwise from the right. */
  angleTo(direction: Vec3): number {
    const [x, y] = this.project(direction);
    return Math.atan2(y - this.viewport.height / 2, x - this.viewport.width / 2) * DEGREES;
  }

  /** Points the camera at once, keeping the roll that the shortest turn gives. */
  lookAt(direction: Vec3, fov = this.fov): void {
    this.stop();
    this.turnBy(turnBetween(this.direction, direction));
    this.fov = this.targetFov = this.clampFov(fov);
    this.forgetMovement();
  }

  setOrientation(orientation: Quat, fov = this.fov): void {
    this.stop();
    this.orientation = normaliseQuat(orientation);
    this.fov = this.targetFov = this.clampFov(fov);
    this.changed = true;
    this.forgetMovement();
  }

  grab(x: number, y: number): void {
    this.stop();
    this.grabbed = this.directionAt(x, y);
    this.recentTurns = [];
  }

  /** Moves the sky so that the grabbed point is under the pointer again. `time` is in seconds. */
  dragTo(x: number, y: number, time: number): void {
    if (!this.grabbed) return;
    const turn = turnBetween(this.directionAt(x, y), this.grabbed);
    this.turnBy(turn);
    this.recentTurns.push({ time, turn });
    this.recentTurns = this.recentTurns.filter((t) => time - t.time <= INERTIA_SAMPLE_SECONDS);
  }

  release(time: number): void {
    this.grabbed = null;
    const recent = this.recentTurns.filter((t) => time - t.time <= INERTIA_SAMPLE_SECONDS);
    if (recent.length < 2) return;
    const seconds = Math.max(time - recent[0].time, 1 / 120);
    // The first turn happened before the measured period began.
    const total = recent
      .slice(1)
      .reduce<Vec3>((sum, { turn }) => [sum[0] + turn[0], sum[1] + turn[1], sum[2] + turn[2]], [0, 0, 0]);
    this.spin = scale(total, 1 / seconds);
  }

  /** Smooth zoom that keeps the sky under (x, y) in place. A factor below 1 zooms in. */
  zoomBy(factor: number, x: number, y: number): void {
    this.glide = null;
    this.spin = [0, 0, 0];
    this.targetFov = this.clampFov(this.targetFov * factor);
    this.zoomAt = [x, y];
  }

  /** Immediate zoom, for fingers that are on the screen. */
  setFovAt(fov: number, x: number, y: number): void {
    if (this.glide) this.stop();
    const anchor = this.directionAt(x, y);
    this.fov = this.targetFov = this.clampFov(fov);
    this.turnBy(turnBetween(this.directionAt(x, y), anchor));
    this.changed = true;
  }

  /**
   * Glides along the shortest path. Long trips zoom out on the way so that the sky does not rush past. A steered
   * glide goes on only as long as `steer` is called before each update.
   */
  glideTo(direction: Vec3, fov = this.fov, seconds?: number, isSteered = false): void {
    const drift = this.spin;
    this.stop();
    const toFov = this.clampFov(fov);
    const angle = angleBetween(this.direction, direction);
    const middleFov = Math.sqrt(this.fov * toFov);
    const zoomRatio = Math.abs(Math.log(toFov / this.fov));
    this.glide = {
      from: this.orientation,
      to: direction,
      drift,
      fromFov: this.fov,
      toFov,
      lift: Math.max(0, Math.log(this.comfortableFov(angle) / middleFov)),
      seconds: seconds ?? Math.min(3.5, 0.8 + 0.9 * angle + 0.35 * zoomRatio),
      elapsed: 0,
      isSteered,
    };
  }

  /** The seconds for an unhurried glide over an angle that ends with the present field of view. */
  calmSeconds(angle: number): number {
    const widest = Math.max(this.fov, this.comfortableFov(angle));
    return 1.2 + (2.4 * angle * DEGREES) / widest + Math.log(widest / this.fov);
  }

  /**
   * Lets a program turn the camera. `next` receives the present turning speed, as a rotation vector per second,
   * and returns the one for the next update, or null to change nothing. When the calls stop, the movement dies
   * out like a flick. A drag, a zoom and a glide go first.
   */
  steer(next: (spin: Vec3) => Vec3 | null): void {
    this.steered = true;
    if (this.grabbed || this.glide || this.targetFov !== this.fov) return;
    const spin = next(this.spin);
    if (spin) this.spin = spin;
    // `next` can also begin a glide.
    else this.steered = this.glide !== null;
  }

  stop(): void {
    this.glide = null;
    this.grabbed = null;
    this.spin = [0, 0, 0];
    this.targetFov = this.fov;
  }

  /** Advances inertia, zoom and glide. Returns whether the view changed since the last call. */
  update(seconds: number): boolean {
    if (this.glide?.isSteered && !this.steered) this.giveUpGlide(this.glide);
    if (this.glide) this.advanceGlide(this.glide, seconds);
    else this.advanceSpin(seconds);
    this.advanceZoom(seconds);
    this.steered = false;
    if (seconds > 0) this.followSpeed(seconds);
    const changed = this.changed;
    this.changed = false;
    return changed;
  }

  private advanceGlide(glide: Glide, seconds: number): void {
    glide.elapsed += seconds;
    const t = glide.seconds > 0 ? Math.min(1, glide.elapsed / glide.seconds) : 1;
    const eased = t * t * t * (t * (6 * t - 15) + 10);
    const kept = Math.exp(-seconds / INERTIA_SECONDS);
    const drifted = fromRotationVector(scale(glide.drift, INERTIA_SECONDS * (1 - kept)));
    glide.from = normaliseQuat(multiply(drifted, glide.from));
    glide.drift = scale(glide.drift, kept);
    const turn = turnBetween(rotate(glide.from, [0, 0, -1]), glide.to);
    const before = this.orientation;
    this.orientation = normaliseQuat(multiply(fromRotationVector(scale(turn, eased)), glide.from));
    if (seconds > 0) {
      const [x, y, z, w] = multiply(this.orientation, conjugate(before));
      this.spin = scale([x, y, z], (2 * Math.sign(w)) / seconds);
    }
    const logFov =
      Math.log(glide.fromFov) * (1 - eased) +
      Math.log(glide.toFov) * eased +
      glide.lift * Math.sin(Math.PI * eased);
    this.fov = this.targetFov = t === 1 ? glide.toFov : this.clampFov(Math.exp(logFov));
    this.changed = true;
    if (t === 1) this.stop();
  }

  /** The turn dies out like a flick, while the field of view goes where the glide would have taken it. */
  private giveUpGlide({ toFov }: Glide): void {
    const rest = rotate(fromRotationVector(scale(this.spin, INERTIA_SECONDS)), this.direction);
    this.glideTo(rest, toFov, REST_SECONDS);
  }

  private advanceSpin(seconds: number): void {
    const speed = length(this.spin);
    if (speed === 0) return;
    if (this.steered) {
      this.turnBy(scale(this.spin, seconds));
      return;
    }
    const kept = Math.exp(-seconds / INERTIA_SECONDS);
    this.turnBy(scale(this.spin, INERTIA_SECONDS * (1 - kept)));
    this.spin = speed * this.scale < 3 ? [0, 0, 0] : scale(this.spin, kept);
  }

  private advanceZoom(seconds: number): void {
    if (this.targetFov === this.fov || !this.zoomAt) return;
    const [x, y] = this.zoomAt;
    const anchor = this.directionAt(x, y);
    const target = this.targetFov;
    const remaining = Math.log(target / this.fov) * Math.exp(-seconds / ZOOM_SECONDS);
    this.fov = Math.abs(remaining) < 1e-4 ? target : target / Math.exp(remaining);
    this.turnBy(turnBetween(this.directionAt(x, y), anchor));
    this.changed = true;
  }

  private followSpeed(seconds: number): void {
    const { orientation, fov, last } = this;
    const [x, y, z] = multiply(orientation, conjugate(last.orientation));
    const turn = 2 * Math.asin(Math.min(1, Math.hypot(x, y, z))) * DEGREES;
    // A zoom moves the stars at the edge of the screen.
    const zoom = (Math.abs(Math.log(fov / last.fov)) * fov) / 2;
    this.last = { orientation, fov };
    const kept = Math.exp(-seconds / SPEED_SECONDS);
    this.speed = this.speed * kept + ((turn + zoom) / seconds) * (1 - kept);

    const wanted = Math.min(1, Math.max(0, (this.speed / this.slowSpeed - 1) / (RUSH_SPEED - 1)));
    const most = seconds / RUSH_SECONDS;
    const rush = Math.min(this.rush + most, Math.max(this.rush - most, wanted));
    if (rush !== this.rush) this.changed = true;
    this.currentRush = rush;
  }

  /** After a jump, the view counts as still. */
  private forgetMovement(): void {
    this.last = { orientation: this.orientation, fov: this.fov };
    this.speed = this.currentRush = 0;
  }

  /** Wide enough for the middle of a trip over an angle. */
  private comfortableFov(angle: number): number {
    return Math.min(this.maxFov, angle * DEGREES * 0.6);
  }

  private turnBy(turn: Vec3): void {
    this.orientation = normaliseQuat(multiply(fromRotationVector(turn), this.orientation));
    this.changed = true;
  }

  private clampFov(fov: number): number {
    return Math.min(this.maxFov, Math.max(MIN_FOV, fov));
  }
}

/** Angle in radians that covers `pixels` CSS pixels around the given direction. */
export function angleOfPixels(camera: Camera, at: Vec3, pixels: number): number {
  const half = angleBetween(camera.direction, at) / 2;
  return (pixels * Math.cos(half) ** 2) / camera.scale;
}
