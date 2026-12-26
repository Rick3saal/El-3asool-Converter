/** Text clean-up and small helpers shared by every reading path. */

export const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};
export const MON3 = "JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC";

/* ---------------- preprocessing ---------------- */

export function preprocessText(raw: string): string {
  let t = raw.replace(/\r\n?|[\u2028\u2029]/g, "\n");
  t = t.replace(/https?:\/\/\S+/gi, " ");
  t = t.replace(/www\.\S+/gi, " ");
  t = t.replace(/!\[[^\]]*\]\([^)]*\)/g, " ");
  t = t.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
  t = t.replace(/<[^>]+>/g, " ");
  // Literal Markdown from a clipboard/Chat paste. Leave single Sabre stars
  // (AF*3775, *CLT-AUH OPERATED BY ...) intact.
  t = t.replace(/(\*\*|__)([\s\S]*?)\1/g, "$2");
  t = t.replace(/[•·●◦]/g, " · ");
  t = t.replace(/[–—―]/g, "-");
  t = t.replace(/[→➔⇒⟶➜]/g, "→");
  // Clipboard spacing is cosmetic, but keep line/leg boundaries intact.
  t = t.replace(/\u200B/g, "").replace(/[^\S\n]+/g, " ");
  t = t.replace(/\( /g, "(").replace(/ \)/g, ")");
  // unglue a "to"/"+N" that ran into a clock time ("to9:20 AM+1" -> "to 9:20 AM+1")
  t = t.replace(/\bto(?=\d{1,2}:\d{2})/gi, "to ");
  t = t.replace(/(\d{1,2}:\d{2})\.([AP]M)\b/gi, "$1 $2");
  // "3:40P" is an afternoon clock, not 3:40 in the morning
  t = t.replace(/\b(\d{1,2}:\d{2}) ?([AP])(?![A-Za-z.])/g, "$1 $2M");
  return t;
}

export function timeToMin(h: number, m: number, pm: boolean): number {
  let hh = h % 12;
  if (pm) hh += 12;
  return hh * 60 + m;
}

/** light OCR confusion cleanup (also safe for typed text) */
export function ocrCleanText(t: string): string {
  let s = t;
  s = s.replace(/(\d)[Oo](?=:|\d)/g, "$10");
  s = s.replace(/(?<=:|\d)[Oo](\d)/g, "0$1");
  s = s.replace(/(\d)[lI|](?=:|\d)/g, "$11");
  s = s.replace(/(?<=:|\d)[lI|](\d)/g, "1$1");
  // A stray duplicated glyph can turn a four-digit GDS clock into five digits
  // (e.g. 10088A). If dropping only the final OCR digit yields a valid clock,
  // retain the recoverable time rather than discarding the entire flight.
  s = s.replace(/\b(\d{5})([AP])\b/gi, (match, digits: string, suffix: string) => {
    const candidate = digits.slice(0, -1);
    const hour = Number(candidate.slice(0, -2));
    const minute = Number(candidate.slice(-2));
    return hour >= 1 && hour <= 12 && minute <= 59 ? `${candidate}${suffix}` : match;
  });
  // In Sabre dates, OCR can read a leading zero as B/O (e.g. B3FEB).
  s = s.replace(new RegExp(`\\b[BO](?=\\d{1,2}(?:${MON3})\\b)`, "gi"), "0");
  // A zero in an elapsed-time string is often read as O (e.g. "24h Om").
  s = s.replace(/\b(\d{1,2})\s*h\s*[Oo]\s*m\b/gi, (_match, hours: string) => `${hours}h 0m`);
  // The superscript +1 on overnight arrivals is sometimes OCR'd as "*!".
  s = s.replace(/([AP]\.?M\.?)\s*\*+\s*(?:[!|I1'’]+)?/gi, "$1+1");
  // Air India's IATA code is often read as "Al"/"A1" in small card text.
  s = s.replace(/\bA[Il1|]\s*(\d{1,4})\b/g, "AI $1");
  // OCR confuses booking-class letters with digits inside a cabin label.
  // Restrict repairs to that context so prices, dates, times, etc. stay intact.
  s = s.replace(/\b((?:first|business|economy|premium(?:\s+economy)?)(?:\s+class)?)\s*\(\s*([02])\s*\)/gi, (_match, cabin: string, glyph: string) =>
    `${cabin} (${glyph === "0" ? "O" : "Z"})`
  );
  return s;
}
