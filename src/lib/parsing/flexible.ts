/**
 * Second reader, for layouts the main reader cannot finish.
 *
 * It does not know any particular layout. It finds the facts that every
 * itinerary prints (flight numbers, airports, dates, clock times) and groups
 * them around each flight number. A flight counts as read only when its group
 * holds exactly one route, two clock times and a date; anything ambiguous is
 * left incomplete so the user or AI Assist decides, never this file.
 */
import { AIRLINE_NAMES, airlineFromName, isAirlineCode } from "../airlines";
import { findAircraftTokens } from "../aircraft";
import { cityToCode, inferLocalArrivalDayOffset, isKnownAirport } from "../airports";
import { dateGapDays, isRealDate } from "../dates";
import type { Cabin, ParsedDate, RawFlight } from "../types";
import { splitDirections } from "./directions";
import { MONTHS } from "./text";
import { cleanOperator } from "./tokens";

type Kind = "flight" | "airport" | "date" | "time" | "plus" | "cabin" | "class";
interface Ev {
  kind: Kind;
  at: number;
  line: number;
  code?: string;
  number?: string;
  date?: ParsedDate;
  minutes?: number;
  days?: 1 | 2;
  cabin?: Cabin;
  /** day of the month printed alone ("the 17th") */
  dayOnly?: boolean;
}

/** Month names that differ from English in their first three letters. */
const OTHER_MONTHS: Array<[RegExp, string]> = [
  [/\b(?:janvier|janv|januar|jänner|enero|ene|gennaio|janeiro)\b\.?/gi, "JAN"],
  [/\b(?:février|fevrier|févr|februar|febrero|febbraio|fevereiro)\b\.?/gi, "FEB"],
  [/\b(?:mars|märz|maerz|mär|marzo|março|marco)\b\.?/gi, "MAR"],
  [/\b(?:avril|avr|abril|abr|aprile)\b\.?/gi, "APR"],
  [/\b(?:mai|mayo|maggio|maio)\b\.?/gi, "MAY"],
  [/\b(?:juin|juni|junio|giugno|junho)\b\.?/gi, "JUN"],
  [/\b(?:juillet|juil|juli|julio|luglio|julho)\b\.?/gi, "JUL"],
  [/(?<!\p{L})(?:août|aout|agosto|ago)(?!\p{L})\.?/giu, "AUG"],
  [/\b(?:septembre|septiembre|settembre|setembro|sept)\b\.?/gi, "SEP"],
  [/\b(?:octobre|oktober|okt|octubre|ottobre|outubro)\b\.?/gi, "OCT"],
  [/\b(?:novembre|noviembre|novembro)\b\.?/gi, "NOV"],
  [/(?<!\p{L})(?:décembre|decembre|déc|dezember|dez|diciembre|dic|dicembre|dezembro)(?!\p{L})\.?/giu, "DEC"],
  [/يناير/g, "JAN"], [/فبراير/g, "FEB"], [/مارس/g, "MAR"], [/[أا]بريل/g, "APR"],
  [/مايو/g, "MAY"], [/يونيو|يونيه/g, "JUN"], [/يوليو|يوليه/g, "JUL"], [/[أا]غسطس/g, "AUG"],
  [/سبتمبر/g, "SEP"], [/[أا]كتوبر/g, "OCT"], [/نوفمبر/g, "NOV"], [/ديسمبر/g, "DEC"],
];

const CABINS: Array<[RegExp, Cabin]> = [
  [/\bpremium(?:\s+(?:economy|eco|select))\b|سياحية مميزة/gi, "PREMIUM ECONOMY"],
  [/\bbusiness\b|\bupper class\b|\bclub (?:world|europe|suite)\b|\bdelta one\b|\bpolaris\b|\baffaires\b|\bejecutiva\b|رجال ال[أا]عمال/gi, "BUSINESS"],
  [/\bfirst(?=\s*(?:class\b|suite|[|,;)(]|$))|\bpremière\b|الدرجة ال[أا]ولى/gim, "FIRST"],
  [/\beconomy\b|\bmain cabin\b|\bcoach\b|\beconomique\b|\béconomique\b|\bturista\b|سياحي(?:ة)?/gi, "ECONOMY"],
];

