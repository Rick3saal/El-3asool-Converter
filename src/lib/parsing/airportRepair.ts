import { inferLocalArrivalDayOffset, tzOffsetMinutes } from "../airports";
import { dateGapDays } from "../dates";
import { ParsedDate } from "../types";

/**
 * Repair a one-character OCR error at a connection when the neighboring leg
 * supplies a known airport code (e.g. ORD read as ORC, HND as HNC). Only
 * change an unknown code to a known timezone-backed code; never merge two
 * valid airports merely because their codes look similar.
 */
export function repairConnectedAirportOcr<T extends {
  airline: string;
  origin?: string;
  dest?: string;
  date?: ParsedDate;
  arrivalDate?: ParsedDate;
  dep?: number;
  arr?: number;
  arrDay: 0 | 1 | 2;
  arrDayExplicit?: boolean;
  arrDayFromDate?: boolean;
}>(flights: T[]): void {
  const oneCharacterApart = (a: string, b: string) =>
    a.length === 3 && b.length === 3 && [...a].filter((char, index) => char !== b[index]).length === 1;
  const routeCorrected = new Set<T>();
  for (let i = 1; i < flights.length; i++) {
    const prev = flights[i - 1];
    const cur = flights[i];
    if (prev.airline !== cur.airline || !prev.dest || !cur.origin || prev.dest === cur.origin || !oneCharacterApart(prev.dest, cur.origin)) continue;
    const prevKnown = tzOffsetMinutes(prev.dest) !== null;
    const curKnown = tzOffsetMinutes(cur.origin) !== null;
    if (prevKnown === curKnown) continue;
    if (prevKnown) {
      cur.origin = prev.dest;
      routeCorrected.add(cur);
    } else {
      prev.dest = cur.origin;
      routeCorrected.add(prev);
    }
  }
  // The corrected airport timezone may change whether an arrival crossed a
  // local calendar date. Recompute only inferred offsets; explicit markers and
  // printed arrival dates remain authoritative.
  for (const flight of routeCorrected) {
    if (flight.arrDayExplicit || flight.arrDayFromDate) continue;
    if (!flight.origin || !flight.dest || flight.dep === undefined || flight.arr === undefined || !flight.date) continue;
    const printedArrivalGap = flight.arrivalDate ? dateGapDays(flight.date, flight.arrivalDate) : null;
    flight.arrDay = printedArrivalGap !== null && printedArrivalGap >= 0 && printedArrivalGap <= 2
      ? printedArrivalGap as 0 | 1 | 2
      : inferLocalArrivalDayOffset(flight.origin, flight.dest, flight.dep, flight.arr, flight.date.month);
  }
}
