/** Reads free-form itineraries by grouping tokens around each flight number. */
import { findAircraftTokens, parseExplicitAircraftString } from "../aircraft";
import { AIRLINE_NAMES, airlineFromName, isAirlineCode } from "../airlines";
import { cityToCode, inferLocalArrivalDayOffset } from "../airports";
import { lookupCabinForClass } from "../cabinClasses";
import { dateGapDays } from "../dates";
import { lookupKnownFlight } from "../knownFlights";
import { durationStillApplies, lookupFlightKnowledge } from "../learning";
import { Cabin, Issue, ParsedDate } from "../types";
import { repairConnectedAirportOcr } from "./airportRepair";
import { type Tok, type TokKind, tokenize } from "./tokens";

/* ---------------- flight cores ---------------- */

interface Core {
  airline: string;
  number: string;
  start: number;
  end: number;
  hasStarFlag?: boolean;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ +/g, "\\s+");
}

function findCores(text: string, opbyRanges: Array<[number, number]>): Core[] {
  const cores: Core[] = [];
  const inOpby = (pos: number) => opbyRanges.some(([a, b]) => pos >= a && pos < b);

  for (const key of AIRLINE_NAMES) {
    const code = airlineFromName(key);
    if (!code) continue;
    const re = new RegExp(
      `(?<![A-Za-z0-9])(?:${escapeRe(key)})\\s*(?:\\([A-Z]{2}\\))?\\s*(?:[-–—]\\s*)?(\\d{1,4})(?![0-9]|\\s*:|\\s*[AP]\\.?M\\b)`,
      "gi"
    );
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      if (inOpby(m.index)) continue;
      cores.push({
        airline: code,
        number: String(parseInt(m[1], 10)),
        start: m.index,
        end: m.index + m[0].length,
      });
    }
  }

  const codeRe = /(?<![A-Za-z0-9])([A-Z0-9]{2})\)?(?:\*|\s*\*|\*\s*|[\s-])?(\d{1,4})(?![0-9]|\s*:|\s*[AP]\.?M\b)/g;
  let m: RegExpExecArray | null;
  const aircraftSpans = findAircraftTokens(text).map((a) => [a.start, a.end] as const);
  const inAircraft = (pos: number, end: number) =>
    aircraftSpans.some(([a, b]) => pos < b && end > a);
  while ((m = codeRe.exec(text)) !== null) {
    const code = m[1];
    if (!/[A-Z]/.test(code)) continue;
    if (!isAirlineCode(code)) continue;
    if (inOpby(m.index)) continue;
    if (inAircraft(m.index, m.index + m[0].length)) continue; // never a segment
    const hasStar = m[0].includes("*");
    cores.push({
      airline: code,
      number: String(parseInt(m[2], 10)),
      start: m.index,
      end: m.index + m[0].length,
      hasStarFlag: hasStar,
    });
  }

  return cores.sort((a, b) => a.start - b.start || a.end - b.end);
}

/* ---------------- working flight ---------------- */

interface Work {
  fromMemory?: boolean;
  airline: string;
  number: string;
  hasStarFlag?: boolean;
  origin?: string;
  dest?: string;
  date?: ParsedDate;
  dep?: number;
  arr?: number;
  depTokPos?: number;
  arrTokPos?: number;
  arrDay: 0 | 1 | 2;
  arrDayExplicit: boolean;
  /** arrival-day offset derived from a printed arrival date (e.g. "on Tue, Mar 16") */
  arrDayFromDate?: boolean;
  /** Explicit local arrival date when the source gives one after the arrival time. */
  arrivalDate?: ParsedDate;
  /** the source printed a date inside THIS flight's own block */
  dateExplicit?: boolean;
  cabin?: Cabin;
  bookingClass?: string;
  equip?: string;
  /** raw aircraft text as printed (for self-learning) */
  equipRaw?: string;
  elapsed?: number;
  elapsedExplicit: boolean;
  operatedBy?: string;
  start: number;
  end: number;
  order: number;
  layover: boolean;
  /** when a direction section heading ("JFK to AMD on ...", "Return",
   *  "Inbound", etc.) precedes this flight, that heading's intent is stored
   *  here so splitDirections can use it as the primary signal. */
  directionHint?: "OUT" | "IN";
}

function tokDist(t: Tok, core: Core): number {
  const c = core.start + (core.end - core.start) / 2;
  const tc = t.start + (t.end - t.start) / 2;
  return Math.abs(c - tc);
}

function hasWordBefore(text: string, pos: number, re: RegExp): boolean {
  return re.test(text.slice(Math.max(0, pos - 80), pos));
}

