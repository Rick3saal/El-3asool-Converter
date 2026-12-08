import type { Issue, RawFlight } from "./types";
import { splitDirections } from "./parser";
import { lookupKnownFlight } from "./knownFlights";

interface JourneyHeading {
  origin: string;
  dest: string;
}

function journeyHeadings(text: string): JourneyHeading[] {
  const found: JourneyHeading[] = [];
  const route = /\(([A-Z]{3})\)\s*(?:to|→|->|–|—)\s*[^()\n]*\(([A-Z]{3})\)/i;
  const date = /\b(?:on\s+)?(?:Mon(?:day)?|Tue(?:sday)?|Wed(?:nesday)?|Thu(?:rsday)?|Fri(?:day)?|Sat(?:urday)?|Sun(?:day)?[,]?\s+)?(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2}\b|\b\d{1,2}(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)\b/i;

  for (const line of text.split(/\r?\n/)) {
    if (!date.test(line) || /\b\d{1,2}:\d{2}\b|\b\d{1,4}\s*[AP]M\b/i.test(line)) continue;
    if (/\b(?:operated\s+by|layover|airbus|boeing|embraer|premium\s+economy|business\s+class|economy\s+class)\b/i.test(line)) continue;
    const match = route.exec(line);
    if (!match) continue;
    const heading = { origin: match[1].toUpperCase(), dest: match[2].toUpperCase() };
    if (!found.some((item) => item.origin === heading.origin && item.dest === heading.dest)) found.push(heading);
  }
  return found;
}

/** Correct AI/cache route fields from exact user-supplied flight references.
 * Call before merging the current deterministic parse so explicit source rows
 * retain priority over these known-flight fallbacks.
 */
export function correctKnownFlightRoutes(flights: RawFlight[]): { flights: RawFlight[]; issues: Issue[] } {
  const issues: Issue[] = [];
  const corrected = flights.map((flight) => {
    const known = lookupKnownFlight(flight.airline, flight.number);
    if (!known?.origin || !known.dest || (known.origin === flight.origin && known.dest === flight.dest)) return flight;
    issues.push({
      level: "info",
      text: `${flight.airline} ${flight.number} route ${flight.origin} → ${flight.dest} corrected to ${known.origin} → ${known.dest} using its exact offline flight reference.`,
    });
    return { ...flight, origin: known.origin, dest: known.dest };
  });
  return { flights: corrected, issues };
}

/**
 * Validate AI/learned screenshot results against explicit overall trip routes.
 * It repairs only uniquely connected paths; ambiguous or disconnected results
 * are rejected instead of being silently saved as learned memory.
 */
export function reconcileFlightsWithJourneyHeadings(
  rawText: string,
  flights: RawFlight[]
): { flights: RawFlight[]; issues: Issue[] } {
  const headings = journeyHeadings(rawText);
  if (headings.length < 2 || flights.length < 2) return { flights, issues: [] };

  const { out, inn } = splitDirections(flights);
  if (out.length === 0 || inn.length === 0) {
    return {
      flights,
      issues: [{ level: "error", text: "Extracted flights do not match the two trip headings. Review the itinerary before using or saving this AI result." }],
    };
  }

  const uniqueChain = (group: RawFlight[], origin: string): RawFlight[] | null => {
    if (group.some((flight) => !flight.origin || !flight.dest)) return null;
    const solutions: RawFlight[][] = [];
    const search = (current: string, remaining: RawFlight[], path: RawFlight[]) => {
      if (solutions.length > 1) return;
      if (remaining.length === 0) {
        solutions.push(path);
        return;
      }
      for (let i = 0; i < remaining.length; i++) {
        const flight = remaining[i];
        if (flight.origin !== current) continue;
        search(flight.dest!, [...remaining.slice(0, i), ...remaining.slice(i + 1)], [...path, flight]);
      }
    };
    search(origin, group, []);
    return solutions.length === 1 ? solutions[0] : null;
  };

  // OCR may include a dated leg heading as well as the overall journey title.
  // Select headings whose origin starts a unique path using every flight, and
  // whose destination is the path's terminal airport (or a non-intermediate
  // terminal that can safely correct the extractor's last-leg destination).
  const selectRoute = (group: RawFlight[]): { heading: JourneyHeading; path: RawFlight[] } | null => {
    const candidates = headings.flatMap((heading) => {
      const path = uniqueChain(group, heading.origin);
      if (!path) return [];
      const exactEnd = path[path.length - 1].dest === heading.dest;
      const isIntermediate = group.some((flight) => flight.origin === heading.dest);
      return exactEnd || !isIntermediate ? [{ heading, path, exactEnd }] : [];
    });
    const exact = candidates.filter((candidate) => candidate.exactEnd);
    const selected = exact.length > 0 ? exact : candidates;
    return selected.length === 1 ? selected[0] : null;
  };

  const outbound = selectRoute(out);
  const inbound = selectRoute(inn);
  if (!outbound || !inbound) {
    return {
      flights,
      issues: [{ level: "error", text: "Could not safely connect every extracted flight to the printed trip headings. The AI result was not trusted or saved; review the source or retry extraction." }],
    };
  }

  const issues: Issue[] = [];
  const anchorEndpoint = (group: RawFlight[], expected: string, direction: string): RawFlight[] => {
    const last = group[group.length - 1];
    if (last.dest === expected) return group;
    issues.push({
      level: "info",
      text: `${direction} endpoint ${last.dest} corrected to ${expected} from the explicit trip heading.`,
    });
    return group.map((flight, index) => index === group.length - 1 ? { ...flight, dest: expected } : flight);
  };

  const finalOut = anchorEndpoint(outbound.path, outbound.heading.dest, "Outbound");
  const finalIn = anchorEndpoint(inbound.path, inbound.heading.dest, "Return");
  const result = [...finalOut, ...finalIn].map((flight, index) => ({
    ...flight,
    order: index,
    direction: index < finalOut.length ? "OUT" as const : "IN" as const,
  }));

  const connectedOrder = [...outbound.path, ...inbound.path];
  if (connectedOrder.some((flight, index) => flight !== flights[index])) {
    issues.push({ level: "info", text: "Flight order was aligned to the connected route sequence in the trip headings." });
  }
  return { flights: result, issues };
}
