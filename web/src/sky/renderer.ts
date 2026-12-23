import { MIN_STEADY_RADIUS, type Camera } from './camera.ts';
import { FLAG_BRIGHT, type StarData } from './data.ts';
import { STANCE_GROUP, STANCE_NORMAL } from './filter.ts';
import type { EventSlice, FlashTiming } from './flash.ts';
import { createTarget, createTexture, deleteTarget, Program, type Target } from './gl.ts';
import { linearFieldColour, linearGroupColours, towardsWhite, type Rgb } from './palette.ts';
import { conjugate, rotate } from './vec.ts';

import common from './shaders/common.glsl?raw';
import composeFragment from './shaders/compose.frag?raw';
import coreFragment from './shaders/core.frag?raw';
import coreVertex from './shaders/core.vert?raw';
import flashShared from './shaders/flash.glsl?raw';
import flashVertex from './shaders/flash.vert?raw';
import glowFragment from './shaders/glow.frag?raw';
import glowVertex from './shaders/glow.vert?raw';
import lineFragment from './shaders/line.frag?raw';
import lineVertex from './shaders/line.vert?raw';
import ringFragment from './shaders/ring.frag?raw';
import ringVertex from './shaders/ring.vert?raw';
import screenVertex from './shaders/screen.vert?raw';
import starsShared from './shaders/stars.glsl?raw';

/** Matches TEXTURE_WIDTH_BITS in stars.glsl. */
const TABLE_WIDTH = 1024;
/** Matches GUARD in stars.glsl. */
const GUARD = 64;
/** Third channel of the style table. Matches stars.glsl. */
const EMPHASIS_NONE = 0;
const EMPHASIS_VISIBLE = 1;
const EMPHASIS_LINKED = 2;
const PALETTE_SIZE = 32;
const GROUP_PALETTE_SIZE = 5;
const BYTES_PER_EVENT = 8;
/** Tells a person without a recent paper from one who has not begun yet. core.vert knows this bit too. */
const HAS_PAPERS = 0x8000;
const LINE_SEGMENTS = 48;

const MAX_CORE_CSS_PIXELS = 6;
const FAINT_FADE_FOV: readonly [full: number, none: number] = [30, 45];
const FULL_FAINT_RADIUS = 2;

const GLOW_PEAK = 0.024;
/** Relative luminance that the sum of all glows stays under. */
export const GLOW_LIMIT = 0.09;
const GLOW_REDUCTION = 2;
const BACKGROUND: Rgb = [0.0011, 0.0014, 0.0028];

export interface Frame {
  camera: Camera;
  /** Playback position, as returned by the clock. */
  position: number;
  secondsPerYear: number;
  slice: EventSlice;
  timing: FlashTiming;
}

export interface Links {
  selected: number;
  stars: Uint32Array;
  /** 0 to 1, one value per star. */
  strengths: Float32Array;
}

export interface OverlapReport {
  coveredPixels: number;
  /** Pixels that receive light from two or more different stars. Zero on a correct sky. */
  sharedPixels: number;
  /** The largest number of resting stars that light one pixel. */
  mostStarsOnAPixel: number;
}

/** What core.frag writes. The other two serve measureOverlap. */
const enum Write {
  Light = 0,
  StarId = 1,
  OneStep = 2,
}

/** Everything that lives on the GPU. Rebuilt from the CPU copies after the context was lost. */
interface Resources {
  core: Program;
  flash: Program;
  glow: Program;
  compose: Program;
  ring: Program;
  line: Program;
  positions: WebGLTexture;
  styles: WebGLTexture;
  counts: WebGLTexture;
  starOrder: WebGLBuffer;
  forcedStars: WebGLBuffer;
  events: WebGLBuffer;
  linkStars: WebGLBuffer;
  linkStrengths: WebGLBuffer;
  restingInput: WebGLVertexArrayObject;
  forcedInput: WebGLVertexArrayObject;
  emptyInput: WebGLVertexArrayObject;
  flashInput: WebGLVertexArrayObject;
  linkInput: WebGLVertexArrayObject;
  coreTarget: Target;
  glowTarget: Target;
}

