import { describe, expect, test } from 'vitest';
import { SearchIndex, type Result, type SearchData } from '../../src/search/search.ts';
import { initialsOf, joinedWords, plain, typingErrors, wordsOf } from '../../src/search/words.ts';

/** Name, papers, institution. The names are invented, or so common that they belong to nobody in particular. */
const PEOPLE: [string, number, number][] = [
  ['Ming-hua Tesler', 300, 1],
  ['Ming Tesler', 5, 2],
  ['Tesler Ming', 5, 0],
  ['Yann Lecorbeau', 100, 3],
  ['Yan Lee', 150, 3],
  ['Geoffrey E. Hillman', 120, 3],
  ['Geoff Plum', 30, 3],
  ['Jörg Sørensen', 20, 3],
  ['Kathy McAllister', 160, 3],
  ['Kathleen Woods', 21, 3],
  ['Li Li', 7, 2],
  ['Li Wen', 200, 2],
  ['Zhuolan Xiem', 18, 0],
  ['Wen Li', 1, 0],
  ['Wen Li', 1, 0],
  ['Wen Li', 1, 0],
  ["Sara O'Neill", 9, 1],
  ['Kathleen Wood', 0, 3],
];
const INSTITUTIONS = [
  'Unknown',
  'National Taiwan University',
  'Tsinghua University',
  'National Yang Ming Chiao Tung University',
];

const searchData = (people: typeof PEOPLE): SearchData => ({
  names: people.map(([name]) => name),
  papers: Uint16Array.from(people, ([, papers]) => papers),
  field: new Uint8Array(people.length),
  country: Uint8Array.from(people, ([, , place]) => [0, 1, 2, 1][place]),
  institution: Uint16Array.from(people, ([, , place]) => place),
  isLonePaper: Uint8Array.from(people, ([name]) => Number(name === 'Wen Li')),
  countries: ['Unknown', 'Taiwan', 'China', 'United States'],
  institutions: { name: INSTITUTIONS, country: [0, 1, 2, 1] },
  editions: [2020, 2021, 2022, 2023, 2024].map((year, index) => ({
    index,
    name: `ACL ${year}`,
    city: 'Online',
    papers: 700,
  })),
});
const index = new SearchIndex(searchData(PEOPLE));
const names = (query: string, among = index) => among.find(query).results.map(({ name }) => name);
const first = (query: string): Result | undefined => index.find(query).results[0];

describe('words', () => {
  test('ignore case, accents and signs', () => {
    expect(plain("Jörg Sørensen-O'Neill Jr.")).toBe('jorg sorensen-oneill jr');
    expect(wordsOf('Ming-hua  Tesler')).toEqual(['ming', 'hua', 'tesler']);
    expect(joinedWords('Ming-hua Tesler')).toEqual(['minghua']);
    expect(initialsOf(wordsOf('Massachusetts Institute of Technology'))).toBe('mit');
  });

  test.each([
    ['hinton', 'hinton', 0],
    ['hinten', 'hinton', 1],
    ['hintn', 'hinton', 1],
    ['hintton', 'hinton', 1],
    ['hitnon', 'hinton', 1],
    ['hitnen', 'hinton', 2],
    ['abc', 'xyz', 3],
  ])('%s and %s differ by %i', (typed, word, errors) => {
    expect(typingErrors(typed, word, 2)).toBe(errors);
  });

  test('the beginning of a word is enough while typing', () => {
    expect(typingErrors('geofr', 'geoffrey', 1, true)).toBe(1);
    expect(typingErrors('geofr', 'geoffrey', 1)).toBe(2);
  });
});

