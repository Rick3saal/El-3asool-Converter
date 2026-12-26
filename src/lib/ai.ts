/**
 * AI-assisted itinerary extraction.
 *
 * The local deterministic parser stays the primary path (fast, offline, exact).
 * For itineraries in unfamiliar layouts the user can enable AI Assist: the raw
 * text (or OCR text from a screenshot) is sent to a vision/LLM provider with a
 * strict extraction prompt, and the structured result is fed through the SAME
 * Sabre converter — so the output format never changes.
 *
 * The user supplies their own API key, stored only in this browser.
 */
import { withoutGuessedDuration } from "./airports";
import type { Cabin, ConverterResult, RawFlight } from "./types";
import { timeToMinutes } from "./aiTime";
import { redactPersonalDetails } from "./redact";
import { findAircraftTokens, parseExplicitAircraftString } from "./aircraft";

export type AiProvider = "gemini" | "openai" | "custom";

export interface AiSettings {
  enabled: boolean;
  provider: AiProvider;
  apiKey: string;
  model: string;
  baseUrl: string; // for "custom" (OpenAI-compatible)
  /** optional comma/newline separated extra models tried when the first is unavailable */
  fallbackModels?: string;
  /** Fill missing aircraft (equipment "---") & resolve unknown booking-class
   *  letters online — Gemini + Google Search. */
  searchOnline: boolean;
}

export const DEFAULT_AI_SETTINGS: AiSettings = {
  enabled: false,
  provider: "gemini",
  apiKey: "",
  model: "gemini-3.6-flash",
  baseUrl: "",
  fallbackModels: "",
  searchOnline: true,
};

export function defaultModelFor(provider: AiProvider): string {
  if (provider === "openai") return "gpt-4o-mini";
  if (provider === "custom") return "gpt-4o-mini";
  return "gemini-3.6-flash";
}

/** Suggested models for the picker (all 1M-token context on Gemini).
 *  gemini-2.5-flash / gemini-2.5-pro are intentionally omitted: they 404 for
 *  new API keys. */
export const GEMINI_MODEL_SUGGESTIONS = [
  "gemini-3.6-flash",
  "gemini-3.8-flash",
  "gemini-helium",
  "gemini-3.5-flash-lite",
];

/** Gemini models that support the Google Search grounding tool (paid keys only). */
const GROUNDING_MODELS = new Set([
  "gemini-helium",
  "gemini-3.8-flash",
  "gemini-3.7-flash",
  "gemini-3.6-flash",
  "gemini-3.5-flash",
  "gemini-3.5-flash-lite",
]);

/** Built-in fallback chain used when the configured model is unavailable. */
export function builtInFallbackModels(provider: AiProvider): string[] {
  if (provider === "gemini") {
    // Try the current picker-supported generation before older aliases. A stale
    // saved model can return 404 even though a newer model is available to the
    // same key; model-not-found responses skip directly to the next candidate.
    return [
      "gemini-3.8-flash",
      "gemini-3.6-flash",
      "gemini-3.5-flash-lite",
      "gemini-helium",
      "gemini-3.7-flash",
      "gemini-flash-latest",
    ];
  }
  if (provider === "openai") return ["gpt-4o-mini", "gpt-4o"];
  return [];
}

/** Ordered, de-duplicated list of models to try: configured first, then fallbacks. */
export function modelChain(s: AiSettings): string[] {
  const user = (s.fallbackModels ?? "")
    .split(/[,\n]/)
    .map((m) => m.trim())
    .filter(Boolean);
  const chain = [s.model || defaultModelFor(s.provider), ...user, ...builtInFallbackModels(s.provider)];
  const seen = new Set<string>();
  return chain.filter((m) => m && !seen.has(m) && (seen.add(m), true));
}

/* ------------------------------------------------------------------ */
/* transient API error handling (HTTP 503 & friends)                   */
/* ------------------------------------------------------------------ */

/**
 * An AI provider failure. `transient` marks overload/rate-limit/network
 * conditions (503 UNAVAILABLE, 429, 5xx, connection drops) that say nothing
 * about the itinerary itself and must never be reported as a parsing error.
 */
export class AiError extends Error {
  readonly status?: number;
  readonly transient: boolean;
  readonly timedOut: boolean;
  readonly model?: string;
  /** true when the key/permissions are wrong — retrying other models is pointless */
  readonly fatal: boolean;
  /** seconds requested by the provider's Retry-After header, when present */
  readonly retryAfterSec?: number;

  constructor(
    message: string,
    opts: {
      status?: number;
      transient?: boolean;
      model?: string;
      fatal?: boolean;
      retryAfterSec?: number;
      timedOut?: boolean;
    } = {}
  ) {
    super(message);
    this.name = "AiError";
    this.status = opts.status;
    this.transient = opts.transient ?? false;
    this.timedOut = opts.timedOut ?? false;
    this.model = opts.model;
    this.fatal = opts.fatal ?? false;
    this.retryAfterSec = opts.retryAfterSec;
  }
}

/** Overloaded / rate-limited / temporarily broken — safe and useful to retry. */
/**
 * Should AI Assist run on its own for a result the local parser produced?
 *
 * The deterministic parser stays the first and authoritative pass; AI is only
 * a *fallback* for the situations the local rules genuinely cannot finish,
 * which the converter already reports on its result:
 *
 *   - equipment came back as "---"        (failedEquipmentFlights)
 *   - a "*" code-share flight with no operator resolved (failedOperatorFlights)
 *   - a booking-class letter that is neither confirmed nor learned
 *     (unknownClassQuestions)
 *
 * Pure and side-effect free, so the UI and the test suites share one rule.
 */
export function shouldAutoRunAi(result: ConverterResult | null | undefined): boolean {
  if (!result) return false;
  return (
    result.failedEquipmentFlights.length > 0 ||
    result.failedOperatorFlights.length > 0 ||
    result.unknownClassQuestions.length > 0
  );
}

export function isTransientStatus(status: number): boolean {
  return status === 408 || status === 409 || status === 425 || status === 429 || status >= 500;
}

/** Wrong key or no access — retrying (any model) cannot help. */
function isFatalStatus(status: number): boolean {
  return status === 401 || status === 403;
}

/** Model missing/unsupported for this key — skip to the next model in the chain. */
function isModelUnavailableStatus(status: number): boolean {
  // A 404 identifies an unavailable model and can be skipped automatically.
  return status === 404;
}

/** Some Gemini IDs (notably TTS models) exist but cannot produce text JSON. */
function isTextResponseUnsupported(error: AiError): boolean {
  return error.status === 400 && /response modalities[\s\S]*(?:not supported|accepts the following)/i.test(error.message);
}