/** An English month, short or in full: "mardi" and "decide" are not months. */
const MON =
  "(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)" +
  "(?:uary|ruary|ch|il|e|y|ust|t|tember|ober|ember)?(?![a-z])";

const NOT_AIRPORT = new Set(
  ("JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC MON TUE WED THU FRI SAT SUN ARR DEP FLT VOL PNR " +
    "THE AND FOR VIA AIR NON NEW ALL ANY ADT CHD INF USD EUR GBP EGP SAR AED DAY ETA ETD STD STA UTC GMT NXT").split(" ")
);
/** Equipment codes as a GDS prints them at the end of a flight row. */
const EQUIPMENT =
  "31[89N]|32[01ABNQ]|33[0239]|34[36]|35[19K]|38[08]|22[13]|29[05]|73[3-9GHJW]|7M[789J]|74[48]|75[237]|76[2347]|" +
  "77[237LW]|78[1789J]|E7[05W]|E9[05]|ER[34D]|CR[279J]|DH4|AT[57R]|SU9";

/** Equipment and flight time printed after the clock times on this flight's own row ("350 16.05"). */
export function printedOnRow(text: string, flight: RawFlight): { equip?: string; elapsed?: number } {
  if (!flight.origin || !flight.dest) return {};
  const id = new RegExp(`\\b${flight.airline}[ *]*0*${Number(flight.number)}(?![0-9])`);
  const row = new RegExp(
    `${flight.origin}[ \\-/→>]*${flight.dest}\\b.*?\\d{3,4}[APN]?\\D{1,3}\\d{3,4}[APN]?(?:[+¥]\\d)? +(${EQUIPMENT})(?![A-Z0-9:.-])(?: +(\\d{1,2})\\.([0-5]\\d)(?![\\d.]))?`
  );
  const rows = text.split("\n").filter((line) => id.test(line));
  const m = rows.length === 1 ? row.exec(rows[0]) : null;
  if (!m) return {};
  const minutes = m[2] ? Number(m[2]) * 60 + Number(m[3]) : 0;
  return { equip: m[1], elapsed: minutes > 0 && minutes <= 20 * 60 ? minutes : undefined };
}

/** Sabre/Amadeus status codes such as "HK1", which are not carriers. */
const STATUS = new Set(["HK", "HL", "HS", "SS", "NN", "GK", "UC", "RQ"]);

