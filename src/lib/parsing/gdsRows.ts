import { isAirlineCode } from "../airlines";
import { inferLocalArrivalDayOffset } from "../airports";
import { dateGapDays } from "../dates";
import { ParsedDate, RawFlight } from "../types";
import { repairConnectedAirportOcr } from "./airportRepair";
import { splitDirections } from "./directions";
import { timeToMin } from "./text";
import { cleanOperator } from "./tokens";

/* ---------------- compact GDS sell-line rows ---------------- */

const GDS_MONTH_NUM: Record<string, number> = {
  JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6,
  JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12,
};

function parseCompactGdsDate(raw: string): ParsedDate | undefined {
  const m = /^(\d{1,2})(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)$/i.exec(raw);
  if (!m) return undefined;
  const day = Number(m[1]);
  const month = GDS_MONTH_NUM[m[2].toUpperCase()];
  if (!month || day < 1 || day > 31) return undefined;
  return { day, month, raw: `${String(day).padStart(2, "0")}${m[2].toUpperCase()}` };
}

function parseCompactGdsTime(raw: string): number | undefined {
  const m = /^(\d{1,2})(\d{2})([APN])$/i.exec(raw);
  if (!m) return undefined;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  const marker = m[3].toUpperCase();
  // Sabre uses N for midnight; 1200N is 00:00 on the following day.
  if (marker === "N") return hour === 12 && minute === 0 ? 0 : undefined;
  if (hour < 1 || hour > 12 || minute > 59) return undefined;
  return timeToMin(hour, minute, marker === "P");
}

/**
 * Parse Sabre sell rows that combine the flight/RBD and airport pair, e.g.
 * "DL389Z 03DEC Q DTWPVG SS1 1005A 315P 04DEC". Keeping this as a local
 * path protects the printed booking class and lets route/date sequence drive
 * the direction split rather than asking AI to reconstruct these fields.
 */
export function parseCompactGdsRows(text: string): RawFlight[] | null {
  const sourceLines = text.split("\n");
  // Some GDS exports print a partner/carrier qualifier between the marketing
  // carrier and its number: "DL /AF 8739" / "AF /6E 6470". The first code is
  // still the marketing carrier used for the sell entry.
  const isCompactRowStart = (line: string) =>
    /^\s*\d+\s+[A-Z0-9]{2}\s*(?:\/\s*[A-Z0-9]{2})?\s*\*?\s*\d{1,4}/i.test(line);
  const candidateLines = sourceLines.filter(isCompactRowStart);
  if (candidateLines.length === 0) return null;
  // A single row is still authoritative when it has an explicit GDS sell
  // status. Require the row parser to validate the complete route/date/times
  // before accepting it, so ordinary text cannot be mistaken for a sell.
  if (
    candidateLines.length === 1 &&
    !(/\b(?:SS|HK|NN|UC)\d+\b/i.test(candidateLines[0]) || /\b\d+\s*\/E\b/i.test(candidateLines[0]))
  ) return null;

  const rowRe = /^\s*\d+\s+([A-Z0-9]{2})\s*(?:\/\s*[A-Z0-9]{2})?\s*\*?\s*(\d{1,4})\s*([A-Z])?\s+(\d{1,2}(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC))\s+(?:[A-Z]\s+)?([A-Z]{3})\s*([A-Z]{3})\*?\s*(?:(?:SS|HK|NN|UC)\d+\s*)?(\d{3,4}[AP])\s+(\d{3,4}[APN])(?:¥([12]))?(?:\s+(\d{1,2}(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)))?(?:\s+([A-Z0-9]{2,3})\s+\d+\s*\/E\b)?/i;
  const raw: RawFlight[] = [];
  for (const line of candidateLines) {
    const m = rowRe.exec(line);
    if (!m || !isAirlineCode(m[1])) return null;
    const date = parseCompactGdsDate(m[4].toUpperCase());
    const dep = parseCompactGdsTime(m[7].toUpperCase());
    const arr = parseCompactGdsTime(m[8].toUpperCase());
    if (!date || dep === undefined || arr === undefined) return null;
    const origin = m[5].toUpperCase();
    const dest = m[6].toUpperCase();
    const arrDayMarker = m[9] ? Number(m[9]) : undefined;
    const arrivalDate = m[10] ? parseCompactGdsDate(m[10].toUpperCase()) : undefined;
    const explicitGap = arrivalDate ? dateGapDays(date, arrivalDate) : null;
    const arrDay = arrDayMarker === 1 || arrDayMarker === 2
      ? arrDayMarker as 1 | 2
      : explicitGap !== null && explicitGap >= 0 && explicitGap <= 2
        ? explicitGap as 0 | 1 | 2
        : inferLocalArrivalDayOffset(origin, dest, dep, arr, date.month);
    raw.push({
      airline: m[1].toUpperCase(),
      number: String(Number(m[2])),
      origin,
      dest,
      date,
      dateExplicit: true,
      dep,
      arr,
      arrTimeMarker: m[8].toUpperCase().endsWith("N") ? "N" : undefined,
      arrDay,
      arrDayExplicit: arrDayMarker === 1 || arrDayMarker === 2 || explicitGap !== null,
      bookingClass: m[3]?.toUpperCase(),
      equip: m[11]?.toUpperCase(),
      elapsedExplicit: false,
      order: raw.length,
    });
  }
  if (raw.length !== candidateLines.length) return null;

  // In compact Sabre exports the explicit operating carrier is often on the
  // immediately following line. Attach it only to the preceding flight row;
  // never inherit it across another flight.
  let rowIndex = -1;
  for (const line of sourceLines) {
    if (isCompactRowStart(line)) {
      rowIndex++;
      continue;
    }
    const opby = /^\s*OPERATED\s+BY\s+(.+?)\s*$/i.exec(line);
    if (rowIndex >= 0 && opby) {
      const operator = cleanOperator(opby[1]);
      if (operator) {
        raw[rowIndex].operatedBy = /^INDIGO\/INTERGLOBE AVIATION LTD DBA$/i.test(operator)
          ? "INDIGO"
          : operator;
      }
    }
  }

  repairConnectedAirportOcr(raw);
  const { out, inn } = splitDirections(raw);
  const flights = [...out, ...inn];
  flights.forEach((flight, index) => {
    flight.direction = index < out.length ? "OUT" : "IN";
    flight.order = index;
  });
  return flights;
}
