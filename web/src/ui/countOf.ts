const number = new Intl.NumberFormat('en');

export const countOf = (count: number, one: string, many: string): string =>
  `${number.format(count)} ${count === 1 ? one : many}`;

/** The papers of a person. The number has only those that flash, and somebody can have none of these. */
export const papersOf = (count: number): string =>
  count === 0 ? 'Only workshop papers, demos or abstracts' : countOf(count, 'paper', 'papers');
