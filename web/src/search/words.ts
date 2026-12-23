/** Letters that Unicode does not split into a base letter and an accent. */
const PLAIN: Record<string, string> = {
  ø: 'o', ß: 'ss', æ: 'ae', œ: 'oe', ð: 'd', þ: 'th', ł: 'l', đ: 'd', ı: 'i',
};

/** Lower case without accents, apostrophes and full stops: `Müller-O'Brien` becomes `muller-obrien`. */
export function plain(text: string): string {
  // Most names are ASCII, and this is much faster for them.
  const isAscii = /^[\x20-\x7e]*$/.test(text);
  const letters = isAscii
    ? text.toLowerCase()
    : text
        .normalize('NFD')
        .replace(/\p{M}/gu, '')
        .toLowerCase()
        .replace(/[øßæœðþłđı]/g, (letter) => PLAIN[letter]);
  return letters.replace(/['’`.]/g, '');
}

export function wordsOf(text: string): string[] {
  return plain(text)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/** `Ada-lin Example` can also be typed as `Adalin Example`, so this gives `adalin`. */
export function joinedWords(text: string): string[] {
  if (!text.includes('-')) return [];
  return plain(text)
    .split(/\s+/)
    .filter((part) => /[\p{L}\p{N}]-[\p{L}\p{N}]/u.test(part))
    .map((part) => part.replace(/[^\p{L}\p{N}]+/gu, ''));
}

const SMALL_WORDS = new Set(['of', 'the', 'and', 'for', 'at', 'in', 'de', 'la', 'du', 'des', 'di']);

/** `Massachusetts Institute of Technology` gives `mit`. */
export function initialsOf(words: readonly string[]): string {
  return words
    .filter((word) => !SMALL_WORDS.has(word))
    .map((word) => word[0])
    .join('');
}

/** One bit per letter, to rule out most words before the slower comparison. */
export function lettersOf(word: string): number {
  let bits = 0;
  for (let i = 0; i < word.length; i++) bits |= 1 << (word.charCodeAt(i) & 31);
  return bits;
}

export function bitCount(bits: number): number {
  bits -= (bits >>> 1) & 0x55555555;
  bits = (bits & 0x33333333) + ((bits >>> 2) & 0x33333333);
  return Math.imul((bits + (bits >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
}

const MAX_LENGTH = 40;
let row = new Uint8Array(MAX_LENGTH + 1);
let previous = new Uint8Array(MAX_LENGTH + 1);
let beforePrevious = new Uint8Array(MAX_LENGTH + 1);

/**
 * How many letters must be added, removed, changed or swapped with their neighbour to turn `typed` into
 * `word`. With `asBeginning`, into any beginning of `word`. Gives `limit + 1` as soon as it must be more.
 */
export function typingErrors(typed: string, word: string, limit: number, asBeginning = false): number {
  const n = Math.min(word.length, MAX_LENGTH, asBeginning ? typed.length + limit : Infinity);
  const tooMany = limit + 1;
  if (typed.length > MAX_LENGTH || typed.length - n > limit) return tooMany;
  if (!asBeginning && n - typed.length > limit) return tooMany;
  for (let j = 0; j <= n; j++) previous[j] = j;
  for (let i = 1; i <= typed.length; i++) {
    row[0] = i;
    let least = i;
    for (let j = 1; j <= n; j++) {
      const isSame = typed.charCodeAt(i - 1) === word.charCodeAt(j - 1);
      let errors = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + (isSame ? 0 : 1));
      if (
        i > 1 &&
        j > 1 &&
        typed.charCodeAt(i - 1) === word.charCodeAt(j - 2) &&
        typed.charCodeAt(i - 2) === word.charCodeAt(j - 1)
      ) {
        errors = Math.min(errors, beforePrevious[j - 2] + 1);
      }
      row[j] = errors;
      if (errors < least) least = errors;
    }
    if (least > limit) return tooMany;
    [beforePrevious, previous, row] = [previous, row, beforePrevious];
  }
  let errors = previous[n];
  if (asBeginning) for (let j = 0; j < n; j++) errors = Math.min(errors, previous[j]);
  return Math.min(errors, tooMany);
}

/** Short words leave no room for errors: `li`, `lee` and `liu` are different names. */
export function errorsAllowed(typed: string): number {
  return typed.length < 4 ? 0 : typed.length < 8 ? 1 : 2;
}
