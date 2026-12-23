import { expect, test } from 'vitest';
import { CALM_FLASH, fadeInRush, STRENGTH_IN_RUSH, USUAL_FLASH } from '../../src/sky/flash.ts';

test('flashes become fainter while the sky rushes past, but not shorter', () => {
  for (const timing of [USUAL_FLASH, CALM_FLASH]) {
    expect(fadeInRush(timing, 0)).toEqual(timing);
    const { strength, ...times } = fadeInRush(timing, 1);
    expect(strength).toBeCloseTo(STRENGTH_IN_RUSH * timing.strength, 12);
    expect(timing).toMatchObject(times);
    expect(fadeInRush(timing, 0.5).strength).toBeCloseTo((timing.strength + strength) / 2, 12);
  }
});
