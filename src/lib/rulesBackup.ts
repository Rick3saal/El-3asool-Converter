/** Save every learned rule to one file, and load such a file back. */
import { importClasses, getLearnedClasses } from "./cabinClasses";
import { exportRules, mergeRules, type RuleSet } from "./learning";
import type { Cabin } from "./types";

const APP = "el3asool-converter-rules";
const CABINS: Record<Cabin, true> = { ECONOMY: true, PREMIUM: true, "PREMIUM ECONOMY": true, BUSINESS: true, FIRST: true };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (o: Obj, ...keys: string[]) => keys.every((k) => typeof o[k] === "string" && o[k] !== "");
const number = (o: Obj, ...keys: string[]) => keys.every((k) => Number.isFinite(o[k]));
/** Fields that may be absent, but must have the right type when they are there. */
const optional = (o: Obj, type: "string" | "number", ...keys: string[]) =>
  keys.every((k) => o[k] === undefined || (type === "number" ? Number.isFinite(o[k]) : typeof o[k] === "string"));
const cabin = (v: unknown, required = false) => (v === undefined ? !required : Object.keys(CABINS).includes(v as string));
const direction = (v: unknown, required = false) => (v === undefined ? !required : v === "OUT" || v === "IN");

const flightFields = (o: Obj) =>
  optional(o, "string", "origin", "dest", "equip", "equipRaw", "bookingClass", "operatedBy") &&
  optional(o, "number", "dep", "arr", "arrDay", "elapsed") &&
  cabin(o.cabin) &&
  direction(o.direction);

const rawFlight = (v: unknown) =>
  isObj(v) && text(v, "airline", "number") && flightFields(v) &&
  (v.date === undefined || (isObj(v.date) && number(v.date, "day", "month")));

const valid = {
  itineraries: (o: Obj) =>
    text(o, "id", "normalizedKey") && ["skeletonKey", "summary", "originalSnippet"].every((k) => typeof o[k] === "string") &&
    number(o, "updatedAt") && Array.isArray(o.flights) && o.flights.length > 0 && o.flights.every(rawFlight),
  flights: (o: Obj) =>
    text(o, "airline", "num", "origin", "dest", "airlineOverride", "numOverride", "equip") && typeof o.bookingClass === "string" &&
    number(o, "elapsed", "arrDay", "updatedAt") && flightFields(o) && cabin(o.cabin, true) && direction(o.direction, true),
  aircraft: (o: Obj) => text(o, "phrase", "equip") && number(o, "updatedAt"),
  knowledge: (o: Obj) => text(o, "airline", "number") && number(o, "updatedAt") && flightFields(o),
};

export function createBackup(now = new Date()): { name: string; content: string } {
  const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
  return {
    name: `el3asool-rules-${day}.json`,
    content: JSON.stringify({ app: APP, version: 1, ...exportRules(), classes: Object.fromEntries(getLearnedClasses()) }),
  };
}

/**
 * Add the rules of a backup to the ones already here. Nothing is deleted, and
 * where both have the same rule the newer one stays.
 */
export function restoreBackup(content: string): { added: number; skipped: number } {
  let data: unknown;
  try {
    data = JSON.parse(content);
  } catch {
    data = null;
  }
  if (!isObj(data) || data.app !== APP) throw new Error("This is not a rules backup from this tool. Nothing was changed.");
  if (data.version !== 1) throw new Error("This backup comes from a newer version of the tool. Refresh the page and try again.");

  let skipped = 0;
  const pick = (key: keyof typeof valid): Obj[] => {
    const list = Array.isArray((data as Obj)[key]) ? ((data as Obj)[key] as unknown[]) : [];
    const good = list.filter((v): v is Obj => isObj(v) && valid[key](v));
    skipped += list.length - good.length;
    return good;
  };
  const rules = {
    itineraries: pick("itineraries"), flights: pick("flights"), aircraft: pick("aircraft"), knowledge: pick("knowledge"),
  } as unknown as RuleSet;
  const classes = Object.entries(isObj(data.classes) ? data.classes : {})
    .filter((e): e is [string, Cabin] => /^[A-Z0-9]{2}:[A-Z]$/.test(e[0]) && cabin(e[1], true));

  const added = mergeRules(rules);
  if (added === null) throw new Error("This browser has no room for these rules. Nothing was changed.");
  importClasses(classes);
  return { added, skipped };
}
