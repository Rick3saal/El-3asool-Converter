/* Shared types for the El 3asool Sabre converter */

export type Cabin = "FIRST" | "BUSINESS" | "PREMIUM" | "PREMIUM ECONOMY" | "ECONOMY";

export interface ParsedDate {
  day: number; // 1-31
  month: number; // 1-12
  year?: number;
}

export type Direction = "OUT" | "IN";

export interface RawFlight {
  /** Marketing carrier IATA code, e.g. MS */
  airline: string;
  /** Raw flight number digits as found, e.g. "85" */
  number: string;
  origin?: string;
  dest?: string;
  date?: ParsedDate;
  /** Explicit local arrival date when printed separately from the departure date. */
  arrivalDate?: ParsedDate;
  /** true when the source printed a departure date for THIS leg (not inherited
   *  from a journey heading). A printed date is never second-guessed. */
  dateExplicit?: boolean;
  /** departure minutes since midnight (local) */
  dep?: number;
  /** arrival minutes since midnight (local) */
  arr?: number;
  /** Preserve Sabre's explicit N (midnight) notation when present. */
  arrTimeMarker?: "N";
  /** explicit day offset markers from source (+1/+2/next day) or time-based */
  arrDay: 0 | 1 | 2;
  /** true when a printed +1/¥1/arrival date explicitly supplied this offset */
  arrDayExplicit?: boolean;
  cabin?: Cabin;
  /** explicit booking class from source, e.g. "D" */
  bookingClass?: string;
  /** whether the flight had a "*" codeshare flag in the source */
  hasStarFlag?: boolean;
  /** Sabre equipment code, e.g. 789 */
  equip?: string;
  /** raw aircraft text as printed in the source (for self-learning) */
  equipRaw?: string;
  /** elapsed minutes */
  elapsed?: number;
  /** explicit duration found in source */
  elapsedExplicit?: boolean;
  /** operating carrier display name, e.g. AIR CANADA EXPRESS - JAZZ */
  operatedBy?: string;
  /** the route or a time was not in the text but remembered from an earlier trip */
  fromMemory?: boolean;
  /** reading order index */
  order: number;
  /** set true when merged from a technical stop */
  merged?: boolean;
  /** when a same-number pair was kept separate because of a layover */
  layover?: boolean;
  direction?: Direction;
  /** Optional direction hint populated by the parser when the source text has
   *  explicit section headings ("X to Y on <date>", "Return", ...). Used by
   *  splitDirections as the primary split signal when present. */
  directionHint?: Direction;
}

/** A fully resolved, sellable Sabre segment */
export interface Segment {
  airline: string;
  /** flight number as displayed (2-digit numbers padded to 3) */
  num: string;
  date: ParsedDate;
  origin: string;
  dest: string;
  dep: number;
  arr: number;
  arrTimeMarker?: "N";
  arrDay: 0 | 1 | 2;
  equip: string;
  /** raw aircraft text as printed in the source (for self-learning) */
  equipRaw?: string;
  elapsed: number;
  cabin: Cabin;
  bookingClass: string;
  hasStarFlag?: boolean;
  operatedBy?: string;
  direction: Direction;
  /**
   * Fields the pasted SOURCE stated explicitly. Learned/AI memory must never
   * overwrite these: the text in front of the user always wins over anything
   * remembered from an earlier (possibly wrong) AI read.
   */
  sourceStated?: SourceStated;
}

/** Which segment fields were taken verbatim from the pasted itinerary. */
export interface SourceStated {
  cabin?: boolean;
  bookingClass?: boolean;
  equip?: boolean;
  operatedBy?: boolean;
  elapsed?: boolean;
}

export type IssueLevel = "error" | "warn" | "info";

export interface Issue {
  level: IssueLevel;
  text: string;
}

export interface UnknownClassQuestion {
  airline: string;
  classLetter: string;
  flightLabel: string;
}

export interface ConverterResult {
  itinerary: string; // main itinerary + <--additional-->
  outbound: string; // NN1 chains
  inbound: string; // NN1 chains
  individual: string; // GK1 per segment
  segments: Segment[];
  issues: Issue[];
  hasOutput: boolean;
  missingCabinFlights: string[]; // flights with no class letter and no cabin
  unknownClassQuestions: UnknownClassQuestion[]; // flights with a class letter not in confirmed/learned table
  failedOperatorFlights: string[]; // flights with "*" flag where operator lookup failed
  failedEquipmentFlights: string[]; // flights where equipment lookup failed ("---")
}
