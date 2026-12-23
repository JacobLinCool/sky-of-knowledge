import { describe, expect, test } from 'vitest';
import { Camera, pixelsPerRadian, RUSH_SECONDS, SLOW_SPEED, widestFov } from '../../src/sky/camera.ts';
import { strongestCollaborators, starAt } from '../../src/sky/pick.ts';
import { angleBetween, normalise, type Vec3 } from '../../src/sky/vec.ts';
import { blankStars, DAY_2024, editionsOf, skyOf } from './helpers.ts';

const BRIGHT_RADIUS = (0.135 * Math.PI) / 180;
const LAPTOP = { width: 1512, height: 982, pixelRatio: 2 };

function laptopCamera(): Camera {
  const camera = new Camera();
  camera.setViewport(LAPTOP, BRIGHT_RADIUS);
  return camera;
}

const close = (a: Vec3, b: Vec3) => expect(angleBetween(a, b)).toBeLessThan(1e-9);

describe('projection', () => {
  test('puts the top edge at half the field of view', () => {
    const camera = laptopCamera();
    const top = camera.directionAt(LAPTOP.width / 2, 0);
    expect((angleBetween(camera.direction, top) * 180) / Math.PI).toBeCloseTo(30, 9);
  });

  test('project undoes directionAt', () => {
    const camera = laptopCamera();
    camera.setOrientation([0.3, -0.5, 0.2, 0.7], 75);
    for (const [x, y] of [
      [0, 0],
      [756, 491],
      [1500, 20],
      [300, 900],
    ]) {
      const [px, py] = camera.project(camera.directionAt(x, y));
      expect(px).toBeCloseTo(x, 6);
      expect(py).toBeCloseTo(y, 6);
    }
  });

  test('knows what is on the screen and which way everything else is', () => {
    const camera = laptopCamera();
    camera.setOrientation([0.3, -0.5, 0.2, 0.7], 60);
    for (const [x, y, isShown, angle] of [
      [1511, 491, true, 0],
      [1600, 491, false, 0],
      [756, 1400, false, 90],
      [-300, 491, false, 180],
    ] as const) {
      const direction = camera.directionAt(x, y);
      expect(camera.shows(direction)).toBe(isShown);
      expect(Math.abs(camera.angleTo(direction))).toBeCloseTo(angle, 6);
    }
    expect(camera.angleTo(camera.directionAt(756, -500))).toBeCloseTo(-90, 6);
    // Behind the viewer, it still points to the side with the shorter way.
    expect(camera.angleTo(camera.directionAt(756 + 50_000, 491))).toBeCloseTo(0, 6);
  });

  test('has its smallest scale at the centre, which keeps cores apart everywhere', () => {
    const camera = laptopCamera();
    const small = 0.002;
    for (const [x, y] of [
      [756, 491],
      [100, 100],
      [1500, 900],
    ]) {
      const at = camera.directionAt(x, y);
      const near = normalise([at[0] + small, at[1], at[2]]);
      const chord = Math.hypot(at[0] - near[0], at[1] - near[1], at[2] - near[2]);
      const [px, py] = camera.project(near);
      expect(Math.hypot(px - x, py - y)).toBeGreaterThanOrEqual(chord * camera.scale * (1 - 1e-9));
    }
  });

  test('limits the widest view so that bright stars keep 1.5 device pixels', () => {
    const desktop = { width: 1920, height: 1080, pixelRatio: 1 };
    const limit = widestFov(desktop, BRIGHT_RADIUS);
    expect(limit).toBeCloseTo(92, 0);
    expect(pixelsPerRadian(1080, limit) * BRIGHT_RADIUS).toBeCloseTo(1.5, 6);
    expect(widestFov(LAPTOP, BRIGHT_RADIUS)).toBe(100);
  });
});

