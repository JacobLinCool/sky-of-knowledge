<script lang="ts">
  import type { Conference } from '../playback/conferences.ts';
  import { FIRST_USUAL_YEAR, SPEEDS, type Player } from '../playback/player.svelte.ts';
  import { dateFromDay, dayFromDate, yearOfDay } from '../sky/clock.ts';
  import { FIELD_COLOURS } from '../sky/palette.ts';
  import { eventDates, longMonth, shortDay } from './dates.ts';
  import { leaveFocus } from './leaveFocus.ts';
  import { TrackScale } from './scale.ts';
  import Skyline from './Skyline.svelte';

  interface Props {
    player: Player;
    /** The current date, as it is shown. */
    day: number;
    /** Keys of the fields, in the order of their numbers. */
    fields: string[];
    partialYears: number[];
    onStep: (step: 1 | -1) => void;
    onConference: (conference: Conference) => void;
    onSeek: (day: number) => void;
    /** Playback waits from the first of these calls to the second. */
    onHold: () => void;
    onRelease: () => void;
  }
  const { player, day, fields, partialYears, onStep, onConference, onSeek, onHold, onRelease }: Props = $props();

  const DRAG_PIXELS = 4;
  const TIP_WIDTH = 250;
  /** On a small screen a few pixels are years, and a click must stay near the year that was meant. */
  const FARTHEST_YEARS = 0.5;
  const YEARS_BETWEEN_LABELS = 5;

  let track: HTMLElement;
  let trackWidth = $state(1);
  /** The place on the track under the pointer. */
  let pointed = $state.raw<{ position: number; conference?: Conference } | null>(null);
  let pressedAt: number | null = null;
  let isDragging = $state(false);

  const firstYear = $derived(player.clock.firstYear);
  const endYear = $derived(player.clock.lastYear + 1);
  const scale = $derived(new TrackScale(firstYear, FIRST_USUAL_YEAR, endYear));
  const percent = (position: number) => `${100 * scale.shareOf(position)}%`;
  const played = $derived(100 * scale.shareOf(player.position));

  /** The early years are close together, so only the first of them has a label. */
  const labels = $derived.by(() => {
    const usual = Math.max(firstYear, FIRST_USUAL_YEAR);
    // The label of the incomplete year needs the room of about two years.
    const end = Math.min(endYear, ...partialYears.map((year) => year - 1));
    const count = Math.ceil((end - usual) / YEARS_BETWEEN_LABELS);
    const later = Array.from({ length: count }, (_, i) => usual + YEARS_BETWEEN_LABELS * i);
    return firstYear < usual ? [firstYear, ...later] : later;
  });

  const places = $derived(
    player.conferences.map((conference) => ({
      conference,
      from: player.clock.positionOf(conference.start),
      to: player.clock.positionOf(conference.end + 1),
    })),
  );

  const pointedDay = $derived(pointed ? player.clock.dayAt(pointed.position) : 0);
  /** The end of the last year is still that year. */
  const tipDay = $derived(Math.min(pointedDay, player.clock.endDay - 1));
  const tipYear = $derived(yearOfDay(pointed?.conference && !isDragging ? pointed.conference.start : tipDay));
  /** The line under the pointer moves to the place that a click would go to. */
  const mark = $derived.by(() => {
    if (!pointed) return 0;
    if (pointed.conference && !isDragging) return player.clock.positionOf(pointed.conference.start);
    return pointed.position;
  });
  const tipLeft = $derived(
    Math.min(Math.max(scale.shareOf(mark) * trackWidth - TIP_WIDTH / 2, 0), Math.max(0, trackWidth - TIP_WIDTH)),
  );

  /** The largest conference close to a place on the track. */
  function conferenceNear(position: number, pixels: number): Conference | undefined {
    const middle = scale.shareOf(position);
    const reach = pixels / trackWidth;
    const earliest = Math.max(position - FARTHEST_YEARS, scale.positionAt(middle - reach));
    const latest = Math.min(position + FARTHEST_YEARS, scale.positionAt(middle + reach));
    let largest: Conference | undefined;
    for (const { conference, from, to } of places) {
      if (from > latest || to < earliest) continue;
      if (!largest || conference.papers > largest.papers) largest = conference;
    }
    return largest;
  }

  function point(event: PointerEvent): void {
    const box = track.getBoundingClientRect();
    const position = scale.positionAt(Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)));
    // A finger is less exact than a mouse. While dragging, the date is under the pointer, so nothing is rounded.
    const pixels = isDragging ? 0 : event.pointerType === 'mouse' ? 4 : 10;
    pointed = { position, conference: conferenceNear(position, pixels) };
  }

  function onPointerDown(event: PointerEvent): void {
    if (event.button !== 0) return;
    track.setPointerCapture(event.pointerId);
    pressedAt = event.clientX;
    point(event);
  }

  function onPointerMove(event: PointerEvent): void {
    if (pressedAt !== null && !isDragging && Math.abs(event.clientX - pressedAt) >= DRAG_PIXELS) {
      isDragging = true;
      onHold();
    }
    point(event);
    if (isDragging) onSeek(player.clock.dayAt(pointed!.position));
  }

  function onPointerEnd(event: PointerEvent): void {
    if (pressedAt === null) return;
    pressedAt = null;
    if (isDragging) {
      isDragging = false;
      onRelease();
    } else if (event.type === 'pointerup') {
      if (pointed?.conference) onConference(pointed.conference);
      else onSeek(pointedDay);
    }
    if (event.pointerType !== 'mouse') pointed = null;
  }

  /** The slider has one step per month, which is what it says to screen readers. */
  const monthOf = (when: number) => {
    const date = dateFromDay(when);
    return 12 * (date.getUTCFullYear() - firstYear) + date.getUTCMonth();
  };
  const lastMonth = $derived(12 * (endYear - firstYear) - 1);
  /** Noon, so that the first day of a year is never taken for the end of the year before. */
  const seekMonth = (month: number) => onSeek(dayFromDate(firstYear, month + 1) + 0.5);

  function onSliderKey(event: KeyboardEvent): void {
    const step = event.key === 'PageUp' ? 12 : event.key === 'PageDown' ? -12 : 0;
    if (!step) return;
    event.preventDefault();
    seekMonth(Math.min(lastMonth, Math.max(0, monthOf(day) + step)));
  }

  const slower = $derived(SPEEDS.find((speed) => speed > player.speed));
  const faster = $derived(SPEEDS.findLast((speed) => speed < player.speed));

  /** Each of the two buttons starts its own direction and pauses it again. */
  function play(backwards: boolean): void {
    if (player.playing && player.backwards === backwards) player.pause();
    else player.play(backwards);
  }
