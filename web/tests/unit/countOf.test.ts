import { expect, test } from 'vitest';
import { countOf, papersOf } from '../../src/ui/countOf.ts';

test('numbers with the right word', () => {
  expect(countOf(1, 'person', 'people')).toBe('1 person');
  expect(countOf(1234, 'person', 'people')).toBe('1,234 people');
});

test('somebody whose papers do not flash still has papers', () => {
  expect(papersOf(0)).toMatch(/^Only workshop papers/);
  expect(papersOf(1)).toBe('1 paper');
});