export class Renderer {
  readonly gl: WebGL2RenderingContext;
  /** Switch layers off to look at one of them alone. */
  readonly layers = { core: true, glow: true };

  private readonly starCount: number;
  private readonly radius: { bright: number; faint: number };
  private readonly tableHeight: number;
  private readonly positionTable: Float32Array;
  private readonly styleTable: Uint8Array;
  /** Bright stars first, so that drawing a prefix leaves the faint ones out. */
  private readonly starOrder: Uint32Array;
  private readonly brightCount: number;
  private readonly fieldPalette: Float32Array;
  private starPalette: Float32Array;
  private readonly groupPalette = paletteOf(linearGroupColours, GROUP_PALETTE_SIZE);
  private flashInStarColour = false;

  /** Recent papers of each star, with the mark HAS_PAPERS from its first paper on. */
  private counts: Uint16Array;
  private readonly changedRows: Uint8Array;
  private eventData = new ArrayBuffer(0);
  private originYear = 0;
  /** Stars that are drawn even where faint stars are hidden. */
  private forced: Uint32Array = new Uint32Array(0);
  private links: Links | null = null;

  private resources: Resources | null = null;
  private readonly onLost: (event: Event) => void;
  private readonly onRestored: () => void;

  constructor(
    readonly canvas: HTMLCanvasElement,
    data: StarData,
    private readonly onContextRestored: () => void = () => {},
  ) {
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('This browser does not support WebGL2');
    this.gl = gl;

    const { stars, manifest } = data;
    this.starCount = stars.count;
    this.radius = manifest.radius;
    this.tableHeight = Math.max(1, Math.ceil(stars.count / TABLE_WIDTH));
    const texels = TABLE_WIDTH * this.tableHeight;

    this.positionTable = new Float32Array(4 * texels);
    this.styleTable = new Uint8Array(4 * texels);
    this.counts = new Uint16Array(texels);
    this.changedRows = new Uint8Array(this.tableHeight);
    this.starOrder = new Uint32Array(stars.count);
    let bright = 0;
    for (let i = 0; i < stars.count; i++) {
      this.positionTable.set(stars.position.subarray(3 * i, 3 * i + 3), 4 * i);
      if (stars.flags[i] & FLAG_BRIGHT) {
        this.positionTable[4 * i + 3] = 1;
        this.starOrder[bright++] = i;
      }
    }
    this.brightCount = bright;
    for (let i = 0, next = bright; i < stars.count; i++) {
      if (!(stars.flags[i] & FLAG_BRIGHT)) this.starOrder[next++] = i;
    }

    const fieldColours = manifest.fields.map((field) => linearFieldColour(field.key));
    this.fieldPalette = paletteOf(fieldColours, PALETTE_SIZE);
    this.starPalette = paletteOf(fieldColours.map(towardsWhite), PALETTE_SIZE);
    for (let i = 0; i < stars.count; i++) {
      this.styleTable[4 * i] = stars.field[i];
      this.styleTable[4 * i + 1] = STANCE_NORMAL;
    }

    this.onLost = (event) => {
      event.preventDefault();
      this.resources = null;
    };
    this.onRestored = () => {
      this.resources = this.createResources();
      this.onContextRestored();
    };
    canvas.addEventListener('webglcontextlost', this.onLost);
    canvas.addEventListener('webglcontextrestored', this.onRestored);
    this.resources = this.createResources();
  }

  /** Replaces the paper counts of all stars: the recent papers, and all papers so far. */
  setCounts(recent: Uint16Array, all: Uint16Array): void {
    recent.forEach((count, star) => (this.counts[star] = all[star] ? count | HAS_PAPERS : 0));
    this.changedRows.fill(1);
  }

