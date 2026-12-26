/**
 * Confirmed and learned airline booking class -> cabin mappings.
 *
 * Confirmed table: Standard, verified booking class letters for airlines.
 * Learned table: Answers taught by the user (persisted in localStorage).
 *
 * Rules:
 *  - A line with a class letter (e.g. Z on AF 191) is NEVER "cabin not stated".
 *  - Verified airline-specific mappings take priority; learned mappings fill unsupported pairs.
 *  - If the pair is not in confirmed or learned, prompt: "What cabin is <AIRLINE> class <LETTER>?"
 *  - Save the answer as a learned row: "<AIRLINE>: <LETTER> = <CABIN>".
 *  - Class letter is kept exactly as given; never replaced by a default letter.
 */
import type { Cabin } from "./types";

// Source notation shared by the text readers and the learned-itinerary guard.
export const CABIN_NAME = /\b(?:basic\s+)?(premium(?:\s+(?:economy|eco))?|economy|coach|business|first)(?:\s*class)?/i;
// Match exactly one letter, never an airport (CLT), duration (3h 20m), etc.
export const ENCLOSED_CLASS = /(?:\(\s*([A-Z])\s*\)|\[\s*([A-Z])\s*\])/i;
export const LABELLED_CLASS = /\b(?:(?:booking|fare|reservation|rbd)\s*class\s*[:：]?|rbd\s*[:：]?|class\s*[:：])\s*([A-Z])\b/i;

/** Map a label matched by CABIN_NAME. */
export function cabinFromName(name: string): Cabin {
  const w = name.toLowerCase();
  if (w === "first") return "FIRST";
  if (w === "business") return "BUSINESS";
  if (w.startsWith("premium economy")) return "PREMIUM ECONOMY";
  if (w.startsWith("premium")) return "PREMIUM";
  return "ECONOMY";
}

export const CONFIRMED_CABIN_CLASSES: Record<string, Record<string, Cabin>> = {
  // Air Canada P is a Business booking class (including the supplied AC 1643 itinerary).
  AC: {
    P: "BUSINESS",
  },
  // Emirates uses I and O in Business; O is not the global Economy default here.
  EK: {
    I: "BUSINESS",
    O: "BUSINESS",
  },
  // Lufthansa N and E are Premium Economy fare buckets in the supplied schedule.
  LH: {
    N: "PREMIUM ECONOMY",
    E: "PREMIUM ECONOMY",
  },
  // Qatar Airways P is a Business booking class for the supplied itinerary.
  QR: {
    P: "BUSINESS",
  },
  // British Airways confirmed booking classes (T, W, E, Z = World Traveller Plus / Premium Economy)
  BA: {
    F: "FIRST",
    A: "FIRST",
    J: "BUSINESS",
    C: "BUSINESS",
    D: "BUSINESS",
    R: "BUSINESS",
    I: "BUSINESS",
    W: "PREMIUM",
    E: "PREMIUM",
    T: "PREMIUM",
    Z: "PREMIUM",
    Y: "ECONOMY",
    B: "ECONOMY",
    H: "ECONOMY",
    K: "ECONOMY",
    M: "ECONOMY",
    L: "ECONOMY",
    V: "ECONOMY",
    S: "ECONOMY",
    N: "ECONOMY",
    Q: "ECONOMY",
    O: "ECONOMY",
    G: "ECONOMY",
  },
  // Air France confirmed booking classes.
  AF: {
    P: "FIRST",
    F: "FIRST",
    J: "BUSINESS",
    C: "BUSINESS",
    D: "BUSINESS",
    I: "BUSINESS",
    W: "PREMIUM",
    A: "PREMIUM",
    Y: "ECONOMY",
    B: "ECONOMY",
    M: "ECONOMY",
    U: "ECONOMY",
    K: "ECONOMY",
    H: "ECONOMY",
    L: "ECONOMY",
    Q: "ECONOMY",
    T: "ECONOMY",
    N: "ECONOMY",
    R: "ECONOMY",
    V: "ECONOMY",
    X: "ECONOMY",
    G: "ECONOMY",
  },
  // User-supplied JAL reference: X is treated as Business on the long-haul JL 9/10 pair.
  JL: {
    X: "BUSINESS",
  },
  // Global / industry-standard confirmed classes (Z is omitted)
  DEFAULT: {
    P: "FIRST",
    F: "FIRST",
    J: "BUSINESS",
    C: "BUSINESS",
    D: "BUSINESS",
    I: "BUSINESS",
    W: "PREMIUM",
    Y: "ECONOMY",
    B: "ECONOMY",
    M: "ECONOMY",
    H: "ECONOMY",
    Q: "ECONOMY",
    K: "ECONOMY",
    L: "ECONOMY",
    U: "ECONOMY",
    T: "ECONOMY",
    V: "ECONOMY",
    X: "ECONOMY",
    N: "ECONOMY",
    O: "ECONOMY",
    G: "ECONOMY",
    E: "ECONOMY",
  },
};

