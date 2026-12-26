/**
 * Deterministic, local flight-itinerary parser — TEXT PATH ONLY.
 *
 * Reconstructs real flights semantically from messy itinerary text.
 * ONE REAL FLIGHT = ONE SABRE SEGMENT. Aircraft, logos, prices and UI noise
 * can never become segments.
 */
import { isGoogleFlightsStyleC, parseGoogleFlightsStyleC } from "./googleflights";
import { splitDirections } from "./parsing/directions";
import { parseCompactGdsRows } from "./parsing/gdsRows";
import { parseGeneric } from "./parsing/generic";
import { parseSabreBlock } from "./parsing/sabreBlock";
import { preprocessText } from "./parsing/text";
import { Issue, RawFlight } from "./types";

export { ocrCleanText, preprocessText } from "./parsing/text";
export { splitDirections } from "./parsing/directions";

/* ---------------- public API ---------------- */

export interface ParseResult {
  flights: RawFlight[];
  issues: Issue[];
  fastPath: boolean;
}

export function parseItineraryText(rawText: string): ParseResult {
  return parsePreprocessedItinerary(preprocessText(rawText));
}

export function parsePreprocessedItinerary(text: string): ParseResult {
  const issues: Issue[] = [];

  /* Sabre-format fast path */
  const sabre = parseSabreBlock(text);
  if (sabre) {
    const raw: RawFlight[] = sabre.segs.map((s, idx) => {
      const cls = sabre.classes.get(idx + 1);
      const opby = sabre.opby.get(idx + 1);
      return {
        airline: s.airline,
        number: String(s.numberRaw),
        origin: s.origin,
        dest: s.dest,
        date: { day: s.day, month: s.month },
        // a Sabre block states the date on every segment line
        dateExplicit: true,
        dep: s.dep,
        arr: s.arr,
        arrDay: s.arrDay,
        cabin: s.cabin,
        bookingClass: cls && /^[A-Z]$/.test(cls) ? cls : undefined,
        equip: s.equip,
        elapsed: s.elapsed,
        elapsedExplicit: true,
        operatedBy: opby || undefined,
        order: idx,
      };
    });
    const { out, inn } = splitDirections(raw);
    const flights = [...out, ...inn];
    flights.forEach((f, idx) => {
      f.order = idx;
      f.direction = idx < out.length ? "OUT" : "IN";
    });
    return { flights, issues, fastPath: true };
  }

  /* Compact Sabre sell lines (local, source-authoritative path). */
  const compactGds = parseCompactGdsRows(text);
  if (compactGds) return { flights: compactGds, issues, fastPath: true };

  /* Google Flights / Style C fast path (ADDITIVE). */
  if (isGoogleFlightsStyleC(text)) {
    const gf = parseGoogleFlightsStyleC(text);
    if (gf && gf.length > 0) {
      const { out, inn } = splitDirections(gf);
      const flights = [...out, ...inn];
      flights.forEach((f, idx) => {
        f.order = idx;
        f.direction = idx < out.length ? "OUT" : "IN";
      });
      return { flights, issues, fastPath: false };
    }
  }

  const { works } = parseGeneric(text);
  if (works.length === 0) {
    return {
      flights: [],
      issues: [{ level: "info", text: "No flights detected. Paste a flight itinerary or a screenshot of one." }],
      fastPath: false,
    };
  }
  const { out, inn } = splitDirections(works);
  const flights: RawFlight[] = [...out, ...inn].map((w) => ({
    airline: w.airline,
    number: w.number,
    origin: w.origin,
    dest: w.dest,
    date: w.date,
    dateExplicit: w.dateExplicit,
    arrivalDate: w.arrivalDate,
    dep: w.dep,
    arr: w.arr,
    arrDay: w.arrDay,
    arrDayExplicit: w.arrDayExplicit,
    cabin: w.cabin,
    bookingClass: w.bookingClass,
    hasStarFlag: w.hasStarFlag,
    equip: w.equip,
    equipRaw: w.equipRaw,
    elapsed: w.elapsed,
    elapsedExplicit: w.elapsedExplicit,
    operatedBy: w.operatedBy,
    order: w.order,
    directionHint: w.directionHint,
  }));
  flights.forEach((f, idx) => {
    f.order = idx;
    f.direction = idx < out.length ? "OUT" : "IN";
  });
  if (inn.length === 0 && works.length > 1) {
    issues.push({ level: "info", text: "No return journey detected — all flights treated as outbound." });
  }
  return { flights, issues, fastPath: false };
}