  setCount(star: number, recent: number, all: number): void {
    this.counts[star] = all ? recent | HAS_PAPERS : 0;
    this.changedRows[(star / TABLE_WIDTH) | 0] = 1;
  }

  /**
   * Replaces the flashes. `positions` holds the playback position of each matching paper, and
   * `eventStart` and `events` are those of MatchingPapers.
   */
  setEvents(
    events: Uint32Array,
    eventStart: Uint32Array,
    positions: Float64Array,
    originYear: number,
  ): void {
    this.originYear = originYear;
    this.eventData = new ArrayBuffer(BYTES_PER_EVENT * events.length);
    const asInteger = new Uint32Array(this.eventData);
    const asFloat = new Float32Array(this.eventData);
    for (let paper = 0; paper < positions.length; paper++) {
      const moment = positions[paper] - originYear;
      for (let e = eventStart[paper]; e < eventStart[paper + 1]; e++) {
        asInteger[2 * e] = events[e];
        asFloat[2 * e + 1] = moment;
      }
    }
    if (this.resources) this.uploadBuffer(this.resources.events, this.eventData);
  }

  /** Colours stars by a palette index. `flashes` use the same colours when `alsoFlashes` is set. */
  setStarColours(index: Uint8Array, palette: readonly Rgb[], alsoFlashes: boolean): void {
    for (let i = 0; i < this.starCount; i++) this.styleTable[4 * i] = index[i];
    this.starPalette = paletteOf(palette, PALETTE_SIZE);
    this.flashInStarColour = alsoFlashes;
    this.uploadStyles();
  }

  /** `stance` comes from matchPeople. */
  setStance(stance: Uint8Array): void {
    for (let i = 0; i < this.starCount; i++) this.styleTable[4 * i + 1] = stance[i];
    this.updateEmphasis();
  }

  /** Lines from the selected star to its collaborators, or null for none. */
  setLinks(links: Links | null): void {
    this.links = links;
    if (this.resources) this.uploadLinks(this.resources);
    this.updateEmphasis();
  }

  /** How a star is shown, as one of the STANCE values. */
  stanceOf(star: number): number {
    return this.styleTable[4 * star + 1];
  }

  /** Whether a star is drawn even where faint stars are hidden. */
  isAlwaysVisible(star: number): boolean {
    return this.styleTable[4 * star + 2] !== EMPHASIS_NONE;
  }

  /** Device pixels. */
  resize(width: number, height: number): void {
    if (this.canvas.width === width && this.canvas.height === height) return;
    this.canvas.width = width;
    this.canvas.height = height;
    if (!this.resources) return;
    deleteTarget(this.gl, this.resources.coreTarget);
    deleteTarget(this.gl, this.resources.glowTarget);
    Object.assign(this.resources, this.createTargets());
  }

  /** 0 when faint stars are hidden in this view, 1 when they are fully shown. */
  faintVisibility(camera: Camera): number {
    const [full, none] = FAINT_FADE_FOV;
    const byFov = clamp01((none - camera.fov) / (none - full));
    const bySize = clamp01(
      (this.coreRadius(camera, this.radius.faint) - MIN_STEADY_RADIUS) /
        (FULL_FAINT_RADIUS - MIN_STEADY_RADIUS),
    );
    return byFov * bySize;
  }

  /** Draws one frame. Does nothing while the context is lost. */
  render(frame: Frame): void {
    const r = this.resources;
    if (!r) return;
    this.uploadCounts(r);
    this.bindTables(r);
    this.drawCores(r, frame, Write.Light);
    this.drawGlow(r, frame);
    this.compose(r);
    this.drawLinks(r, frame);
  }

