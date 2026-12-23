import {
  bitCount,
  errorsAllowed,
  initialsOf,
  joinedWords,
  lettersOf,
  plain,
  typingErrors,
  wordsOf,
} from './words.ts';

/** What can be searched. All star arrays have one value per name. */
export interface SearchData {
  names: string[];
  papers: Uint16Array;
  field: Uint8Array;
  country: Uint8Array;
  institution: Uint16Array;
  /** 1 for a single paper that DBLP has not assigned to a person. These share one result per name. */
  isLonePaper: Uint8Array;
  countries: string[];
  institutions: { name: string[]; country: number[] };
  /** Conferences whose papers flash by default, oldest first. */
  editions: { index: number; name: string; city: string; papers: number }[];
}

export type Result =
  | {
      kind: 'person';
      star: number;
      name: string;
      place: string;
      papers: number;
      field: number;
      /** Further single papers under the same name that nobody has assigned to a person. */
      more: number;
    }
  | { kind: 'institution'; id: number; name: string; place: string; people: number }
  | { kind: 'country'; id: number; name: string; people: number }
  | { kind: 'edition'; index: number; name: string; place: string; papers: number };

export interface Found {
  results: Result[];
  /** Nothing fits what was typed; the results only look similar. */
  onlySimilar: boolean;
}

// The cost of a difference between a typed word and a word of a name. The best result has the lowest sum.
const BEGINNING = 0.8;
const BEGINNING_EARLY = 1.3; // not the last word, so the typing of this word was finished
const LONGER = 1; // `Alexander` for `Alex`
const PER_LONGER_LETTER = 0.2;
const PER_ERROR = 1.5;
const IN_PLACE = 0.5; // found in the institution or country instead of the name
const JOINED = 0.3; // two typed words are one word of the name
const PER_EXTRA_WORD = 0.2;
const OTHER_ORDER = 0.3;
/** The name was typed in full and without an error. Then even somebody with many papers must not come before. */
const WHOLE_NAME = 3.5;
const LEFT_OUT = 1.6; // `nycu` for `nymctu`
const MISSING = 4;
const ALMOST_FOUND = 2.4;
/** Someone with many papers is more likely meant: 100 papers outweigh about one error. */
const PER_DOUBLING = 0.35;

const OTHER_NAMES: Record<string, string> = {
  usa: 'united states',
  england: 'united kingdom',
  holland: 'netherlands',
};
const OTHER_WORDS: Record<string, string> = { nips: 'neurips' };

const MAX_WORDS = 6;
const MAX_RESULTS = 10;
const MAX_EDITIONS = 3;
const CONSIDERED = 60;

interface Entry {
  result: Result;
  words: string[];
  initials: string;
  bonus: number;
}

interface Hit {
  star: number;
  score: number;
  /** All typed words are words of the name, as they are. */
  isExact: boolean;
}

export class SearchIndex {
  /** All different words of all names, sorted. The people with word `w` are `people[start[w]]` and so on. */
  private readonly words: string[];
  private readonly letters: Uint32Array;
  private readonly start: Uint32Array;
  private readonly people: Uint32Array;

  private readonly wordCount: Uint8Array;
  private readonly bonus: Float32Array;
  private readonly isSkipped: Uint8Array;
  /** For the first one of some single papers without a known author: how many more there are, and how many flash. */
  private readonly lonePapers = new Map<number, { more: number; papers: number }>();
  private readonly others: Entry[];
  private readonly placeWords: string[][];

  /** Per star: which typed words were found, one bit each, and their cost. Cleared after each search. */
  private readonly found: Uint8Array;
  private readonly cost: Float32Array;