export interface AiAttemptInfo {
  model: string;
  attempt: number;
  status?: number;
  willRetryInMs?: number;
  message: string;
}

// These models think before they answer; 12 seconds cut long itineraries off.
export const AI_REQUEST_TIMEOUT_MS = 25_000;
export const AI_TOTAL_TIMEOUT_MS = 75_000;

/** A screenshot, sent as it is. */
export interface AiImage {
  mimeType: string;
  /** base64, without the data: prefix */
  data: string;
}

export interface AiRunOptions {
  /** max attempts per model (default 3) */
  attemptsPerModel?: number;
  /** base backoff delay in ms (default 700) */
  baseDelayMs?: number;
  /** per HTTP request deadline (default 25 seconds) */
  requestTimeoutMs?: number;
  /** total extraction deadline across retries/models (default 75 seconds) */
  totalTimeoutMs?: number;
  /** progress/telemetry hook — lets the UI say "retrying…" instead of showing a raw 503 */
  onAttempt?: (info: AiAttemptInfo) => void;
  /** let Gemini use Google Search; slower, and refused on free keys */
  search?: boolean;
  /** read this picture instead of text */
  image?: AiImage;
  /** flights the model saw but could not fully identify */
  onUnidentified?: (labels: string[]) => void;
  /** ask this model first: it answered last time */
  startModel?: string;
  /** told which model gave the flights */
  onWorked?: (model: string) => void;
  /** true once nobody waits for the answer: no further model is asked */
  cancelled?: () => boolean;
  /** injectable sleep (tests) */
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function retrySleep(ms: number, sleep: (duration: number) => Promise<void>, signal: AbortSignal): Promise<void> {
  if (signal.aborted) throw new AiError("AI request exceeded its time limit.", { transient: true, timedOut: true });
  if (sleep !== defaultSleep) {
    await sleep(ms);
    if (signal.aborted) throw new AiError("AI request exceeded its time limit.", { transient: true, timedOut: true });
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      reject(new AiError("AI request exceeded its time limit.", { transient: true, timedOut: true }));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/** Exponential backoff with jitter, honouring a Retry-After header when present. */
export function backoffDelay(attempt: number, base: number, retryAfterSec?: number): number {
  if (retryAfterSec !== undefined && retryAfterSec > 0) return Math.min(retryAfterSec * 1000, 20000);
  const exp = base * Math.pow(2, attempt - 1);
  return Math.min(Math.round(exp + Math.random() * base), 20000);
}

function parseRetryAfter(res: Response): number | undefined {
  const h = res.headers?.get?.("retry-after");
  if (!h) return undefined;
  const n = Number(h);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

const SYSTEM_PROMPT = `You are a flight-itinerary extraction engine for a Sabre GDS converter.
Read the ENTIRE text and return ONLY the real flights as JSON.

Rules:
- ONE real flight = one object. NEVER create an object for an aircraft type,
  airline logo, price, duration, layover text, or generic website UI.
- First identify every trip-summary heading and every flight's own leg row.
  A summary such as "Myrtle Beach (MYR) to Delhi (DEL)" is a hard start/end
  constraint for that journey: the first leg must start at MYR and the last
  leg must end at DEL. A heading such as "Colombo (CMB) to Myrtle Beach (MYR)"
  defines the return journey. Do not substitute a nearby intermediate airport
  for a heading endpoint.
- A search-result headline such as "Bangalore (BLR) to Miami (MIA)" is only the
  overall journey, NOT a direct flight, when the details list BLR→ZRH and
  ZRH→MIA. Preserve each physical leg separately. Within each headed journey,
  order legs by their connecting airports (the next leg departs where the prior
  leg arrives), even if OCR/layout reading order placed a row elsewhere. For
  example, CMB→BLR must precede BLR→FRA, then FRA→EWR, then EWR→MYR. Keep the
  outbound and return journeys separate and preserve each leg's printed route.
- Airline labels and times are separate fields: text like "Swiss 4:50 AM" or
  OCR-compact "Swiss 450AM" means carrier Swiss followed by a clock, NOT flight
  LX 4 or LX 450. A number is a flight number only when printed as a flight
  identifier, not when it is part of a clock, date, price, duration, or UI counter.
- Assign departure/arrival clocks only from that leg's own detail row. Journey-
  summary clocks (including a return summary shown between outbound and return
  legs) must never be borrowed as an adjacent flight's arrival or departure.
- When a card shows multiple route rows but omits flight numbers, use reliable
  airline/route/time schedule knowledge to identify each flight when the match
  is unambiguous. Do not make up a number if it cannot be identified reliably.
- "Aircraft" describes the flight's equipment — it is NOT a separate flight.
- Use the MARKETING carrier's IATA code (e.g. American Airlines=AA, Air Serbia=JU,
  British Airways=BA, Egyptair=MS, Swiss=LX, Jetstar Japan=GK, JAL=JL). If the
  source uses a carrier name or unfamiliar shorthand (such as "THAI"), resolve
  the marketing carrier's two-letter IATA code. When Google Search is available,
  verify unfamiliar carrier names/codes against the airline's official site or
  another reliable aviation source; never mistake the operating carrier for the
  marketing carrier on a codeshare.
- If only a booking-class letter is printed, preserve the letter exactly. When
  Google Search is available, check that airline's own fare/class chart to map
  it to FIRST, BUSINESS, PREMIUM, or ECONOMY; do not use a generic global mapping.
- Airports are exactly 3-letter IATA codes. Keep them EXACT (JFK≠EWR, HND≠NRT).
  If a segment is labelled "Change of airport", the next segment departs from the
  NEW airport (e.g. Osaka ITM→KIX means the following flight leaves KIX).
- For "Layover in X" / "Change planes in X" the connection is a separate flight
  (separate object). A technical stop where the SAME flight number continues is
  ONE object using the true origin and final destination.
- Times are 24-hour "HH:MM" LOCAL. If only 12-hour is shown, convert it.
- arrivalDayOffset: 0 same day, 1 next day (+1), 2 two days later.
- date is each flight's OWN DEPARTURE date. A card often prints one date for the
  whole journey ("LAX → BOM / Wed, Mar 17") — after a leg that lands the next
  day ("Arrives Thu, Mar 18"), the connecting flight departs on THAT later date
  (Mar 18), not on the heading date. A connection can never depart before the
  flight it connects from has landed. If the source prints an "Arrives <date>"
  for a leg, date + arrivalDayOffset must equal that printed arrival date.
- cabin is one of FIRST, BUSINESS, PREMIUM ECONOMY, PREMIUM, ECONOMY. Preserve
  the distinct PREMIUM ECONOMY label when printed; do not shorten it to PREMIUM.
  bookingClass is the single
  letter if the source states one (e.g. "Business (P)" -> "P"), else "".
- operatedBy: the operator name exactly as printed if the source says
  "Operated by X" (keep the whole name, e.g. "SKYWEST DBA UNITED EXPRESS"), else "".
- Preserve source order; it is usually outbound flights first, then the return.
- Do NOT guess. When Google Search is available, verify a missing aircraft
  against a date/route-specific schedule source, and verify airline codes and
  booking-class cabins using authoritative airline/aviation sources. If sources
  do not support a reliable answer, leave the field blank. A well-established,
  unambiguous flight number or aircraft may be resolved from schedule knowledge
  using the leg's carrier, route and local departure time; do this rather than
  returning a misleading headline flight.
  Leave truly unavailable fields blank/null. Booking class is fare-specific:
  copy it only when the source states the letter; never derive it from cabin.

- durationMinutes: the flight's OWN block/elapsed time in MINUTES. Use the
  duration adjacent to that leg (e.g. "(1h 27m)" -> 87, "(13h 20m)" -> 800,
  "3h 0m" -> 180). NEVER use total journey duration or a layover/connection
  duration ("Layover in ZRH (2h 0m)") — those do not belong to a flight. If the
  flight itself shows no duration, use null.
- aircraft: copy the aircraft text EXACTLY as printed (e.g. "Embraer ERJ-145",
  "Airbus A321neo", "Boeing 737 MAX 9 Passenger"). If it is absent, resolve it
  only from reliable, leg-specific schedule knowledge; otherwise use null.

Return JSON of this exact shape:
{"flights":[{
  "airline":"LX","flightNumber":"23","origin":"JFK","destination":"GVA",
  "date":{"day":9,"month":11},"departure":"19:35","arrival":"09:20",
  "arrivalDayOffset":1,"aircraft":"Airbus A330-300","durationMinutes":465,
  "cabin":"BUSINESS","bookingClass":"P","operatedBy":"SWISS"
}]}
Output JSON only, no prose.`;

export interface AiFlightJson {
  airline?: string;
  flightNumber?: string | number;
  origin?: string;
  destination?: string;
  date?: { day?: number; month?: number } | string;
  departure?: string;
  arrival?: string;
  arrivalDayOffset?: number;
  aircraft?: string;
  cabin?: string;
  bookingClass?: string;
  operatedBy?: string;
  /** the flight's own block time in minutes (never a layover duration) */
  durationMinutes?: number | string | null;
  /** tolerated aliases some models emit instead of durationMinutes */
  duration?: number | string | null;
  elapsedMinutes?: number | string | null;
}

/** Accept 465, "465", "7h 45m", "7:45", "7h", "45m" -> minutes */
function parseDurationField(v: unknown): number | undefined {
  if (v === null || v === undefined || v === "") return undefined;
  if (typeof v === "number" && Number.isFinite(v) && v > 0) return Math.round(v);
  const s = String(v).trim();
  if (!s) return undefined;
  if (/^\d+$/.test(s)) {
    const n = parseInt(s, 10);
    return n > 0 ? n : undefined;
  }
  const hm = /^(\d{1,2})\s*[h:]\s*(\d{1,2})?\s*m?$/i.exec(s);
  if (hm) {
    const h = parseInt(hm[1], 10);
    const mm = hm[2] ? parseInt(hm[2], 10) : 0;
    const total = h * 60 + mm;
    return total > 0 ? total : undefined;
  }
  const hOnly = /^(\d{1,2})\s*h(?:ours?|rs?)?$/i.exec(s);
  if (hOnly) return parseInt(hOnly[1], 10) * 60;
  const mOnly = /^(\d{1,4})\s*m(?:in(?:ute)?s?)?$/i.exec(s);
  if (mOnly) {
    const n = parseInt(mOnly[1], 10);
    return n > 0 ? n : undefined;
  }
  const loose = /(\d{1,2})\s*h[^0-9]*(\d{1,2})?/i.exec(s);
  if (loose) {
    const h = parseInt(loose[1], 10);
    const mm = loose[2] ? parseInt(loose[2], 10) : 0;
    const total = h * 60 + mm;
    return total > 0 ? total : undefined;
  }
  return undefined;
}

const MONTHS_ABBR: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

function parseDateField(d: AiFlightJson["date"]): { day: number; month: number } | null {
  if (!d) return null;
  if (typeof d === "object") {
    const day = Number(d.day);
    const month = Number(d.month);
    if (day >= 1 && day <= 31 && month >= 1 && month <= 12) return { day, month };
    return null;
  }
  // strings like "9NOV", "Nov 9", "11/09", "2025-11-09"
  const s = String(d).trim();
  let m = /^(\d{1,2})\s*([A-Za-z]{3,})/.exec(s);
  if (m) {
    const mo = MONTHS_ABBR[m[2].slice(0, 3).toLowerCase()];
    if (mo) return { day: parseInt(m[1], 10), month: mo };
  }
  m = /^([A-Za-z]{3,})\.?\s*(\d{1,2})/.exec(s);
  if (m) {
    const mo = MONTHS_ABBR[m[1].slice(0, 3).toLowerCase()];
    if (mo) return { day: parseInt(m[2], 10), month: mo };
  }
  m = /(\d{4})[-/](\d{1,2})[-/](\d{1,2})/.exec(s);
  if (m) return { day: parseInt(m[3], 10), month: parseInt(m[2], 10) };
  return null;
}

const CABIN_SET = new Set<Cabin>(["FIRST", "BUSINESS", "PREMIUM", "PREMIUM ECONOMY", "ECONOMY"]);

function normCabin(c: string | undefined): Cabin | undefined {
  if (!c) return undefined;
  const v = c.toUpperCase().trim();
  if (CABIN_SET.has(v as Cabin)) return v as Cabin;
  if (v.startsWith("PREMIUM ECONOMY") || v.startsWith("PREMIUM ECO")) return "PREMIUM ECONOMY";
  if (v.startsWith("PREMIUM")) return "PREMIUM";
  if (v.startsWith("BUS")) return "BUSINESS";
  if (v.startsWith("FIRST")) return "FIRST";
  if (v.startsWith("ECON")) return "ECONOMY";
  return undefined;
}

/** Convert the model's JSON into our internal RawFlight objects. */
export function toRawFlights(json: { flights?: AiFlightJson[] }): RawFlight[] {
  const out: RawFlight[] = [];
  const arr = Array.isArray(json.flights) ? json.flights : [];
  arr.forEach((j, i) => {
    const airline = (j.airline || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 3);
    const number = String(j.flightNumber ?? "").replace(/[^0-9]/g, "");
    const origin = (j.origin || "").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 3);
    const dest = (j.destination || "").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 3);
    if (!airline || !number || !origin || !dest) return;
    const date = parseDateField(j.date);
    const dep = timeToMinutes(j.departure);
    const arr2 = timeToMinutes(j.arrival);
    const off = Number(j.arrivalDayOffset);
    // Map the AI-supplied aircraft phrase through the SAME equipment mapper the
    // local parser uses. The explicit string parser is authoritative; the token
    // scanner is only a fallback for phrases embedded in longer text.
    const acPhrase = j.aircraft ? String(j.aircraft).trim() : "";
    const acExplicit = acPhrase ? parseExplicitAircraftString(acPhrase, airline) : null;
    const acTok = !acExplicit && acPhrase
      ? findAircraftTokens(acPhrase).find((t) => t.equip)
      : undefined;
    const equip = acExplicit ?? acTok?.equip ?? undefined;

    // The flight's own duration, if the model reported one.
    const elapsed =
      parseDurationField(j.durationMinutes) ??
      parseDurationField(j.duration) ??
      parseDurationField(j.elapsedMinutes);

    out.push({
      airline,
      number,
      origin,
      dest,
      date: date ?? undefined,
      dep: dep ?? undefined,
      arr: arr2 ?? undefined,
      arrDay: off === 1 || off === 2 ? (off as 1 | 2) : 0,
      cabin: normCabin(j.cabin),
      bookingClass: j.bookingClass && /^[A-Z]$/i.test(j.bookingClass) ? j.bookingClass.toUpperCase() : undefined,
      equip,
      equipRaw: acPhrase || undefined,
      elapsed,
      elapsedExplicit: elapsed !== undefined,
      operatedBy: j.operatedBy ? j.operatedBy.toUpperCase() : undefined,
      order: i,
    });
  });
  return out;
}

/* ------------------------------------------------------------------ */
/* Provider calls                                                      */
/* ------------------------------------------------------------------ */

async function fetchAiRequest(
  url: string,
  init: RequestInit,
  parentSignal: AbortSignal,
  timeoutMs: number
): Promise<Response> {
  const requestController = new AbortController();
  let requestTimedOut = false;
  const abortFromParent = () => requestController.abort();
  if (parentSignal.aborted) abortFromParent();
  else parentSignal.addEventListener("abort", abortFromParent, { once: true });
  const timer = setTimeout(() => {
    requestTimedOut = true;
    requestController.abort();
  }, timeoutMs);
  try {
    return await fetch(url, { ...init, signal: requestController.signal });
  } catch (error) {
    if (parentSignal.aborted) {
      throw new AiError("AI Assist exceeded its time limit; the local conversion is still available.", {
        transient: true,
        timedOut: true,
      });
    }
    if (requestTimedOut) {
      throw new AiError(`AI request timed out after ${Math.round(timeoutMs / 1000)} seconds.`, {
        transient: true,
        timedOut: true,
      });
    }
    throw error;
  } finally {
    clearTimeout(timer);
    parentSignal.removeEventListener("abort", abortFromParent);
  }
}

/** The key travels in a header, so it never ends up in a logged address. */
const geminiHeaders = (apiKey: string): Record<string, string> => ({
  "Content-Type": "application/json",
  "x-goog-api-key": apiKey.trim(),
});

async function discoverGeminiModels(
  s: AiSettings,
  signal: AbortSignal,
  timeoutMs: number
): Promise<string[]> {
  const url = "https://generativelanguage.googleapis.com/v1beta/models?pageSize=200";
  let res: Response;
  try {
    res = await fetchAiRequest(url, { method: "GET", headers: geminiHeaders(s.apiKey) }, signal, timeoutMs);
  } catch (error) {
    if (error instanceof AiError) throw error;
    throw new AiError(error instanceof Error ? error.message : "Could not check Gemini models.", {
      transient: true,
    });
  }
  if (!res.ok) {
    throw new AiError(`Gemini model discovery failed: ${res.status} ${await safeText(res)}`, {
      status: res.status,
      transient: isTransientStatus(res.status),
      fatal: isFatalStatus(res.status),
    });
  }

  const data = await res.json();
  const models = Array.isArray(data?.models) ? data.models : [];
  const available = models
    .filter((item: { supportedGenerationMethods?: unknown }) =>
      Array.isArray(item.supportedGenerationMethods) && item.supportedGenerationMethods.includes("generateContent")
    )
    .map((item: { name?: unknown }) => typeof item.name === "string" ? item.name.replace(/^models\//, "") : "")
    .filter(Boolean);
  // Keep Flash models first to prefer lower-cost options; preserve the API's
  // advertised order within each group.
  return [
    ...available.filter((name: string) => /flash/i.test(name)),
    ...available.filter((name: string) => !/flash/i.test(name)),
  ];
}

async function callGemini(
  text: string,
  s: AiSettings,
  model: string | undefined,
  signal: AbortSignal,
  timeoutMs: number,
  opts: Pick<AiRunOptions, "search" | "image"> = {}
): Promise<string> {
  const useModel = model || s.model || "gemini-3.6-flash";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    useModel
  )}:generateContent`;
  let grounded = !!opts.search && GROUNDING_MODELS.has(useModel);
  const request = (withSearch: boolean) => fetchAiRequest(url, {
    method: "POST",
    headers: geminiHeaders(s.apiKey),
    body: JSON.stringify({
      system_instruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents: [{
        role: "user",
        parts: [
          ...(opts.image ? [{ inline_data: { mime_type: opts.image.mimeType, data: opts.image.data } }] : []),
          { text },
        ],
      }],
      tools: withSearch ? [{ google_search: {} }] : undefined,
      // Gemini's Search tool and JSON mode are not supported together on
      // several model/API versions. Ask for JSON in the prompt when grounded;
      // keep JSON mode for the deterministic no-search request.
      generationConfig: withSearch
        ? { temperature: 0 }
        : { responseMimeType: "application/json", temperature: 0 },
    }),
  }, signal, timeoutMs);
  let res: Response;
  try {
    res = await request(grounded);
    // If Search grounding is unavailable/quota-limited (or this Gemini API
    // model rejects Search together with JSON mode), keep extraction working
    // with a regular text/JSON request rather than failing outright.
    if (!res.ok && grounded && [400, 403, 429].includes(res.status)) {
      grounded = false;
      res = await request(false);
    }
  } catch (e) {
    if (e instanceof AiError) throw e;
    // network/DNS/CORS drop — transient, never an itinerary problem
    throw new AiError(e instanceof Error ? e.message : "Network error", {
      transient: true,
      model: useModel,
    });
  }
  if (!res.ok) {
    throw new AiError(`Gemini ${res.status}: ${await safeText(res)}`, {
      status: res.status,
      transient: isTransientStatus(res.status),
      fatal: isFatalStatus(res.status),
      model: useModel,
      retryAfterSec: parseRetryAfter(res),
    });
  }
  const data = await res.json();
  const parts = data?.candidates?.[0]?.content?.parts;
  const out = Array.isArray(parts) ? parts.map((p: { text?: string }) => p.text || "").join("") : "";
  if (!out) throw new AiError("Gemini returned no content.", { transient: true, model: useModel });
  return out;
}

async function callOpenAI(
  text: string,
  s: AiSettings,
  model: string | undefined,
  signal: AbortSignal,
  timeoutMs: number,
  opts: Pick<AiRunOptions, "search" | "image"> = {}
): Promise<string> {
  const base = (s.provider === "custom" && s.baseUrl ? s.baseUrl : "https://api.openai.com/v1").replace(/\/$/, "");
  const useModel = model || s.model || "gpt-4o-mini";
  let res: Response;
  try {
    res = await fetchAiRequest(`${base}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${s.apiKey}`,
      },
      body: JSON.stringify({
        model: useModel,
        temperature: 0,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          {
            role: "user",
            content: opts.image
              ? [
                  { type: "text", text },
                  { type: "image_url", image_url: { url: `data:${opts.image.mimeType};base64,${opts.image.data}` } },
                ]
              : text,
          },
        ],
      }),
    }, signal, timeoutMs);
  } catch (e) {
    if (e instanceof AiError) throw e;
    throw new AiError(e instanceof Error ? e.message : "Network error", {
      transient: true,
      model: useModel,
    });
  }
  if (!res.ok) {
    throw new AiError(`OpenAI ${res.status}: ${await safeText(res)}`, {
      status: res.status,
      transient: isTransientStatus(res.status),
      fatal: isFatalStatus(res.status),
      model: useModel,
      retryAfterSec: parseRetryAfter(res),
    });
  }
  const data = await res.json();
  const out = data?.choices?.[0]?.message?.content;
  if (!out) throw new AiError("OpenAI returned no content.", { transient: true, model: useModel });
  return out;
}

async function safeText(res: Response): Promise<string> {
  try {
    return (await res.text()).slice(0, 300);
  } catch {
    return "";
  }
}

function extractJson(raw: string): unknown {
  let s = raw.trim();
  // strip code fences
  s = s.replace(/^```(?:json)?/i, "").replace(/```$/i, "").trim();
  try {
    return JSON.parse(s);
  } catch {
    // grab the first {...} block
    const start = s.indexOf("{");
    const end = s.lastIndexOf("}");
    if (start !== -1 && end > start) {
      return JSON.parse(s.slice(start, end + 1));
    }
    throw new Error("AI response was not valid JSON.");
  }
}

/**
 * Call the provider with automatic recovery from transient failures.
 *
 * Order of events for a model:
 *   attempt 1 → 503 UNAVAILABLE → wait (exponential backoff + jitter)
 *   attempt 2 → 503            → wait longer
 *   attempt 3 → 503            → give up on THIS model, try the next one
 * When every model is exhausted the last transient error is reported as
 * "AI Assist is temporarily unavailable", never as an itinerary problem.
 */
export async function callModelWithRetry(
  text: string,
  settings: AiSettings,
  opts: AiRunOptions = {}
): Promise<{ content: string; model: string }> {
  const baseDelay = opts.baseDelayMs ?? 700;
  const sleep = opts.sleep ?? defaultSleep;
  const chain = modelChain(settings);
  const models = opts.startModel ? [opts.startModel, ...chain.filter((m) => m !== opts.startModel)] : chain;
  // One busy model must not use up the time: go round the others, then start again.
  const attemptsPerModel = Math.max(1, opts.attemptsPerModel ?? (models.length > 1 ? 1 : 3));
  let roundsLeft = opts.attemptsPerModel === undefined && models.length > 1 ? 2 : 0;
  const attemptedModels = new Set<string>();
  const timeoutMs = Math.max(1, opts.totalTimeoutMs ?? AI_TOTAL_TIMEOUT_MS);
  const requestTimeoutMs = Math.max(1, opts.requestTimeoutMs ?? AI_REQUEST_TIMEOUT_MS);
  const controller = new AbortController();
  const totalTimer = setTimeout(() => controller.abort(), timeoutMs);
  let lastError: AiError | null = null;
  let modelIndex = 0;
  let discoveryAttempted = false;

  try {
    while (modelIndex < models.length || (roundsLeft > 0 && lastError?.transient)) {
      if (modelIndex >= models.length) {
        roundsLeft--;
        modelIndex = 0;
        attemptedModels.clear();
        const wait = backoffDelay(3 - roundsLeft, baseDelay * 2, lastError?.retryAfterSec);
        opts.onAttempt?.({ model: models[0], attempt: 1, willRetryInMs: wait, message: "All AI models are busy — trying again…" });
        await retrySleep(wait, sleep, controller.signal);
      }
      if (opts.cancelled?.()) throw new AiError("AI reading was stopped.", { transient: false });
      const model = models[modelIndex++];
      if (attemptedModels.has(model)) continue;
      attemptedModels.add(model);
      for (let attempt = 1; attempt <= attemptsPerModel; attempt++) {
        if (controller.signal.aborted) {
          throw new AiError(`AI Assist timed out after ${Math.round(timeoutMs / 1000)} seconds. The local conversion is still available.`, {
            transient: true,
            timedOut: true,
          });
        }
        try {
          const content = settings.provider === "gemini"
            ? await callGemini(text, settings, model, controller.signal, requestTimeoutMs, opts)
            : await callOpenAI(text, settings, model, controller.signal, requestTimeoutMs, opts);
          return { content, model };
        } catch (e) {
          if (controller.signal.aborted) {
            throw new AiError(`AI Assist timed out after ${Math.round(timeoutMs / 1000)} seconds. The local conversion is still available.`, {
              transient: true,
              timedOut: true,
            });
          }
          const err = e instanceof AiError
            ? e
            : new AiError(e instanceof Error ? e.message : String(e), { model, transient: false });
          lastError = err;

          // wrong key / no access: stop everything, nothing else can succeed
          if (err.fatal) throw err;

          // A 404 can mean every hard-coded alias is stale. Ask Gemini which
          // models this API key can actually use, then prioritize those ahead
          // of the built-in guesses. This avoids making users chase model IDs.
          if (err.status !== undefined && isModelUnavailableStatus(err.status)) {
            if (settings.provider === "gemini" && !discoveryAttempted) {
              discoveryAttempted = true;
              try {
                const liveModels = [...new Set(await discoverGeminiModels(settings, controller.signal, requestTimeoutMs))];
                if (controller.signal.aborted) {
                  throw new AiError(`AI Assist timed out after ${Math.round(timeoutMs / 1000)} seconds. The local conversion is still available.`, {
                    transient: true,
                    timedOut: true,
                  });
                }
                const pending = models.slice(modelIndex).filter((candidate) => !liveModels.includes(candidate));
                const discovered = liveModels.filter((candidate) => !attemptedModels.has(candidate));
                models.splice(modelIndex, models.length - modelIndex, ...discovered, ...pending);
                if (discovered.length > 0) {
                  opts.onAttempt?.({
                    model,
                    attempt,
                    status: err.status,
                    message: `Model "${model}" is unavailable — checking models enabled for this API key.`,
                  });
                }
              } catch (discoveryError) {
                if (controller.signal.aborted || (discoveryError instanceof AiError && discoveryError.timedOut)) {
                  throw discoveryError;
                }
                const discoveryFailure = discoveryError instanceof AiError
                  ? discoveryError
                  : new AiError(discoveryError instanceof Error ? discoveryError.message : String(discoveryError));
                if (discoveryFailure.fatal) throw discoveryFailure;
              }
            }
            opts.onAttempt?.({
              model,
              attempt,
              status: err.status,
              message: `Model "${model}" is unavailable — trying the next model.`,
            });
            break;
          }

          // TTS-only Gemini models can exist and return 400 for the JSON/text
          // extraction request. That's model incompatibility, so skip them and
          // continue with the next text-capable fallback instead of stopping.
          if (isTextResponseUnsupported(err)) {
            opts.onAttempt?.({
              model,
              attempt,
              status: err.status,
              message: `Model "${model}" cannot return text for this request — trying the next model.`,
            });
            break;
          }

          if (!err.transient) throw err;

          const isLastAttempt = attempt === attemptsPerModel;
          if (isLastAttempt) {
            opts.onAttempt?.({
              model,
              attempt,
              status: err.status,
              message: `"${model}" is busy — trying the next model.`,
            });
            break;
          }
          const wait = backoffDelay(attempt, baseDelay, err.retryAfterSec);
          opts.onAttempt?.({
            model,
            attempt,
            status: err.status,
            willRetryInMs: wait,
            message: `AI is busy (${err.status ?? "network"}) — retrying in ${Math.round(wait / 100) / 10}s…`,
          });
          await retrySleep(wait, sleep, controller.signal);
        }
      }
    }

    if (lastError?.status === 404) {
      throw new AiError(
        `No configured ${settings.provider === "gemini" ? "Gemini" : "provider"} model was found (last 404 from ${lastError.model || "the selected model"}). ${settings.provider === "gemini" ? "Gemini models enabled for this API key were checked automatically; verify that the key is a Google AI Studio key with Gemini API access, or enter a model available to that key." : "Choose a model available to this provider and verify the key's model access."}`,
        { status: 404, transient: false, model: lastError.model }
      );
    }
    if (lastError?.status === 400) {
      throw new AiError(lastError.message, {
        status: 400,
        transient: false,
        model: lastError.model,
      });
    }
    throw new AiError(
      "AI Assist is temporarily unavailable — the model is overloaded right now. Your itinerary is fine; try again shortly or use the local parser result.",
      { status: lastError?.status, transient: lastError?.transient ?? true, model: lastError?.model }
    );
  } finally {
    clearTimeout(totalTimer);
  }
}

/** A flight the model reported without its airline, number or route. */
function unidentified(json: { flights?: AiFlightJson[] }): string[] {
  const list = Array.isArray(json.flights) ? json.flights : [];
  return list
    .filter((f) => toRawFlights({ flights: [f] }).length === 0)
    .map((f) => [f.airline, f.flightNumber, f.origin && f.destination ? `${f.origin} → ${f.destination}` : ""].filter(Boolean).join(" "))
    .map((label) => label || "one flight");
}

/**
 * Send an itinerary (text, or a picture in `opts.image`) to the configured
 * provider and return structured flights.
 *
 * The first read never uses Google Search: it is fast, works on free keys and
 * returns strict JSON. Search is a second try, only for flights whose number
 * is not printed.
 */
export async function extractFlightsWithAI(
  text: string,
  settings: AiSettings,
  opts: AiRunOptions = {}
): Promise<RawFlight[]> {
  if (!settings.apiKey) throw new AiError("No API key configured.", { fatal: true });
  const prompt = opts.image ? "Read every flight in this picture." : redactPersonalDetails(text);
  let worked = "";
  const read = async (search: boolean) => {
    const { content, model } = await callModelWithRetry(prompt, settings, { ...opts, search });
    if (!search) worked = model;
    try {
      return extractJson(content) as { flights?: AiFlightJson[] };
    } catch {
      // A malformed reply is an AI problem, not an itinerary problem, and it must
      // never produce partial or invented segments.
      throw new AiError("The AI returned a malformed response — no segments were generated.", {
        transient: true,
      });
    }
  };
  let json = await read(false);
  let missing = unidentified(json);
  if (missing.length > 0 && settings.provider === "gemini" && settings.searchOnline) {
    try {
      const second = await read(true);
      if (unidentified(second).length < missing.length && toRawFlights(second).length >= toRawFlights(json).length) {
        json = second;
        missing = unidentified(second);
      }
    } catch {
      /* the first answer still stands */
    }
  }
  const flights = toRawFlights(json).map(withoutGuessedDuration);
  if (missing.length > 0) opts.onUnidentified?.(missing);
  if (flights.length === 0) {
    throw new AiError(
      missing.length > 0
        ? `The AI saw ${missing.join(", ")} but no flight number. Add the flight number to the text and try again.`
        : "The AI did not find any flights in that text."
    );
  }
  opts.onWorked?.(worked);
  return flights;
}

/**
 * What the AI filled in that the source does not print. A model can be right
 * about these, but the agent must know they were not read from the page.
 */
export function factsNotInSource(source: string, flights: RawFlight[]): string[] {
  const text = source.replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d))).toUpperCase();
  const digits = (n: string) => new RegExp(`(?<![0-9])0*${n}(?![0-9])`);
  const clock = (min: number) => {
    const h = Math.floor(min / 60);
    const m = String(min % 60).padStart(2, "0");
    const hours = [...new Set([h, h % 12 || 12])];
    return hours.some((x) => new RegExp(`(?<![0-9])0?${x}[:.H ]?${m}(?![0-9])`).test(text)) ||
      (m === "00" && hours.some((x) => new RegExp(`(?<![0-9])0?${x} ?[AP]\\.?M`).test(text)));
  };
  return flights.flatMap((f) => {
    const added = [
      !digits(String(Number(f.number))).test(text) && !new RegExp(`[A-Z]0*${Number(f.number)}(?![0-9])`).test(text) && "flight number",
      f.origin && !text.includes(f.origin) && `${f.origin}`,
      f.dest && !text.includes(f.dest) && `${f.dest}`,
      f.dep !== undefined && !clock(f.dep) && "departure time",
      f.arr !== undefined && !clock(f.arr) && "arrival time",
    ].filter(Boolean);
    return added.length ? [`${f.airline} ${f.number}: ${added.join(", ")}`] : [];
  });
}

export interface KeyCheck {
  ok: boolean;
  message: string;
}

/** Ask the provider for its model list: proves the key works, costs nothing, sends no itinerary. */
export async function checkAiKey(settings: AiSettings): Promise<KeyCheck> {
  const key = settings.apiKey.trim();
  if (!key) return { ok: false, message: "Paste your key first." };
  const gemini = settings.provider === "gemini";
  const base = (settings.provider === "custom" && settings.baseUrl ? settings.baseUrl : "https://api.openai.com/v1").replace(/\/$/, "");
  let status: number;
  let body = "";
  try {
    const res = await fetch(
      gemini ? "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1" : `${base}/models`,
      {
        headers: gemini ? geminiHeaders(key) : { Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(15_000),
      }
    );
    status = res.status;
    if (!res.ok) body = await safeText(res);
  } catch {
    return { ok: false, message: "Could not reach the AI service. Check your internet connection and try again." };
  }
  if (status >= 200 && status < 300) return { ok: true, message: "Key works. AI Assist is on." };
  if (status === 401 || (status === 400 && /api.?key/i.test(body))) {
    return {
      ok: false,
      message: "This key was not accepted. If you just created it, wait one minute and press the button again. Otherwise copy it again and make sure nothing is missing.",
    };
  }
  if (status === 403) {
    return { ok: false, message: "The key is real but not allowed to use the AI. In Google AI Studio, check that its project is verified, or create a new key." };
  }
  if (status === 429) return { ok: true, message: "Key works, but its free limit is used up for now. Try again later." };
  return { ok: false, message: `The AI service answered with an error (${status}). Try again in a moment.` };
}

/* ------------------------------------------------------------------ */
/* Online equipment & cabin lookup (restored)                          */
/*                                                                     */
/* When a segment's equipment is still "---" because the itinerary     */
/* states no aircraft, and/or a bare booking-class letter has no       */
/* confirmed/learned cabin, ask the AI to resolve both in ONE call.    */
/* With Gemini this runs WITH Google Search grounding — a real online  */
/* check of the schedule/aircraft for that flight on that date — on    */
/* any supported model; a quota/billing 429 automatically retries once */
/* WITHOUT grounding and reports which path was used. With OpenAI-     */
/* compatible providers it falls back to the model's own knowledge.    */
/* The returned aircraft name is mapped through the SAME equipment     */
/* mapper the local parser uses (airline-specific filings honored).    */
/* ------------------------------------------------------------------ */

export interface OnlineLookupItem {
  airline: string;
  number: string;
  origin: string;
  dest: string;
  /** itinerary day/month — the year is the next occurrence of that date */
  day: number;
  month: number;
  /** resolve the operating aircraft (when the source shows none) */
  needAircraft?: boolean;
  /** bare booking-class letter to resolve to a cabin */
  bookingClass?: string;
}

export interface AircraftLookupResult {
  aircraft: string | null; // e.g. "Airbus A380"
  equip: string | null; // Sabre equipment code, e.g. "380"
  confidence: "high" | "medium" | "low";
}

export interface CabinLookupResult {
  cabin: Cabin | null; // null when no reliable source exists
  reasoning: string; // e.g. "EY fare chart: W = Business Saver"
}

export interface OnlineLookupOutcome {
  /** keyed "AIRLINE<number>" (raw digits), e.g. "EY22" */
  aircraft: Map<string, AircraftLookupResult>;
  /** keyed "AIRLINE<number>" (raw digits), e.g. "EY22" */
  cabins: Map<string, CabinLookupResult>;
  /** true when the call used live Google Search grounding */
  grounded: boolean;
  /** true when a quota/billing 429 forced a retry WITHOUT grounding */
  usedFallback: boolean;
}

const LOOKUP_SYSTEM_PROMPT = `You are a flight resolver for a Sabre GDS converter. You receive a numbered list of
flights, each possibly missing one or both of:
- the AIRCRAFT type / equipment that operates it, and/or
- the CABIN for a bare booking-class letter (e.g. "W").

Resolve ONLY what each flight asks for. Never invent data — when no reliable
source exists, say so explicitly and return null.

CABIN rules:
- If the pasted text states an explicit cabin NAME (e.g. "Business", "First",
  "Premium Economy", "Economy"), that name is authoritative — return it and do
  NOT look anything up.
- If only a bare booking-class LETTER is given, resolve it against THAT
  AIRLINE'S OWN published fare chart, or a frequent-flyer partner's mileage
  earning table for that airline. A letter's meaning is airline-specific
  (e.g. Emirates "W" is Business; on many other carriers "W" is Economy).
  If no reliable source exists for that airline + letter, return cabin null and
  say "no reliable source found" in cabinReason. NEVER guess a cabin from
  generic IATA convention.

AIRCRAFT rules:
- If the pasted text already contains an aircraft type or equipment code, it is
  confirmed — return it and do NOT look anything up.
- Otherwise check 2-3 live trackers — FlightAware, Flightera, AirNavRadar,
  trip.com, flight.info — for the airline + flight number + route on the stated
  date. If the trackers disagree on dates/types (a fleet swap), return the most
  likely type but flag it "unverified best guess, confirm against PNR".

"sabreCode" is the 3-letter Sabre GDS equipment code this AIRLINE files for the
type. Standard examples: A380=380, A350-900=359, A350-1000=351, A330-300=333,
A330-200=332, A320=320, A321=321, A321neo=32N, 787-8=788, 787-9=789, 787-10=78J,
777-300ER=77W, 777-300=773, 767-300=763, 737-800=738, 737-900=739, 737 MAX 8=7M8,
737 MAX 9=7M9, E175=175, E195=E95, CRJ900=900, Q400=DH4. Airlines sometimes file
differently (e.g. Emirates files the Boeing 787-10 as 781); use the airline's own
practice when determinable, otherwise null.

"confidence" is "high" only when a dated schedule or two+ sources confirm the type
for this specific route; "medium" for the airline's standard equipment on the
route; "low" for a best guess.

Output a single JSON object, no prose:
{"results":[{"index":1,"aircraft":"Airbus A380","sabreCode":"380","confidence":"high",
"cabin":"BUSINESS","cabinReason":"EY fare chart: W = Business Saver"}]}
"aircraft"/"sabreCode"/"cabin"/"cabinReason" may be null or empty when not needed
or unknown.`;

const MONTH3 = ["", "JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

/** Normalize a display number to its raw digits ("022" -> "22"). */
function rawNum(num: string): string {
  const n = parseInt(num, 10);
  return Number.isFinite(n) ? String(n) : num;
}

/** Friendlier, actionable Gemini HTTP errors (404 model, quota/billing, key). */
function geminiError(status: number, body: string): string {
  if (status === 404) {
    return "Gemini model not found (404) — that model isn't available for your API key. Pick a current model like gemini-3.x-flash in AI Assist.";
  }
  if (status === 429) {
    return "Gemini quota or billing limit reached (429) — check your Google AI Studio billing, or try again in a moment.";
  }
  if (status === 403) {
    return "Gemini rejected the request (403) — check that your API key is valid and has access to this model.";
  }
  if (status === 400) {
    return `Gemini rejected the request (400): ${body}`;
  }
  return `Gemini ${status}: ${body}`;
}

/** One Gemini generateContent call for the lookup prompt. */
async function geminiLookupCall(
  model: string,
  apiKey: string,
  systemPrompt: string,
  userText: string,
  withGrounding: boolean
): Promise<string> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const res = await fetch(url, {
    method: "POST",
    signal: AbortSignal.timeout(AI_TOTAL_TIMEOUT_MS),
    headers: geminiHeaders(apiKey),
    body: JSON.stringify({
      system_instruction: { parts: [{ text: systemPrompt }] },
      contents: [{ role: "user", parts: [{ text: userText }] }],
      tools: withGrounding ? [{ google_search: {} }] : undefined,
      generationConfig: { temperature: 0 },
    }),
  });
  if (!res.ok) {
    const err = new Error(geminiError(res.status, await safeText(res))) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  const data = await res.json();
  return Array.isArray(data?.candidates?.[0]?.content?.parts)
    ? data.candidates[0].content.parts.map((p: { text?: string }) => p.text || "").join("")
    : "";
}

/**
 * Ask the configured AI provider to resolve the missing operating aircraft
 * and/or the cabin for a bare booking-class letter — all in ONE call. With
 * Gemini this runs WITH Google Search grounding (a real online check) on any
 * supported model; a quota/billing 429 automatically retries once WITHOUT
 * grounding and reports which path was used. With OpenAI-compatible providers
 * it falls back to the model's own knowledge.
 */
export async function lookupFlightsOnline(
  items: OnlineLookupItem[],
  settings: AiSettings
): Promise<OnlineLookupOutcome> {
  if (!settings.apiKey) throw new AiError("No API key configured.", { fatal: true });
  const aircraft = new Map<string, AircraftLookupResult>();
  const cabins = new Map<string, CabinLookupResult>();
  if (items.length === 0) return { aircraft, cabins, grounded: false, usedFallback: false };

  const isGemini = settings.provider === "gemini";
  const model = settings.model || (isGemini ? "gemini-3.6-flash" : "gpt-4o-mini");
  let grounded = isGemini && GROUNDING_MODELS.has(model);
  let usedFallback = false;

  const list = items
    .map((f, i) => {
      const wants =
        f.needAircraft && f.bookingClass
          ? `need aircraft; booking class ${f.bookingClass}`
          : f.needAircraft
            ? "need aircraft"
            : `need cabin for booking class ${f.bookingClass}`;
      return `${i + 1}. ${f.airline} ${rawNum(f.number)}, ${f.origin} → ${f.dest}, ${f.day} ${MONTH3[f.month] ?? ""} — ${wants}`;
    })
    .join("\n");

  let content: string;
  if (isGemini) {
    try {
      content = await geminiLookupCall(model, settings.apiKey, LOOKUP_SYSTEM_PROMPT, `Flights:\n${list}`, grounded);
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (grounded && status !== undefined && [400, 403, 429].includes(status)) {
        // Free keys have no Google Search, or its quota is used up — retry once WITHOUT Google Search
        // grounding (the model's own knowledge still resolves most flights).
        usedFallback = true;
        grounded = false;
        content = await geminiLookupCall(model, settings.apiKey, LOOKUP_SYSTEM_PROMPT, `Flights:\n${list}`, false);
      } else {
        throw e;
      }
    }
  } else {
    const base = (settings.provider === "custom" && settings.baseUrl ? settings.baseUrl : "https://api.openai.com/v1").replace(/\/$/, "");
    const res = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${settings.apiKey}` },
      body: JSON.stringify({
        model,
        temperature: 0,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: LOOKUP_SYSTEM_PROMPT },
          { role: "user", content: `Flights:\n${list}` },
        ],
      }),
    });
    if (!res.ok) throw new AiError(`OpenAI ${res.status}: ${await safeText(res)}`, { fatal: true });
    const data = await res.json();
    content = data?.choices?.[0]?.message?.content ?? "";
  }
  if (!content) throw new AiError("The AI returned no content.", { fatal: true });

  const json = extractJson(content) as {
    results?: Array<{
      index?: number;
      aircraft?: string | null;
      sabreCode?: string | null;
      equipmentCode?: string | null;
      confidence?: string;
      cabin?: string | null;
      cabinReason?: string | null;
    }>;
  };
  for (const r of json.results ?? []) {
    const item = items[(Number(r.index) || 1) - 1] ?? null;
    if (!item) continue;
    const key = `${item.airline}${rawNum(item.number)}`;

    if (item.needAircraft) {
      const acName = r.aircraft ? String(r.aircraft).trim() : "";
      const modelCode = String(r.sabreCode ?? r.equipmentCode ?? "").trim().toUpperCase();
      // The aircraft name goes through the SAME mapper the local parser uses,
      // so a phrase like "Boeing 787-10" is always converted identically; the
      // model's own sabreCode wins when it is a plausible 2-3 char GDS code.
      const mapped = acName ? parseExplicitAircraftString(acName, item.airline) : null;
      const code = (/^[A-Z0-9]{2,3}$/.test(modelCode) ? modelCode : null) ?? mapped ?? null;
      if (acName || code) {
        aircraft.set(key, {
          aircraft: acName || null,
          equip: code,
          confidence: r.confidence === "high" || r.confidence === "medium" ? r.confidence : "low",
        });
      }
    }

    if (item.bookingClass) {
      const cabin = normCabin(r.cabin ?? undefined) ?? null;
      const reasoning =
        r.cabinReason && String(r.cabinReason).trim()
          ? String(r.cabinReason).trim()
          : cabin
            ? "resolved online"
            : "no reliable source found";
      cabins.set(key, { cabin, reasoning });
    }
  }
  return { aircraft, cabins, grounded, usedFallback };
}
