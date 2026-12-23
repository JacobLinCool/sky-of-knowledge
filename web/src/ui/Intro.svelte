<script lang="ts">
  import type { Field } from '../sky/data.ts';
  import { FIELD_COLOURS } from '../sky/palette.ts';

  interface Props {
    /** Arrive a moment after the words. */
    fields: Field[];
    /** It leaves slowly by itself, and quickly when somebody begins to use the page. */
    phase: 'shown' | 'faded' | 'dismissed';
  }
  const { fields, phase }: Props = $props();
</script>

<!-- It stays in the page after it has left the screen, so that screen readers can take their time. -->
<header class={phase}>
  <h1>Sky of Knowledge</h1>
  <p>Every star is a researcher. It flashes when one of their papers appears at a conference.</p>
  <ul aria-label="Colours">
    {#each fields as { key, name } (key)}
      <li><span class="dot" style:background={FIELD_COLOURS[key]}></span>{name}</li>
    {/each}
  </ul>
</header>

<style>
  header {
    position: fixed;
    top: calc(max(16px, env(safe-area-inset-top)) + 60px);
    left: max(24px, env(safe-area-inset-left));
    width: min(400px, calc(100vw - 48px));
    color: #dfe5f2;
    font: 16px/1.5 system-ui, sans-serif;
    text-shadow:
      0 1px 2px rgb(5 6 10 / 90%),
      0 0 10px rgb(5 6 10 / 90%);
    pointer-events: none;
    user-select: none;
    -webkit-user-select: none;
    animation: appear 0.8s;
  }
  /* The same soft shade as behind the names of the conferences. */
  header::before {
    content: '';
    position: absolute;
    z-index: -1;
    inset: -60px -90px -60px -70px;
    background: radial-gradient(closest-side, rgb(5 6 10 / 78%), rgb(5 6 10 / 55%) 55%, transparent);
  }
  .faded {
    opacity: 0;
    transition: opacity 1.6s;
  }
  .dismissed {
    opacity: 0;
    transition: opacity 0.2s;
  }
  h1 {
    margin: 0 0 8px;
    color: #fff;
    font-size: 40px;
    font-weight: 200;
    letter-spacing: -0.02em;
    line-height: 1.1;
  }
  p {
    margin: 0;
    text-wrap: pretty;
  }
  ul {
    display: flex;
    flex-wrap: wrap;
    gap: 2px 16px;
    margin: 12px 0 0;
    padding: 0;
    color: #c3cbdc;
    font-size: 14px;
    list-style: none;
  }
  li {
    white-space: nowrap;
    animation: appear 0.8s;
  }
  .dot {
    display: inline-block;
    width: 8px;
    height: 8px;
    margin-right: 7px;
    border-radius: 50%;
  }
  @keyframes appear {
    from {
      opacity: 0;
    }
  }

  /* There is room for it beside the search box. */
  @media (width >= 1300px) {
    header {
      top: max(18px, env(safe-area-inset-top));
    }
  }
  @media (width < 640px), (height < 500px) {
    header {
      left: max(16px, env(safe-area-inset-left));
      width: min(400px, calc(100vw - 32px));
      font-size: 15px;
    }
    h1 {
      margin-bottom: 4px;
      font-size: 32px;
    }
    ul {
      margin-top: 8px;
      font-size: 13px;
    }
  }
</style>