  constructor(private readonly data: SearchData) {
    const count = data.names.length;
    this.wordCount = new Uint8Array(count);
    this.found = new Uint8Array(count);
    this.cost = new Float32Array(count);
    this.isSkipped = new Uint8Array(count);
    this.bonus = Float32Array.from(data.papers, (papers) => PER_DOUBLING * Math.log2(1 + papers));

    const ids = new Map<string, number>();
    const pairs: number[] = [];
    const add = (word: string, star: number) => {
      let id = ids.get(word);
      if (id === undefined) ids.set(word, (id = ids.size));
      pairs.push(id, star);
    };
    const firstOfName = new Map<string, number>();
    data.names.forEach((name, star) => {
      if (data.isLonePaper[star]) {
        const first = firstOfName.get(name);
        if (first !== undefined) {
          this.isSkipped[star] = 1;
          const lone = this.lonePapers.get(first) ?? { more: 0, papers: data.papers[first] };
          this.lonePapers.set(first, { more: lone.more + 1, papers: lone.papers + data.papers[star] });
          return;
        }
        firstOfName.set(name, star);
      }
      const words = wordsOf(name);
      this.wordCount[star] = words.length;
      for (const word of words) add(word, star);
      for (const word of joinedWords(name)) add(word, star);
    });

    this.words = [...ids.keys()].sort((a, b) => (a < b ? -1 : 1));
    this.letters = Uint32Array.from(this.words, lettersOf);
    const position = new Uint32Array(ids.size);
    this.words.forEach((word, i) => (position[ids.get(word)!] = i));
    this.start = new Uint32Array(ids.size + 1);
    for (let i = 0; i < pairs.length; i += 2) this.start[position[pairs[i]] + 1]++;
    for (let i = 0; i < ids.size; i++) this.start[i + 1] += this.start[i];
    const next = this.start.slice();
    this.people = new Uint32Array(pairs.length / 2);
    for (let i = 0; i < pairs.length; i += 2) this.people[next[position[pairs[i]]]++] = pairs[i + 1];

    this.others = this.listOthers();
    this.placeWords = data.institutions.name.map((name) => {
      const words = wordsOf(name);
      return [...words, initialsOf(words)];
    });
  }

  find(query: string): Found {
    const typed = wordsOf(OTHER_NAMES[plain(query).trim()] ?? query)
      .slice(0, MAX_WORDS)
      .map((word) => OTHER_WORDS[word] ?? word);
    if (typed.length === 0) return { results: [], onlySimilar: false };

    // Go from strict to loose, and stop as soon as there is enough to show. Names that are only the beginning of
    // a typed word do not count: with ten people called Tai, nobody would find Taiwan with one letter missing.
    const fitting = this.findPeople(typed, false, 0, false);
    const places = this.findOthers(typed, false);
    const fits = fitting.length + places.length > 0;
    let hits = this.findPeople(typed, false, 0);
    if (fitting.length + places.length < MAX_RESULTS) {
      const looser = [this.findPeople(typed, true, 0)];
      for (let i = 0; i + 1 < typed.length; i++) {
        const joined = [...typed.slice(0, i), typed[i] + typed[i + 1], ...typed.slice(i + 2)];
        looser.push(this.findPeople(joined, true, JOINED, false));
      }
      hits = merge([hits, ...looser]);
    }
    if (typed.length > 1 && !fits) hits = merge([hits, this.findPeople(typed, true, 0, true, true)]);

    // A place that fits only with an error comes after everybody whose name fits as it is.
    const lastExact = Math.max(-Infinity, ...hits.filter(({ isExact }) => isExact).map(({ score }) => score));
    const similarPlaces = this.findOthers(typed, true)
      .filter(({ result }) => !places.some((place) => place.result === result))
      .map(({ score, result }) => ({ score: Math.max(score, lastExact), result }));

    const people = hits.map(({ star, score }) => ({ score, result: this.person(star) }));
    const all = [...people, ...places, ...similarPlaces].sort((a, b) => a.score - b.score);
    return { results: all.slice(0, MAX_RESULTS).map(({ result }) => result), onlySimilar: !fits };
  }

  private person(star: number): Result {
    const { names, papers, field, institution, institutions, countries, country } = this.data;
    const known = institution[star] ? institutions.name[institution[star]] : '';
    const lone = this.lonePapers.get(star);
    return {
      kind: 'person',
      star,
      name: names[star],
      place: known || (country[star] ? countries[country[star]] : ''),
      papers: lone?.papers ?? papers[star],
      field: field[star],
      more: lone?.more ?? 0,
    };
  }