describe('moving', () => {
  test('dragging keeps the grabbed point under the pointer', () => {
    const camera = laptopCamera();
    const grabbed = camera.directionAt(400, 300);
    camera.grab(400, 300);
    for (const [x, y] of [
      [430, 310],
      [700, 500],
      [1400, 60],
    ]) {
      camera.dragTo(x, y, 0);
      close(camera.directionAt(x, y), grabbed);
    }
  });

  test('a flick goes on and dies out, and a held drag does not', () => {
    const flick = laptopCamera();
    flick.grab(400, 300);
    for (let i = 1; i <= 5; i++) flick.dragTo(400 + 20 * i, 300, i / 60);
    flick.release(5 / 60);
    const released = flick.direction;
    expect(flick.moving).toBe(true);
    for (let i = 0; i < 240; i++) flick.update(1 / 60);
    expect(flick.moving).toBe(false);
    expect(angleBetween(flick.direction, released)).toBeGreaterThan(0.1);

    const held = laptopCamera();
    held.grab(400, 300);
    for (let i = 1; i <= 5; i++) held.dragTo(400 + 20 * i, 300, i / 60);
    held.release(1);
    expect(held.moving).toBe(false);
  });

  test('inertia ends at the same place at any frame rate', () => {
    const run = (rate: number) => {
      const camera = laptopCamera();
      camera.grab(400, 300);
      for (let i = 1; i <= 5; i++) camera.dragTo(400 + 20 * i, 300, i / 60);
      camera.release(5 / 60);
      for (let i = 0; i < 4 * rate; i++) camera.update(1 / rate);
      return camera.direction;
    };
    expect(angleBetween(run(30), run(120))).toBeLessThan(0.002);
  });

  test('zooming keeps the point under the pointer and respects the limits', () => {
    const camera = laptopCamera();
    const anchor = camera.directionAt(1200, 200);
    camera.zoomBy(0.4, 1200, 200);
    for (let i = 0; i < 120; i++) {
      camera.update(1 / 60);
      close(camera.directionAt(1200, 200), anchor);
    }
    expect(camera.fov).toBe(24);
    camera.setFovAt(0.1, 10, 10);
    expect(camera.fov).toBe(5);
    camera.setFovAt(500, 10, 10);
    expect(camera.fov).toBe(100);
  });

  test('a program that turns the camera has to wait for the end of a zoom', () => {
    const camera = laptopCamera();
    const anchor = camera.directionAt(1200, 200);
    const turn = () => camera.steer(() => [0, 0.1, 0]);
    camera.zoomBy(0.4, 1200, 200);
    while (camera.moving) {
      turn();
      camera.update(1 / 60);
      close(camera.directionAt(1200, 200), anchor);
    }
    turn();
    expect(camera.moving).toBe(true);
  });

  test('gliding arrives exactly', () => {
    const camera = laptopCamera();
    const target = normalise([0.4, 0.8, 0.5]);
    camera.glideTo(target, 12);
    let widest = 0;
    for (let i = 0; i < 300; i++) {
      camera.update(1 / 60);
      widest = Math.max(widest, camera.fov);
    }
    expect(camera.moving).toBe(false);
    expect(angleBetween(camera.direction, target)).toBeLessThan(1e-6);
    expect(camera.fov).toBe(12);
    expect(widest).toBeGreaterThan(60);
  });

  test('a glide goes on from the present speed and still arrives exactly', () => {
    const camera = laptopCamera();
    const target = normalise([0.4, 0.8, 0.5]);
    const speeds: number[] = [];
    const step = () => {
      const before = camera.direction;
      camera.update(1 / 60);
      speeds.push(60 * angleBetween(before, camera.direction));
    };
    camera.steer(() => [0, 0.1, 0]);
    step();
    camera.glideTo(target, 60, 3);
    while (camera.moving) step();
    for (let i = 1; i < speeds.length; i++) expect(Math.abs(speeds[i] - speeds[i - 1])).toBeLessThan(0.05);
    expect(speeds[1]).toBeGreaterThan(0.08);
    close(camera.direction, target);
  });

  test('a steered glide goes on only while it is asked for, and otherwise ends softly', () => {
    const target: Vec3 = [1, 0, 0];
    const travel = (steps: number) => {
      const camera = laptopCamera();
      let begun = false;
      for (let i = 0; i < steps; i++) {
        camera.steer(() => {
          if (!begun) camera.glideTo(target, 50, 3, true);
          begun = true;
          return null;
        });
        camera.update(1 / 60);
      }
      return camera;
    };
    const whole = travel(181);
    close(whole.direction, target);
    expect(whole.moving).toBe(false);

    const left = travel(90);
    const { direction } = left;
    expect(left.fov).toBeGreaterThan(50);
    let last = Infinity;
    for (let i = 0; i < 61; i++) {
      const before = left.direction;
      left.update(1 / 60);
      const speed = angleBetween(before, left.direction);
      expect(speed).toBeLessThanOrEqual(last + 1e-9);
      last = speed;
    }
    expect(left.moving).toBe(false);
    expect(left.fov).toBe(50);
    expect(angleBetween(left.direction, direction)).toBeLessThan(0.5);
    expect(angleBetween(left.direction, target)).toBeGreaterThan(0.2);
  });

  test('a glide of the page does not need to be asked for', () => {
    const camera = laptopCamera();
    camera.steer(() => (camera.glideTo([0, 1, 0], 60, 3, true), null));
    camera.update(1 / 60);
    camera.glideTo([1, 0, 0], 60, 1);
    for (let i = 0; i < 61; i++) camera.update(1 / 60);
    close(camera.direction, [1, 0, 0]);
  });

  test('a drag, a wheel and two fingers stop a glide at once', () => {
    for (const stop of [
      (camera: Camera) => camera.grab(700, 400),
      (camera: Camera) => camera.zoomBy(1, 700, 400),
      (camera: Camera) => camera.setFovAt(camera.fov, 700, 400),
    ]) {
      const camera = laptopCamera();
      camera.glideTo([1, 0, 0], 60, 2);
      for (let i = 0; i < 60; i++) camera.update(1 / 60);
      const { direction } = camera;
      stop(camera);
      camera.update(1 / 60);
      close(camera.direction, direction);
      expect(camera.moving).toBe(false);
    }
  });

  test('update reports a change once', () => {
    const camera = laptopCamera();
    camera.update(0);
    expect(camera.update(1 / 60)).toBe(false);
    camera.lookAt([1, 0, 0]);
    expect(camera.update(1 / 60)).toBe(true);
    expect(camera.update(1 / 60)).toBe(false);
  });
});

