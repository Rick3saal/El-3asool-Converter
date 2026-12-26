/** Finds dates, times, airports, cabins, aircraft and operators in free text. */
import { isAirlineCode } from "../airlines";
import { CABIN_NAME, ENCLOSED_CLASS, LABELLED_CLASS, cabinFromName } from "../cabinClasses";
import { Cabin } from "../types";
import { MON3, MONTHS, timeToMin } from "./text";

/* ---------------- tokens ---------------- */

export type TokKind =
  | "DATE" | "TIME" | "CITYCODE" | "ROUTE" | "CABIN" | "CLASS" | "ELAPSED"
  | "AIRCRAFT" | "OPBY" | "LAYOVER" | "STOP" | "DAYOFF" | "DIR";

export interface Tok {
  kind: TokKind;
  start: number;
  end: number;
  day?: number;
  month?: number;
  raw?: string;
  min?: number;
  bare?: boolean;
  chain?: string[];
  cabin?: Cabin;
  cls?: string;
  elapsed?: number;
  equip?: string;
  operator?: string;
  offset?: 1 | 2;
  /** 1 = token printed inside the flight's own block, 2 = inherited from a
   *  section/trip header paragraph. Own-block data always wins. */
  prio?: 1 | 2;
}

const WEEKDAY = "(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*";
/** In "16 Mar 02:25" the 02 is an hour, not the 2nd of March. */
export const NOT_A_CLOCK = "(?![0-9]|:[0-9]|\\s*[ap]\\.?m\\b)";
const MON_NAME = `(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*`;

export function cleanOperator(raw: string): string | null {
  // Keep the operator's full trading name ("SKYWEST DBA UNITED EXPRESS").
  // Only strip trailing codeshare flight references and stray punctuation.
  let op = raw
    .replace(/\s*\([^)]*\)\s*/g, " ")
    // Strip the appended Google Flights brand label when Horizon Air is already named.
    .replace(/\s+as\s+alaskahorizon\b.*$/i, "")
    .replace(/\s+as\s+flight\b.*$/i, "")
    .replace(/\s+(?:flight|flt)\s*[A-Z]{0,3}\s*\d{1,4}\s*$/i, "")
    .replace(/[.。,;:]+$/, "")
    .replace(/\)+\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!op || op.length < 2 || op.length > 70) return null;
  return op.toUpperCase();
}