const LS_CLASSES = "el3asool.learned.classes.v1";

let memClasses = new Map<string, Cabin>();

function storage(): Storage | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) return window.localStorage;
  } catch {
    /* private mode / sandbox */
  }
  return null;
}

export function classKey(airline: string, letter: string): string {
  return `${(airline || "").toUpperCase().trim()}:${(letter || "").toUpperCase().trim()}`;
}

export function parseClassKey(key: string): { airline: string; letter: string } {
  const parts = key.split(":");
  return {
    airline: (parts[0] || "").trim(),
    letter: (parts[1] || "").trim(),
  };
}

export function getLearnedClasses(): Map<string, Cabin> {
  const s = storage();
  if (s) {
    try {
      const raw = s.getItem(LS_CLASSES);
      if (raw) {
        const obj = JSON.parse(raw) as Record<string, Cabin>;
        return new Map(Object.entries(obj));
      }
    } catch {
      /* ignore corrupted json */
    }
  }
  return memClasses;
}

export function saveLearnedClass(airline: string, letter: string, cabin: Cabin): void {
  const key = classKey(airline, letter);
  const map = getLearnedClasses();
  map.set(key, cabin);
  const s = storage();
  if (s) {
    try {
      s.setItem(LS_CLASSES, JSON.stringify(Object.fromEntries(map)));
    } catch {
      /* quota */
    }
  } else {
    memClasses = new Map(map);
  }
}

/** Classes from a backup only fill gaps: they carry no date to compare. */
export function importClasses(entries: [string, Cabin][]): void {
  const have = getLearnedClasses();
  for (const [key, cabin] of entries) {
    if (!have.has(key)) saveLearnedClass(parseClassKey(key).airline, parseClassKey(key).letter, cabin);
  }
}

export function removeLearnedClass(airline: string, letter: string): void {
  const key = classKey(airline, letter);
  const map = getLearnedClasses();
  map.delete(key);
  const s = storage();
  if (s) {
    try {
      s.setItem(LS_CLASSES, JSON.stringify(Object.fromEntries(map)));
    } catch {
      /* ignore */
    }
  } else {
    memClasses = new Map(map);
  }
}

export function clearLearnedClasses(): void {
  const s = storage();
  if (s) {
    try {
      s.removeItem(LS_CLASSES);
    } catch {
      /* ignore */
    }
  }
  memClasses = new Map();
}

/**
 * Returns the cabin for an airline + booking class letter if known in
 * the learned table or confirmed table; otherwise returns undefined.
 */
export function lookupCabinForClass(airline: string, letter: string): Cabin | undefined {
  if (!letter || letter.length !== 1) return undefined;
  const al = (airline || "").toUpperCase().trim();
  const cl = letter.toUpperCase().trim();

  // 1. Verified airline-specific mappings outrank browser learning. This prevents
  // a stale generic/global class guess from overriding carrier-specific facts.
  if (CONFIRMED_CABIN_CLASSES[al]?.[cl]) {
    return CONFIRMED_CABIN_CLASSES[al][cl];
  }

  // 2. Learned mappings fill pairs not covered by confirmed carrier data.
  const learned = getLearnedClasses().get(classKey(al, cl));
  if (learned) return learned;

  // 3. Confirmed global default table
  if (CONFIRMED_CABIN_CLASSES.DEFAULT?.[cl]) {
    return CONFIRMED_CABIN_CLASSES.DEFAULT[cl];
  }

  return undefined;
}

export function isClassConfirmedOrLearned(airline: string, letter: string): boolean {
  return lookupCabinForClass(airline, letter) !== undefined;
}

/** Provisional cabin to use for immediate rendering when the pair is unknown */
export function provisionalCabinFor(letter: string): Cabin {
  const cl = (letter || "").toUpperCase().trim();
  if (cl === "F" || cl === "P") return "FIRST";
  if (cl === "J" || cl === "C" || cl === "D" || cl === "I" || cl === "Z") return "BUSINESS";
  if (cl === "W" || cl === "A" || cl === "S") return "PREMIUM";
  return "ECONOMY";
}
