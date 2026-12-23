export type Rgb = readonly [r: number, g: number, b: number];

function linearFromHex(hex: string): Rgb {
  const channel = (at: number) => {
    const c = parseInt(hex.slice(at, at + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return [channel(1), channel(3), channel(5)];
}

/**
 * Field colours as sRGB, for the panel and other page elements. Chosen together so that small stars can be
 * told apart, also by people who see red and green alike.
 */
export const FIELD_COLOURS: Record<string, string> = {
  nlp: '#ffe14d',
  ml: '#b2d6ff',
  vision: '#ff9166',
  speech: '#4dffbb',
  hci: '#ea80ff',
};
const OTHER_FIELD = '#d5dbe6';

/** Colours for up to five highlighted countries or institutions. */
export const GROUP_COLOURS = ['#7fe3ff', '#ffe08a', '#ff9fd0', '#a5f08c', '#c9a8ff'];

/** How far resting stars move from their field colour towards white. */
const STARLIGHT = 0.2;

export const linearFieldColour = (key: string): Rgb => linearFromHex(FIELD_COLOURS[key] ?? OTHER_FIELD);

export const linearGroupColours = GROUP_COLOURS.map(linearFromHex);

export const towardsWhite = ([r, g, b]: Rgb): Rgb => [
  r + (1 - r) * STARLIGHT,
  g + (1 - g) * STARLIGHT,
  b + (1 - b) * STARLIGHT,
];