/** Bring clocks, months and digits into one shape without moving lines. */
function normalise(raw: string): string {
  let t = raw.replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));
  // "layover in Doha 2h" describes neither flight
  t = t.replace(/\b(?:layover|connection|change (?:of )?(?:planes?|airports?)|transfer|boarding|check-?in)\b[^\n]*/gi, " ");
  for (const [re, name] of OTHER_MONTHS) t = t.replace(re, name);
  t = t.replace(/(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::\d{2})?(?:Z|[+-]\d{2}:?\d{2})?/g, "$1 $2");
  t = t.replace(/\b(20\d{2})(\d{2})(\d{2})T(\d{2})(\d{2})(?:\d{2})?Z?\b/g, "$1-$2-$3 $4:$5");
  t = t.replace(/["{}[\]|;,\t]/g, " ");
  // typed without any capitals: codes cannot be told from words by case
  if (!/\p{Lu}/u.test(t)) t = t.toUpperCase();
  t = t.replace(/\b(\d{1,2})[.h](\d{2})\s*(?:([ap])\.?m\.?)(?![a-z])/gi, "$1:$2 $3M");
  t = t.replace(/\b(\d{1,2})\s*h\s*(\d{2})(?!\s*m)\b/gi, "$1:$2");
  t = t.replace(/\b(\d{1,2}:\d{2})\s*([ap])(?:\.?m\.?)?(?![a-z])/gi, "$1 $2M");
  return t;
}

const NUMERIC_DATE = /\b(\d{1,2})[/.-](\d{1,2})[/.-](20\d{2}|(?<=[/.])\d{2})\b/g;

/** 03/04/2027 is only readable when something in the text gives the order away. */
function numericDateOrder(t: string): "dmy" | "mdy" | null {
  let dmy = false;
  let mdy = false;
  for (const m of t.matchAll(NUMERIC_DATE)) {
    if (+m[1] > 12) dmy = true;
    if (+m[2] > 12) mdy = true;
  }
  return dmy === mdy ? null : dmy ? "dmy" : "mdy";
}

function scan(source: string): Ev[] {
  // Every match is blanked out, so later and looser patterns cannot reuse it.
  let t = normalise(source);
  const lineStarts = [0];
  for (let i = 0; i < t.length; i++) if (t[i] === "\n") lineStarts.push(i + 1);
  const lineOf = (at: number) => {
    let n = 0;
    while (n + 1 < lineStarts.length && lineStarts[n + 1] <= at) n++;
    return n;
  };
  const evs: Ev[] = [];
  const take = (re: RegExp, fn: (m: RegExpExecArray) => Omit<Ev, "at" | "line"> | "blank" | null) => {
    const hits: Array<[number, number]> = [];
    for (const m of t.matchAll(re)) {
      const ev = fn(m as RegExpExecArray);
      if (!ev) continue;
      hits.push([m.index, m[0].length]);
      if (ev !== "blank") evs.push({ ...ev, at: m.index, line: lineOf(m.index) });
    }
    for (const [at, len] of hits) t = t.slice(0, at) + t.slice(at, at + len).replace(/[^\n]/g, " ") + t.slice(at + len);
  };
  const date = (day: number, month: number, year?: string): Omit<Ev, "at" | "line"> | null => {
    if (!(month >= 1 && month <= 12 && day >= 1 && day <= 31)) return null;
    const y = year ? Number(year.length === 2 ? `20${year}` : year) : undefined;
    return { kind: "date", date: { day, month, ...(y ? { year: y } : {}) } };
  };

  /* dates */
  take(/\b(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b/g, (m) => date(+m[3], +m[2], m[1]));
  take(
    new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?[ .-]*(?:of +|de +)?${MON}\\.?(?:[ ,.-]*(?:de +)?(20\\d{2})\\b|(2\\d)\\b(?!:))?`, "gi"),
    (m) => date(+m[1], MONTHS[m[2].toLowerCase()], m[3] ?? m[4])
  );
  take(
    new RegExp(`\\b${MON}\\.? +(\\d{1,2})(?:st|nd|rd|th)?\\b(?!:)(?:,? *(20\\d{2})\\b)?`, "gi"),
    (m) => date(+m[2], MONTHS[m[1].toLowerCase()], m[3])
  );
  const order = numericDateOrder(t);
  if (order) {
    take(NUMERIC_DATE, (m) =>
      order === "dmy" ? date(+m[1], +m[2], m[3]) : date(+m[2], +m[1], m[3])
    );
  }
  take(/\b(?:the|on)\s+(\d{1,2})(?:st|nd|rd|th)\b/gi, (m) => ({ kind: "date", date: { day: +m[1], month: 0 }, dayOnly: true }));

  /* durations are not clocks */
  take(/\b\d{1,2}\s*(?:h|hr|hrs|hours?|std)\.?\s*(?:\d{1,2}\s*(?:m|min|mins|minutes?)\b\.?)?(?![a-z])/gi, () => "blank");

  /* clocks */
  take(/\b(\d{1,2}):(\d{2})(?::\d{2})?(?:\s*([ap])m\b)?/gi, (m) => {
    let h = +m[1];
    if (h > 23 || +m[2] > 59 || (m[3] && (h < 1 || h > 12))) return null;
    if (m[3]) h = (h % 12) + (/p/i.test(m[3]) ? 12 : 0);
    return { kind: "time", minutes: h * 60 + +m[2] };
  });
  take(/(#?)\b(\d{1,2})(\d{2})([APN])\b/g, (m) => {
    const h = +m[2];
    if (h < 1 || h > 12 || +m[3] > 59) return null;
    return {
      kind: "time",
      minutes: m[4] === "N" ? (h === 12 ? 720 : h * 60 + +m[3]) : ((h % 12) + (m[4] === "P" ? 12 : 0)) * 60 + +m[3],
      days: m[1] ? 1 : undefined,
    };
  });
  take(/\b(\d{1,2})\s*([ap])m\b/gi, (m) =>
    +m[1] >= 1 && +m[1] <= 12 ? { kind: "time", minutes: ((+m[1] % 12) + (/p/i.test(m[2]) ? 12 : 0)) * 60 } : null
  );
  take(/(?:\+|¥)\s*([12])\b|\b(?:next day|following day|le lendemain|am nächsten tag)\b|اليوم التالي/gi, (m) => ({
    kind: "plus",
    days: m[1] === "2" ? 2 : 1,
  }));

  /* aircraft, so "A330" is never Aegean 30 */
  take(/\b(?:airbus|boeing|embraer|bombardier)?\s*(?:[AB]3?\d{3}(?:-\d{3,4})?(?:neo|ER|LR)?|7[0-9]7-\d{1,3}(?:ER|LR)?)\b/gi, () => "blank");

  take(new RegExp(`(?<![A-Z0-9-])(?:${EQUIPMENT})(?![A-Z0-9-])`, "g"), (m) => (/[A-Z]/.test(m[0]) ? "blank" : null));

  /* flight numbers */
  // the number may sit on the next line only when a label announces it
  const word = "(?:flight|flug|vol|vuelo|volo|number|num|no|nr)";
  const label = `(?:[ :#.-]|\\s*\\b${word}\\b)*`;
  const flight = (code: string | null, num: string, letter?: string): Omit<Ev, "at" | "line"> | null =>
    code && +num > 0 ? { kind: "flight", code, number: String(+num), ...(letter ? { cls: letter } : {}) } as Omit<Ev, "at" | "line"> : null;
  const names = [...AIRLINE_NAMES].sort((a, b) => b.length - a.length).map((n) => n.replace(/[^a-z ]/g, ".").replace(/ /g, "\\s+"));
  take(new RegExp(`\\b(${names.join("|")})\\b${label}(?:([A-Z][A-Z0-9]|[0-9][A-Z])\\s*)?(\\d{1,4})\\b(?![:/])`, "gi"), (m) => {
    const code = m[2] && isAirlineCode(m[2].toUpperCase()) ? m[2].toUpperCase() : airlineFromName(m[1]);
    return flight(code, m[3]);
  });
  // codes must be printed in capitals: "at 1650" is not Royal Air Maroc
  take(new RegExp(`(?<![A-Z0-9])([A-Z][A-Z0-9]|[0-9][A-Z])(?:\\s*\\/\\s*[A-Z0-9]{2})?${label}\\*?(\\d{1,4})(?:\\s?([A-Z])(?=\\s))?(?![A-Z0-9:/])`, "g"), (m) =>
    isAirlineCode(m[1]) && !STATUS.has(m[1]) ? flight(m[1], m[2], m[3]) : null
  );
  take(/(?<![a-z0-9])([a-z]{2})(\d{2,4})(?![a-z0-9:])/g, (m) => flight(isAirlineCode(m[1].toUpperCase()) ? m[1].toUpperCase() : null, m[2]));

  /* 24-hour clocks without a colon, only where a flight or a route is printed */
  const flightLines = new Set(evs.filter((e) => e.kind === "flight" || e.kind === "date").map((e) => e.line));
  take(/(?<![\d.,])([01]\d|2[0-3])([0-5]\d)(?![\d.,])/g, (m) =>
    flightLines.has(lineOf(m.index)) ? { kind: "time", minutes: +m[1] * 60 + +m[2] } : null
  );

  /* airports */
  take(/\(([A-Z]{3})\)|(?<![A-Z])([A-Z]{3})(?=\s*(?:-|→|>)\s*[A-Z]{3}(?![A-Z0-9]))|(?<=(?:-|→|>)\s?)([A-Z]{3})(?![A-Z0-9])/g, (m) => {
    const code = m[1] ?? m[2] ?? m[3];
    return NOT_AIRPORT.has(code) ? null : { kind: "airport", code };
  });
  take(/(?<![A-Z])([A-Z]{3})([A-Z]{3})(?![A-Z])/g, (m) => {
    if (!isKnownAirport(m[1]) || !isKnownAirport(m[2])) return null;
    evs.push({ kind: "airport", code: m[1], at: m.index, line: lineOf(m.index) });
    return { kind: "airport", code: m[2] };
  });
  take(/(?<![A-Z])([A-Z]{3})(?![A-Z])/g, (m) =>
    isKnownAirport(m[1]) && !NOT_AIRPORT.has(m[1]) ? { kind: "airport", code: m[1] } : null
  );
  if (!evs.some((e) => e.kind === "airport")) {
    take(/\p{L}+/gu, (m) => {
      const code = cityToCode(m[0]);
      return code ? { kind: "airport", code } : null;
    });
  }

  /* cabins and classes */
  for (const [re, cabin] of CABINS) take(re, () => ({ kind: "cabin", cabin }));
  take(/\(\s*([A-Z])\s*\)|\b(?:class|classe|rbd|klasse)\s*:?\s*([A-Z])(?![A-Za-z])/gi, (m) => {
    const letter = m[1] ?? m[2];
    return letter && letter === letter.toUpperCase() ? { kind: "class", code: letter } : null;
  });

  // the second airport of a glued pair sits at the same offset: keep insertion order
  return evs.map((e, i) => ({ e, i })).sort((a, b) => a.e.at - b.e.at || a.i - b.i).map(({ e }) => e);
}

const of = (evs: Ev[], kind: Kind) => evs.filter((e) => e.kind === kind);

/** Consecutive repeats ("New York (JFK) … JFK → LHR") are one mention. */
function route(evs: Ev[]): string[] {
  const codes = of(evs, "airport").map((e) => e.code!);
  const steps = codes.filter((c, i) => c !== codes[i - 1]);
  // the whole route printed twice
  if (steps.length === 4 && steps[0] === steps[2] && steps[1] === steps[3]) return steps.slice(0, 2);
  return steps;
}

function build(anchor: Ev, evs: Ev[], heading: ParsedDate | undefined, onlyCabin: Cabin | undefined): RawFlight {
  const times = of(evs, "time");
  const stops = route(evs);
  const flight: RawFlight = { airline: anchor.code!, number: anchor.number!, arrDay: 0, order: 0 };
  if (stops.length === 2) [flight.origin, flight.dest] = stops;
  if (times.length === 2) [flight.dep, flight.arr] = times.map((e) => e.minutes!);

  const dates = of(evs, "date").map((e) =>
    e.dayOnly && heading ? { ...e, date: { ...heading, day: e.date!.day } } : e
  ).filter((e) => e.date!.month > 0);
  // a date on its own line after the arrival belongs to whatever comes next
  const lastTime = times[times.length - 1];
  const own = dates.filter((e) => !lastTime || times.length < 2 || e.at < lastTime.at || e.line === lastTime.line);
  const dayOnly = evs.some((e) => e.kind === "date" && e.dayOnly);
  const dep = own[0]?.date ?? (dayOnly && !heading ? undefined : heading);
  const arrives = own.length > 1 ? own[own.length - 1].date : undefined;
  if (dep && isRealDate(dep)) {
    flight.date = dep;
    flight.dateExplicit = own.length > 0;
  }

  if (flight.date && flight.origin && flight.dest && flight.dep !== undefined && flight.arr !== undefined) {
    const plus = evs.find((e) => e.days)?.days;
    const gap = arrives ? dateGapDays(flight.date, arrives) : null;
    if (gap !== null && (gap < 0 || gap > 2)) {
      flight.date = undefined; // two unrelated dates: not ours to choose
    } else if (gap !== null || plus) {
      flight.arrDay = (gap ?? plus) as 0 | 1 | 2;
      flight.arrDayExplicit = true;
    } else {
      flight.arrDay = inferLocalArrivalDayOffset(flight.origin, flight.dest, flight.dep, flight.arr, flight.date);
    }
  }

  const cls = (anchor as Ev & { cls?: string }).cls ?? of(evs, "class")[0]?.code;
  if (cls) flight.bookingClass = cls;
  const cabins = [...new Set(of(evs, "cabin").map((e) => e.cabin!))];
  flight.cabin = cabins.length === 1 ? cabins[0] : cabins.length === 0 ? onlyCabin : undefined;
  return flight;
}

export const isComplete = (f: RawFlight): boolean =>
  !f.fromMemory && !!f.origin && !!f.dest && !!f.date && f.dep !== undefined && f.arr !== undefined;

export function parseFlexible(text: string): { flights: RawFlight[] } {
  const evs = scan(text);
  const anchors = evs
    .filter((e) => e.kind === "flight")
    .filter((e, i, all) => i === 0 || e.code !== all[i - 1].code || e.number !== all[i - 1].number);
  if (!anchors.length) return { flights: [] };
  const allCabins = [...new Set(of(evs, "cabin").map((e) => e.cabin!))];
  const onlyCabin = allCabins.length === 1 ? allCabins[0] : undefined;
  const headingBefore = (at: number) => of(evs, "date").filter((e) => e.at < at && !e.dayOnly).pop()?.date;

  type Window = (i: number) => Ev[];
  const lines = text.split("\n").length;
  const windows: Window[] = [
    // everything on the flight number's own line
    (i) => evs.filter((e) => e.line === anchors[i].line),
    // details printed after the flight number
    (i) => evs.filter((e) => e.at >= anchors[i].at && e.at < (anchors[i + 1]?.at ?? Infinity)),
    // details printed before it
    (i) => evs.filter((e) => e.at <= anchors[i].at && e.at > (anchors[i - 1]?.at ?? -1)),
    // one flight: the whole text is about it
    ...(anchors.length === 1 ? [() => evs] : []),
  ];
  const attempts = windows.map((window) =>
    anchors.map((anchor, i) => build(anchor, window(i), headingBefore(anchor.at), onlyCabin))
  );
  // One layout for the whole text. Mixing layouts would let two flights claim
  // the same printed route and times.
  const score = (list: RawFlight[]) => {
    const legs = list.filter(isComplete).map((f) => [f.origin, f.dest, f.date!.day, f.date!.month, f.dep].join());
    return new Set(legs).size === legs.length ? legs.length : 0;
  };
  const flights = attempts.reduce((best, list) => (score(list) > score(best) ? list : best), attempts[1]);

  const sourceLines = text.split("\n");
  anchors.forEach((anchor, i) => {
    const end = Math.min(anchors[i + 1]?.line ?? lines, lines);
    const block = sourceLines.slice(anchor.line, Math.max(end, anchor.line + 1)).join("\n");
    const operator = /\boperated\s+by\s*:?\s*([^\n]+)/i.exec(block);
    if (operator) flights[i].operatedBy = cleanOperator(operator[1]) ?? undefined;
    const craft = findAircraftTokens(block).find((token) => token.equip);
    if (craft?.equip) flights[i].equip = craft.equip;
  });

  const { out, inn } = splitDirections(flights.map((f, order) => ({ ...f, order })));
  const ordered = [...out, ...inn].map((f, order): RawFlight => ({
    ...f,
    order,
    direction: order < out.length ? "OUT" : "IN",
  }));
  return { flights: ordered };
}
