import { expect, test } from 'vitest';
import { shortPlace } from '../../src/ui/shortPlace.ts';

test.each([
  ['Vancouver, British Columbia, Canada', 'Vancouver, Canada'],
  ['Las Palmas, Gran Canaria, Canary Islands, Spain', 'Las Palmas, Spain'],
  ['San Diego, CA, USA / Mexico City, Mexico', 'San Diego / Mexico City'],
  ['Bangkok, Thailand', 'Bangkok, Thailand'],
  ['Singapore', 'Singapore'],
])('%s becomes %s', (place, expected) => {
  expect(shortPlace(place)).toBe(expected);
});
