/**
 * Removes personal details from itinerary text before it goes to an AI provider.
 *
 * Reading flights never needs to know who is travelling. This is a best-effort
 * filter for the formats agents paste (labelled names, "Mr/Mrs" names, Sabre
 * SURNAME/GIVEN names, contacts, booking references, ticket and document
 * numbers). It cannot recognise a name printed with no label or title, and it
 * must never touch flight data, so anything ambiguous is left alone.
 */
import { airlineFromName } from "./airlines";

export const REDACTED = "[removed]";

/** Words that can follow a label but are never part of a person's name. */
const NOT_A_NAME = new RegExp(
  "^(?:flights?|flt|seats?|tickets?|class|cabin|business|economy|first|premium|coach|main|basic|" +
    "depart\\w*|arriv\\w*|air|airlines?|airways|boeing|airbus|embraer|bombardier|terminal|gate|" +
    "operated|layover|stops?|nonstop|direct|duration|outbound|inbound|return|round|one|trip|to|from|" +
    "confirmation|booking|reservation|record|pnr|date|dob|passport|email|phone|mobile|tel|fare|total|" +
    "price|bags?|baggage|meal|status|confirmed|adults?|child|children|infants?|travell?ers?|passengers?|" +
    "details|information|names?|and|or|removed|" +
    "mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun|(?:mon|tues|wednes|thurs|fri|satur|sun)day|" +
    "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|" +
    "oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)$",
  "i"
);