function pickDepArr(
  text: string,
  times: Tok[],
  _originPos: number | null,
  _destPos: number | null
): { dep: Tok | null; arr: Tok | null } {
  if (times.length === 0) return { dep: null, arr: null };
  // collapse same-position twins (a suffixed token and its bare twin)
  const byStart = new Map<number, Tok>();
  for (const t of times) {
    const prev = byStart.get(t.start);
    // prefer the non-bare token (it carries the explicit AM/PM)
    if (!prev || (prev.bare && !t.bare)) byStart.set(t.start, t);
  }
  const unique = [...byStart.values()].sort((a, b) => a.start - b.start);

  const depWordAt = (t: Tok) => hasWordBefore(text, t.start, /\b(depart\w*|leav\w*|take\s?off)\b/i);
  const arrWordAt = (t: Tok) => hasWordBefore(text, t.start, /\b(arriv\w*|land\w*|reach\w*)\b/i);

  if (unique.length === 1) {
    const t = unique[0];
    const depWord = depWordAt(t);
    const arrWord = arrWordAt(t);
    if (arrWord && !depWord) return { dep: null, arr: t };
    return { dep: t, arr: null };
  }

  // Departure is the first clock printed, arrival the last — unless an
  // explicit "arrives"/"departs" word says otherwise. This is robust across
  // "10:55 AM to 1:02 PM", "10:40 PM JFK → 11:20 AM CAI", and glued forms.
  const firstW = unique.find((t) => depWordAt(t));
  const arrW = [...unique].reverse().find((t) => arrWordAt(t));
  let dep: Tok | null = firstW ?? unique[0];
  let arr: Tok | null = arrW ?? unique[unique.length - 1];
  if (dep && arr && dep.start === arr.start) arr = null;
  return { dep, arr };
}

/* ---------------- generic parser ---------------- */