  /**
   * People whose name, institution and country contain all typed words, or with `mayMiss` all but one. With
   * `mayBeLonger`, the word of a name can also be the beginning of a typed word.
   */
  private findPeople(
    typed: string[],
    withErrors: boolean,
    extraCost: number,
    mayBeLonger = true,
    mayMiss = false,
  ): Hit[] {
    const { found, cost, people, start } = this;
    const touched: number[] = [];
    typed.forEach((word, i) => {
      const bit = 1 << i;
      // Someone called Li Li is in the list of `li` twice, and only they fit when it is typed twice.
      const isRepeated = typed.indexOf(word) < i;
      const similar = this.similarWords(word, i === typed.length - 1, withErrors, mayBeLonger);
      for (const { id, cost: wordCost } of similar) {
        for (let k = start[id]; k < start[id + 1]; k++) {
          const star = people[k];
          if (found[star] & bit || (isRepeated && (k === start[id] || people[k - 1] !== star))) continue;
          if (found[star] === 0) touched.push(star);
          found[star] |= bit;
          cost[star] += wordCost;
        }
      }
    });

    const inPlace = typed.length > 1 ? typed.map((word) => this.placesWith(word)) : [];
    const all = (1 << typed.length) - 1;
    const best: Hit[] = [];
    for (const star of touched) {
      let score = cost[star] + extraCost - this.bonus[star];
      let missing = all & ~found[star];
      const isExact = !missing && score === -this.bonus[star];
      if (isExact && typed.length > 1 && this.isWholeName(typed, star)) score -= WHOLE_NAME;
      for (let i = 0; missing >> i; i++) {
        if (!((missing >> i) & 1) || !inPlace[i]) continue;
        const { institutions, countries } = inPlace[i];
        if (institutions.has(this.data.institution[star]) || countries.has(this.data.country[star])) {
          missing &= ~(1 << i);
          score += IN_PLACE;
        }
      }
      found[star] = cost[star] = 0;
      if (missing && !(mayMiss && bitCount(missing) === 1)) continue;
      if (missing) score += MISSING - this.likeness(typed[31 - Math.clz32(missing)], star);
      score += PER_EXTRA_WORD * Math.max(0, this.wordCount[star] - typed.length);
      keepBest(best, { star, score, isExact });
    }
    for (const hit of best) {
      if (!plain(this.data.names[hit.star]).startsWith(typed[0])) hit.score += OTHER_ORDER;
    }
    return best.sort((a, b) => a.score - b.score);
  }

  private isWholeName(typed: string[], star: number): boolean {
    if (this.wordCount[star] !== typed.length) return false;
    return wordsOf(this.data.names[star]).every((word, i) => word === typed[i]);
  }

  /** Lowers the cost of a word that was not found but is not far off: `catherine` for Cathy, `xeim` for Xiem. */
  private likeness(typed: string, star: number): number {
    let most = 0;
    for (const word of wordsOf(this.data.names[star])) {
      let same = 0;
      while (same < typed.length && typed[same] === word[same]) same++;
      if (typed.length > 1 && typed.length < 4 && typingErrors(typed, word, 1) === 1) same = typed.length;
      most = Math.max(most, same / typed.length);
    }
    return most < 0.4 ? 0 : ALMOST_FOUND * most;
  }

  /** Words of names that fit a typed word, cheapest first. */
  private similarWords(
    typed: string,
    isLast: boolean,
    withErrors: boolean,
    mayBeLonger: boolean,
  ): { id: number; cost: number }[] {
    const { words, letters } = this;
    const fitting: { id: number; cost: number }[] = [];
    const first = this.positionOf(typed);
    for (let id = first; id < words.length && words[id].startsWith(typed); id++) {
      fitting.push({ id, cost: words[id].length === typed.length ? 0 : isLast ? BEGINNING : BEGINNING_EARLY });
    }
    fitting.sort((a, b) => a.cost - b.cost);
    for (let length = typed.length - 1; mayBeLonger && length >= 3; length--) {
      const id = this.positionOf(typed.slice(0, length));
      const cost = LONGER + PER_LONGER_LETTER * (typed.length - length);
      if (words[id] === typed.slice(0, length)) fitting.push({ id, cost });
    }
    const limit = errorsAllowed(typed);
    if (!withErrors || limit === 0) return fitting;

    const typedLetters = lettersOf(typed);
    const wrong: { id: number; cost: number }[] = [];
    for (let id = 0; id < words.length; id++) {
      if (bitCount(typedLetters & ~letters[id]) > limit || words[id].length < typed.length - limit) continue;
      const errors = typingErrors(typed, words[id], limit);
      if (errors > 0 && errors <= limit) wrong.push({ id, cost: PER_ERROR * errors });
      else if (isLast && errors > limit && typingErrors(typed, words[id], limit, true) <= limit) {
        wrong.push({ id, cost: PER_ERROR * limit + BEGINNING });
      }
    }
    return [...fitting, ...wrong].sort((a, b) => a.cost - b.cost);
  }