export function tokenize(text: string): { toks: Tok[]; opbyRanges: Array<[number, number]> } {
  const toks: Tok[] = [];
  const push = (t: Tok) => {
    const dup = toks.some(
      (o) => o.kind === t.kind && Math.abs(o.start - t.start) < 3 && Math.abs(o.end - t.end) < 3
    );
    if (!dup) toks.push(t);
  };
  const opbyRanges: Array<[number, number]> = [];

  const opbyRe = /\boperated\s+by\b[\s:]*/gi;
  let m: RegExpExecArray | null;
  while ((m = opbyRe.exec(text)) !== null) {
    let end = text.indexOf("\n", m.index);
    if (end === -1) end = text.length;
    // inline form: "United 5810 (operated by Skywest Dba United Express)"
    const lineStart = text.lastIndexOf("\n", m.index) + 1;
    const openParen = text.lastIndexOf("(", m.index);
    if (openParen >= lineStart) {
      const close = text.indexOf(")", m.index);
      if (close !== -1 && close < end) end = close;
    }
    const rawOp = text.slice(m.index + m[0].length, end).trim();
    const op = cleanOperator(rawOp);
    if (op) {
      opbyRanges.push([m.index, end + 1]);
      push({ kind: "OPBY", start: m.index, end: end + 1, operator: op });
    }
  }

  // GDS codeshare lines ending with &&: e.g. "AIR CANADA &&", "AIR FRANCE &&", "LUFTHANSA UTSCHE LUFTHANSA AG &&"
  const gdsAmpRe = /(?:^|\n)\s*([A-Za-z\s/.-]+?)\s*&&\s*(?:\n|$)/g;
  while ((m = gdsAmpRe.exec(text)) !== null) {
    const rawOp = m[1].replace(/&&.*$/, "").trim();
    const op = cleanOperator(rawOp);
    if (op) {
      opbyRanges.push([m.index, m.index + m[0].length]);
      push({ kind: "OPBY", start: m.index, end: m.index + m[0].length, operator: op });
    }
  }

  // GDS / Sabre explicit line: "*VTZ-BLR OPERATED BY INDIGO" or "OPERATED BY INDIGO"
  const gdsOpLineRe = /(?:^|\n)\s*(?:\*[A-Z]{3}-[A-Z]{3}\s+)?OPERATED\s+BY\s+([A-Za-z\s/.-]+)(?:\n|$)/gi;
  while ((m = gdsOpLineRe.exec(text)) !== null) {
    const rawOp = m[1].trim();
    const op = cleanOperator(rawOp);
    if (op) {
      opbyRanges.push([m.index, m.index + m[0].length]);
      push({ kind: "OPBY", start: m.index, end: m.index + m[0].length, operator: op });
    }
  }

  /* dates: "Wed, Nov 4", "Nov 4, 2025", "4 Nov" */
  const dateRe = new RegExp(
    `(?<![A-Za-z0-9])(?:${WEEKDAY}[,.]?\\s+)?(${MON_NAME})[a-z]*\\.?[\\s,]+(\\d{1,2})(?:st|nd|rd|th)?${NOT_A_CLOCK}(?:[\\s,]+(\\d{4}))?(?![0-9])`,
    "gi"
  );
  while ((m = dateRe.exec(text)) !== null) {
    const month = MONTHS[m[1].slice(0, 3).toLowerCase()];
    const day = parseInt(m[2], 10);
    if (month && day >= 1 && day <= 31)
      push({ kind: "DATE", start: m.index, end: m.index + m[0].length, month, day });
  }
  const dateRe2 = new RegExp(
    `(?<![A-Za-z0-9])(\\d{1,2})(?:st|nd|rd|th)?[\\s,]+(${MON_NAME})[a-z]*\\.?(?:[\\s,]+(\\d{4}))?(?![A-Za-z0-9])`,
    "gi"
  );
  while ((m = dateRe2.exec(text)) !== null) {
    const month = MONTHS[m[2].slice(0, 3).toLowerCase()];
    const day = parseInt(m[1], 10);
    if (month && day >= 1 && day <= 31)
      push({ kind: "DATE", start: m.index, end: m.index + m[0].length, month, day });
  }
  const sabreDateRe = new RegExp(`\\b(\\d{1,2})(${MON3})(?:\\d{2})?\\b`, "g");
  while ((m = sabreDateRe.exec(text)) !== null) {
    const month = MONTHS[m[2].toLowerCase()];
    const day = parseInt(m[1], 10);
    push({
      kind: "DATE",
      start: m.index,
      end: m.index + m[0].length,
      month,
      day,
      raw: (m[1].padStart(2, "0") + m[2]).toUpperCase(),
    });
  }
  const numDateRe = /\b(\d{1,2})[/.](\d{1,2})[/.](\d{2,4})\b/g;
  while ((m = numDateRe.exec(text)) !== null) {
    const a = parseInt(m[1], 10);
    const b = parseInt(m[2], 10);
    let month: number | null = null;
    let day: number | null = null;
    if (a >= 1 && a <= 12 && b > 12 && b <= 31) { month = a; day = b; }
    else if (b >= 1 && b <= 12 && a > 12 && a <= 31) { month = b; day = a; }
    else continue; // ambiguous numeric date — never guess
    push({ kind: "DATE", start: m.index, end: m.index + m[0].length, month, day });
  }

  /* times */
  const time12Re = /(?<![0-9:])(\d{1,2}):(\d{2})\s*(a\.?m\.?|p\.?m\.?)\b/gi;
  while ((m = time12Re.exec(text)) !== null) {
    const h = parseInt(m[1], 10);
    const mm = parseInt(m[2], 10);
    if (h <= 12 && mm <= 59)
      push({ kind: "TIME", start: m.index, end: m.index + m[0].length, min: timeToMin(h, mm, /^p/i.test(m[3])) });
  }
  // hour-only times ("7 PM"). Must never fire on the minutes of "11:10 AM",
  // which would invent a bogus 10:00 departure/arrival.
  const hourSuffixRe = /(?<![0-9:.])(\d{1,2})\s*(a\.?m\.?|p\.?m\.?)\b/gi;
  while ((m = hourSuffixRe.exec(text)) !== null) {
    const h = parseInt(m[1], 10);
    if (h >= 1 && h <= 12)
      push({ kind: "TIME", start: m.index, end: m.index + m[0].length, min: timeToMin(h, 0, /^p/i.test(m[2])) });
  }
  // bare 24h clock — but NOT when an AM/PM suffix follows (that suffixed token
  // already exists and a twin would corrupt departure/arrival selection)
  const bareTimeRe = /(?<![0-9:])(\d{1,2}):(\d{2})(?![0-9])(?!\s*(?:a\.?m\.?|p\.?m\.?))/gi;
  while ((m = bareTimeRe.exec(text)) !== null) {
    const h = parseInt(m[1], 10);
    const mm = parseInt(m[2], 10);
    if (h <= 23 && mm <= 59)
      push({ kind: "TIME", start: m.index, end: m.index + m[0].length, min: h * 60 + mm, bare: true });
  }
  const sabreTimeRe = /(?<![0-9A-Z])(\d{1,2})([0-5]\d)([AP])(?![0-9A-Za-z])/g;
  while ((m = sabreTimeRe.exec(text)) !== null) {
    const h = parseInt(m[1], 10);
    const mm = parseInt(m[2], 10);
    push({ kind: "TIME", start: m.index, end: m.index + m[0].length, min: timeToMin(h, mm, m[3] === "P") });
  }

  // 4-digit 24-hour military times: e.g. "BLR VTZ 0905 1045", "VTZ BLR 1735 1920", "BLR CDG 0145 0800"
  const militaryPairRe =
    /(?<=[A-Z]{3}[\s→\-]+[A-Z]{3}\s+)(0\d|1\d|2[0-3])([0-5]\d)\s*(?:[-–—\s]|to)\s*(0\d|1\d|2[0-3])([0-5]\d)(?:([+¥#])(\d))?/gi;
  while ((m = militaryPairRe.exec(text)) !== null) {
    const depH = parseInt(m[1], 10);
    const depM = parseInt(m[2], 10);
    const arrH = parseInt(m[3], 10);
    const arrM = parseInt(m[4], 10);
    const depStart = m.index;
    const depEnd = depStart + 4;
    push({ kind: "TIME", start: depStart, end: depEnd, min: depH * 60 + depM, bare: true });

    const arrStr = m[3] + m[4];
    const arrStart = m.index + m[0].indexOf(arrStr, 4);
    const arrEnd = arrStart + 4;
    push({ kind: "TIME", start: arrStart, end: arrEnd, min: arrH * 60 + arrM, bare: true });

    if (m[6]) {
      push({ kind: "DAYOFF", start: arrEnd, end: m.index + m[0].length, day: parseInt(m[6], 10) });
    }
  }

  const militarySingleRe =
    /(?<=(?:dep|departure|arr|arrival|depart|arrive)\s*[:：]?\s*)(0\d|1\d|2[0-3])([0-5]\d)(?![0-9])/gi;
  while ((m = militarySingleRe.exec(text)) !== null) {
    const h = parseInt(m[1], 10);
    const mm = parseInt(m[2], 10);
    push({ kind: "TIME", start: m.index, end: m.index + m[0].length, min: h * 60 + mm, bare: true });
  }

  /* city codes in parentheses */
  const cityRe = /\(([A-Z]{3})\)/g;
  while ((m = cityRe.exec(text)) !== null) {
    push({ kind: "CITYCODE", start: m.index, end: m.index + m[0].length, chain: [m[1]] });
  }

  /* route chains: JFK -> CAI, Newark (JFK) to Cairo (CAI) */
  for (const rc of extractRouteChains(text)) {
    push({ kind: "ROUTE", start: rc.start, end: rc.end, chain: rc.codes });
  }

  /* day offset markers: "(+1)", "AM+1", "9:20 AM+1", "arrival +1" */
  const dayoffRe = /(?:\barriv\w*[^A-Za-z0-9]{0,45}?|\b\d{1,2}:\d{2}\s*(?:[AP]\.?M\.?)?[^A-Za-z0-9]{0,20}?|[AP]\.?M\.?[^A-Za-z0-9]{0,20}?)\+\s?(\d)\b/gi;
  while ((m = dayoffRe.exec(text)) !== null) {
    const off = parseInt(m[1], 10);
    if (off === 1 || off === 2) push({ kind: "DAYOFF", start: m.index, end: m.index + m[0].length, offset: off as 1 | 2 });
  }
  const nextDayRe = /\b(?:next|following)\s+day\b/gi;
  while ((m = nextDayRe.exec(text)) !== null) {
    push({ kind: "DAYOFF", start: m.index, end: m.index + m[0].length, offset: 1 });
  }
  const plusOneRe = /\(\+(\d)\)\s*(?:day)?/g;
  while ((m = plusOneRe.exec(text)) !== null) {
    const off = parseInt(m[1], 10);
    if (off === 1 || off === 2) push({ kind: "DAYOFF", start: m.index, end: m.index + m[0].length, offset: off as 1 | 2 });
  }

  // Keep a printed cabin + letter together, even across line breaks. Do not
  // let a nearer, unrelated parenthetical in the block replace this letter.
  const cabinRe = new RegExp(`(?<![A-Z0-9-])${CABIN_NAME.source}(?![A-Za-z])(?:\\s*${ENCLOSED_CLASS.source})?`, "gi");
  while ((m = cabinRe.exec(text)) !== null) {
    push({
      kind: "CABIN", start: m.index, end: m.index + m[0].length,
      cabin: cabinFromName(m[1]), cls: (m[2] ?? m[3])?.toUpperCase(),
    });
  }

  /* Unlabelled letters in free text must be uppercase (not "passenger(s)"). */
  const classRe1 = new RegExp(ENCLOSED_CLASS.source, "g");
  while ((m = classRe1.exec(text)) !== null) {
    push({ kind: "CLASS", start: m.index, end: m.index + m[0].length, cls: m[1] ?? m[2] });
  }
  const classRe2 = new RegExp(LABELLED_CLASS.source, "gi");
  while ((m = classRe2.exec(text)) !== null) {
    push({ kind: "CLASS", start: m.index, end: m.index + m[0].length, cls: m[1].toUpperCase() });
  }
  const classRe3 = /\bclass\s*[:：]?\s*([A-Z])\b/gi;
  while ((m = classRe3.exec(text)) !== null) {
    const before = text.slice(Math.max(0, m.index - 60), m.index).toLowerCase();
    if (/(booking|fare|rbd|reservation|premium|business|economy|first|seat)/.test(before)) {
      push({ kind: "CLASS", start: m.index, end: m.index + m[0].length, cls: m[1].toUpperCase() });
    }
  }

  // GDS line style: "AF*3775 B 04DEC" or "AF 50 Z 03DEC" or "100 Y 15NOV"
  const gdsClassRe =
    /(?<=(?:[A-Z0-9]{2}[\s\*]+\d{1,4}|\b\d{1,4})\s+)([A-Z])(?=\s+\d{1,2}\s*(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)\b)/gi;
  while ((m = gdsClassRe.exec(text)) !== null) {
    push({ kind: "CLASS", start: m.index, end: m.index + m[0].length, cls: m[1].toUpperCase() });
  }

  /* elapsed durations */
  const elapsedRe1 =
    /(?<![A-Za-z0-9])(\d{1,2})\s+(?:hours?|hrs?|h)\b(?:\s+(\d{1,2})\s*(?:minutes?|mins?|m)\b)?/gi;
  while ((m = elapsedRe1.exec(text)) !== null) {
    const h = parseInt(m[1], 10);
    const mins = m[2] !== undefined ? parseInt(m[2], 10) : 0;
    if (h >= 1 && h <= 30 && mins <= 59)
      push({ kind: "ELAPSED", start: m.index, end: m.index + m[0].length, elapsed: h * 60 + mins });
  }
  const elapsedRe2 = /(?<![A-Za-z0-9])(\d{1,2})h\s*(\d{1,2})?m(?![a-z])/g;
  while ((m = elapsedRe2.exec(text)) !== null) {
    const h = parseInt(m[1], 10);
    const mins = m[2] !== undefined ? parseInt(m[2], 10) : 0;
    if (h >= 1 && h <= 30 && mins <= 59)
      push({ kind: "ELAPSED", start: m.index, end: m.index + m[0].length, elapsed: h * 60 + mins });
  }
  const elapsedRe3 = /(?<![A-Za-z0-9])(\d{1,2})\s+(?:minutes?|mins?)\b/gi;
  while ((m = elapsedRe3.exec(text)) !== null) {
    const mins = parseInt(m[1], 10);
    if (mins >= 30 && mins <= 1200) {
      // skip "50 min" that is the tail of "9 hr 50 min"
      const before = text.slice(Math.max(0, m.index - 30), m.index);
      if (/\d\s*(?:hours?|hrs?|h)\b/i.test(before)) continue;
      push({ kind: "ELAPSED", start: m.index, end: m.index + m[0].length, elapsed: mins });
    }
  }

  /* layover / change planes / stop */
  const layRe = /\b(lay\s*-?\s*over|layover|change\s*-?\s*planes|change\s+of\s+airports?|airport\s+change|connection|transfer)\b/gi;
  while ((m = layRe.exec(text)) !== null) {
    push({ kind: "LAYOVER", start: m.index, end: m.index + m[0].length });
  }
  const stopRe = /\bstops?\b|\bstopover\b/gi;
  while ((m = stopRe.exec(text)) !== null) {
    const before = text.slice(Math.max(0, m.index - 10), m.index);
    if (!/\bnon[\s-]*$/i.test(before)) {
      push({ kind: "STOP", start: m.index, end: m.index + m[0].length });
    }
  }

  /* direction headings */
  const dirNames = ["outbound", "inbound", "return", "departure", "going there", "coming back", "returning"];
  for (const d of dirNames) {
    const dirRe = new RegExp(`^[\\s\\d.·*]*${d.replace(/ /g, "\\s+")}[\\s:]*$`, "gim");
    while ((m = dirRe.exec(text)) !== null) {
      push({ kind: "DIR", start: m.index, end: m.index + m[0].length });
    }
  }

  return { toks, opbyRanges };
}

/** find chains of airport codes joined by arrows / "to" within one line */
function extractRouteChains(
  text: string
): Array<{ codes: string[]; start: number; end: number }> {
  const out: Array<{ codes: string[]; start: number; end: number }> = [];
  const lines = text.split("\n");
  let off = 0;
  for (const line of lines) {
    const lineStart = off;
    const codeToks: Array<{ code: string; start: number; end: number }> = [];
    const plain = /(?<![A-Za-z0-9])([A-Z]{3})(?![A-Za-z0-9])/g;
    let p: RegExpExecArray | null;
    while ((p = plain.exec(line)) !== null) {
      codeToks.push({ code: p[1], start: lineStart + p.index, end: lineStart + p.index + 3 });
    }
    const city = /\(([A-Z]{3})\)/g;
    while ((p = city.exec(line)) !== null) {
      codeToks.push({ code: p[1], start: lineStart + p.index, end: lineStart + p.index + 5 });
    }
    codeToks.sort((a, b) => a.start - b.start);
    const uniq: typeof codeToks = [];
    for (const c of codeToks) {
      const last = uniq[uniq.length - 1];
      if (last && c.start < last.end) continue;
      uniq.push(c);
    }
    off += line.length + 1; // always advance, even when the line has no codes
    if (uniq.length < 2) continue;
    // row style: "UA 929 ORD FRA 130P 400P" — adjacent codes with no arrow
    // belong to the flight on the same line. Only allowed when the line
    // itself contains a real flight (airline code/name + number).
    const lineCoreRe = /\b[A-Z0-9]{2,3}[\s\*]+\d{1,4}\b/;
    const hasCoreOnLine =
      lineCoreRe.test(line) &&
      (() => {
        const mm = /(?<![A-Za-z0-9])([A-Z0-9]{2})\)?(?:\*|\s*\*|\*\s*|[\s-])?(\d{1,4})(?![0-9])/.exec(line);
        if (mm && isAirlineCode(mm[1])) return true;
        return /(?:american\s+airlines|british\s+airways|united\s+airlines|delta\s+air\s+lines|egyptair|air\s+canada|air\s+serbia|qatar\s+airways|emirates|etihad|klm|air\s+france|lufthansa|turkish\s+airlines)\s*\d/i.test(line);
      })();
    let chain: string[] = [];
    let cStart = 0;
    let cEnd = 0;
    const flush = () => {
      if (chain.length >= 2) out.push({ codes: [...chain], start: cStart, end: cEnd });
      chain = [];
    };
    for (let i = 0; i < uniq.length; i++) {
      const cur = uniq[i];
      if (chain.length === 0) {
        chain = [cur.code];
        cStart = cur.start;
        cEnd = cur.end;
        continue;
      }
      const prevEnd = uniq[i - 1].end;
      const between = line.slice(prevEnd - lineStart, cur.start - lineStart);
      const arrow = /→|->|⇒|➔|>/.test(between);
      const wordTo = /\bto\b/i.test(between);
      const hyphen = /^\s*-\s*$/.test(between);
      const plainSpace = hasCoreOnLine && /^[\s(]*$/.test(between) && between.length <= 15;
      if (((arrow || wordTo || hyphen || plainSpace) && !/^\s*[()]*\s*$/.test(between)) || plainSpace) {
        chain.push(cur.code);
        cEnd = cur.end;
      } else {
        flush();
        chain = [cur.code];
        cStart = cur.start;
        cEnd = cur.end;
      }
    }
    flush();
  }
  return out;
}
