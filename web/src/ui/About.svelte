<script lang="ts">
  import { onMount } from 'svelte';
  import type { Manifest } from '../sky/data.ts';
  import { FIELD_COLOURS } from '../sky/palette.ts';
  import { longDate } from './dates.ts';

  interface Props {
    manifest: Manifest;
    onClose: () => void;
  }
  const { manifest, onClose }: Props = $props();

  const REPOSITORY = 'https://github.com/JacobLinCool/sky-of-knowledge';
  const LONG_NAMES: Record<string, string> = {
    nlp: 'Natural language processing',
    ml: 'Machine learning',
    vision: 'Computer vision',
    speech: 'Speech and audio',
    hci: 'Human–computer interaction',
  };

  let dialog: HTMLDialogElement;
  let text: HTMLElement;
  /** Selecting text can end outside, which is not a click there. */
  let isPressOutside = false;

  const number = new Intl.NumberFormat('en');
  const { counts, dataDate, partialYears } = $derived(manifest);
  const fields = $derived(
    manifest.fields.map(({ id, key, name }) => ({
      key,
      name: LONG_NAMES[key] ?? name,
      conferences: manifest.venues.filter(({ field }) => field === id).map((venue) => venue.name),
    })),
  );

  onMount(() => {
    dialog.showModal();
    // Then the arrow keys and the space bar scroll the text.
    text.focus();
  });
</script>

<!-- The keyboard closes it with Escape. -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions, a11y_click_events_have_key_events -->
<dialog
  bind:this={dialog}
  aria-labelledby="about-title"
  onclose={onClose}
  onkeydown={(event) => event.stopPropagation()}
  onpointerdown={(event) => (isPressOutside = event.target === dialog)}
  onclick={(event) => isPressOutside && event.target === dialog && dialog.close()}
