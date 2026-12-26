import { sameCity } from "../airports";
import { dateGapDays } from "../dates";
import { ParsedDate } from "../types";

/* ---------------- direction split ---------------- */

export interface Directional {
  origin?: string;
  dest?: string;
  date?: ParsedDate;
  /** Optional explicit direction hint supplied by the parser when the source
   *  text contains a clear section heading ("X to Y on ...", "Return",
   *  "Outbound", ...). When present, this is the primary split signal;
   *  heuristics are used only as a fallback. */
  directionHint?: "OUT" | "IN";
}

/**
 * Outbound vs inbound is decided by the following priority order:
 *
 *   0. EXPLICIT HEADING HINTS ("X to Y on <date>", "Return", "Outbound",
 *      "Inbound", ...). When flights are tagged with a directionHint, the
 *      first flight whose hint flips from OUT to IN is the return start.
 *      This is the primary signal because the pasted text itself declares
 *      the journey boundary.
 *   1. Largest ground gap (date turnaround) for round trips.
 *   2. Routing backtrack / retrace / route break / same-city return.
 *
 * A new (return) journey begins when:
 *   a. a section heading in the source text announces it (highest priority),
 *   b. flights start retracing already-visited airports / return toward home,
 *   c. the journey resumes into a previously visited destination after a
 *      multi-day gap, OR
 *   d. the pasted text holds two (or more) independent one-way journeys —
 *      the next flight's origin does NOT continue from the previous flight's
 *      destination (a routing break).
 */
export function splitDirections<T extends Directional>(items: T[]): { out: T[]; inn: T[] } {
  if (items.length === 0) return { out: [], inn: [] };

  // A round trip returns to its origin. First identify a decisive long-stay
  // boundary from the largest gap between flights. OCR/search-card direction
  // headings can be positioned before the wrong leg when the visual reading
  // order differs from the itinerary order; on a dated round trip, a large
  // ground gap is stronger evidence than that misattached hint.
  const home = items[0].origin;
  const last = items[items.length - 1];
  const isRoundTrip = !!home && !!last.dest && last.dest === home;
  let roundTripSplit = -1;
  let roundTripGap = -Infinity;
  if (isRoundTrip && items.length >= 2) {
    for (let i = 1; i < items.length; i++) {
      const gap = dateGapDays(items[i - 1].date, items[i].date);
      if (gap !== null && gap > roundTripGap) {
        roundTripGap = gap;
        roundTripSplit = i;
      }
    }
  }

  // 0) Heading-hint driven split, except when a round trip has a clearly
  //    stronger long-stay boundary elsewhere. Hints that re-declare OUT after
  //    an IN are ignored (the first IN stays the boundary).
  const anyHint = items.some((f) => f.directionHint);
  if (anyHint) {
    let split = -1;
    for (let i = 0; i < items.length; i++) {
      if (items[i].directionHint === "IN") { split = i; break; }
    }
    if (split > 0) {
      const splitAt = isRoundTrip && roundTripSplit > 0 && roundTripGap >= 2 && roundTripSplit !== split
        ? roundTripSplit
        : split;
      const out: T[] = [];
      const inn: T[] = [];
      items.forEach((w, i) => (i < splitAt ? out.push(w) : inn.push(w)));
      return { out, inn };
    }
  }

  // When no useful heading hint exists, use the round trip's largest gap.
  if (roundTripSplit > 0 && roundTripGap >= 2) {
    const out: T[] = [];
    const inn: T[] = [];
    items.forEach((w, i) => (i < roundTripSplit ? out.push(w) : inn.push(w)));
    return { out, inn };
  }

  const visitedDest = new Set<string>();
  let split = -1;
  for (let i = 0; i < items.length; i++) {
    const f = items[i];
    if (i === 0) {
      if (home) visitedDest.add(home);
      if (f.dest) visitedDest.add(f.dest);
      continue;
    }
    const originVisited = !!home && (f.origin === home || (f.origin ? visitedDest.has(f.origin) : false));
    const destVisited = !!home && (f.dest === home || (f.dest ? visitedDest.has(f.dest) : false));
    const gap = dateGapDays(items[i - 1].date, f.date);
    const backtrack = originVisited && destVisited;
    const retraceHome = !!home && !!f.dest && f.dest === home && originVisited;
    const crossReturn = destVisited && gap !== null && gap >= 1;
    // A previously visited city reappearing after a week or more is a new
    // itinerary direction, not a normal connection/stopover. This also covers
    // open-jaw trips that do not return to the original home airport.
    const longStayRevisit = originVisited && gap !== null && gap >= 7;
    const startsHome = !!home && f.origin === home && i > 0;
    // routing break: a new, independent journey is announced (its origin does
    // not pick up where the previous flight landed). A same-city airport change
    // (Osaka ITM→KIX, Tokyo NRT→HND, …) is NOT a journey break.
    const prev = items[i - 1];
    const routeBreak =
      !!prev.dest && !!f.origin && f.origin !== prev.dest && !sameCity(prev.dest, f.origin);
    if (backtrack || retraceHome || crossReturn || longStayRevisit || startsHome || routeBreak) {
      split = i;
      break;
    }
    if (f.dest) visitedDest.add(f.dest);
  }
  const out: T[] = [];
  const inn: T[] = [];
  items.forEach((w, i) => (i < split || split === -1 ? out.push(w) : inn.push(w)));
  return { out, inn };
}