  /** Counts how many stars light each pixel of the core layer in this frame. */
  measureOverlap(frame: Frame): OverlapReport {
    const r = this.resources;
    if (!r) throw new Error('The WebGL context is lost');
    this.uploadCounts(r);
    this.bindTables(r);
    // Two different star ids on one pixel leave a different maximum and minimum.
    const highest = this.readCores(r, frame, this.gl.MAX);
    const lowest = this.readCores(r, frame, this.gl.MIN);
    const amount = this.readCores(r, frame, this.gl.FUNC_ADD);
    const report: OverlapReport = { coveredPixels: 0, sharedPixels: 0, mostStarsOnAPixel: 0 };
    for (let i = 0; i < highest.length; i += 4) {
      if (highest[i + 3] === 0) continue;
      report.coveredPixels++;
      const same =
        highest[i] === lowest[i] && highest[i + 1] === lowest[i + 1] && highest[i + 2] === lowest[i + 2];
      if (!same) report.sharedPixels++;
      report.mostStarsOnAPixel = Math.max(report.mostStarsOnAPixel, amount[i]);
    }
    return report;
  }

  dispose(): void {
    this.canvas.removeEventListener('webglcontextlost', this.onLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onRestored);
    this.resources = null;
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }

  /** Highlighted people and linked stars are always drawn. Linked stars are also made brighter. */
  private updateEmphasis(): void {
    const { styleTable, links } = this;
    for (let i = 0; i < this.starCount; i++) {
      styleTable[4 * i + 2] = styleTable[4 * i + 1] >= STANCE_GROUP ? EMPHASIS_VISIBLE : EMPHASIS_NONE;
    }
    if (links) {
      for (const star of [links.selected, ...links.stars]) styleTable[4 * star + 2] = EMPHASIS_LINKED;
    }
    const forced: number[] = [];
    for (let i = 0; i < this.starCount; i++) if (this.isAlwaysVisible(i)) forced.push(i);
    this.forced = Uint32Array.from(forced);
    this.uploadStyles();
    const { resources } = this;
    if (resources) this.uploadIndexes(resources.forcedInput, resources.forcedStars, this.forced);
  }

  private coreRadius(camera: Camera, chord: number): number {
    const { pixelRatio } = camera.viewport;
    return Math.min(chord * camera.scale, MAX_CORE_CSS_PIXELS) * pixelRatio;
  }

  private drawCores(r: Resources, frame: Frame, write: Write): void {
    const { gl } = this;
    gl.bindFramebuffer(gl.FRAMEBUFFER, r.coreTarget.framebuffer);
    gl.viewport(-GUARD, -GUARD, r.coreTarget.width + 2 * GUARD, r.coreTarget.height + 2 * GUARD);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    if (write === Write.Light) {
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.blendEquation(gl.MAX);
      if (!this.layers.core) return;
    }

    r.core.use();
    this.setView(r.core, frame);
    gl.uniform1i(r.core.at('u_write'), write);
    gl.uniform1f(r.core.at('u_rush'), frame.camera.rush);
    gl.bindVertexArray(r.restingInput);
    const showFaint = this.faintVisibility(frame.camera) > 0;
    gl.drawElements(gl.POINTS, showFaint ? this.starCount : this.brightCount, gl.UNSIGNED_INT, 0);
    if (!showFaint && this.forced.length > 0) {
      gl.bindVertexArray(r.forcedInput);
      gl.drawElements(gl.POINTS, this.forced.length, gl.UNSIGNED_INT, 0);
    }

    // A star with several papers has several flashes, which would count as several stars.
    if (frame.slice.count > 0 && write !== Write.OneStep) {
      r.flash.use();
      this.setView(r.flash, frame);
      this.setFlash(r.flash, frame);
      gl.uniform1i(r.flash.at('u_write'), write);
      if (write === Write.Light) {
        // A flash takes the place of the resting light. Adding the two, or taking the larger one, would mix
        // the colours of two fields and hide the flashes of people whose stars are bright anyway.
        gl.blendEquation(gl.FUNC_ADD);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      }
      this.bindEvents(r, 0, 0);
      gl.drawArrays(gl.POINTS, frame.slice.first, frame.slice.count);
    }
    gl.disable(gl.BLEND);
  }