export function parseGeneric(text: string): { works: Work[]; issues: Issue[] } {
  const issues: Issue[] = [];
  const { toks, opbyRanges } = tokenize(text);
  const cores = findCores(text, opbyRanges);
  if (cores.length === 0) {
    return {
      works: [],
      issues: [{ level: "info", text: "No flights detected in the input." }],
    };
  }

  const aircraftToks = findAircraftTokens(text).filter(
    (a) => !opbyRanges.some(([x, y]) => a.start >= x && a.start < y)
  );
  for (const a of aircraftToks) {
    toks.push({ kind: "AIRCRAFT", start: a.start, end: a.end, equip: a.equip ?? undefined });
  }
  toks.sort((a, b) => a.start - b.start);

  /* ---- ATOMIC FLIGHT-BLOCK OWNERSHIP ----
   * Real itineraries are laid out in blocks: one flight per blank-line
   * separated paragraph. A paragraph's fields (route, date, times, aircraft,
   * cabin, class, duration, operated-by) belong to the flight in THAT
   * paragraph — no matter whether they are printed above or below the flight
   * number line. Paragraphs containing no flight are section/trip headers;
   * they are inherited by the following flight only as a LAST resort
   * (priority 2) and can never override the flight's own data (priority 1).
   * Neighboring flights are never used to complete a flight's fields. */
  const byCore: Tok[][] = cores.map(() => []);

  /* line index (for paragraphs holding more than one flight) */
  const lineStarts: number[] = [0];
  {
    let idx = text.indexOf("\n");
    while (idx !== -1) {
      lineStarts.push(idx + 1);
      idx = text.indexOf("\n", idx + 1);
    }
  }
  const lineOf = (pos: number): number => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid] <= pos) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  // Layover cues and their durations may be assigned to different flight
  // cores by the nearest-core rule, so track these source lines globally.
  const layoverLines = new Set(
    toks.filter((t) => t.kind === "LAYOVER" || t.kind === "STOP").map((t) => lineOf(t.start))
  );
  // Search-card summary bars can contain a total trip duration and endpoints
  // (e.g. "23h 10m BLR to MIA"). They are not flight rows and must not donate
  // their clock/duration tokens to the nearest segment.
  const journeySummaryLines = new Set<number>();
  text.split("\n").forEach((line, index) => {
    const routeSummary = /\b[A-Z]{3}\s+(?:to|→)\s*[A-Z]{3}\b/i.test(line);
    const totalDuration = /\b(\d{1,2})\s*h\s*\d{1,2}\s*m\b/i.exec(line);
    // 18+ hour route bars are journey-level elapsed totals; a short plain-code
    // route row with its own duration still belongs to the flight.
    if (routeSummary && totalDuration && parseInt(totalDuration[1], 10) >= 18) {
      journeySummaryLines.add(index);
    }
  });

  /* paragraphs (blank-line separated blocks) */
  interface Para {
    start: number;
    end: number;
    coreIdx: number[];
  }
  const paras: Para[] = [];
  {
    const sepRe = /\n[ \t]*\n/g;
    let from = 0;
    let sm: RegExpExecArray | null;
    while ((sm = sepRe.exec(text)) !== null) {
      paras.push({ start: from, end: sm.index, coreIdx: [] });
      from = sm.index + sm[0].length;
    }
    paras.push({ start: from, end: text.length, coreIdx: [] });
  }
  const paraOf = (pos: number): Para => {
    for (const pr of paras) if (pos >= pr.start && pos <= pr.end) return pr;
    return paras[paras.length - 1];
  };
  cores.forEach((c, i) => paraOf(c.start).coreIdx.push(i));

  /* ---- DIRECTION HEADING DETECTION ----
   * A "heading paragraph" is a blank-line-delimited block that:
   *   - contains NO flight core (airline + number), AND
   *   - contains a ROUTE (two airport codes joined by "to"/"→"/"-") AND
   *     a DATE (it announces a journey like "New York (JFK) to Ahmedabad
   *     (AMD) on Tue, Oct 27"), OR contains a DIR word like "Return",
   *     "Outbound", "Inbound".
   * Heading paragraphs never own any flight; they just declare which
   * direction the FOLLOWING flights belong to. The first heading that
   * reverses the origin→dest of the first heading marks the start of the
   * return journey. DIR("Return"/"Inbound") directly marks the return. */
  interface Heading {
    start: number;
    end: number;
    origin?: string;
    dest?: string;
    explicitIn?: boolean; // "Return" / "Inbound" word
    explicitOut?: boolean; // "Outbound" / "Departure" word
  }
  const headings: Heading[] = [];
  for (const pr of paras) {
    if (pr.coreIdx.length > 0) continue; // paragraphs with flights can't be headings
    const prToks = toks.filter(
      (t) => t.start >= pr.start && t.end <= pr.end && t.kind !== "CITYCODE"
    );
    const hasRoute = prToks.some(
      (t) => t.kind === "ROUTE" && t.chain && t.chain.length >= 2
    );
    const hasDate = prToks.some((t) => t.kind === "DATE" && t.month && t.day);
    const hasTime = prToks.some((t) => t.kind === "TIME");
    const hasCabin = prToks.some((t) => t.kind === "CABIN");
    const hasAircraft = prToks.some((t) => t.kind === "AIRCRAFT");
    const hasClass = prToks.some((t) => t.kind === "CLASS");
    const hasLayover = prToks.some((t) => t.kind === "LAYOVER" || t.kind === "STOP");
    const hasElapsed = prToks.some((t) => t.kind === "ELAPSED");
    const hasDir = prToks.some((t) => t.kind === "DIR");
    const dirTok = prToks.find((t) => t.kind === "DIR");
    const dirText = dirTok ? text.slice(dirTok.start, dirTok.end).toLowerCase() : "";
    const isReturnWord = /return|inbound|coming\s+back|returning/.test(dirText);
    const isOutWord = /outbound|departure|going\s+there/.test(dirText);
    // A route+date heading must be a clean summary: no times/cabins/aircraft/etc.
    // (those would make it a flight's own block, not a section heading).
    const isRouteHeading =
      hasRoute &&
      hasDate &&
      !hasTime &&
      !hasCabin &&
      !hasAircraft &&
      !hasClass &&
      !hasLayover &&
      !hasElapsed;
    const isDirHeading = hasDir && !hasRoute && !hasTime && !hasCabin && !hasAircraft;
    if (isRouteHeading || isDirHeading) {
      const routeTok = prToks.find(
        (t) => t.kind === "ROUTE" && t.chain && t.chain.length >= 2
      );
      headings.push({
        start: pr.start,
        end: pr.end,
        origin: routeTok?.chain?.[0],
        dest: routeTok?.chain?.[routeTok.chain.length - 1],
        explicitIn: isReturnWord || (isDirHeading && isReturnWord),
        explicitOut: isOutWord || (isDirHeading && isOutWord),
      });
    }
  }

  // Decide which heading is the return boundary. The first heading is OUT;
  // any later heading that either (a) carries a Return/Inbound word, or
  // (b) reverses the first heading's origin→dest (dest of first heading is
  // this heading's origin, and origin of first heading is this heading's
  // dest — i.e. we're heading back home), marks the IN start.
  let returnStart = -1;
  if (headings.length >= 1) {
    const first = headings[0];
    for (let hi = 1; hi < headings.length; hi++) {
      const h = headings[hi];
      if (h.explicitIn) { returnStart = h.start; break; }
      if (
        first.origin && first.dest &&
        h.origin === first.dest && h.dest === first.origin
      ) {
        returnStart = h.start;
        break;
      }
    }
    // If only one heading exists, it's the outbound heading; no return split
    // is defined by headings — fall back to heuristics later.
  } else {
    // No route/date heading, but there might still be a standalone "Return"
    // DIR paragraph that was absorbed into a flight's paragraph due to
    // missing blank lines. The DIR token is still in toks; treat any DIR
    // position as a potential return boundary.
    for (const dt of toks) {
      if (dt.kind !== "DIR") continue;
      const dtext = text.slice(dt.start, dt.end).toLowerCase();
      if (/return|inbound|coming\s+back|returning/.test(dtext)) {
        returnStart = dt.start;
        break;
      }
    }
  }

  /** owner of a token inside a paragraph that holds several flights */
  const ownerInsideParagraph = (t: Tok, pr: Para): number => {
    const tLine = lineOf(t.start);
    // same line as a flight number → that flight
    for (const ci of pr.coreIdx) {
      if (lineOf(cores[ci].start) === tLine) return ci;
    }
    // OCR card layouts often place route, date, times and duration ABOVE the
    // carrier/flight-number line, and may remove every blank line. Assign each
    // field to the nearest flight core in either direction. Layover durations
    // are explicitly excluded later using their source line, so they cannot
    // leak to a neighboring flight just because its core is closer.
    let owner = pr.coreIdx[0];
    let bestGap = Infinity;
    for (const ci of pr.coreIdx) {
      const core = cores[ci];
      const gap = core.start >= t.end ? core.start - t.end : t.start >= core.end ? t.start - core.end : 0;
      if (gap < bestGap) {
        bestGap = gap;
        owner = ci;
      }
    }
    return owner;
  };

  for (const t of toks) {
    if (t.kind === "DIR" || journeySummaryLines.has(lineOf(t.start))) continue;
    const pr = paraOf(t.start);
    let owner = -1;
    let prio: 1 | 2 = 1;
    if (pr.coreIdx.length === 1) {
      owner = pr.coreIdx[0];
    } else if (pr.coreIdx.length > 1) {
      owner = ownerInsideParagraph(t, pr);
    } else {
      // Header / trailer paragraph. A flight's details may be printed ABOVE or
      // BELOW its own line (route+times above the flight number, aircraft below
      // it, etc.), so we attach the token to the NEAREST flight core by
      // distance. Own-block data always wins (priority 1); this is a fallback.
      prio = 2;
      let bestGap = Infinity;
      for (let i = 0; i < cores.length; i++) {
        const c = cores[i];
        const gap = c.start >= t.end ? c.start - t.end : t.start >= c.end ? t.start - c.end : 0;
        if (gap < bestGap) {
          bestGap = gap;
          owner = i;
        }
      }
      if (owner !== -1 && bestGap > 1600) owner = -1;
    }
    if (owner !== -1) byCore[owner].push({ ...t, prio });
  }

  const works: Work[] = [];

  for (let i = 0; i < cores.length; i++) {
    const core = cores[i];
    const bag = byCore[i];
    const w: Work = {
      airline: core.airline,
      number: core.number,
      hasStarFlag: core.hasStarFlag,
      arrDay: 0,
      arrDayExplicit: false,
      elapsedExplicit: false,
      start: core.start,
      end: core.end,
      order: i,
      layover: false,
    };

    /* Own-block data always wins; header-paragraph data is only a fallback. */
    const own = (kind: TokKind): Tok[] => {
      const all = bag.filter((t) => t.kind === kind);
      const p1 = all.filter((t) => t.prio !== 2);
      return p1.length > 0 ? p1 : all;
    };

    /* ---- origin / destination ----
     * ONLY routes that sit inside THIS flight's own block are candidates.
     * When the block lists several legs under one flight number (technical
     * stop), they chain together; otherwise the leg closest to the core line
     * wins. Trip-summary headers that were attached above the block never
     * override an in-block leg. */
    const routes = own("ROUTE")
      .filter((t) => t.chain && t.chain.length >= 2)
      .map((t) => ({
        codes: t.chain as string[],
        dist: tokDist(t, core),
        start: t.start,
        below: t.start >= core.end,
      }))
      .sort((a, b) => a.dist - b.dist);
    const seen = new Set<string>();
    const uniqueRoutes = routes.filter((r) => {
      const k = r.codes.join("-");
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    if (uniqueRoutes.length > 0) {
      let origin: string | undefined;
      let dest: string | undefined;
      /* A flight's route is printed either above its flight-number line or
       * immediately under it — never after its aircraft/cabin details. A route
       * appearing after those details starts the NEXT journey (e.g. a return
       * header glued to the end of the outbound block) and must not be used. */
      const detailAfterCore = bag
        .filter((t) => (t.kind === "AIRCRAFT" || t.kind === "CABIN") && t.start >= core.end)
        .sort((a, b) => a.start - b.start)[0];
      const cutoff = detailAfterCore ? detailAfterCore.end : Infinity;
      const eligible = uniqueRoutes.filter((r) => r.start < cutoff);
      const pool = eligible.length > 0 ? eligible : uniqueRoutes;
      const chosen = pool[0];
      // technical stop on a lone core: "JFK → CCU" + "CCU → DEL" = one flight.
      // Only legs of THIS flight's own block may combine — never a neighbor's.
      if (cores.length === 1 && pool.length > 1) {
        const cur = pool[0];
        const chainedRoute = pool.find(
          (r) => r !== cur && r.codes[0] === cur.codes[cur.codes.length - 1]
        );
        if (
          chainedRoute &&
          chainedRoute.codes[chainedRoute.codes.length - 1] !== cur.codes[0]
        ) {
          origin = cur.codes[0];
          dest = chainedRoute.codes[chainedRoute.codes.length - 1];
        }
      }
      if (!origin) {
        origin = chosen.codes[0];
        dest = chosen.codes[chosen.codes.length - 1];
      }
      if (origin && dest) {
        w.origin = origin;
        w.dest = dest;
      }
    } else {
      const codeMap = new Map<string, number>();
      for (const t of own("CITYCODE")) {
        if (t.chain && t.chain[0]) {
          const c = t.chain[0];
          if (!codeMap.has(c)) codeMap.set(c, tokDist(t, core));
        }
      }
      const uniqueCodes = Array.from(codeMap.entries());
      if (uniqueCodes.length === 2) {
        w.origin = uniqueCodes[0][0];
        w.dest = uniqueCodes[1][0];
      } else if (uniqueCodes.length > 2) {
        w.origin = uniqueCodes[0][0];
        w.dest = uniqueCodes[uniqueCodes.length - 1][0];
      }
    }

    /* city-name fallback (only unambiguous cities) */
    if (!w.origin || !w.dest) {
      const rawRegion = text.slice(Math.max(0, core.start - 260), Math.min(text.length, core.end + 600));
      const fromTo = /(?:from|fly\w*)\s+([A-Z][A-Za-z .'-]{2,24}?)\s+(?:to|→)\s*([A-Z][A-Za-z .'-]{2,24}?)(?=[\s,.:\n]|$)/i.exec(rawRegion);
      const arrow = /([A-Za-z][A-Za-z .'-]{2,24}?)\s+→\s*([A-Za-z][A-Za-z .'-]{2,24}?)/i.exec(rawRegion);
      const cand = fromTo || arrow;
      if (cand) {
        const o = cityToCode(cand[1]);
        const d = cityToCode(cand[2]);
        if (!w.origin && o) w.origin = o;
        if (!w.dest && d) w.dest = d;
      }
    }

    /* flight knowledge fallback (learned from AI extractions or user corrections):
     * if the layout didn't reveal the route, use the learned route for this carrier + flight number */
    if (!w.origin || !w.dest) {
      const k = lookupFlightKnowledge(w.airline, w.number);
      if (k) {
        w.fromMemory = true;
        if (!w.origin && k.origin) w.origin = k.origin;
        if (!w.dest && k.dest) w.dest = k.dest;
      }
    }

    /* ---- date ----
     * The flight's own departure date. Group headers directly above the core
     * were already bagged with the flight; a shared day header may also sit a
     * few lines above the flight's block (e.g. one date line covering a
     * same-day connection) — allowed only when very close, so a previous
     * flight's or a return section's date can never bleed in. */
    /* Departure date = the date attached to the DEPARTURE time. A time line
     * often prints an arrival-date marker ("10:00 AM to 2:05 PM on Tue,
     * Mar 16") which must NOT be used as the departure date — it feeds the
     * arrival day offset (¥1/¥2) instead. */
    const dateToks = own("DATE").filter((t) => t.month && t.day);
    if (dateToks.length > 0) {
      const timeToks = own("TIME").sort((a, b) => a.start - b.start);
      let depTok: Tok | undefined;
      let arrDateTok: Tok | undefined;
      if (timeToks.length >= 2) {
        const firstT = timeToks[0];
        const lastT = timeToks[timeToks.length - 1];
        // stable assignment: each date belongs to its nearest time token
        const scored = dateToks.map((d) => ({
          d,
          toFirst: Math.abs(d.start - firstT.start),
          toLast: Math.abs(d.start - lastT.start),
        }));
        const toFirst = scored
          .filter((s) => s.toFirst <= s.toLast)
          .sort((a, b) => a.toFirst - b.toFirst);
        const toLast = scored
          .filter((s) => s.toLast < s.toFirst)
          .sort((a, b) => a.toLast - b.toLast);
        // A date nearest to (and printed after) the arrival clock belongs to
        // the arrival, not the departure. Do not fall back to it as the leg's
        // departure date when no date is attached to the first clock.
        depTok = toFirst[0]?.d;
        arrDateTok = toLast[0]?.d;
      } else {
        depTok = dateToks.slice().sort((a, b) => tokDist(a, core) - tokDist(b, core))[0];
      }
      if (depTok) {
        w.date = { day: depTok.day!, month: depTok.month! };
        // printed inside this flight's own block — authoritative
        w.dateExplicit = true;
      }
      if (arrDateTok) {
        const arrivalDate = { day: arrDateTok.day!, month: arrDateTok.month!, raw: arrDateTok.raw };
        const diff = w.date ? dateGapDays(w.date, arrivalDate) : null;
        // Keep a plausible arrival date for later connection-date inheritance;
        // unrelated dates from a neighboring card/header must not attach here.
        if (!w.date || (diff !== null && diff >= 0 && diff <= 2)) {
          w.arrivalDate = arrivalDate;
          if (diff !== null && diff >= 1 && diff <= 2) {
            w.arrDay = diff as 1 | 2;
            w.arrDayFromDate = true;
          }
        }
      }
    } else {
      const before = toks
        .filter((t) => t.kind === "DATE" && t.end <= core.start && t.month && t.day)
        .sort((a, b) => b.start - a.start);
      if (before.length > 0 && core.start - before[0].end < 420) {
        w.date = { day: before[0].day!, month: before[0].month! };
      }
    }

    /* ---- origin/dest token positions (for time scoring) ---- */
    let originPos: number | null = null;
    let destPos: number | null = null;
    if (w.origin) {
      const t = bag.find(
        (x) => (x.kind === "ROUTE" && x.chain && x.chain[0] === w.origin) ||
          (x.kind === "CITYCODE" && x.chain && x.chain[0] === w.origin)
      );
      originPos = t ? t.start : null;
    }
    if (w.dest) {
      const t = bag.find(
        (x) => (x.kind === "ROUTE" && x.chain && x.chain[x.chain.length - 1] === w.dest) ||
          (x.kind === "CITYCODE" && x.chain && x.chain[0] === w.dest)
      );
      destPos = t ? t.start : null;
    }

    /* ---- times ---- */
    const times = own("TIME").sort((a, b) => a.start - b.start);
    const { dep, arr } = pickDepArr(text, times, originPos, destPos);
    if (dep) {
      w.dep = dep.min;
      w.depTokPos = dep.start;
    }
    if (arr) {
      w.arr = arr.min;
      w.arrTokPos = arr.start;
    }
    resolveBareTimes(text, times, w);

    /* learned time fallback */
    if (w.dep === undefined || w.arr === undefined) {
      const k = lookupFlightKnowledge(w.airline, w.number);
      if (k) {
        w.fromMemory = true;
        if (w.dep === undefined && k.dep !== undefined) w.dep = k.dep;
        if (w.arr === undefined && k.arr !== undefined) {
          w.arr = k.arr;
          w.arrDay = k.arrDay ?? w.arrDay;
        }
      }
    }

    /* ---- day offset ---- */
    const dayoffs = own("DAYOFF");
    if (dayoffs.length > 0) {
      const arrPos = w.arrTokPos ?? w.depTokPos ?? core.end;
      dayoffs.sort((a, b) => Math.abs(a.start - arrPos) - Math.abs(b.start - arrPos));
      const off = dayoffs[0].offset!;
      w.arrDay = off;
      w.arrDayExplicit = true;
    } else if (!w.arrDayFromDate && w.dep !== undefined && w.arr !== undefined && w.origin && w.dest && w.date) {
      // Compare times in local airport time, not as if both clocks were UTC.
      // A westbound PVG→SEA flight can leave at 5:25 PM and land at 12:05 PM
      // on the SAME local date even though the arrival clock is earlier.
      w.arrDay = inferLocalArrivalDayOffset(w.origin, w.dest, w.dep, w.arr, w.date);
    } else if (!w.arrDayFromDate && w.dep !== undefined && w.arr !== undefined && w.arr < w.dep) {
      w.arrDay = 1;
    }

    /* ---- cabin ----
     * A cabin belongs to its own flight block. The only cross-flight case is
     * a genuine fare header printed ABOVE the whole document (before the very
     * first core) — it may describe every flight in that fare family. Cabin
     * words sitting below another flight's core NEVER leak into this one. */
    const cabins = own("CABIN")
      .filter((t) => t.cabin)
      .sort((a, b) => tokDist(a, core) - tokDist(b, core));
    const statedCabin = cabins.find((t) => t.cls) ?? cabins[0];
    if (statedCabin) {
      w.cabin = statedCabin.cabin;
    } else if (cores[0].start > 0) {
      const globalHead = toks
        .filter((t) => t.kind === "CABIN" && t.cabin && t.end <= cores[0].start)
        .sort((a, b) => b.start - a.start);
      if (globalHead.length > 0 && core.start - globalHead[0].end < 3000) {
        w.cabin = globalHead[0].cabin;
      }
    }

    /* ---- booking class ---- */
    const clsBag = own("CLASS");
    const nearCabinCls = clsBag.filter(
      (t) => cabins.some((c) => Math.abs(c.start - t.start) < 120) || clsHasKeyword(text, t)
    );
    if (statedCabin?.cls) {
      w.bookingClass = statedCabin.cls;
    } else if (nearCabinCls.length > 0) {
      nearCabinCls.sort((a, b) => tokDist(a, core) - tokDist(b, core));
      w.bookingClass = nearCabinCls[0].cls;
    } else if (clsBag.length > 0) {
      const close = clsBag.filter((t) => tokDist(t, core) < 300);
      if (close.length > 0) w.bookingClass = close[0].cls;
    }

    /* check confirmed or learned cabin for this class */
    if (!w.cabin && w.bookingClass) {
      const confirmedCabin = lookupCabinForClass(w.airline, w.bookingClass);
      if (confirmedCabin) w.cabin = confirmedCabin;
    }

    /* learned cabin / booking class fallback */
    if (!w.cabin || !w.bookingClass) {
      const k = lookupFlightKnowledge(w.airline, w.number);
      if (k) {
        if (!w.cabin && k.cabin) w.cabin = k.cabin;
        if (!w.bookingClass && k.bookingClass) w.bookingClass = k.bookingClass;
      }
    }

    /* ---- aircraft ----
     * Rule: User-supplied aircraft in the flight itinerary data is the primary
     * source of truth. If explicitly supplied, extract and convert it directly.
     * Only use an external / source lookup when the user's input does not provide
     * an aircraft type. Never replace explicitly supplied aircraft with "---".
     */
    const ac = own("AIRCRAFT").sort((a, b) => tokDist(a, core) - tokDist(b, core));
    if (ac.length > 0) {
      const chosen = ac.find((t) => t.equip) ?? ac[0];
      const rawText = text.slice(chosen.start, chosen.end).trim();
      let equipCode = parseExplicitAircraftString(rawText, core.airline) ?? chosen.equip ?? undefined;
      if (core.airline === "AC" && (equipCode === "175" || equipCode === "E75")) {
        equipCode = "E75";
      } else if (core.airline === "AC" && (equipCode === "170" || equipCode === "E70")) {
        equipCode = "E70";
      }
      w.equip = equipCode;
      w.equipRaw = rawText;
    } else {
      // Check if this flight's own paragraph/region contains explicit aircraft text
      const pr = paraOf(core.start);
      const prText = text.slice(pr.start, pr.end);
      const prTokens = findAircraftTokens(prText);
      if (prTokens.length > 0) {
        const bestPr = prTokens.find((t) => t.equip) ?? prTokens[0];
        w.equip = bestPr.equip ?? parseExplicitAircraftString(bestPr.text, core.airline) ?? undefined;
        w.equipRaw = bestPr.text.trim();
      } else {
        // Fallback: only use external/knowledge lookup when the user's input does NOT provide aircraft
        const k = lookupFlightKnowledge(w.airline, w.number);
        if (k?.equip && k.equip !== "---") {
          w.equip = k.equip;
          w.equipRaw = k.equipRaw ?? w.equipRaw;
        }
      }
    }

    /* ---- elapsed ----
     * A layover's duration is always printed on the SAME LINE as its phrase
     * ("Layover in ORD (1h 50m)" / "Change of airport (4h 5m)"). A duration on
     * any other line belongs to the flight itself, so it must be kept — even
     * when it is printed physically close to a layover line. */
    const els = own("ELAPSED").sort((a, b) => tokDist(a, core) - tokDist(b, core));
    if (els.length > 0) {
      const good = els.filter((e) => !layoverLines.has(lineOf(e.start)));
      if (good.length > 0) {
        w.elapsed = good[0].elapsed;
        w.elapsedExplicit = true;
      }
      // if every duration candidate belongs to a "Layover in X (2h 15m)" line,
      // the flight has no stated duration of its own — never borrow the
      // layover time as flight elapsed time.
    } else {
      const k = lookupFlightKnowledge(w.airline, w.number);
      if (k?.elapsed !== undefined && durationStillApplies(k, w, false)) {
        w.elapsed = k.elapsed;
        w.elapsedExplicit = true;
      }
    }

    /* ---- operated by ---- */
    const ops = own("OPBY")
      .filter((t) => t.operator)
      .sort((a, b) => a.start - b.start);
    if (ops.length > 0) {
      w.operatedBy = (ops.find((o) => o.start >= core.end) ?? ops[ops.length - 1]).operator;
    } else {
      const k = lookupFlightKnowledge(w.airline, w.number);
      if (k?.operatedBy) w.operatedBy = k.operatedBy;
    }

    // Check known-flight table (check it before searching)
    if (!w.operatedBy || !w.equip || w.equip === "---") {
      const known = lookupKnownFlight(w.airline, w.number, w.origin, w.dest);
      if (known) {
        if (!w.operatedBy) w.operatedBy = known.operator;
        if ((!w.equip || w.equip === "---") && known.equip) w.equip = known.equip;
        if (w.elapsed === undefined && known.elapsed !== undefined) {
          w.elapsed = known.elapsed;
          w.elapsedExplicit = true;
        }
      }
    }

    w.layover = bag.some((t) => t.kind === "LAYOVER");

    works.push(w);
  }

  /* ---- dedupe duplicate listings (union merge) ---- */
  const deduped: Work[] = [];
  for (const w of works) {
    const target = deduped.find(
      (d) =>
        d.airline === w.airline &&
        d.number === w.number &&
        Boolean(d.hasStarFlag) === Boolean(w.hasStarFlag) &&
        (!d.origin || !w.origin || d.origin === w.origin) &&
        (!d.dest || !w.dest || d.dest === w.dest) &&
        (!d.date || !w.date || (d.date.day === w.date.day && d.date.month === w.date.month)) &&
        (d.dep === undefined || w.dep === undefined)
    );
    if (target) mergeWork(target, w);
    else deduped.push({ ...w });
  }

  /* ---- technical-stop merging: same flight number continues ---- */
  let merged = true;
  while (merged) {
    merged = false;
    for (let i = 0; i < deduped.length - 1; i++) {
      const a = deduped[i];
      const b = deduped[i + 1];
      const backtrack = b.dest === a.origin;
      if (
        a.airline === b.airline &&
        a.number === b.number &&
        !!a.dest && !!b.origin &&
        a.dest === b.origin &&
        !backtrack
      ) {
        const gap = dateGapDays(a.date, b.date);
        const sameOrNext = gap === null || gap <= 1;
        const between = text.slice(a.end, b.start);
        const layoverWord = /\b(lay\s*-?\s*over|layover|change\s*planes|connection|transfer)\b/i.test(between);
        if (sameOrNext && !layoverWord) {
          const first: Work = {
            ...a,
            dest: b.dest,
            arr: b.arr !== undefined ? b.arr : a.arr,
            arrTokPos: b.arrTokPos ?? a.arrTokPos,
            arrDay: b.arrDayExplicit ? b.arrDay : b.arr !== undefined && b.dep !== undefined && b.arr < b.dep ? b.arrDay : a.arrDay,
            elapsedExplicit: a.elapsedExplicit && b.elapsedExplicit,
            elapsed:
              a.elapsedExplicit && b.elapsedExplicit && a.elapsed !== undefined && b.elapsed !== undefined
                ? a.elapsed + b.elapsed
                : a.elapsedExplicit && a.elapsed !== undefined
                  ? a.elapsed
                  : undefined,
            end: b.end,
            operatedBy: a.operatedBy ?? b.operatedBy,
          };
          deduped.splice(i, 2, first);
          merged = true;
          break;
        }
      }
    }
  }

  repairConnectedAirportOcr(deduped);
  deduped.forEach((w, idx) => (w.order = idx));

  /* Apply direction hints from detected headings: flights whose flight-number
   * core appears AFTER the return-start heading are tagged IN; flights before
   * that (and all flights if no return heading was found) are tagged OUT.
   * Flights before ANY heading are also OUT (they precede the first header). */
  if (returnStart > -1) {
    for (const w of deduped) {
      w.directionHint = w.start >= returnStart ? "IN" : "OUT";
    }
  } else if (headings.length >= 1) {
    // First heading exists but no return heading: everything after the first
    // heading is OUT (we only saw the outbound summary).
    const firstHeadingEnd = headings[0].end;
    for (const w of deduped) {
      w.directionHint = "OUT";
    }
    // Preserve any stray flights before the first heading? They shouldn't be
    // there in a well-formed paste, but if they exist don't silently retag
    // them — leave them untagged so heuristics decide.
    for (const w of deduped) {
      if (w.start < firstHeadingEnd) delete w.directionHint;
    }
  }

  return { works: deduped, issues };
}

function clsHasKeyword(text: string, t: Tok): boolean {
  const slice = text.slice(Math.max(0, t.start - 90), Math.min(text.length, t.end + 10));
  return /\b(booking|fare|rbd|reservation|class)\b/i.test(slice);
}

function mergeWork(target: Work, w: Work) {
  if (w.hasStarFlag) target.hasStarFlag = true;
  if (!target.origin) target.origin = w.origin;
  if (!target.dest) target.dest = w.dest;
  if (!target.date) target.date = w.date;
  if (!target.arrivalDate) target.arrivalDate = w.arrivalDate;
  if (target.dep === undefined) {
    target.dep = w.dep;
    target.depTokPos = w.depTokPos;
  }
  if (target.arr === undefined) {
    target.arr = w.arr;
    target.arrTokPos = w.arrTokPos;
  }
  if (!target.cabin) target.cabin = w.cabin;
  if (!target.bookingClass) target.bookingClass = w.bookingClass;
  if (!target.equip) target.equip = w.equip;
  if (!target.equipRaw && w.equipRaw) target.equipRaw = w.equipRaw;
  if (target.elapsed === undefined && w.elapsed !== undefined) {
    target.elapsed = w.elapsed;
    target.elapsedExplicit = w.elapsedExplicit;
  }
  if (!target.operatedBy) target.operatedBy = w.operatedBy;
  if (w.arrDayExplicit && !target.arrDayExplicit) {
    target.arrDay = w.arrDay;
    target.arrDayExplicit = true;
  } else if (w.arrDay > target.arrDay) target.arrDay = w.arrDay;
  target.end = Math.max(target.end, w.end);
  target.layover = target.layover || w.layover;
  // A direction hint is a strong signal; if either duplicate has one, keep it.
  // Prefer IN over OUT if both have hints (an inbound hint on a duplicate
  // means the merge target spans the return boundary).
  if (!target.directionHint && w.directionHint) target.directionHint = w.directionHint;
  else if (target.directionHint === "OUT" && w.directionHint === "IN") target.directionHint = "IN";
}

function resolveBareTimes(text: string, times: Tok[], w: Work) {
  const bare = times.filter((t) => t.bare);
  if (bare.length === 0) return;
  const docHasSuffix = /(?:\d\s*(?:a\.?m\.?|p\.?m\.?))/i.test(text);
  if (!docHasSuffix) return; // treat as 24h or unambiguous
  const depTok = times.find((t) => w.depTokPos !== undefined && t.start === w.depTokPos);
  const arrTok = times.find((t) => w.arrTokPos !== undefined && t.start === w.arrTokPos);
  if (depTok && depTok.bare && w.dep !== undefined && w.arr !== undefined && !(arrTok && arrTok.bare)) {
    const h = Math.floor(w.dep / 60) % 12;
    const m = w.dep % 60;
    const am = h * 60 + m;
    const pm = am + 720;
    const dAm = (w.arr - am + 1440) % 1440;
    const dPm = (w.arr - pm + 1440) % 1440;
    w.dep = dAm <= dPm ? am : pm;
  } else if (arrTok && arrTok.bare && w.arr !== undefined && w.dep !== undefined && !(depTok && depTok.bare)) {
    const h = Math.floor(w.arr / 60) % 12;
    const m = w.arr % 60;
    const am = h * 60 + m;
    const pm = am + 720;
    const dAm = (am - w.dep + 1440) % 1440;
    const dPm = (pm - w.dep + 1440) % 1440;
    w.arr = dAm <= dPm ? am : pm;
  }
}
