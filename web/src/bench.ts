/**
 * Speed test. It draws a made-up sky of full size with the renderer of the real page.
 *
 *   bench.html                 synthetic data
 *   bench.html?data=/data/     files written by the pipeline
 *   bench.html?bare            no panel, for screenshots
 */

import { GpuTimer } from './gpuTimer.ts';
import { busiestDirection } from './sky/busiest.ts';
import { dateFromDay } from './sky/clock.ts';
import { loadSky, type SkyData } from './sky/data.ts';
import { Sky } from './sky/sky.ts';
import { BURST_EDITION, BUSIEST_DIRECTION, createSyntheticSky } from './sky/synthetic.ts';
import { cross, normalise, type Vec3 } from './sky/vec.ts';

const PLAYED_DAYS = { before: 3, after: 11 };

interface Case {
  label: string;
  /** Moves the camera, given the seconds since the case started. */
  move(seconds: number): void;
}

export interface Summary {
  frames: number;
  /** Milliseconds between frames, JavaScript time and GPU time. Each is [median, 95th percentile]. */
  interval: [number, number];
  script: [number, number];
  gpu: [number, number] | null;
}

class Samples {
  private values: number[] = [];

  constructor(private readonly limit: number) {}

  add(value: number): void {
    this.values.push(value);
    if (this.values.length > this.limit) this.values.shift();
  }

  clear(): void {
    this.values = [];
  }

  get size(): number {
    return this.values.length;
  }

  summary(): [median: number, high: number] {
    const sorted = [...this.values].sort((a, b) => a - b);
    const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? NaN;
    return [at(0.5), at(0.95)];
  }
}

const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const parameters = new URLSearchParams(location.search);
const isBare = parameters.has('bare');
element('panel').hidden = isBare;

// Let the first message appear before the heavy work starts.
await new Promise((resolve) => setTimeout(resolve, 50));
const data = await prepareData();
const sky = new Sky(element<HTMLCanvasElement>('sky'), data, { onMove: () => run('free') });
const everyStar = Uint32Array.from({ length: data.stars.count }, (_, star) => star);
const busiest = (parameters.has('data') && busiestDirection(data.stars, everyStar)) || BUSIEST_DIRECTION;
const burst = findBurst(data);

sky.setPublications(data, burst.start + 3);
sky.camera.lookAt(busiest, 60);
sky.playing = true;

const right = normalise(cross(busiest, [0, 1, 0]));
const toSide = (angle: number): Vec3 =>
  normalise([
    busiest[0] + Math.tan(angle) * right[0],
    busiest[1] + Math.tan(angle) * right[1],
    busiest[2] + Math.tan(angle) * right[2],
  ]);
const swing = (seconds: number, period: number) => Math.sin((2 * Math.PI * seconds) / period);
const zoomed = (seconds: number) => 60 * (20 / 60) ** (0.5 - 0.5 * Math.cos((2 * Math.PI * seconds) / 5));

const cases: Record<string, Case> = {
  play: { label: 'Play', move: () => sky.camera.lookAt(busiest, 60) },
  pan: { label: 'Pan', move: (t) => sky.camera.lookAt(toSide(0.12 * swing(t, 4)), 60) },
  zoom: { label: 'Zoom', move: (t) => sky.camera.lookAt(busiest, zoomed(t)) },
  all: {
    label: 'All at once',
    move: (t) => sky.camera.lookAt(toSide(0.12 * swing(t, 4)), zoomed(t)),
  },
  wide: { label: 'Widest', move: () => sky.camera.lookAt(busiest, sky.camera.maxFov) },
  free: { label: 'Free', move: () => {} },
};

const intervals = new Samples(3000);
const scripts = new Samples(3000);
const gpuTimes = new Samples(3000);
const timer = new GpuTimer(sky.renderer.gl, (milliseconds) => gpuTimes.add(milliseconds));
let current = cases.play;
let startedAt = performance.now();
let lastFrame = startedAt;
let animation = 0;

function run(name: string): void {
  if (current === cases[name]) return;
  current = cases[name];
  startedAt = performance.now();
  clearSamples();
  markCurrent();
}

function markCurrent(): void {
  for (const button of element('cases').querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(cases[button.dataset.name!] === current));
  }
}

function clearSamples(): void {
  intervals.clear();
  scripts.clear();
  gpuTimes.clear();
}