  private drawGlow(r: Resources, frame: Frame): void {
    const { gl } = this;
    gl.bindFramebuffer(gl.FRAMEBUFFER, r.glowTarget.framebuffer);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (!this.layers.glow || frame.slice.count === 0) return;
    const guard = GUARD / GLOW_REDUCTION;
    const [width, height] = [this.canvas.width, this.canvas.height];
    gl.viewport(-guard, -guard, (width + 2 * GUARD) / GLOW_REDUCTION, (height + 2 * GUARD) / GLOW_REDUCTION);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE);
    r.glow.use();
    this.setView(r.glow, frame);
    this.setFlash(r.glow, frame);
    gl.uniform1f(r.glow.at('u_glowPeak'), GLOW_PEAK);
    // WebGL2 has no "first instance", so the attributes start at the slice instead.
    this.bindEvents(r, frame.slice.first, 1);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, frame.slice.count);
    gl.disable(gl.BLEND);
  }

  private compose(r: Resources): void {
    const { gl } = this;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    r.compose.use();
    bindTexture(gl, 3, r.coreTarget.texture);
    bindTexture(gl, 4, r.glowTarget.texture);
    gl.uniform1i(r.compose.at('u_core'), 3);
    gl.uniform1i(r.compose.at('u_glow'), 4);
    gl.uniform2f(r.compose.at('u_viewport'), this.canvas.width, this.canvas.height);
    gl.uniform1f(r.compose.at('u_glowLimit'), GLOW_LIMIT);
    gl.uniform3f(r.compose.at('u_background'), ...BACKGROUND);
    gl.bindVertexArray(r.emptyInput);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    // The targets are cleared and drawn again in the next frame, and must not be bound as input then.
    bindTexture(gl, 3, null);
    bindTexture(gl, 4, null);
  }

  private drawLinks(r: Resources, frame: Frame): void {
    if (!this.links) return;
    const { gl } = this;
    gl.viewport(-GUARD, -GUARD, this.canvas.width + 2 * GUARD, this.canvas.height + 2 * GUARD);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.bindVertexArray(r.linkInput);

    r.line.use();
    this.setView(r.line, frame);
    gl.uniform1i(r.line.at('u_selected'), this.links.selected);
    gl.uniform1i(r.line.at('u_segments'), LINE_SEGMENTS);
    // The last entry is the selected star itself, which needs a ring but no line.
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 2 * (LINE_SEGMENTS + 1), this.links.stars.length);

    r.ring.use();
    this.setView(r.ring, frame);
    gl.uniform1i(r.ring.at('u_selected'), this.links.selected);
    gl.uniform1f(r.ring.at('u_steadyRadius'), MIN_STEADY_RADIUS);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.links.stars.length + 1);
    gl.disable(gl.BLEND);
  }

  private setView(program: Program, { camera }: Frame): void {
    const { gl } = this;
    const { pixelRatio } = camera.viewport;
    const toCamera = conjugate(camera.orientation);
    const view = [...rotate(toCamera, [1, 0, 0]), ...rotate(toCamera, [0, 1, 0]), ...rotate(toCamera, [0, 0, 1])];
    gl.uniform1i(program.at('u_positions'), 0);
    gl.uniform1i(program.at('u_styles'), 1);
    gl.uniform1i(program.at('u_counts'), 2);
    gl.uniformMatrix3fv(program.at('u_view'), false, view);
    gl.uniform2f(program.at('u_viewport'), this.canvas.width, this.canvas.height);
    gl.uniform1f(program.at('u_scale'), camera.scale * pixelRatio);
    gl.uniform1f(program.at('u_pixelRatio'), pixelRatio);
    gl.uniform2f(
      program.at('u_tierRadius'),
      this.coreRadius(camera, this.radius.faint),
      this.coreRadius(camera, this.radius.bright),
    );
    gl.uniform1f(program.at('u_faintVisibility'), this.faintVisibility(camera));
    gl.uniform3fv(program.at('u_starPalette'), this.starPalette);
    gl.uniform3fv(program.at('u_groupPalette'), this.groupPalette);
  }

  private setFlash(program: Program, { position, secondsPerYear, timing }: Frame): void {
    const { gl } = this;
    gl.uniform1f(program.at('u_now'), position - this.originYear);
    gl.uniform1f(program.at('u_secondsPerYear'), secondsPerYear);
    gl.uniform3f(program.at('u_flashTiming'), timing.rise, timing.decay, timing.strength);
    gl.uniform3fv(program.at('u_fieldPalette'), this.fieldPalette);
    gl.uniform1i(program.at('u_flashInStarColour'), Number(this.flashInStarColour));
  }

  private bindTables(r: Resources): void {
    bindTexture(this.gl, 0, r.positions);
    bindTexture(this.gl, 1, r.styles);
    bindTexture(this.gl, 2, r.counts);
  }

  private bindEvents(r: Resources, first: number, divisor: number): void {
    const { gl } = this;
    gl.bindVertexArray(r.flashInput);
    gl.bindBuffer(gl.ARRAY_BUFFER, r.events);
    gl.vertexAttribIPointer(0, 1, gl.UNSIGNED_INT, BYTES_PER_EVENT, first * BYTES_PER_EVENT);
    gl.vertexAttribPointer(1, 1, gl.FLOAT, false, BYTES_PER_EVENT, first * BYTES_PER_EVENT + 4);
    gl.vertexAttribDivisor(0, divisor);
    gl.vertexAttribDivisor(1, divisor);
  }

  private readCores(r: Resources, frame: Frame, blend: GLenum): Uint8Array {
    const { gl } = this;
    const { width, height, framebuffer } = r.coreTarget;
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    const empty = blend === gl.MIN ? 1 : 0;
    gl.clearColor(empty, empty, empty, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.blendEquation(blend);
    this.drawCores(r, frame, blend === gl.FUNC_ADD ? Write.OneStep : Write.StarId);
    const pixels = new Uint8Array(4 * width * height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    return pixels;
  }

  private uploadCounts(r: Resources): void {
    const { gl } = this;
    let first = -1;
    let last = -1;
    for (let row = 0; row < this.tableHeight; row++) {
      if (!this.changedRows[row]) continue;
      if (first < 0) first = row;
      last = row;
    }
    if (first < 0) return;
    this.changedRows.fill(0);
    bindTexture(gl, 2, r.counts);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      first,
      TABLE_WIDTH,
      last - first + 1,
      gl.RED_INTEGER,
      gl.UNSIGNED_SHORT,
      this.counts,
      first * TABLE_WIDTH,
    );
  }

  private uploadStyles(): void {
    const { gl, resources } = this;
    if (!resources) return;
    bindTexture(gl, 1, resources.styles);
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      0,
      TABLE_WIDTH,
      this.tableHeight,
      gl.RGBA_INTEGER,
      gl.UNSIGNED_BYTE,
      this.styleTable,
    );
  }

  private uploadLinks(r: Resources): void {
    if (!this.links) return;
    const { stars, strengths, selected } = this.links;
    this.uploadBuffer(r.linkStars, Uint32Array.of(...stars, selected));
    this.uploadBuffer(r.linkStrengths, Float32Array.of(...strengths, 0));
  }

  private uploadBuffer(buffer: WebGLBuffer, data: ArrayBuffer | ArrayBufferView): void {
    const { gl } = this;
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data as ArrayBufferView, gl.STATIC_DRAW);
  }

  private uploadIndexes(input: WebGLVertexArrayObject, buffer: WebGLBuffer, stars: Uint32Array): void {
    const { gl } = this;
    gl.bindVertexArray(input);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, stars, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
  }

  private createTargets(): Pick<Resources, 'coreTarget' | 'glowTarget'> {
    const { gl } = this;
    const { width, height } = this.canvas;
    const bytes = { internal: gl.RGBA8, format: gl.RGBA, type: gl.UNSIGNED_BYTE };
    const halfFloats = { internal: gl.RGBA16F, format: gl.RGBA, type: gl.HALF_FLOAT };
    return {
      coreTarget: createTarget(gl, bytes, width, height),
      glowTarget: createTarget(
        gl,
        halfFloats,
        Math.ceil(width / GLOW_REDUCTION),
        Math.ceil(height / GLOW_REDUCTION),
      ),
    };
  }

  private createResources(): Resources {
    const { gl } = this;
    if (!gl.getExtension('EXT_color_buffer_float')) {
      throw new Error('This device cannot draw the glow: EXT_color_buffer_float is missing');
    }
    const starShader = common + starsShared;
    const flashShader = starShader + flashShared;
    const table = (format: { internal: GLenum; format: GLenum; type: GLenum }, data: ArrayBufferView) =>
      createTexture(gl, format, TABLE_WIDTH, this.tableHeight, gl.NEAREST, data);

    const resources: Resources = {
      core: new Program(gl, starShader + coreVertex, common + coreFragment),
      flash: new Program(gl, flashShader + flashVertex, common + coreFragment),
      glow: new Program(gl, flashShader + glowVertex, common + glowFragment),
      compose: new Program(gl, common + screenVertex, common + composeFragment),
      ring: new Program(gl, starShader + ringVertex, common + ringFragment),
      line: new Program(gl, starShader + lineVertex, common + lineFragment),
      positions: table({ internal: gl.RGBA32F, format: gl.RGBA, type: gl.FLOAT }, this.positionTable),
      styles: table(
        { internal: gl.RGBA8UI, format: gl.RGBA_INTEGER, type: gl.UNSIGNED_BYTE },
        this.styleTable,
      ),
      counts: table(
        { internal: gl.R16UI, format: gl.RED_INTEGER, type: gl.UNSIGNED_SHORT },
        this.counts,
      ),
      starOrder: gl.createBuffer(),
      forcedStars: gl.createBuffer(),
      events: gl.createBuffer(),
      linkStars: gl.createBuffer(),
      linkStrengths: gl.createBuffer(),
      restingInput: gl.createVertexArray(),
      forcedInput: gl.createVertexArray(),
      emptyInput: gl.createVertexArray(),
      flashInput: gl.createVertexArray(),
      linkInput: gl.createVertexArray(),
      ...this.createTargets(),
    };

    this.uploadIndexes(resources.restingInput, resources.starOrder, this.starOrder);
    this.uploadIndexes(resources.forcedInput, resources.forcedStars, this.forced);

    gl.bindVertexArray(resources.flashInput);
    gl.enableVertexAttribArray(0);
    gl.enableVertexAttribArray(1);

    gl.bindVertexArray(resources.linkInput);
    gl.bindBuffer(gl.ARRAY_BUFFER, resources.linkStars);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribIPointer(0, 1, gl.UNSIGNED_INT, 0, 0);
    gl.vertexAttribDivisor(0, 1);
    gl.bindBuffer(gl.ARRAY_BUFFER, resources.linkStrengths);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 1, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(1, 1);

    this.uploadBuffer(resources.events, this.eventData);
    this.uploadLinks(resources);
    this.changedRows.fill(0);
    return resources;
  }
}

function bindTexture(gl: WebGL2RenderingContext, unit: number, texture: WebGLTexture | null): void {
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(gl.TEXTURE_2D, texture);
}

function paletteOf(colours: readonly Rgb[], size: number): Float32Array {
  const palette = new Float32Array(3 * size);
  colours.slice(0, size).forEach((colour, i) => palette.set(colour, 3 * i));
  return palette;
}

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));
