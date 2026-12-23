<script lang="ts">
  import type { Player } from '../playback/player.svelte.ts';
  import { yearOfDay } from '../sky/clock.ts';
  import { FIELD_COLOURS } from '../sky/palette.ts';
  import type { TrackScale } from './scale.ts';

  interface Props {
    player: Player;
    /** Keys of the fields, in the order of their numbers. */
    fields: string[];
    scale: TrackScale;
  }
  const { player, fields, scale }: Props = $props();

  const years = $derived(player.clock.lastYear + 1 - player.clock.firstYear);

  const top = (height: number) => (1 - height).toFixed(4);
  const rightOf = (year: number) => scale.shareOf(player.clock.firstYear + year + 1).toFixed(5);

  /** One outline per field. Each also covers the fields below it, so the last field is drawn first. */
  const outlines = $derived.by(() => {
    const papers = Array.from({ length: years }, () => new Array<number>(fields.length).fill(0));
    for (const { start, field, papers: count } of player.conferences) {
      papers[yearOfDay(start) - player.clock.firstYear][field] += count;
    }
    const heights = papers.map((ofYear) => {
      let sum = 0;
      return ofYear.map((count) => (sum += count));
    });
    const highest = Math.max(1, ...heights.map((ofYear) => ofYear.at(-1)!));
    return fields
      .map((key, field) => ({
        colour: FIELD_COLOURS[key],
        path: `M0 1${heights.map((ofYear, i) => `V${top(ofYear[field] / highest)}H${rightOf(i)}`).join('')}V1Z`,
      }))
      .reverse();
  });
</script>

<!-- The number of papers in each year. -->
<svg viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
  {#each outlines as { colour, path }, i (i)}<path d={path} fill={colour} />{/each}
</svg>

<style>
  svg {
    display: block;
    width: 100%;
    height: 100%;
  }
</style>