>
  <div class="text" tabindex="-1" bind:this={text}>
    <header>
      <h2 id="about-title">About this sky</h2>
      <button type="button" aria-label="Close" onclick={() => dialog.close()}>×</button>
    </header>

    <h3>What you see</h3>
    <p>
      Every star is a researcher. People who wrote papers together are close to each other, but no two stars
      overlap. A flash is a paper at a conference, and all its authors flash together.
    </p>
    <p>
      Click a star to see who it is. Lines lead to the people who wrote most with this person.
    </p>
    <p>
      A star has the colour of the field in which the person publishes most. A flash has the colour of the field of
      the conference.
    </p>
    <ul class="fields">
      {#each fields as { key, name, conferences } (key)}
        <li>
          <span class="dot" style:background={FIELD_COLOURS[key]}></span>
          <span><b>{name}</b> <small>{conferences.join(', ')}</small></span>
        </li>
      {/each}
    </ul>
    <p>
      Brighter stars have more papers at these conferences in the five years before the date on the screen. This
      says nothing about quality. People with fewer than 5 papers appear when you zoom in.
    </p>

    <h3>What is real, and what is not</h3>
    <p>
      The dates of the conferences are real, except for a few that we had to estimate. Within a conference, and
      up to three days around it, we spread the papers ourselves.
    </p>
    <p>
      A person has one place for all years, so it can be close to only one of their groups. The institution is the
      one that DBLP finds on most of their papers. It can be an earlier one, and sometimes it is wrong. The country
      is that of the institution, not of the person.
    </p>
    <p>
      People with the same name are separated as well as DBLP and we can. Where DBLP does not know the author, we
      group the papers ourselves, and the star says so when you click it. Mistakes remain.
      {#if partialYears.length}The newest year, {partialYears.at(-1)}, is not complete.{/if}
    </p>

    <h3>Data</h3>
    <p>
      {number.format(counts.researchers)} researchers and {number.format(counts.papers)} papers from
      <a href="https://dblp.org">DBLP</a> (CC0), as of {longDate(dataDate)}. Workshop papers, demos and extended
      abstracts are included, but do not flash. The number next to a name leaves them out.
    </p>

    <h3>Corrections</h3>
    <p>
      Most mistakes are best corrected at <a href="https://dblp.org">DBLP</a>, because the sky is built from it.
      For anything else, or to be left out of the sky, <a href={`${REPOSITORY}/issues`}>open an issue</a>. Issues
      are public. The address of the DBLP page is enough.
    </p>

    <h3>Flashing lights</h3>
    <p>
      Many small stars flash. By our own measurements this stays below the usual limits, but we cannot promise
      that it is safe for everybody. With “reduce motion” switched on in your system, the page starts paused and
      flashes more softly.
    </p>

    <h3>Related work</h3>
    <ul>
      <li>
        <a href="https://doi.org/10.4230/LIPIcs.SoCG.2026.97">“Visualizing” the CG Community</a> by Aichholzer,
        Akitaya, Brötzner, Kramer, Rieck and Stock (SoCG 2026): an interactive map of co-authors in computational
        geometry, also from DBLP.
      </li>
      <li>
        <a href="https://arxiv.org/abs/1807.01390">Visualizing spreading phenomena on complex networks</a> by
        Schulz (2018): a way to draw very large networks, tried on scientists who work together. Its first step
        places them on a sphere.
      </li>
    </ul>

    <p class="source"><a href={REPOSITORY}>Source code on GitHub</a></p>
  </div>
</dialog>

<style>
  dialog {
    box-sizing: border-box;
    width: min(620px, calc(100vw - 24px));
    max-height: calc(100dvh - 24px);
    padding: 0;
    border: 1px solid rgb(255 255 255 / 12%);
    border-radius: 12px;
    background: rgb(10 13 22);
    color: #c3cbdc;
    font: 15px/1.55 system-ui, sans-serif;
    overflow: hidden;
  }
  dialog[open] {
    display: flex;
    animation: appear 0.16s;
  }
  dialog::backdrop {
    background: rgb(5 6 10 / 50%);
    animation: appear 0.16s;
  }
  @keyframes appear {
    from {
      opacity: 0;
    }
  }
  .text {
    padding: 0 28px 32px;
    outline: 0;
    /* Shows that the text goes on. */
    mask-image: linear-gradient(#000 calc(100% - 32px), transparent);
    overflow-y: auto;
    overscroll-behavior: contain;
    color-scheme: dark;
  }
  header {
    position: sticky;
    top: 0;
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin: 0 -16px 0 0;
    padding: 12px 0 8px;
    background: rgb(10 13 22);
  }
  header::after {
    content: '';
    position: absolute;
    inset: 100% 0 auto;
    height: 12px;
    background: linear-gradient(rgb(10 13 22), transparent);
    pointer-events: none;
  }
  h2,
  h3,
  b {
    color: #fff;
  }
  h2 {
    margin: 0;
    font-size: 26px;
    font-weight: 200;
    letter-spacing: -0.01em;
  }
  h3 {
    margin: 22px 0 4px;
    font-size: 15px;
    font-weight: 600;
  }
  header + h3 {
    margin-top: 6px;
  }
  p {
    margin: 0 0 8px;
    text-wrap: pretty;
  }
  ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  li {
    margin-bottom: 8px;
  }
  .fields {
    margin: 10px 0 12px;
  }
  .fields li {
    display: flex;
    gap: 10px;
    margin-bottom: 4px;
  }
  .dot {
    flex: none;
    width: 8px;
    height: 8px;
    margin-top: 8px;
    border-radius: 50%;
  }
  b {
    margin-right: 4px;
    font-weight: 500;
  }
  small {
    color: #a3adc2;
    font-size: 13px;
  }
  .source {
    margin: 22px 0 0;
  }
  a {
    color: #9ec5ff;
    text-underline-offset: 3px;
    text-decoration-thickness: 1px;
  }
  a:hover {
    color: #fff;
  }
  button {
    width: 40px;
    height: 40px;
    padding: 0;
    border: 0;
    border-radius: 10px;
    background: none;
    color: #a3adc2;
    font-size: 24px;
    line-height: 1;
    cursor: pointer;
  }
  button:hover {
    background: rgb(255 255 255 / 8%);
    color: #fff;
  }
  a:focus-visible,
  button:focus-visible {
    border-radius: 4px;
    outline: 2px solid #9ec5ff;
    outline-offset: 2px;
  }
  button:focus-visible {
    border-radius: 10px;
    outline-offset: -2px;
  }
  @media (width >= 640px) and (height >= 500px) {
    dialog {
      max-height: min(860px, calc(100dvh - 64px));
    }
  }
  @media (width < 640px) {
    .text {
      padding-inline: 18px;
    }
    header {
      margin-right: -10px;
    }
  }
</style>