describe('search', () => {
  test.each([
    ['ming-hua tesler', 'Ming-hua Tesler'],
    ['minghua tesler', 'Ming-hua Tesler'],
    ['tesler ming hua', 'Ming-hua Tesler'],
    ['MING HUA', 'Ming-hua Tesler'],
    ['jorg sorensen', 'Jörg Sørensen'],
    ['Jörg Sørensen', 'Jörg Sørensen'],
    ['oneill', "Sara O'Neill"],
    ['o neill', "Sara O'Neill"],
    ['geoffry hilmann', 'Geoffrey E. Hillman'],
    ['yan lecorbau', 'Yann Lecorbeau'],
    ['kathleen mcallister', 'Kathy McAllister'],
    ['zhuolan xeim', 'Zhuolan Xiem'],
  ])('%s finds %s first', (query, name) => {
    expect(names(query)[0]).toBe(name);
  });

  test('the exact name comes first, also without any paper', () => {
    expect(names('kathleen wood').slice(0, 2)).toEqual(['Kathleen Wood', 'Kathleen Woods']);
    expect(names('Yan Lee')[0]).toBe('Yan Lee');
  });

  test('the same words in another order do not count as the exact name', () => {
    const both = new SearchIndex(
      searchData([
        ['Tesler Wen', 500, 1],
        ['Wen Tesler', 0, 1],
      ]),
    );
    expect(names('wen tesler', both)).toEqual(['Wen Tesler', 'Tesler Wen']);
  });

  test('people with more papers come first, and the typed order counts', () => {
    expect(names('ming').slice(0, 1)).toEqual(['Ming-hua Tesler']);
    expect(names('tesler ming').indexOf('Tesler Ming')).toBeLessThan(names('tesler ming').indexOf('Ming Tesler'));
  });

  test('an institution or a country can be added to a name', () => {
    expect(names('ming tsinghua')[0]).toBe('Ming Tesler');
    expect(names('tesler taiwan')).toEqual(['Ming-hua Tesler']);
  });

  test('a word that is typed twice must be in the name twice', () => {
    expect(names('li li')[0]).toBe('Li Li');
  });

  test('single papers without a known author share one result', () => {
    const found = index.find('wen li').results.filter(({ name }) => name === 'Wen Li');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ kind: 'person', star: 13, papers: 3, more: 2 });
  });

  test('institutions are found by name and by initials', () => {
    expect(first('ntu')).toMatchObject({ kind: 'institution', id: 1, place: 'Taiwan', people: 2 });
    expect(first('nycu')).toMatchObject({ kind: 'institution', id: 3 });
    expect(first('tsingua')).toMatchObject({ kind: 'institution', id: 2 });
  });

  test('countries are found by name and by other names', () => {
    expect(first('taiwan')).toMatchObject({ kind: 'country', id: 1 });
    expect(first('usa')).toMatchObject({ kind: 'country', id: 3 });
  });

  test('a place with a typing error is found, however many people have a similar name', () => {
    const people = (name: string, count: number): typeof PEOPLE =>
      Array.from({ length: count }, (_, i) => [`${name} ${i}`, 0, 1]);
    // Their name is only the beginning of the typed word.
    const tai = people('Tai', 20);
    expect(names('taiwn', new SearchIndex(searchData(tai)))[0]).toBe('Taiwan');
    // Somebody whose name was typed as it is comes first.
    const taiwn = new SearchIndex(searchData([...tai, ...people('Taiwn', 5)]));
    expect(names('taiwn', taiwn).slice(0, 6)).toEqual([...people('Taiwn', 5).map(([name]) => name), 'Taiwan']);
  });

  test('NeurIPS is also found under its old name', () => {
    const own = searchData(PEOPLE);
    own.editions = [{ index: 0, name: 'NeurIPS 2017', city: 'Online', papers: 700 }];
    expect(names('nips 2017', new SearchIndex(own))).toEqual(['NeurIPS 2017']);
  });

  test('a conference gives its latest years, and a year gives only that one', () => {
    expect(names('acl')).toEqual(['ACL 2024', 'ACL 2023', 'ACL 2022']);
    expect(names('acl 2021')).toEqual(['ACL 2021']);
  });

  test('says when nothing fits exactly', () => {
    expect(index.find('geoffrey').onlySimilar).toBe(false);
    expect(index.find('geoffrex hillmann').onlySimilar).toBe(true);
    expect(index.find('  ').results).toEqual([]);
    expect(index.find('qqqqqqqq')).toEqual({ results: [], onlySimilar: true });
  });

  test('one search leaves nothing behind for the next', () => {
    const before = index.find('ming tesler');
    for (const query of ['li', 'a', 'geoffrex hillmann', 'zhuolan xeim']) index.find(query);
    expect(index.find('ming tesler')).toEqual(before);
  });
});
