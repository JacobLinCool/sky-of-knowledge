<script lang="ts">
  import type { Found, Result } from '../search/client.ts';
  import { FIELD_COLOURS } from '../sky/palette.ts';
  import { countOf, papersOf } from './countOf.ts';

  interface Props {
    find: (query: string) => Promise<Found>;
    /** Keys of the fields, in the order of their numbers. */
    fields: string[];
    onChoose: (result: Result) => void;
    onClear: () => void;
  }
  const { find, fields, onChoose, onClear }: Props = $props();

  let query = $state('');
  let found = $state<Found | null>(null);
  /** What `found` is the answer to. */
  let answered = '';
  let failed = $state(false);
  let isOpen = $state(false);
  let active = $state(0);
  let input: HTMLInputElement;
  let list = $state<HTMLElement>();

  const results = $derived(found?.results ?? []);
  const rows = $derived(results.map((result) => ({ result, ...describe(result) })));
  const isShown = $derived(isOpen && query.trim() !== '');
  const message = $derived.by(() => {
    if (failed) return 'The names could not be loaded.';
    if (!found) return 'Loading the names…';
    if (results.length === 0) return 'Nothing found. The sky shows only people with papers at these conferences.';
    return found.onlySimilar ? 'No exact match. Similar names:' : '';
  });

  async function search(): Promise<void> {
    const asked = query;
    isOpen = true;
    try {
      const answer = await find(asked);
      // Answers can arrive after more has been typed.
      if (asked !== query) return;
      found = answer;
      answered = asked;
      active = 0;
    } catch {
      failed = true;
    }
  }

  /** Asks again, because the numbers in an old answer are wrong once another sky has been loaded. */
  function open(): void {
    isOpen = true;
    found = null;
    if (query.trim()) void search();
  }

  async function chooseActive(): Promise<void> {
    if (!found || answered !== query) await search();
    if (results[active]) choose(results[active]);
  }

  function choose(result: Result): void {
    query = result.name;
    isOpen = false;
    input.blur();
    onChoose(result);
  }

  function clear(): void {
    query = '';
    found = null;
    isOpen = false;
    input.focus();
    onClear();
  }

  function onKey(event: KeyboardEvent): void {
    // While a Chinese, Japanese or Korean word is being composed, these keys belong to the input method.
    if (event.isComposing) return;
    if (event.key === 'Escape') {
      if (isShown) isOpen = false;
      else if (query) clear();
      else input.blur();
    } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && results.length) {
      const step = event.key === 'ArrowDown' ? 1 : -1;
      if (isShown) active = (active + step + results.length) % results.length;
      else isOpen = true;
      requestAnimationFrame(() => list?.children[active]?.scrollIntoView({ block: 'nearest' }));
    } else if (event.key === 'Enter' && query.trim()) {
      void chooseActive();
    } else return;
    event.preventDefault();
  }

  function onPageKey(event: KeyboardEvent): void {
    const target = event.target as HTMLElement;
    if (event.key !== '/' || event.ctrlKey || event.metaKey || /INPUT|SELECT|TEXTAREA/.test(target.tagName)) return;
    event.preventDefault();
    input.focus();
    input.select();
  }

  function describe(result: Result): { detail: string; count: string; colour?: string } {
    switch (result.kind) {
      case 'person':
        return {
          detail: result.more ? 'Papers not yet assigned to a person' : result.place || 'Institution unknown',
          count: papersOf(result.papers + result.more),
          colour: FIELD_COLOURS[fields[result.field]],
        };
      case 'institution':
        return {
          detail: result.place ? `Institution · ${result.place}` : 'Institution',
          count: countOf(result.people, 'person', 'people'),
        };
      case 'country':
        return { detail: 'Country or region', count: countOf(result.people, 'person', 'people') };
      case 'edition':
        return {
          detail: result.place ? `Conference · ${result.place}` : 'Conference',
          count: countOf(result.papers, 'paper', 'papers'),
        };
    }
  }
</script>

<svelte:window onkeydown={onPageKey} />

