/**
 * Leaves out the state or province: `Vancouver, British Columbia, Canada` becomes `Vancouver, Canada`.
 * Of two places, only the cities stay.
 */
export function shortPlace(place: string): string {
  const [first, ...others] = place.split(' / ').map((one) => one.split(', '));
  if (others.length) return [first, ...others].map(([city]) => city).join(' / ');
  return first.length > 2 ? `${first[0]}, ${first.at(-1)}` : place;
}
