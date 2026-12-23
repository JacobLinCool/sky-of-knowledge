/** The share of the track for the years before the usual ones. There are many of them, with few papers. */
const EARLY_SHARE = 0.15;

/** Where playback positions lie on the track, from 0 at its left end to 1 at its right end. */
export class TrackScale {
  /** The place where the years become wider, or 0 if the track has no earlier years. */
  readonly bend: number;

  constructor(
    readonly first: number,
    readonly usual: number,
    readonly end: number,
  ) {
    const evenShare = (usual - first) / (end - first);
    this.bend = Math.min(EARLY_SHARE, Math.max(0, evenShare));
  }

  shareOf(position: number): number {
    const { first, usual, end, bend } = this;
    if (position < usual && bend > 0) return (bend * (position - first)) / (usual - first);
    const from = bend > 0 ? usual : first;
    return bend + ((1 - bend) * (position - from)) / (end - from);
  }

  positionAt(share: number): number {
    const { first, usual, end, bend } = this;
    if (share < bend) return first + ((usual - first) * share) / bend;
    const from = bend > 0 ? usual : first;
    return from + ((end - from) * (share - bend)) / (1 - bend);
  }
}
