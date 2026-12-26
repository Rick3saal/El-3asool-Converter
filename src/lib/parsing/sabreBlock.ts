/** Reads finished Sabre itinerary blocks (the format this app itself outputs). */
import { Cabin } from "../types";
import { MON3, MONTHS } from "./text";
import { cleanOperator } from "./tokens";

/* ---------------- Sabre-format fast path ---------------- */

interface FastSeg {
  airline: string;
  numberRaw: number;
  day: number;
  month: number;
  origin: string;
  dest: string;
  dep: number;
  arr: number;
  arrDay: 0 | 1 | 2;
  equip: string;
  elapsed: number;
  cabin: Cabin;
}

function parseSabreTime(digits: string, suffix: string): number {
  const h = parseInt(digits.slice(0, -2), 10) || 0;
  const m = parseInt(digits.slice(-2), 10) || 0;
  const hh = h % 12;
  return (suffix === "P" ? hh + 12 : hh) * 60 + m;
}

export function parseSabreBlock(text: string): {
  segs: FastSeg[];
  classes: Map<number, string>;
  opby: Map<number, string>;
} | null {
  const lines = text.split("\n");
  const segs: FastSeg[] = [];
  const classes = new Map<number, string>();
  const opby = new Map<number, string>();
  let anyMain = false;
  let lastSeg = 0;
  const mainRe = new RegExp(
    `^\\s*(?:\\d+\\s+)?([A-Z]{2})\\s+(\\d{1,4})\\s+(\\d{1,2})(${MON3})\\s+([A-Z]{3})\\s+([A-Z]{3})\\s+(\\d{1,4})([AP])\\s+(\\d{1,4})([AP])(?:¥([12]))?\\s+(\\S+)\\s+(\\d{1,2})\\.(\\d{2})\\s+0\\s+N\\s+CABIN-(FIRST|BUSINESS|PREMIUM(?: ECONOMY)?|ECONOMY)\\s*$`,
    "i"
  );
  const addRe = new RegExp(
    `^\\s*(\\d+)\\s+([A-Z]{2})\\s+(\\d{1,4})([A-Z])\\s+(\\d{1,2})(${MON3})\\s*$`,
    "i"
  );
  const opbyLineRe = /^\s*\*?\s*([A-Z]{3})-([A-Z]{3})\s+OPERATED\s+BY\s+(.+?)\s*$/i;
  for (const line of lines) {
    const mm = mainRe.exec(line);
    if (mm) {
      anyMain = true;
      segs.push({
        airline: mm[1].toUpperCase(),
        numberRaw: parseInt(mm[2], 10),
        day: parseInt(mm[3], 10),
        month: MONTHS[mm[4].toLowerCase()],
        origin: mm[5],
        dest: mm[6],
        dep: parseSabreTime(mm[7], mm[8]),
        arr: parseSabreTime(mm[9], mm[10]),
        arrDay: mm[11] ? (parseInt(mm[11], 10) as 0 | 1 | 2) : 0,
        equip: mm[12].toUpperCase(),
        elapsed: parseInt(mm[13], 10) * 60 + parseInt(mm[14], 10),
        cabin: mm[15].toUpperCase() as Cabin,
      });
      lastSeg = segs.length;
      continue;
    }
    const am = addRe.exec(line);
    if (am) {
      classes.set(parseInt(am[1], 10), am[4].toUpperCase());
      continue;
    }
    const ob = opbyLineRe.exec(line);
    if (ob && lastSeg > 0) {
      const op = cleanOperator(ob[3]);
      if (op) opby.set(lastSeg, op);
    }
  }
  if (!anyMain || segs.length === 0) return null;
  return { segs, classes, opby };
}