<search>
  <div class="box">
    <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5" /><path d="m13 13 4.5 4.5" /></svg>
    <input
      bind:this={input}
      bind:value={query}
      type="text"
      role="combobox"
      aria-label="Search people, institutions, countries and conferences"
      aria-autocomplete="list"
      aria-expanded={isShown && results.length > 0}
      aria-controls="search-results"
      aria-activedescendant={isShown && results.length ? `search-result-${active}` : undefined}
      placeholder="Search people, institutions…"
      autocomplete="off"
      autocapitalize="off"
      spellcheck="false"
      enterkeyhint="search"
      oninput={search}
      onfocus={open}
      onblur={() => (isOpen = false)}
      onkeydown={onKey}
    />
    {#if query}
      <button type="button" aria-label="Clear the search" onclick={clear}>×</button>
    {:else}
      <kbd aria-hidden="true">/</kbd>
    {/if}
  </div>

  <div class="results" hidden={!isShown}>
    <p role="status" hidden={!message}>{message}</p>
    <ul id="search-results" role="listbox" aria-label="Suggestions" bind:this={list}>
      {#each rows as { result, detail, count, colour }, i (i)}
        <!-- The keyboard works through the input, which keeps the focus. -->
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <li
          id={`search-result-${i}`}
          role="option"
          aria-selected={i === active}
          onpointermove={() => (active = i)}
          onpointerdown={(event) => event.preventDefault()}
          onclick={() => choose(result)}
        >
          <span class="dot" style:background={colour}></span>
          <span class="text">
            <span class="name">{result.name}</span>
            <span class="detail">{detail}</span>
          </span>
          <span class="count">{count}</span>
        </li>
      {/each}
    </ul>
  </div>
</search>

<style>
  search {
    display: block;
    color: #dfe5f2;
    font: 14px/1.4 system-ui, sans-serif;
  }
  .box,
  .results {
    border: 1px solid rgb(255 255 255 / 12%);
    border-radius: 12px;
    background: rgb(10 13 22 / 66%);
    backdrop-filter: blur(10px);
  }
  .box {
    display: flex;
    align-items: center;
    height: 42px;
  }
  .box:focus-within {
    border-color: rgb(158 197 255 / 70%);
  }
  svg {
    flex: none;
    width: 16px;
    margin-left: 14px;
    fill: none;
    stroke: #a3adc2;
    stroke-width: 1.8;
    stroke-linecap: round;
  }
  input {
    flex: 1;
    min-width: 0;
    height: 100%;
    padding: 0 10px;
    border: 0;
    outline: 0;
    background: none;
    color: inherit;
    /* Phones zoom the page when a smaller input gets the focus. */
    font-size: 16px;
  }
  input::placeholder {
    color: #a3adc2;
  }
  kbd {
    margin-right: 12px;
    padding: 1px 7px;
    border: 1px solid rgb(255 255 255 / 18%);
    border-radius: 5px;
    color: #a3adc2;
    font: 12px/1.4 system-ui, sans-serif;
  }
  /* A touch screen has no such key. */
  @media (hover: none) {
    kbd {
      display: none;
    }
  }
  button {
    flex: none;
    width: 40px;
    height: 100%;
    border: 0;
    background: none;
    color: #a3adc2;
    font-size: 20px;
    cursor: pointer;
  }
  button:hover {
    color: #fff;
  }
  button:focus-visible {
    outline: 2px solid #9ec5ff;
    outline-offset: -4px;
    border-radius: 12px;
  }
  .results {
    margin-top: 6px;
    background: rgb(10 13 22 / 86%);
    overflow: hidden;
  }
  p {
    margin: 0;
    padding: 10px 14px 6px;
    color: #a3adc2;
    font-size: 13px;
  }
  p:has(+ ul:empty) {
    padding-bottom: 10px;
  }
  ul {
    max-height: min(480px, 60vh);
    margin: 0;
    padding: 6px;
    overflow-y: auto;
    list-style: none;
  }
  ul:empty {
    display: none;
  }
  li {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 6px 8px;
    border-radius: 8px;
    cursor: pointer;
  }
  li[aria-selected='true'] {
    background: rgb(255 255 255 / 12%);
  }
  .dot {
    flex: none;
    width: 8px;
    height: 8px;
    border-radius: 50%;
  }
  .text {
    flex: 1;
    min-width: 0;
  }
  .name,
  .detail {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .detail,
  .count {
    color: #a3adc2;
    font-size: 12px;
  }
  .count {
    flex: none;
    max-width: 132px;
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  [hidden] {
    display: none;
  }
</style>
