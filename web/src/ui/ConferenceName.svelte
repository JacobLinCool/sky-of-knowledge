<script lang="ts">
  import { onMount, tick } from 'svelte';
  import type { Conference } from '../playback/conferences.ts';
  import { TAP_PIXELS } from '../sky/controls.ts';
  import { eventDates } from './dates.ts';
  import { leaveFocus } from './leaveFocus.ts';
  import { shortPlace } from './shortPlace.ts';

  interface Props {
    conference: Conference;
    colour: string;
    /** Which way its people are when the view does not show them: degrees, clockwise from the right. */
    way: number | null;
    /** The visitor went to this conference. */
    isGoal: boolean;
    /** Another one is more important now. */
    isDim: boolean;
    onGo: () => void;
    /** A drag or a turn of the wheel that began on the name. It is meant for the sky behind it. */
    onSky: (event: PointerEvent | WheelEvent) => void;
  }
  const { conference, colour, way, isGoal, isDim, onGo, onSky }: Props = $props();

  let city = $state<HTMLElement>();
  let isTight = $state(false);
  let pressed: PointerEvent | null = null;
  let isDrag = false;

  onMount(() => void fit());

  /** Measures the full place, and shortens it if it is too long. */
  async function fit(): Promise<void> {
    isTight = false;
    await tick();
    if (city) isTight = city.scrollWidth > city.clientWidth;
  }

  function onPointerDown(event: PointerEvent): void {
    if (event.button !== 0) return;
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    pressed = event;
    isDrag = false;
  }

  function onPointerMove(event: PointerEvent): void {
    if (!pressed) return;
    if (Math.hypot(event.clientX - pressed.clientX, event.clientY - pressed.clientY) < TAP_PIXELS) return;
    isDrag = true;
    onSky(pressed);
    // After a quick drag there may be no other movement.
    onSky(event);
    pressed = null;
  }

  function onWheel(event: WheelEvent): void {
    event.preventDefault();
    onSky(event);
  }

  function onClick(): void {
    pressed = null;
    if (!isDrag) onGo();
  }
</script>

<svelte:window onresize={fit} />

<!-- Names come and go by themselves, so the Tab key passes over them. The arrow keys and the search lead to
     every conference. -->
<button
  type="button"
  tabindex="-1"
  title="Go to this conference"
  class={{ goal: isGoal, dim: isDim }}
  onmousedown={leaveFocus}
  onpointerdown={onPointerDown}
  onpointermove={onPointerMove}
  onpointercancel={() => (pressed = null)}
  onwheel={onWheel}
  onclick={onClick}
>
  <span class="name" style:--colour={colour}>
    {#if way === null}
      <span class="dot"></span>
    {:else}
      <svg class="arrow" viewBox="0 0 14 14" aria-hidden="true" style:rotate={`${way}deg`}>
        <path d="M1.5 7h10.5M7.5 2.5 12 7l-4.5 4.5" />
      </svg>
    {/if}
    <span class="words">{conference.name}</span>
  </span>
  <span class="detail">
    {#if conference.city}
      <span class="city" bind:this={city}>{isTight ? shortPlace(conference.city) : conference.city}</span>
    {/if}
    <span class="dates">{eventDates(conference)}</span>
  </span>
</button>

<style>
  button {
    display: block;
    /* Only as wide as the words. Everything around them belongs to the sky. */
    width: fit-content;
    max-width: 100%;
    padding: 0;
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
    text-align: left;
    text-shadow: inherit;
    cursor: pointer;
    pointer-events: auto;
    touch-action: none;
    transition: opacity 0.2s;
  }
  .dim {
    opacity: 0.6;
  }
  .name,
  .detail {
    display: flex;
    align-items: baseline;
    white-space: nowrap;
  }
  .name {
    font-size: 16px;
    font-weight: 600;
  }
  /* Phones would keep the line after a tap. */
  @media (hover: hover) {
    button:hover .words {
      text-decoration: underline;
      text-decoration-thickness: 1px;
      text-underline-offset: 3px;
    }
  }
  .dot,
  .arrow {
    flex: none;
    align-self: center;
    width: 8px;
    height: 8px;
    margin-right: 9px;
    border-radius: 50%;
    background: var(--colour);
  }
  .goal .dot {
    outline: 1.5px solid var(--colour);
    outline-offset: 2.5px;
  }
  /* It takes the place of the dot, so that the name does not move. */
  .arrow {
    width: 14px;
    height: 14px;
    margin: 0 6px 0 -3px;
    border-radius: 0;
    background: none;
    fill: none;
    stroke: var(--colour);
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .detail {
    padding-left: 17px;
    color: #c3cbdc;
    font-size: 13px;
  }
  .city {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .dates {
    flex: none;
    font-variant-numeric: tabular-nums;
  }
  .city + .dates::before {
    content: '·';
    margin: 0 6px;
  }

  @media (width < 900px) {
    button {
      display: flex;
      align-items: baseline;
      gap: 8px;
    }
    .name {
      flex: none;
      font-size: 14px;
    }
    .detail {
      min-width: 0;
      padding: 0;
      font-size: 12px;
    }
  }
</style>