/** Length of the person's name at the start of `s` (0 when there is none). */
function nameLength(s: string): number {
  const word = /^[\s,]*([\p{L}][\p{L}'’./-]*)/u;
  let used = 0;
  let count = 0;
  while (count < 6) {
    const rest = s.slice(used);
    const m = word.exec(rest);
    if (!m) break;
    const bare = m[1].replace(/[./-]+$/, "");
    const after = rest.slice(m[0].length);
    if (NOT_A_NAME.test(bare)) break;
    // "AA 100", "LH760": a carrier and its flight number, not a surname
    if (/^[A-Z]{2}$/.test(bare) && /^\s*\*?\d/.test(after)) break;
    // "JFK-LHR", "JFK/LHR", "JFK → LHR": a route
    if (/^[A-Z]{3}[/-][A-Z]{3}$/.test(bare)) break;
    if (/^[A-Z]{3}$/.test(bare) && /^\s*(?:→|->|>)/.test(after)) break;
    // glued to a digit: a code, not a word
    if (/^\d/.test(after)) break;
    used += m[0].length;
    count++;
  }
  if (count === 0) return 0;
  return airlineFromName(s.slice(0, used)) ? 0 : used;
}

const NAME_LABEL =
  /^([ \t]*(?:[*•·-][ \t]*)?(?:\d+[.)][ \t]*)?(?:(?:lead|primary|main|adult|contact)[ \t]+)?(?:passengers?|travell?ers?|guests?|pax|customers?|clients?|contact|adults?|child(?:ren)?|infants?|(?:first|last|given|full|family)?[ \t]*name|surname|booked by|issued to|prepared for|ticketed for|reserved for)(?:[ \t]*names?|\(s\))?(?:[ \t]*#?\d+)?[ \t]*[::][ \t]*)(.+)$/i;
const NAME_HEADING =
  /^[ \t]*(?:passengers?|travell?ers?|guests?)(?:[ \t]+(?:names?|details|information|list))?[ \t]*:?[ \t]*$/i;

function redactNames(text: string): string {
  let underHeading = false;
  return text
    .split("\n")
    .map((line) => {
      if (NAME_HEADING.test(line)) {
        underHeading = true;
        return line;
      }
      const label = NAME_LABEL.exec(line);
      if (label) {
        underHeading = false;
        const n = nameLength(label[2]);
        return n > 0 ? label[1] + REDACTED + label[2].slice(n) : line;
      }
      if (underHeading) {
        if (!line.trim()) return line;
        // a full name on a line of its own, directly under "Passengers"
        const own = /^([ \t]*(?:[*•·-][ \t]*)?(?:\d+[.)]?[ \t]+)?)(.+?)[ \t]*$/.exec(line);
        if (own && /^\p{L}/u.test(own[2]) && /[\s/]/.test(own[2]) && nameLength(own[2]) === own[2].length) {
          return own[1] + REDACTED;
        }
        underHeading = false;
      }
      return line;
    })
    .join("\n");
}

export function redactPersonalDetails(text: string): string {
  let t = text;

  // contacts
  t = t.replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, REDACTED);
  t = t.replace(
    /\b((?:phone|mobile|cell|tel(?:ephone)?|whatsapp|fax)(?:[ \t]*(?:no|number))?\.?[ \t]*[:#]?[ \t]*)\+?\(?\d[\d ().-]{6,18}\d/gi,
    `$1${REDACTED}`
  );
  // "+20 100 123 4567", but not a "+1" next-day marker after a clock time
  t = t.replace(
    /\+\d{1,3}[ .-]?\(?\d{2,4}\)?[ .-]?\d{3,4}[ .-]?\d{3,4}\b/g,
    (whole, at: number, all: string) =>
      /(?:\d|¥)[ \t]*(?:[AP]\.?M?\.?)?[ \t]*$/i.test(all.slice(Math.max(0, at - 12), at)) ? whole : REDACTED
  );
  t = t.replace(/(^|[^\d-])\(?\d{3}\)?[.-]\d{3}[.-]\d{4}\b/g, `$1${REDACTED}`);
  t = t.replace(/\(\d{3}\)[ ]\d{3}[ -]\d{4}\b/g, REDACTED);

  // documents, tickets, cards, loyalty numbers
  t = t.replace(
    /\b((?:date of birth|birth ?date|dob|born)[ \t]*[:-]?[ \t]*)(?:\d{4}-\d{2}-\d{2}|\d{1,2}[ /.-]?(?:[A-Za-z]{3,9}|\d{1,2})[ ,/.-]*\d{2,4}|[A-Za-z]{3,9}\.? \d{1,2},? \d{4})/gi,
    `$1${REDACTED}`
  );
  t = t.replace(
    /\b((?:passport|national id|(?:frequent flyer|loyalty|membership|mileageplus|aadvantage|skymiles)(?:[ \t]*program)?)(?:[ \t]*(?:no|number|id))?\.?[ \t]*[:#]?[ \t]*)(?=[A-Z0-9]*\d)[A-Z0-9]{6,14}\b/gi,
    `$1${REDACTED}`
  );
  t = t.replace(/\b\d{3}[- ]?\d{10}\b/g, REDACTED);
  t = t.replace(/\b(?:\d{15,16}|\d{4}-\d{4}-\d{4}-\d{4}|[3-6]\d{3} \d{4} \d{4} \d{4})\b/g, REDACTED);

  // booking references: only next to a label, and only a 6-character code
  t = t.replace(
    /\b((?:[Cc]onfirmation|CONFIRMATION|[Rr]ecord [Ll]ocator|RECORD LOCATOR|[Bb]ooking|BOOKING|[Rr]eservation|RESERVATION|PNR|[Ll]ocator|LOCATOR)(?:[ \t]*(?:[Rr]ef(?:erence)?|REF(?:ERENCE)?|[Cc]ode|CODE|[Nn]umber|NUMBER|[Nn]o\.?|NO\.?|ID))?[ \t]*(?:[:#]|is)?[ \t]*)([A-Z0-9]{6})\b/g,
    (whole, label: string, code: string) =>
      NOT_A_NAME.test(code) || airlineFromName(code) ? whole : label + REDACTED
  );

  // Sabre / e-ticket names: "1.1SMITH/JOHN MR", "SMITH/JOHN MR"
  t = t.replace(/\b(\d{1,2}\.\d{1,2}[ \t]*)[A-Z][A-Z'-]+\/[A-Z]+(?: [A-Z]+){0,3}/g, `$1${REDACTED}`);
  t = t.replace(/\b[A-Z][A-Z'-]+\/[A-Z]+(?: [A-Z]+)?[ ]?(?:MRS|MR|MS|MISS|MSTR|DR)\b/g, REDACTED);

  // "Mr John Smith". Upper-case MS is left out: it is EgyptAir's code.
  t = t.replace(/(^|[^\p{L}\d])((?:Mr|Mrs|Ms|Miss|Mstr|Dr|Prof|MR|MRS|MISS|MSTR)\.?[ \t]+)([^\n]+)/gu, (whole, pre: string, title: string, rest: string) => {
    const n = /^\p{Lu}/u.test(rest) ? nameLength(rest) : 0;
    return n > 0 ? pre + title + REDACTED + rest.slice(n) : whole;
  });
  t = t.replace(/^([ \t]*(?:Dear|Hello|Hi)[ \t]+)([^\n,!]{2,60})(?=[,!])/gm, (whole, hi: string, rest: string) =>
    nameLength(rest) === rest.length ? hi + REDACTED : whole
  );

  return redactNames(t);
}
