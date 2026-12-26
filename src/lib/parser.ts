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
import { enforceConnectionDates } from "./dates";
import { isComplete, parseFlexible, printedOnRow } from "./parsing/flexible";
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

const CHECK_SOURCE: Issue = {
  level: "warn",
  text: "Unusual layout: please compare each flight with your source before selling.",
};

/**
 * Read with the main reader; when it cannot finish, let the flexible reader
 * try. The second result is used only if it completes more flights.
 */
export function parsePreprocessedItinerary(text: string): ParseResult {
  const result = chooseReading(text);
  for (const flight of result.flights) {
    const printed = printedOnRow(text, flight);
    flight.equip ??= printed.equip;
    if (!flight.elapsedExplicit && printed.elapsed !== undefined) {
      flight.elapsed = printed.elapsed;
      flight.elapsedExplicit = true;
    }
  }
  return result;
}

function chooseReading(text: string): ParseResult {
  const main = readKnownLayouts(text);
  const flexible = parseFlexible(text).flights;
  const id = (f: RawFlight) => `${f.airline}${Number(f.number)}`;
  // the converter dates an undated connection from the leg before it
  const dated = main.flights.map((f) => ({ ...f }));
  enforceConnectionDates(dated);
  const mainDone = main.flights.filter((_, i) => isComplete(dated[i]));
  const certain = flexible.length > 0 && flexible.every(isComplete);
  const coversMain = mainDone.every((f) => flexible.some((g) => id(g) === id(f)));

  let better: boolean;
  if (mainDone.length === main.flights.length && mainDone.length > 0) {
    // Complete is not the same as whole: a flight may have been swallowed by
    // the row above it. Step in only when the second reader is itself certain.
    better = certain && coversMain && flexible.length > mainDone.length;
  } else {
    better = flexible.filter(isComplete).length > mainDone.length || (certain && coversMain && mainDone.length > 0);
  }
  if (!better) return main;

  // Where both read the same leg the same way, the main reader knows more.
  const same = (a: RawFlight, b: RawFlight) =>
    id(a) === id(b) && a.origin === b.origin && a.dest === b.dest && a.dep === b.dep && a.arr === b.arr;
  const flights = flexible.map((f) => {
    const known = mainDone.find((m) => same(m, f));
    return known ? { ...known, order: f.order, direction: f.direction } : f;
  });
  const learned = flights.some((f) => !mainDone.some((m) => same(m, f)));
  return { flights, issues: learned ? [CHECK_SOURCE] : [], fastPath: false };
}

function readKnownLayouts(text: string): ParseResult {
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
    fromMemory: w.fromMemory,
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