describe('rush', () => {
  const RATE = 60;
  /** Updates the camera for some seconds, with `move` before each update, and returns `rush` after each. */
  function follow(camera: Camera, seconds: number, move?: (frame: number) => void): number[] {
    return Array.from({ length: seconds * RATE }, (_, frame) => {
      move?.(frame);
      camera.update(1 / RATE);
      return camera.rush;
    });
  }
  const turn = (camera: Camera, degreesPerSecond: number) => () =>
    camera.steer(() => [0, (degreesPerSecond * Math.PI) / 180, 0]);

  test('is 0 while the view stands still or turns slowly', () => {
    const camera = laptopCamera();
    expect(Math.max(...follow(camera, 1))).toBe(0);
    expect(Math.max(...follow(camera, 3, turn(camera, 0.99 * SLOW_SPEED)))).toBe(0);
    camera.slowSpeed = SLOW_SPEED / 2;
    expect(Math.max(...follow(camera, 1, turn(camera, 0.99 * SLOW_SPEED)))).toBe(1);
  });

  test('is 0 after a jump', () => {
    for (const jump of [
      (camera: Camera) => camera.lookAt([1, 0, 0], 20),
      (camera: Camera) => camera.setOrientation([0.3, -0.5, 0.2, 0.7], 20),
    ]) {
      const camera = laptopCamera();
      jump(camera);
      expect(Math.max(...follow(camera, 0.5))).toBe(0);
      follow(camera, 1, turn(camera, 60));
      expect(camera.rush).toBe(1);
      jump(camera);
      expect(camera.rush).toBe(0);
      expect(Math.max(...follow(camera, 0.5))).toBe(0);
    }
  });

  const fast: [string, (camera: Camera) => (frame: number) => void][] = [
    ['turn', (camera) => turn(camera, 30)],
    ['zoom', (camera) => () => camera.zoomBy(0.97, 756, 491)],
    ['glide', (camera) => (frame) => frame === 0 && camera.glideTo([1, 0, 0], 60, 1)],
    // The pointer moves only in every second frame.
    [
      'drag',
      (camera) => (frame) => {
        if (frame === 0) camera.grab(100, 400);
        if (frame % 2 === 0) camera.dragTo(100 + 5 * frame, 400, frame / RATE);
      },
    ],
  ];
  test.each(fast)('goes softly to 1 in a fast %s and then back to 0', (_, movement) => {
    const camera = laptopCamera();
    const during = follow(camera, 1, movement(camera));
    expect(Math.max(...during)).toBe(1);
    camera.stop();
    const rush = [0, ...during, ...follow(camera, 1)];
    expect(rush.at(-1)).toBe(0);
    const steps = rush.slice(1).map((value, i) => Math.abs(value - rush[i]));
    expect(Math.max(...steps)).toBeLessThan(1 / RATE / RUSH_SECONDS + 1e-9);
  });

  test('counts as a change of the view, so that a paused sky gets its full strength back after a drag', () => {
    const camera = laptopCamera();
    camera.grab(100, 400);
    follow(camera, 1, (frame) => camera.dragTo(100 + 5 * frame, 400, frame / RATE));
    camera.release(2);
    let drawn = camera.rush;
    expect(drawn).toBe(1);
    for (let i = 0; i < RATE; i++) if (camera.update(1 / RATE)) drawn = camera.rush;
    expect(drawn).toBe(0);
  });
});

