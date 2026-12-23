<script lang="ts">
  import { onMount, type Snippet } from 'svelte';
  import type { Conference } from './playback/conferences.ts';
  import { Director } from './playback/director.ts';
  import { Places } from './playback/places.ts';
  import { Player, SPEEDS } from './playback/player.svelte.ts';
  import { Search, type Result } from './search/client.ts';
  import { busiestDirection } from './sky/busiest.ts';
  import { dayFromDate } from './sky/clock.ts';
  import { FLAG_BRIGHT, FLAG_UNCONFIRMED, loadSky, type Field, type SkyData, type SkyLoader } from './sky/data.ts';
  import type { PeopleGroup } from './sky/filter.ts';
  import { Sky } from './sky/sky.ts';
  import type { Vec3 } from './sky/vec.ts';
  import About from './ui/About.svelte';
  import Captions from './ui/Captions.svelte';
  import { papersOf } from './ui/countOf.ts';
  import { eventDates } from './ui/dates.ts';
  import Intro from './ui/Intro.svelte';
  import { leaveFocus } from './ui/leaveFocus.ts';
  import SearchBox from './ui/Search.svelte';
  import Timeline from './ui/Timeline.svelte';

  const USUAL_VIEW = 60;
  /** An institution is a small group, or several. */
  const GROUP_VIEW = 40;
  const GROUP_DEGREES = 12;
  /** Which part of a playback year the first view is chosen for. */
  const FIRST_YEARS = 0.5;
  /** Close enough to see the faint stars around a person. */
  const CLOSE_VIEW = 20;
  /** The controls disappear when nobody has touched anything for this long. */
  const QUIET_SECONDS = 4;
  /** The first words stay for this long after the sky has appeared. */
  const INTRO_SECONDS = 10;

  const lessMotion = matchMedia('(prefers-reduced-motion: reduce)');
  /** For links to a moment: ?date=2024-08-01&speed=40 */
  const parameters = new URLSearchParams(location.search);

  let canvas: HTMLCanvasElement;
  let message = $state('Loading the stars…');
  let player = $state.raw<Player>();
  let card = $state.raw<{ name: string; place: string; papers: number; isUnsure: boolean } | null>(null);
  let data = $state.raw<SkyData>(null!);
  let loader: SkyLoader;
  let sky: Sky;
  let search: Search;
  let director: Director;
  let places: Places;
  /** The number of drawn frames. What depends on the camera reads it. */
  let frames = $state(0);
  let selected: number | null = null;
  /** The camera is on its way to a conference, and playback waits for it. */
  let isArriving = false;
  let isDateDragged = false;
  let isAboutOpen = $state(false);
  let introFields = $state.raw<Field[]>([]);
  /** Somebody who follows a link to a moment wants to see that moment. */
  let intro = $state<'shown' | 'faded' | 'dismissed'>(parameters.has('date') ? 'dismissed' : 'shown');
  let introSeconds = 0;
  /** Read out by screen readers. */
  let announcement = $state('');

  let lastInput = 0;
  let lastPointer = '';
  let isQuiet = $state(false);
  let isPointerOnControls = false;
  /** The tap that brings the controls back must not also choose a star. */
  let isWakingTap = false;

  const isHidden = $derived(isQuiet && (player?.playing ?? false));
  const fields = $derived(data?.manifest.fields.map(({ key }) => key) ?? []);
  const partialYears = $derived(data?.manifest.partialYears ?? []);
  /** The date that the page shows. The end of a year is still that year. */
  const shownDay = $derived.by(() => {
    if (!player) return 0;
    const { day, clock, playing } = player;
    const isYearEnd = day >= clock.endDay || (!playing && partialYears.some((year) => day === dayFromDate(year)));
    return isYearEnd ? day - 1 : day;
  });

  onMount(() => {
    void start();
    return () => {
      sky?.dispose();
      search?.dispose();
    };
  });

  async function start(): Promise<void> {
    if (!document.createElement('canvas').getContext('webgl2')) {
      message = 'This page needs WebGL2 to draw the sky. This browser does not have it, or has it switched off.';
      return;
    }
    // Relative to the page, which can be below any path.
    loader = loadSky('data/');
    loader.manifest.then(
      ({ fields }) => (introFields = fields),
      () => {},
    );
    try {
      data = { ...(await loader.stars), ...(await loader.publications) };
      sky = new Sky(canvas, data, {
        onMove: stopFollowing,
        onTap: (x, y) => {
          if (!isWakingTap) void select(sky.starAt(x, y));
        },
        beforeFrame,
        onFrame: () => {
          player?.onFrame();
          frames++;
        },
      });
      sky.setPublications(data);
    } catch (error) {
      message = `Could not load the sky. ${(error as Error).message}`;
      return;
    }
    message = '';
    search = new Search(data, loader);
    director = new Director(sky);
    places = new Places(sky, data);
    player = new Player(sky, data);
    const speed = Number(parameters.get('speed'));
    if (SPEEDS.includes(speed)) player.setSpeed(speed);
    applyMotion();
    lessMotion.addEventListener('change', applyMotion);

    const [year, month, day] = (parameters.get('date') ?? '').split('-').map(Number);
    const largest = player.largestOfLastYear;
    if (year) player.seek(dayFromDate(year, month || 1, day || 1));
    // From the end of the data, playing goes back to the start. The first view is chosen for where that leads.
    if (!lessMotion.matches) player.play();
    const faceBusiest = () => sky.camera.lookAt(busiestPlace(player!.position) ?? [0, 0, -1], USUAL_VIEW);
    if (!year && lessMotion.matches && largest) {
      goToConference(largest);
      const place = sky.camera.direction;
      // Somebody who has turned the sky since then keeps their view.
      player.onFirstPlay = () => sky.camera.angleTo(place) < 0.01 && faceBusiest();
    } else faceBusiest();
    sky.start();
    // The controls stay for a moment, however long the sky took to load.
    lastInput = performance.now();
    // For the browser tests.
    Object.assign(window, { page: { sky, player, data, director } });
  }

  function beforeFrame(seconds: number): void {
    if (!player) return;
    introSeconds += seconds;
    if (intro === 'shown' && introSeconds > INTRO_SECONDS) intro = 'faded';
    if (isArriving && !sky.camera.moving) {
      isArriving = false;
      goOn();
    }
    if (!player.playing || player.waiting) return;
    if (player.following) director.update(seconds);
    if (!isQuiet && performance.now() - lastInput > 1000 * QUIET_SECONDS) isQuiet = !areControlsInUse();
  }

  function areControlsInUse(): boolean {
    // The search box is open while it has the focus.
    return isPointerOnControls || (document.activeElement?.matches(':focus-visible') ?? false);
  }

  function onInput(event: Event): void {
    if (event instanceof PointerEvent && event.type === 'pointermove') {
      // Browsers also report a pointer that stands still when something changes under it.
      const place = `${event.clientX} ${event.clientY}`;
      if (place === lastPointer) return;
      lastPointer = place;
    } else if (player) {
      intro = 'dismissed';
    }
    if (event.type === 'pointerdown') isWakingTap = isHidden;
    lastInput = performance.now();
    isQuiet = false;
  }

  function onKey(event: KeyboardEvent): void {
    if (!player || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target as HTMLElement;
    if (target.matches('input:not([type="range"]), textarea, select')) return;
    if (event.key === ' ') {
      if (target.matches('button, a')) return;
      if (!event.repeat) player.toggle();
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      if (target.matches('input')) return;
      if (!event.repeat) step(event.key === 'ArrowLeft' ? -1 : 1);
    } else return;
    event.preventDefault();
  }

  function step(direction: 1 | -1): void {
    const conference = player!.neighbour(direction);
    if (conference) goToConference(conference);
  }

  /** Playback waits for all of these. */
  function goOn(): void {
    if (!isArriving && !isDateDragged && !isAboutOpen) player!.release();
  }

  function openAbout(): void {
    isAboutOpen = true;
    player!.hold();
  }

  function closeAbout(): void {
    isAboutOpen = false;
    goOn();
  }

  function holdDate(): void {
    isArriving = false;
    isDateDragged = true;
    player!.hold();
  }

  function releaseDate(): void {
    isDateDragged = false;
    goOn();
  }

  function applyMotion(): void {
    sky.calm = lessMotion.matches;
    if (lessMotion.matches) player!.following = false;
  }

  function stopFollowing(): void {
    if (player) player.following = false;
  }

  function turnTo(direction: Vec3 | null, view = USUAL_VIEW): void {
    if (!direction) return;
    if (lessMotion.matches) sky.camera.lookAt(direction, view);
    else sky.camera.glideTo(direction, view);
  }

  /** The place with the most to see soon, or at the end of the data the one with the most just before. */
  function busiestPlace(position: number): Vec3 | null {
    return places.between(position, position + FIRST_YEARS) ?? places.between(position - FIRST_YEARS, position);
  }

  function wayTo(conference: Conference): number | null {
    void frames;
    return places.wayTo(conference);
  }

  /** Gives input that began on something else to the sky. */
  function passToSky(event: PointerEvent | WheelEvent): void {
    const Kind = event instanceof WheelEvent ? WheelEvent : PointerEvent;
    canvas.dispatchEvent(new Kind(event.type, event));
  }

  function goToConference(conference: Conference): void {
    // The arrow keys and a second finger must not take the date away from the pointer that drags it.
    if (isDateDragged) return;
    player!.goTo(conference);
    player!.hold();
    announcement = [conference.name, conference.city, eventDates(conference, 'long')].filter(Boolean).join(', ');
    turnTo(places.of(conference));
    isArriving = true;
  }

  function highlight(group: PeopleGroup | null): void {
    sky.setPeopleFilter({ groups: group ? [group] : [], minPapers: 1 });
    if (!group) return;
    const { stars } = data;
    const isInstitution = group.institution !== undefined;
    const values = isInstitution ? stars.institution : stars.country;
    const wanted = group.institution ?? group.country;
    const people: number[] = [];
    const bright: number[] = [];
    for (let i = 0; i < stars.count; i++) {
      if (values[i] !== wanted) continue;
      people.push(i);
      if (stars.flags[i] & FLAG_BRIGHT) bright.push(i);
    }
    const direction = busiestDirection(stars, bright.length ? bright : people, isInstitution ? GROUP_DEGREES : undefined);
    turnTo(direction, isInstitution ? GROUP_VIEW : USUAL_VIEW);
  }

  function choose(result: Result): void {
    // Someone found by name must not be dimmed by an earlier choice.
    highlight(null);
    void select(null);
    if (result.kind === 'edition') {
      const conference = player!.conferences.find(({ editions }) => editions.includes(result.index));
      if (!conference) return;
      if (!player!.playing) player!.play();
      goToConference(conference);
      return;
    }
    stopFollowing();
    if (result.kind === 'person') {
      void select(result.star);
      turnTo(sky.directionOf(result.star), CLOSE_VIEW);
    } else {
      highlight(result.kind === 'country' ? { country: result.id } : { institution: result.id });
    }
  }

  function clearSearch(): void {
    highlight(null);
    void select(null);
  }

  async function select(star: number | null): Promise<void> {
    selected = star;
    sky.select(star);
    card = null;
    if (star === null) return;
    const [name, place] = await Promise.all([
      loader.names.then(
        (names) => names[star],
        () => 'The name could not be loaded',
      ),
      loader.institutions.then(
        ({ name }) => {
          const institution = data.stars.institution[star];
          return institution ? name[institution] : 'Institution unknown';
        },
        () => 'The institution could not be loaded',
      ),
    ]);
    const { papers, flags } = data.stars;
    const isUnsure = (flags[star] & FLAG_UNCONFIRMED) !== 0;
    if (selected === star) card = { name, place, papers: papers[star], isUnsure };
  }
</script>

<svelte:window
  onpointermovecapture={onInput}
  onpointerdowncapture={onInput}
  onwheelcapture={onInput}
  onkeydowncapture={onInput}
  onkeydown={onKey}
/>

<!-- After a tap, browsers also click on what is under the finger. By then that can be a control that the same tap
     has brought back. -->
<canvas
  bind:this={canvas}
  class={{ hidden: isHidden }}
  ontouchend={(event) => isWakingTap && event.preventDefault()}
></canvas>

<Intro fields={introFields} phase={intro} />
{#if message}
  <p class="message" role="status">{message}</p>
{/if}

{#snippet controls(content: Snippet)}
  <!-- Only notices where the pointer is. -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class={{ fading: true, hidden: isHidden }}
    onpointerenter={(event) => (isPointerOnControls = event.pointerType === 'mouse')}
    onpointerleave={() => (isPointerOnControls = false)}
  >
    {@render content()}
  </div>
{/snippet}

{#if player}
  <div class="top">
    {#snippet searchBox()}
      <SearchBox find={(query) => search.find(query)} {fields} onChoose={choose} onClear={clearSearch} />
    {/snippet}
    {@render controls(searchBox)}
    {#snippet aboutButton()}
      <button type="button" class="about" aria-haspopup="dialog" onmousedown={leaveFocus} onclick={openAbout}>
        About
      </button>
    {/snippet}
    {@render controls(aboutButton)}
  </div>
  {#if card}
    <section class="card" aria-label="Selected person">
      <strong>{card.name}</strong>
      <span>{card.place}</span>
      <span>{papersOf(card.papers)}</span>
      {#if card.isUnsure}
        <small>DBLP does not say which person with this name wrote these papers. They can be by more than one.</small>
      {/if}
    </section>
  {/if}
  <div class="bottom">
    <Captions
      {player}
      day={shownDay}
      {fields}
      {partialYears}
      {wayTo}
      onConference={goToConference}
      onSky={passToSky}
    />
    {#snippet timeline()}
      <Timeline
        player={player!}
        day={shownDay}
        {fields}
        {partialYears}
        onStep={step}
        onConference={goToConference}
        onSeek={(day) => player!.seek(day)}
        onHold={holdDate}
        onRelease={releaseDate}
      />
    {/snippet}
    {@render controls(timeline)}
  </div>
  {#if isAboutOpen}<About manifest={data.manifest} onClose={closeAbout} />{/if}
  <p class="announcement" aria-live="polite">{announcement}</p>
{/if}

<style>
  canvas {
    display: block;
    position: fixed;
    inset: 0;
    width: 100%;
    height: 100%;
    cursor: grab;
  }
  canvas:active {
    cursor: grabbing;
  }
  canvas.hidden {
    cursor: none;
  }
  /* Quick to come back, slow to go. */
  .fading {
    transition: opacity 0.12s;
    pointer-events: auto;
  }
  .fading.hidden {
    opacity: 0;
    pointer-events: none;
    transition-duration: 0.9s;
  }
  .message {
    position: fixed;
    inset: 0;
    display: grid;
    place-content: center;
    margin: 0;
    padding: 0 24px;
    text-align: center;
    pointer-events: none;
  }
  .top {
    position: fixed;
    z-index: 1;
    inset: max(16px, env(safe-area-inset-top)) max(24px, env(safe-area-inset-right)) auto
      max(24px, env(safe-area-inset-left));
    display: grid;
    grid-template-columns: 1fr minmax(0, 420px) 1fr;
    align-items: start;
    gap: 8px;
    /* The sky below can be touched beside the controls, and everywhere while they are hidden. */
    pointer-events: none;
  }
  .top > :first-child {
    grid-column: 2;
  }
  .top > :last-child {
    justify-self: end;
  }
  .about {
    height: 44px;
    padding: 0 14px;
    border: 1px solid rgb(255 255 255 / 12%);
    border-radius: 12px;
    background: rgb(10 13 22 / 66%);
    backdrop-filter: blur(10px);
    color: #c3cbdc;
    font: 14px/1.4 system-ui, sans-serif;
    cursor: pointer;
    touch-action: manipulation;
  }
  .about:hover {
    background: rgb(28 32 44 / 80%);
    color: #fff;
  }
  .about:focus-visible {
    outline: 2px solid #9ec5ff;
    outline-offset: -2px;
  }
  .bottom {
    position: fixed;
    inset: auto max(24px, env(safe-area-inset-right)) max(20px, env(safe-area-inset-bottom))
      max(24px, env(safe-area-inset-left));
    display: grid;
    grid-template-columns: 300px minmax(0, 1fr);
    align-items: end;
    gap: 20px;
    pointer-events: none;
  }
  .announcement {
    position: fixed;
    width: 1px;
    height: 1px;
    margin: 0;
    overflow: hidden;
    clip-path: inset(50%);
  }
  .card {
    position: fixed;
    top: calc(max(16px, env(safe-area-inset-top)) + 52px);
    right: max(24px, env(safe-area-inset-right));
    display: grid;
    max-width: min(320px, calc(100vw - 60px));
    padding: 8px 14px;
    border-radius: 12px;
    background: rgb(10 13 22 / 66%);
    backdrop-filter: blur(10px);
  }
  .card small {
    margin-top: 4px;
    color: #a3adc2;
    font-size: 13px;
    text-wrap: pretty;
  }
  @media (width < 640px) {
    .top {
      grid-template-columns: minmax(0, 1fr) auto;
      inset-inline: 16px;
    }
    .top > :first-child {
      grid-column: 1;
    }
    .card {
      right: 16px;
    }
  }
  @media (width < 900px) {
    .bottom {
      grid-template-columns: minmax(0, 1fr);
      gap: 10px;
      inset-inline: max(8px, env(safe-area-inset-left)) max(8px, env(safe-area-inset-right));
      bottom: max(8px, env(safe-area-inset-bottom));
    }
  }
  /* A phone on its side: the names and the date stand beside the bar, so that some sky is left. */
  @media (640px <= width < 900px) and (height < 500px) {
    .bottom {
      grid-template-columns: minmax(0, 2fr) minmax(0, 3fr);
    }
  }
</style>