/** Draws one frame of the current case, `elapsed` seconds after its start. */
function drawFrame(elapsed: number, seconds: number): void {
  current.move(elapsed);
  if (sky.day > burst.end + PLAYED_DAYS.after) sky.day = burst.start - PLAYED_DAYS.before;
  sky.advance(seconds);
}

function step(now: number): void {
  animation = requestAnimationFrame(step);
  const seconds = Math.min(0.1, (now - lastFrame) / 1000);
  intervals.add(now - lastFrame);
  lastFrame = now;

  const before = performance.now();
  timer.measure(() => drawFrame((now - startedAt) / 1000, seconds));
  scripts.add(performance.now() - before);
}

/**
 * The full cost of a frame, from the first line of script until the GPU has finished. Nothing overlaps
 * here, so a real page is faster than this. Returns milliseconds as [median, 95th percentile].
 */
async function measureWholeFrames(name: string, frames: number): Promise<[number, number]> {
  run(name);
  stop();
  const { gl } = sky.renderer;
  const pixel = new Uint8Array(4);
  const times = new Samples(frames);
  for (let i = 0; i < frames; i++) {
    const before = performance.now();
    drawFrame(i / 60, 1 / 60);
    // Reading a pixel waits until everything has been drawn.
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    times.add(performance.now() - before);
    if (i % 20 === 19) await new Promise((resolve) => setTimeout(resolve));
  }
  return times.summary();
}

function start(): void {
  if (animation) return;
  lastFrame = performance.now();
  clearSamples();
  animation = requestAnimationFrame(step);
}

function stop(): void {
  cancelAnimationFrame(animation);
  animation = 0;
}

function summary(): Summary {
  return {
    frames: intervals.size,
    interval: intervals.summary(),
    script: scripts.summary(),
    gpu: gpuTimes.size > 0 ? gpuTimes.summary() : null,
  };
}

function showReadout(): void {
  const { interval, script, gpu } = summary();
  const both = ([median, high]: [number, number]) => `${median.toFixed(1)} / ${high.toFixed(1)} ms`;
  const { width, height } = sky.canvas;
  element('readout').textContent = [
    `${(1000 / interval[0]).toFixed(0)} frames per second`,
    `frame   ${both(interval)}  (median / 95%)`,
    `script  ${both(script)}`,
    gpu ? `gpu     ${both(gpu)}` : 'gpu     not measurable here',
    `screen  ${width} x ${height}, ratio ${sky.camera.viewport.pixelRatio}`,
    `date    ${dateFromDay(sky.day).toISOString().slice(0, 10)}, ${sky.activeSlice().count} flashes`,
  ].join('\n');
}

function addButtons(id: string, options: [label: string, name: string, onClick: () => void][]): void {
  for (const [label, name, onClick] of options) {
    const button = document.createElement('button');
    button.textContent = label;
    button.dataset.name = name;
    button.addEventListener('click', onClick);
    element(id).append(button);
  }
}

addButtons(
  'cases',
  Object.entries(cases).map(([name, { label }]) => [label, name, () => run(name)]),
);
markCurrent();
addButtons(
  'ratios',
  [1, 1.5, 2, 3].map((ratio) => [
    `${ratio}x`,
    `${ratio}`,
    () => {
      sky.maxPixelRatio = ratio;
      clearSamples();
    },
  ]),
);
if (!isBare) {
  setInterval(showReadout, 500);
  start();
}

const bench = { sky, data, burst, busiest, run, start, stop, summary, clearSamples, measureWholeFrames };
export type Bench = typeof bench;
Object.assign(window, { bench });

async function prepareData(): Promise<SkyData> {
  const url = parameters.get('data');
  if (!url) return createSyntheticSky();
  const loader = loadSky(url);
  return { ...(await loader.stars), ...(await loader.publications) };
}

/** The edition with the most authorships. */
function findBurst({ editions, papers }: SkyData): { name: string; start: number; end: number } {
  let largest = 0;
  let most = 0;
  let paper = 0;
  editions.papers.forEach((count, edition) => {
    const authorships = papers.start[paper + count] - papers.start[paper];
    if (authorships > most) [largest, most] = [edition, authorships];
    paper += count;
  });
  const { name, start, end } = editions;
  return { name: name[largest] ?? BURST_EDITION, start: start[largest], end: end[largest] };
}