describe('picking', () => {
  const camera = laptopCamera();
  const stars = blankStars(3);
  stars.position.set(camera.directionAt(500, 500), 0);
  stars.position.set(camera.directionAt(510, 500), 3);
  stars.position.set(camera.directionAt(900, 200), 6);
  const everyStar = () => true;

  test('takes the nearest star within 16 pixels', () => {
    expect(starAt(stars, camera, 507, 500, everyStar)).toBe(1);
    expect(starAt(stars, camera, 503, 500, everyStar)).toBe(0);
    expect(starAt(stars, camera, 900, 215, everyStar)).toBe(2);
    expect(starAt(stars, camera, 900, 217, everyStar)).toBeNull();
  });

  test('skips stars that are not visible', () => {
    expect(starAt(stars, camera, 507, 500, (star) => star !== 1)).toBe(0);
  });
});

test('collaborators are ranked by 1 / (authors - 1) over shared papers', () => {
  const crowd = Array.from({ length: 51 }, (_, i) => i);
  const sky = skyOf(
    editionsOf([
      { venues: [0], start: DAY_2024, end: DAY_2024, papers: 4 },
      { venues: [1], start: DAY_2024 + 9, end: DAY_2024 + 9, papers: 1 },
    ]),
    [[1, 2], [1, 3, 4], [1, 3, 5], crowd, [1, 6]],
    60,
  );
  const all = strongestCollaborators(sky.papers, Uint8Array.of(1, 1), 1, 40);
  expect(all).toEqual([
    { star: 2, strength: 1, papers: 1 },
    { star: 3, strength: 1, papers: 2 },
    { star: 6, strength: 1, papers: 1 },
    { star: 4, strength: 0.5, papers: 1 },
    { star: 5, strength: 0.5, papers: 1 },
  ]);
  expect(strongestCollaborators(sky.papers, Uint8Array.of(1, 0), 1, 2).map((c) => c.star)).toEqual([2, 3]);
});
