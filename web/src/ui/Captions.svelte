<script lang="ts">
  import { fade } from 'svelte/transition';
  import { captionOfGoal, MAX_LANES, type Conference } from '../playback/conferences.ts';
  import type { Player } from '../playback/player.svelte.ts';
  import { yearOfDay } from '../sky/clock.ts';
  import { FIELD_COLOURS } from '../sky/palette.ts';
  import ConferenceName from './ConferenceName.svelte';
  import { dayOfMonth, monthName } from './dates.ts';

  interface Props {
    player: Player;
    /** The current date, as it is shown. */
    day: number;
    /** Keys of the fields, in the order of their numbers. */
    fields: string[];
    partialYears: number[];
    /** Which way the people of a conference are when the view does not show them, in degrees. */
    wayTo: (conference: Conference) => number | null;
    onConference: (conference: Conference) => void;
    /** Input on a name that is meant for the sky behind it. */
    onSky: (event: PointerEvent | WheelEvent) => void;
  }
  const { player, day, fields, partialYears, wayTo, onConference, onSky }: Props = $props();

  const FADE_IN = 260;
  /** Shorter than the dark time between two names on one line. */
  const FADE_OUT = 140;

  /** After a jump and while the date is dragged, names change at once instead of lying on top of each other. */
  const isRunning = $derived(player.playing && !player.waiting);
  const year = $derived(yearOfDay(day));
  const month = $derived(monthName(day));

  const pinned = $derived.by(() => {
    const { goal, captions, clock, speed, backwards } = player;
    return goal && captionOfGoal(goal, captions, clock, speed, backwards);
  });
  const isPinned = $derived(pinned !== null && player.position >= pinned.from && player.position < pinned.to);

  const lines = Array.from({ length: MAX_LANES }, (_, lane) => {
    const planned = $derived(player.captions.filter((caption) => caption.lane === lane));
    const conference = $derived.by(() => {
      if (isPinned && pinned!.lane === lane) return pinned!.conference;
      const { position } = player;
      return planned.find(({ from, to }) => from <= position && position < to)?.conference;
    });
    const way = $derived(conference ? wayTo(conference) : null);
    return {
      get conference() {
        return conference;
      },
      get way() {
        return way;
      },
    };
  });
</script>

<div class="captions">
  <!-- The first line is next to the date, because it is used most. -->
  <ul aria-label="Conferences now">
    {#each lines as line, lane (lane)}
      <!-- A free line stays free while playing, so that no name moves. A still page has no use for the gap. -->
      <li class={{ closed: !player.playing && !line.conference }}>
        {#each line.conference ? [line.conference] : [] as conference (conference.name)}
          <div
            class="caption"
            in:fade={{ duration: FADE_IN }}
            out:fade={{ duration: isRunning ? FADE_OUT : 0 }}
          >
            <ConferenceName
              {conference}
              colour={FIELD_COLOURS[fields[conference.field]]}
              way={line.way}
              isGoal={isPinned && conference === pinned!.conference}
              isDim={isPinned ? conference !== pinned!.conference : line.way !== null}
              onGo={() => onConference(conference)}
              {onSky}
            />
          </div>
        {/each}
      </li>
    {/each}
  </ul>
  <p>
    <span class="year">{year}</span>
    <span class="month">
      <!-- While the date runs, its days change too fast to be read. -->
      {#if !isRunning}<span class="day">{dayOfMonth(day)}</span>{/if}
      {month}
      {#if partialYears.includes(year)}<small>Not all papers are in yet</small>{/if}
    </span>
  </p>
</div>

<style>
  .captions {
    position: relative;
    color: #eef2fb;
    font: 14px/1.35 system-ui, sans-serif;
    text-shadow:
      0 1px 2px rgb(5 6 10 / 90%),
      0 0 10px rgb(5 6 10 / 90%);
    pointer-events: none;
  }
  /* Bright stars behind the words are dimmed. The edge is too soft to look like a panel. */
  .captions::before {
    content: '';
    position: absolute;
    z-index: -1;
    inset: -40px -70px -60px -60px;
    background: radial-gradient(closest-side, rgb(5 6 10 / 78%), rgb(5 6 10 / 55%) 55%, transparent);
  }
  ul {
    display: flex;
    flex-direction: column-reverse;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  li {
    display: grid;
    height: 44px;
    transition: height 0.2s;
  }
  li.closed {
    height: 0;
  }
  .caption {
    grid-area: 1 / 1;
    min-width: 0;
  }
  p {
    display: flex;
    align-items: baseline;
    gap: 12px;
    margin: 6px 0 0;
  }
  .year {
    font-size: 60px;
    font-weight: 200;
    font-variant-numeric: tabular-nums;
    letter-spacing: -0.02em;
    line-height: 1;
  }
  .month {
    position: relative;
    font-size: 20px;
    white-space: nowrap;
  }
  /* The timeline shows the day when it has room for it. */
  .day {
    display: none;
  }
  small {
    position: absolute;
    bottom: 100%;
    left: 0;
    color: #c3cbdc;
    font-size: 12px;
  }

  @media (prefers-reduced-motion: reduce) {
    li {
      transition: none;
    }
  }
  @media (width < 900px) {
    li:not(.closed) {
      height: 24px;
    }
    .year {
      font-size: 44px;
    }
    .month {
      font-size: 17px;
    }
    .day {
      display: inline;
    }
  }
</style>