  /** Where `word` is in the sorted words, or would be. */
  private positionOf(word: string): number {
    let [low, high] = [0, this.words.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (this.words[middle] < word) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  private placesWith(typed: string): { institutions: Set<number>; countries: Set<number> } {
    const institutions = new Set<number>();
    const countries = new Set<number>();
    if (typed.length >= 3) {
      this.placeWords.forEach((words, id) => {
        if (id > 0 && words.some((word) => word.startsWith(typed))) institutions.add(id);
      });
      this.data.countries.forEach((name, id) => {
        if (id > 0 && wordsOf(name).some((word) => word.startsWith(typed))) countries.add(id);
      });
    }
    return { institutions, countries };
  }

  private listOthers(): Entry[] {
    const { institutions, countries, editions, institution, country } = this.data;
    const count = (ids: ArrayLike<number>, size: number) => {
      const people = new Uint32Array(size);
      for (let i = 0; i < ids.length; i++) if (!this.isSkipped[i]) people[ids[i]]++;
      return people;
    };
    const atInstitution = count(institution, institutions.name.length);
    const inCountry = count(country, countries.length);
    const entry = (result: Result, bonus: number): Entry => {
      const words = wordsOf(result.name);
      return { result, words, initials: words.length > 1 ? initialsOf(words) : '', bonus };
    };
    const forPeople = (people: number) => PER_DOUBLING * Math.log2(1 + people);
    return [
      ...countries.slice(1).map((name, i) => {
        const people = inCountry[i + 1];
        return entry({ kind: 'country', id: i + 1, name, people }, forPeople(people));
      }),
      ...institutions.name.slice(1).map((name, i) => {
        const [people, place] = [atInstitution[i + 1], countries[institutions.country[i + 1]]];
        return entry(
          { kind: 'institution', id: i + 1, name, place: institutions.country[i + 1] ? place : '', people },
          forPeople(people),
        );
      }),
      // The most recent one first.
      ...editions.map(({ index, name, city, papers }, i) =>
        entry({ kind: 'edition', index, name, place: city, papers }, 3 + i / editions.length),
      ),
    ];
  }

  private findOthers(typed: string[], withErrors: boolean): { score: number; result: Result }[] {
    const hits: { score: number; result: Result }[] = [];
    const whole = typed.join('');
    for (const { result, words, initials, bonus } of this.others) {
      let score = -bonus + PER_EXTRA_WORD * Math.max(0, words.length - typed.length);
      if (initials.length > 1 && initials === whole) score = -bonus;
      else if (whole.length >= 3 && leavesOut(whole, initials)) score = LEFT_OUT - bonus;
      else {
        typed.forEach((word, i) => {
          score += Math.min(...words.map((own) => costOf(word, own, i === typed.length - 1, withErrors)));
        });
      }
      if (score < Infinity) hits.push({ score, result });
    }
    hits.sort((a, b) => a.score - b.score);
    let editions = 0;
    return hits.filter(({ result }) => result.kind !== 'edition' || ++editions <= MAX_EDITIONS).slice(0, MAX_RESULTS);
  }
}

function costOf(typed: string, word: string, isLast: boolean, withErrors: boolean): number {
  if (typed === word) return 0;
  if (word.startsWith(typed)) return isLast ? BEGINNING : BEGINNING_EARLY;
  // A wrong digit in a year is another year.
  const limit = withErrors && !/\d/.test(typed) ? errorsAllowed(typed) : 0;
  const errors = limit ? typingErrors(typed, word, limit) : 1;
  return errors <= limit ? PER_ERROR * errors : Infinity;
}

/** Initials are often shortened: `nycu` for National Yang Ming Chiao Tung University. */
function leavesOut(typed: string, initials: string): boolean {
  if (typed[0] !== initials[0] || typed.at(-1) !== initials.at(-1)) return false;
  if (initials.length <= typed.length || initials.length > typed.length + 2) return false;
  let at = 0;
  for (const letter of initials) if (letter === typed[at]) at++;
  return at === typed.length;
}

function keepBest(best: Hit[], hit: Hit): void {
  if (best.length === CONSIDERED && hit.score >= best[CONSIDERED - 1].score) return;
  let at = best.length;
  while (at > 0 && best[at - 1].score > hit.score) at--;
  best.splice(at, 0, hit);
  if (best.length > CONSIDERED) best.pop();
}

/** One list without repeated people, each with their best score. */
function merge(lists: Hit[][]): Hit[] {
  const best = new Map<number, Hit>();
  for (const hit of lists.flat()) {
    const known = best.get(hit.star);
    if (!known || hit.score < known.score) best.set(hit.star, hit);
  }
  return [...best.values()].sort((a, b) => a.score - b.score);
}