</script>

{#snippet triangle(isLeft: boolean)}
  <path
    transform={isLeft ? 'matrix(-1 0 0 1 20 0)' : undefined}
    d="M6 4.6v10.8a.8.8 0 0 0 1.2.7l8.8-5.4a.8.8 0 0 0 0-1.4L7.2 3.9a.8.8 0 0 0-1.2.7Z"
  />
{/snippet}
{#snippet pause()}
  <rect x="5" y="4" width="3.6" height="12" rx="1" /><rect x="11.4" y="4" width="3.6" height="12" rx="1" />
{/snippet}
{#snippet skip(isLeft: boolean)}
  <g transform={isLeft ? 'matrix(-1 0 0 1 20 0)' : undefined}>
    <path d="M5 5.8v8.4a.7.7 0 0 0 1.1.6l6.4-4.2a.7.7 0 0 0 0-1.2L6.1 5.2a.7.7 0 0 0-1.1.6Z" />
    <rect x="13.4" y="5" width="2" height="10" rx="1" />
  </g>
{/snippet}
{#snippet speedButton(name: string, speed: number | undefined)}
  <!-- A button that is really disabled would lose the keyboard focus. -->
  <button type="button" class="word" aria-disabled={!speed} onclick={() => speed && player.setSpeed(speed)}>
    {name}
  </button>
{/snippet}

<!-- The buttons inside are the controls. This only keeps the focus where it is. -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<section class="bar" aria-label="Timeline" onmousedown={leaveFocus}>
  <!-- The slider inside is for the keyboard and for screen readers. -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="track"
    bind:this={track}
    bind:clientWidth={trackWidth}
    onpointerdown={onPointerDown}
    onpointermove={onPointerMove}
    onpointerup={onPointerEnd}
    onpointercancel={onPointerEnd}
    onpointerleave={() => (isDragging ? null : (pointed = null))}
  >
    <div class="picture">
      <div class="ahead"><Skyline {player} {fields} {scale} /></div>
      <!-- Two moves that cancel each other uncover the picture without drawing it again. -->
      <div class="uncovered" style:transform={`translateX(${played - 100}%)`}>
        <div style:transform={`translateX(${100 - played}%)`}><Skyline {player} {fields} {scale} /></div>
      </div>
      {#each partialYears as year (year)}
        <div
          class="partial"
          style:left={percent(year)}
          style:width={`calc(${percent(year + 1)} - ${percent(year)})`}
        ></div>
      {/each}
    </div>
    {#if scale.bend > 0}<div class="bend" style:left={percent(scale.usual)}></div>{/if}
    <div class="years" aria-hidden="true">
      {#each labels as year, i (year)}<span class={{ first: !i }} style:left={percent(year)}>{year}</span>{/each}
      {#if partialYears.length}<span class="incomplete">{partialYears.at(-1)} <i>so far</i></span>{/if}
    </div>
    <div class="moving" style:transform={`translateX(${played}%)`}><div class="head"></div></div>
    <input
      type="range"
      aria-label="Date"
      min="0"
      max={lastMonth}
      step="1"
      value={monthOf(day)}
      aria-valuetext={longMonth(day)}
      oninput={(event) => seekMonth(event.currentTarget.valueAsNumber)}
      onkeydown={onSliderKey}
    />
    {#if pointed}
      <div class="moving" style:transform={`translateX(${percent(mark)})`}><div class="mark"></div></div>
      <div
        class={['tip', { dragging: isDragging }]}
        style:width={`${TIP_WIDTH}px`}
        style:transform={`translateX(${tipLeft}px)`}
      >
        {#if pointed.conference}
          <strong>
            <span class="dot" style:background={FIELD_COLOURS[fields[pointed.conference.field]]}></span>
            {pointed.conference.name}
          </strong>
        {/if}
        <span>{pointed.conference && !isDragging ? eventDates(pointed.conference) : shortDay(tipDay)}</span>
        {#if partialYears.includes(tipYear)}<span>Not all papers of this year are in yet</span>{/if}
      </div>
    {/if}
  </div>

  <div class="controls">
    <div class="group">
      <button
        type="button"
        aria-label="Previous conference"
        title="Previous conference (←)"
        onclick={() => onStep(-1)}
      >
        <svg viewBox="0 0 20 20" aria-hidden="true">{@render skip(true)}</svg>
      </button>
      {#each [true, false] as isBack (isBack)}
        {const isRunning = $derived(player.playing && player.backwards === isBack)}
        {const name = $derived(isRunning ? 'Pause' : isBack ? 'Play backwards' : 'Play')}
        <button
          type="button"
          class={{ main: !isBack }}
          aria-label={name}
          title={isBack && !isRunning ? name : `${name} (space)`}
          onclick={() => play(isBack)}
        >
          <svg viewBox="0 0 20 20" aria-hidden="true">
            {#if isRunning}{@render pause()}{:else}{@render triangle(isBack)}{/if}
          </svg>
        </button>
      {/each}
      <button type="button" aria-label="Next conference" title="Next conference (→)" onclick={() => onStep(1)}>
        <svg viewBox="0 0 20 20" aria-hidden="true">{@render skip(false)}</svg>
      </button>
    </div>
    <!-- While the date runs, its days change too fast to be read. The year and month stand next to the bar. -->
    <span class="date">{player.playing ? '' : shortDay(day)}</span>
    <div class="group speed" role="group" aria-label="Speed">
      {@render speedButton('Slower', slower)}
      <span aria-live="polite"><b>{player.speed} s</b> per year</span>
      {@render speedButton('Faster', faster)}
    </div>
    <button
      type="button"
      class="word follow"
      role="switch"
      aria-checked={player.following}
      aria-label="Follow the action"
      title="The camera turns to where the next papers appear"
      onclick={() => (player.following = !player.following)}
    >
      <span>Follow <span class="more">the action</span></span>
      <span class="switch"></span>
    </button>
  </div>
</section>

<style>
  .bar {
    container-type: inline-size;
    border: 1px solid rgb(255 255 255 / 12%);
    border-radius: 12px;
    /* Dense enough to hide the stars. A blur would have to be computed again in every frame. */
    background: rgb(10 13 22 / 86%);
    color: #dfe5f2;
    font: 13px/1.35 system-ui, sans-serif;
    user-select: none;
    -webkit-user-select: none;
  }

  .track {
    position: relative;
    margin: 0 14px;
    padding-top: 10px;
    cursor: pointer;
    touch-action: none;
  }
  .picture {
    position: relative;
    height: 38px;
    border-bottom: 1px solid rgb(255 255 255 / 22%);
    overflow: hidden;
  }
  .ahead {
    opacity: 0.32;
  }
  .picture > div {
    position: absolute;
    inset: 0;
  }
  .uncovered {
    overflow: hidden;
  }
  .uncovered > div {
    height: 100%;
  }
  .picture > .partial {
    inset: 0 auto 0 auto;
    background: repeating-linear-gradient(135deg, rgb(10 13 22 / 80%) 0 2px, transparent 2px 5px);
  }
  /* The usual sign for a break in an axis. */
  .bend {
    position: absolute;
    top: 42px;
    width: 3px;
    height: 13px;
    margin-left: -3px;
    border-inline: 1px solid rgb(255 255 255 / 60%);
    background: rgb(10 13 22);
    transform: skewX(-20deg);
  }
  .years {
    position: relative;
    height: 20px;
    color: #a3adc2;
    font-size: 11px;
    font-variant-numeric: tabular-nums;
  }
  .years span {
    position: absolute;
    top: 5px;
    transform: translateX(-50%);
    white-space: nowrap;
  }
  .years .first {
    transform: none;
  }
  .years .incomplete {
    right: 0;
    transform: none;
  }
  i {
    font-style: normal;
  }
  .moving {
    position: absolute;
    inset: 4px 0 20px;
    pointer-events: none;
    /* In a layer of its own. Otherwise Chrome leaves a thin line behind it on some screens. */
    will-change: transform;
  }
  .head,
  .mark {
    width: 2px;
    height: 100%;
    margin-left: -1px;
    background: #fff;
  }
  .head::after {
    content: '';
    position: absolute;
    bottom: -5px;
    left: -5px;
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: #fff;
  }
  .mark {
    width: 1px;
    background: rgb(255 255 255 / 55%);
  }
  input {
    position: absolute;
    inset: 4px -8px 0;
    width: calc(100% + 16px);
    margin: 0;
    opacity: 0;
    pointer-events: none;
  }
  .track:has(input:focus-visible)::after {
    content: '';
    position: absolute;
    inset: 5px -9px 0;
    border-radius: 8px;
    outline: 2px solid #9ec5ff;
    pointer-events: none;
  }

  .tip {
    position: absolute;
    bottom: calc(100% + 8px);
    left: 0;
    display: grid;
    box-sizing: border-box;
    justify-items: center;
    padding: 7px 12px;
    border: 1px solid rgb(255 255 255 / 12%);
    border-radius: 10px;
    background: rgb(10 13 22 / 90%);
    color: #a3adc2;
    font-size: 12px;
    font-variant-numeric: tabular-nums;
    pointer-events: none;
  }
  strong {
    color: #fff;
    font-size: 13px;
    font-weight: 600;
  }
  .dot {
    display: inline-block;
    width: 8px;
    height: 8px;
    margin-right: 4px;
    border-radius: 50%;
  }

  .controls {
    display: flex;
    align-items: center;
    gap: 16px;
    padding: 4px 8px 6px;
  }
  .group {
    display: flex;
    align-items: center;
  }
  button {
    display: grid;
    place-items: center;
    flex: none;
    min-width: 40px;
    height: 40px;
    padding: 0;
    border: 0;
    border-radius: 10px;
    background: none;
    color: #c3cbdc;
    font: inherit;
    cursor: pointer;
    touch-action: manipulation;
  }
  /* On a touch screen, a button would stay like this after a tap. */
  @media (hover: hover) {
    button:hover {
      background: rgb(255 255 255 / 8%);
      color: #fff;
    }
  }
  button:active {
    background: rgb(255 255 255 / 14%);
  }
  button:focus-visible {
    outline: 2px solid #9ec5ff;
    outline-offset: -2px;
  }
  button[aria-disabled='true'] {
    background: none;
    color: rgb(195 203 220 / 35%);
    cursor: default;
  }
  svg {
    width: 20px;
    fill: currentColor;
  }
  .main {
    color: #fff;
  }
  .main svg {
    width: 26px;
  }
  .word {
    padding: 0 10px;
  }
  .speed {
    position: relative;
  }
  .speed::before {
    content: '';
    position: absolute;
    inset: 4px 0;
    border: 1px solid rgb(255 255 255 / 14%);
    border-radius: 10px;
    pointer-events: none;
  }
  .date {
    flex: 1;
    /* Room for the longest date, so that nothing moves when it appears. */
    min-width: 6.4em;
    color: #fff;
    font-size: 14px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .speed > span {
    min-width: 88px;
    text-align: center;
    color: #a3adc2;
    font-variant-numeric: tabular-nums;
  }
  b {
    color: #fff;
    font-weight: 500;
  }
  .follow {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .switch {
    position: relative;
    width: 28px;
    height: 16px;
    border-radius: 8px;
    background: rgb(255 255 255 / 18%);
    transition: background-color 0.15s;
  }
  .switch::after {
    content: '';
    position: absolute;
    top: 2px;
    left: 2px;
    width: 12px;
    height: 12px;
    border-radius: 50%;
    background: #c3cbdc;
    transition: transform 0.15s;
  }
  [aria-checked='true'] .switch {
    background: #5f93db;
  }
  [aria-checked='true'] .switch::after {
    background: #fff;
    transform: translateX(12px);
  }
  /* Here the date and the names of the conferences are above the track, and say the same. */
  @media (width < 640px), (width < 900px) and (height >= 500px) {
    .tip.dragging {
      display: none;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .switch::after {
      transition: none;
    }
  }

  @container (width < 900px) {
    i {
      display: none;
    }
  }
  @container (width < 740px) {
    .controls {
      gap: 8px;
    }
    .word {
      padding: 0 8px;
    }
  }
  @container (width < 640px) {
    .more {
      display: none;
    }
  }
  @container (width < 600px) {
    .incomplete,
    .date {
      display: none;
    }
    .controls {
      justify-content: space-between;
      gap: 0;
      padding: 2px 4px 5px;
      font-size: 12px;
    }
    .word {
      padding: 0 3px;
    }
    .speed::before {
      inset: 0;
    }
    .speed > span {
      min-width: 46px;
      line-height: 1.2;
    }
    b {
      display: block;
    }
    .follow {
      flex-direction: column;
      justify-content: center;
      gap: 2px;
    }
  }
</style>
