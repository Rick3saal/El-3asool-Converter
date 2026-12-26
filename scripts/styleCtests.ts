/**
 * Google Flights / Style C + transient-AI-error regression suite.
 *
 * Covers the targeted corrections:
 *   1-3. Style C operator handling (explicit-only, per leg, no external lookup)
 *   4.   per-leg cabin / booking-class defaults
 *   5.   Akasa Air (QP) "Boeing 737MAX 8" -> 7M8, never an extra segment
 *   6-7. Style C segment parsing (airline / cabin / aircraft / flight number)
 *   8.   Matrix / ITA behaviour unchanged
 *   9.   local parser stays primary
 *   10.  Gemini 503 retry + fallback + clear messaging
 *   12.  the required BA MSP→ORD→LHR→BOM→LHR→DFW→MSP scenario
 *
 * Usage: npx tsx scripts/styleCtests.ts
 */
import { convertToSabre } from "../src/lib/converter";
import { enforceConnectionDates } from "../src/lib/dates";
import type { RawFlight } from "../src/lib/types";
import { parseItineraryText } from "../src/lib/parser";
import { isGoogleFlightsStyleC, parseGoogleFlightsStyleC } from "../src/lib/googleflights";
import { parseExplicitAircraftString, findAircraftTokens } from "../src/lib/aircraft";

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, detail = "") {
  if (cond) {
    pass++;
    console.log(`  ✓ ${name}`);
  } else {
    fail++;
    console.log(`  ✗ ${name} ${detail}`);
  }
}
const convert = (t: string) => convertToSabre(t, null);

/* ================================================================== */
/* 12. REQUIRED TEST CASE — BA Style C round trip                      */
/* ================================================================== */
{
  console.log("\n[Style C · required] BA 6597/296/135/138/1590/2409");
  const input = `Departing flight Tue, Oct 20

6:00 AM
Minneapolis-Saint Paul International Airport (MSP)

7:30 AM
Chicago O'Hare International Airport (ORD)

British Airways 6597

Business

Operated by Republic Airways AS American Eagle For American Airlines

1 hr 30 min layover
Chicago (ORD)

9:00 AM
Chicago O'Hare International Airport (ORD)

11:00 PM
London Heathrow Airport (LHR)

British Airways 296

Business

2 hr layover
London (LHR)

1:00 AM
London Heathrow Airport (LHR)

2:30 PM
Chhatrapati Shivaji International Airport (BOM)

British Airways 135

Business

Returning flight Tue, Nov 3

4:00 AM
Chhatrapati Shivaji International Airport (BOM)

8:30 AM
London Heathrow Airport (LHR)

British Airways 138

Business

3 hr layover
London (LHR)

11:30 AM
London Heathrow Airport (LHR)

4:00 PM
Dallas Fort Worth International Airport (DFW)

British Airways 1590

Business

Operated by American Airlines

2 hr layover
Dallas (DFW)

6:00 PM
Dallas Fort Worth International Airport (DFW)

8:30 PM
Minneapolis-Saint Paul International Airport (MSP)

British Airways 2409

Business

Operated by American Airlines`;

  const r = convert(input);
  const seg = (n: string) => r.segments.find((s) => s.num === n);

  check("exactly 6 segments", r.segments.length === 6, `got ${r.segments.length}`);
  check(
    "every leg keeps the MARKETING carrier BA",
    r.segments.every((s) => s.airline === "BA"),
    r.segments.map((s) => s.airline).join(",")
  );
  check(
    "flight numbers in order",
    r.segments.map((s) => s.num).join(",") === "6597,296,135,138,1590,2409",
    r.segments.map((s) => s.num).join(",")
  );

  // explicit operator statements -> operated-by line
  check("BA 6597 has the explicit operator", seg("6597")?.operatedBy === "REPUBLIC AIRWAYS AS AMERICAN EAGLE FOR AMERICAN AIRLINES", String(seg("6597")?.operatedBy));
  check("BA 1590 operated by American Airlines", seg("1590")?.operatedBy === "AMERICAN AIRLINES", String(seg("1590")?.operatedBy));
  check("BA 2409 operated by American Airlines", seg("2409")?.operatedBy === "AMERICAN AIRLINES", String(seg("2409")?.operatedBy));

  // no explicit statement -> NO operated-by line, and no external lookup
  check("BA 296 has NO operated-by", seg("296")?.operatedBy === undefined, String(seg("296")?.operatedBy));
  check("BA 135 has NO operated-by", seg("135")?.operatedBy === undefined, String(seg("135")?.operatedBy));
  check("BA 138 has NO operated-by", seg("138")?.operatedBy === undefined, String(seg("138")?.operatedBy));

  const opLines = r.itinerary.split("\n").filter((l) => l.includes("OPERATED BY"));
  check("exactly 3 operated-by lines in the output", opLines.length === 3, opLines.join(" | "));
  check("operated-by lines are the right ones", opLines.join("\n") === `*MSP-ORD OPERATED BY REPUBLIC AIRWAYS AS AMERICAN EAGLE FOR AMERICAN AIRLINES
*LHR-DFW OPERATED BY AMERICAN AIRLINES
*DFW-MSP OPERATED BY AMERICAN AIRLINES`, opLines.join("\n"));
  check(
    "no operated-by line anywhere near BA 296 / 135 / 138",
    !r.itinerary.includes("*ORD-LHR OPERATED") &&
      !r.itinerary.includes("*LHR-BOM OPERATED") &&
      !r.itinerary.includes("*BOM-LHR OPERATED"),
    r.itinerary
  );
  check("routing read per leg", r.segments.map((s) => `${s.origin}-${s.dest}`).join(",") === "MSP-ORD,ORD-LHR,LHR-BOM,BOM-LHR,LHR-DFW,DFW-MSP", r.segments.map((s) => `${s.origin}-${s.dest}`).join(","));
  check("outbound/inbound split 3/3", r.segments.filter((s) => s.direction === "OUT").length === 3 && r.segments.filter((s) => s.direction === "IN").length === 3, JSON.stringify(r.segments.map((s) => s.direction)));
  check("business default class J on every leg", r.segments.every((s) => s.bookingClass === "J" && s.cabin === "BUSINESS"));
  const missing = convert(input.replace("British Airways 296\n\nBusiness", "British Airways 296"));
  check("a leg with separate clock lines does not inherit the previous leg's fare", missing.missingCabinFlights.join() === "BA 296 · ORD → LHR", JSON.stringify(missing.missingCabinFlights));
  check("no error issues", r.issues.filter((i) => i.level === "error").length === 0, JSON.stringify(r.issues));
}

/* Reported SAN–DEL paste: the letter belongs to the leg, not to a line or
 * column. AA's First (D) is especially important: D alone maps to Business. */
{
  console.log("\n[Card fares] SAN–DEL mixed First / Business round trip");
  const markdown = `**San Diego (SAN) to Delhi (DEL) on Tue, Dec 22**
**San Diego (SAN) to Charlotte (CLT)** on Tue, Dec 22
**9:57 PM** to **5:34 AM** (4h 37m)
American 1627
Airbus A321
First (D)
**Layover in CLT (8h 56m)**
**Charlotte (CLT) to Abu Dhabi (AUH)** on Wed, Dec 23
**2:30 PM** to **12:35 PM** on Thu, Dec 24 (13h 5m)
Etihad 16
Boeing 787
Business (D)
**Layover in AUH (1h 55m)**
**Abu Dhabi (AUH) to Delhi (DEL)** on Thu, Dec 24
**2:30 PM** to **7:20 PM** (3h 20m)
Etihad 216
Boeing 777
Business (D)
**Delhi (DEL) to San Diego (SAN) on Tue, Jan 5**
**Delhi (DEL) to Abu Dhabi (AUH)** on Tue, Jan 5
**10:05 PM** to **12:25 AM** (3h 50m)
Etihad 217
Boeing 777
Business (C)
**Layover in AUH (2h 30m)**
**Abu Dhabi (AUH) to Charlotte (CLT)** on Wed, Jan 6
**2:55 AM** to **9:35 AM** (15h 40m)
Etihad 15
Boeing 787
Business (C)
**Layover in CLT (1h 15m)**
**Charlotte (CLT) to San Diego (SAN)** on Wed, Jan 6
**10:50 AM** to **1:08 PM** (5h 18m)
American 1740
Airbus A321
First (D)`;
  const plain = markdown.replace(/\*\*/g, "");
  const spaced = markdown.replace(/\(([DC])\)/g, "\u00a0( \t**$1**  )").replace(/\n/g, "\r\n \t\r\n\r\n");
  // Captures the clock line, flight, aircraft, and fare of each leg.
  const leg = /^(\d[^\n]+)\n((?:American|Etihad) \d+)\n([^\n]+)\n((?:First|Business) \([DC]\))/gm;
  const variants = {
    "literal Markdown paste": markdown.replace(/\n/g, "\n\n"),
    "plain text": plain,
    "padded letters, tabs and blank lines": spaced,
    "extra spacing across the card": plain.replace(/\(/g, "(   ").replace(/\)/g, "   )").replace(/ /g, "\u202f "),
    "letter on the flight number, cabin below the aircraft": plain.replace("American 1627\nAirbus A321\nFirst (D)", "American 1627 ( d )\nAirbus A321\nFirst"),
    "amenities on the cabin line": plain.replace(/\([DC]\)/g, "$& in-seat power sourcelunch"),
    "fare above the clock": plain.replace(leg, "$4\n$1\n$2\n$3"),
    "fare on the flight line": plain.replace(leg, "$1\n$2 · $4 in-seat power sourcelunch\n$3"),
    "fare on the aircraft line": plain.replace(leg, "$1\n$2\n$3 · $4"),
    "clock below the flight number": plain.replace(leg, "$2\n$1\n$3\n$4"),
    "wrapped cabin and letter": plain.replace(/(First|Business) \(([CD])\)/g, "$1\n\n[ \n$2\n ] in-seat power sourcelunch"),
  };
  const expectedSells = `1- 0AA1627D22DECSANCLTGK1
2- 0EY16D23DECCLTAUHGK1
3- 0EY216D24DECAUHDELGK1
4- 0EY217C05JANDELAUHGK1
5- 0EY15C06JANAUHCLTGK1
6- 0AA1740D06JANCLTSANGK1`;
  for (const [name, source] of Object.entries(variants)) {
    const r = convert(source);
    check(`${name}: all six sell entries keep their own letter`, r.individual === expectedSells, r.individual);
    check(`${name}: stated cabins and aircraft kept`, r.segments.map(s => `${s.cabin}/${s.equip}`).join(",") ===
      "FIRST/321,BUSINESS/787,BUSINESS/777,BUSINESS/777,BUSINESS/787,FIRST/321", r.itinerary);
    check(`${name}: no prompts or conversion issues`, !r.missingCabinFlights.length && !r.unknownClassQuestions.length && !r.issues.length, JSON.stringify(r.issues));
  }

  const missing = convert(plain.replace("Business (C)", "First checked bag free · Terminal (C)"));
  check("only the genuinely missing leg prompts", missing.missingCabinFlights.join() === "EY 217 · DEL → AUH", JSON.stringify(missing.missingCabinFlights));
  const classOnly = convert(plain.replace("Business (C)", "Booking class: Z"));
  check("a class without a cabin keeps its letter and asks the class-specific question", !classOnly.missingCabinFlights.length &&
    classOnly.segments[3]?.bookingClass === "Z" && classOnly.unknownClassQuestions.length === 1 && classOnly.unknownClassQuestions[0].classLetter === "Z");

  const { learnItinerary, clearLearned } = await import("../src/lib/learning");
  const stale = parseItineraryText(plain).flights.map(f => ({ ...f, cabin: "ECONOMY" as const, bookingClass: "Y" }));
  check("seed an exact stale itinerary", !!learnItinerary(spaced, stale));
  const remembered = convertToSabre(spaced, "PREMIUM");
  check("neither stale memory nor a fallback replaces a printed letter", remembered.individual === expectedSells, remembered.individual);
  clearLearned();
}

/* ================================================================== */
/* 6 & 7. Style C segment parsing: airline / cabin / aircraft / number */
/* ================================================================== */
{
  console.log("\n[Style C · segments] Discover 4Y 81 + Lufthansa LH 2306");
  const input = `Departing flightTue, Oct 20

9:45 PM
Orlando International Airport (MCO)

1:20 PM +1
Munich International Airport (MUC)

Discover Airlines

Business Class

Airbus A330

4Y 81

1 hr 25 min layover
Munich (MUC)

2:45 PM +1

Munich International Airport (MUC)

4:20 PM +1

Amsterdam Airport Schiphol (AMS)

Lufthansa

Business Class

Airbus A320

LH 2306`;
  const r = convert(input);
  check("exactly 2 segments", r.segments.length === 2, `got ${r.segments.length}: ${r.segments.map((s) => s.airline + s.num).join(",")}`);
  check("segment 1 = 4Y 81 MCO-MUC", r.itinerary.includes("1 4Y 81 20OCT MCO MUC"), r.itinerary);
  check("segment 2 = LH 2306 MUC-AMS", r.itinerary.includes("2 LH 2306 21OCT MUC AMS"), r.itinerary);
  check("aircraft A330 -> 330 on leg 1", r.segments[0]?.equip === "330", String(r.segments[0]?.equip));
  check("aircraft A320 -> 320 on leg 2", r.segments[1]?.equip === "320", String(r.segments[1]?.equip));
  check("aircraft never became a segment", !r.segments.some((s) => s.airline === "A3" || /^A\d/.test(s.airline)));
  check("layover never became a segment", r.segments.length === 2);
  check("per-leg cabin business on both", r.segments.every((s) => s.cabin === "BUSINESS"));
  check("no operated-by invented", r.segments.every((s) => s.operatedBy === undefined), JSON.stringify(r.segments.map((s) => s.operatedBy)));
  check("+1 day offset on leg 1 arrival", r.itinerary.includes("945P 120P¥1"), r.itinerary);
  check("leg 2 date rolled to 21OCT via '+1'", r.segments[1]?.date.day === 21 && r.segments[1]?.date.month === 10, JSON.stringify(r.segments[1]?.date));
}

/* ================================================================== */
/* 3. self-operated flights: EY 10 / EY 205 / QP 585                   */
/* ================================================================== */
{
  console.log("\n[Style C · self-operated] Etihad + Akasa, no operator statement");
  const input = `Departing flight Tue, Oct 20

9:00 AM
John F. Kennedy International Airport (JFK)

8:30 AM +1
Zayed International Airport (AUH)

Etihad

Business Class

Boeing 787

EY 10

2 hr layover
Abu Dhabi (AUH)

10:30 AM +1
Zayed International Airport (AUH)

3:20 PM +1
Chhatrapati Shivaji International Airport (BOM)

Etihad

Business Class

Airbus A320

EY 205

3 hr layover
Mumbai (BOM)

6:20 PM +1
Chhatrapati Shivaji International Airport (BOM)

8:30 PM +1
Indira Gandhi International Airport (DEL)

Akasa Air

Economy

Boeing 737MAX 8

QP 585`;
  const r = convert(input);
  check("3 segments", r.segments.length === 3, `got ${r.segments.length}`);
  check("EY 10 present", r.segments.some((s) => s.airline === "EY" && s.num === "10"));
  check("EY 205 present", r.segments.some((s) => s.airline === "EY" && s.num === "205"));
  check("QP 585 present", r.segments.some((s) => s.airline === "QP" && s.num === "585"));
  check("NO operated-by line anywhere", !r.itinerary.includes("OPERATED BY"), r.itinerary);
  check("no operator on any segment", r.segments.every((s) => s.operatedBy === undefined));
  check("QP leg uses QP cabin default Y", r.segments.find((s) => s.airline === "QP")?.bookingClass === "Y");
  check("EY legs use business default J", r.segments.filter((s) => s.airline === "EY").every((s) => s.bookingClass === "J"));
  check("Boeing 737MAX 8 -> 7M8", r.segments.find((s) => s.airline === "QP")?.equip === "7M8", String(r.segments.find((s) => s.airline === "QP")?.equip));
}

/* ================================================================== */
/* 5. equipment table: Akasa Air (QP) Boeing 737MAX 8 -> 7M8           */
/* ================================================================== */
{
  console.log("\n[Equipment] Boeing 737MAX 8 -> 7M8");
  check("explicit 'Boeing 737MAX 8' -> 7M8", parseExplicitAircraftString("Boeing 737MAX 8", "QP") === "7M8");
  check("explicit 'Boeing 737MAX8' -> 7M8", parseExplicitAircraftString("Boeing 737MAX8", "QP") === "7M8");
  check("bare '737MAX 8' -> 7M8", parseExplicitAircraftString("737MAX 8", "QP") === "7M8");
  check("token scan finds 'Boeing 737MAX 8'", findAircraftTokens("Boeing 737MAX 8")[0]?.equip === "7M8");
  check("token scan finds bare '737MAX 8'", findAircraftTokens("737MAX 8")[0]?.equip === "7M8");
  check(
    "aircraft description never creates a segment",
    parseItineraryText("Boeing 737MAX 8\nAirbus A330\nBoeing 787").flights.length === 0,
    JSON.stringify(parseItineraryText("Boeing 737MAX 8").flights)
  );
}

/* ================================================================== */
/* 1-2. explicit operator variants                                     */
/* ================================================================== */
{
  console.log("\n[Style C · operator variants] 'Plane and crew by'");
  const input = `Departing flight Tue, Oct 20

6:00 AM
Minneapolis-Saint Paul International Airport (MSP)

7:30 AM
Chicago O'Hare International Airport (ORD)

British Airways 6597

Business

Plane and crew by Republic Airways as American Eagle`;
  const r = convert(input);
  check("1 segment", r.segments.length === 1, `got ${r.segments.length}`);
  check("marketing carrier stays BA 6597", r.segments[0]?.airline === "BA" && r.segments[0]?.num === "6597");
  check("'Plane and crew by' produces the operator", r.segments[0]?.operatedBy === "REPUBLIC AIRWAYS AS AMERICAN EAGLE", String(r.segments[0]?.operatedBy));
  check("operated-by line rendered", r.itinerary.includes("*MSP-ORD OPERATED BY REPUBLIC AIRWAYS AS AMERICAN EAGLE"), r.itinerary);
}

/* ================================================================== */
/* 8 & 11. Matrix / ITA and existing layouts unchanged                 */
/* ================================================================== */
{
  console.log("\n[Matrix/ITA] existing behaviour untouched");

  // Style C detection must not claim Matrix text
  const matrix = `Milan (LIN) to Casablanca (CMN)

Lufthansa 273
Airbus A320
Business (J)

Layover in FRA

Lufthansa 1330
Airbus A320neo
Business (J)`;
  check("Matrix text is NOT treated as Style C", !isGoogleFlightsStyleC(matrix));
  check("Style C reader declines Matrix text", parseGoogleFlightsStyleC(matrix) === null);

  // a classic Google-Flights-ish block the old parser already handled
  const classic = `Round-trip, 1 traveler
New York → Cairo
Egyptair
Wed, Nov 4
Egyptair 988 · Boeing 787-9 Dreamliner
10:40 PM JFK → 11:20 AM +1 CAI
Business (J)
Nonstop · 10 hr 40 min`;
  check("classic block is NOT hijacked by Style C", !isGoogleFlightsStyleC(classic));
  const rc = convert(classic);
  check("classic block still converts", rc.itinerary.includes("1 MS 988 04NOV JFK CAI 1040P 1120A¥1 789"), rc.itinerary);

  // Sabre fast path untouched
  const sabre = `1 BA 085 31DEC LHR EWR 1040A 150P 777 8.10 0 N  CABIN-BUSINESS`;
  check("Sabre block is NOT treated as Style C", !isGoogleFlightsStyleC(sabre));
}

/* ================================================================== */
/* 9. local parser stays primary                                       */
/* ================================================================== */
{
  console.log("\n[Local first] deterministic parser handles Style C without AI");
  const input = `Departing flight Tue, Oct 20

6:00 AM
Minneapolis-Saint Paul International Airport (MSP)

7:30 AM
Chicago O'Hare International Airport (ORD)

British Airways 6597

Business`;
  const p = parseItineraryText(input);
  check("local parser returns a complete leg (no AI needed)", p.flights.length === 1 && !!p.flights[0].origin && !!p.flights[0].dest && p.flights[0].dep !== undefined && p.flights[0].arr !== undefined, JSON.stringify(p.flights));
  const r = convert(input);
  check("conversion produces output with no error issues", r.hasOutput && r.issues.filter((i) => i.level === "error").length === 0, JSON.stringify(r.issues));
}

/* ================================================================== */
/* Google Flights multiline routes and long-gap multi-city directions  */
/* ================================================================== */
{
  console.log("\n[Google Flights · MEX-HKG-LAX] multiline airport arrows, Hainan alias, dated connection");
  const input = `Mexico City (MEX)
→
Hong Kong (HKG)
Mexico City (MEX) to Hong Kong (HKG) on Mon, Mar 8
Mexico City (MEX)
→
Tijuana (TIJ)
Mexico City (MEX) to Tijuana (TIJ)
4:55 AM
→
6:30 AM
4:55 AM to 6:30 AM (3h 35m)
Hainan 7926
Boeing 787
Business (R)
Stop in TIJ (1h 35m)
Tijuana (TIJ)
→
Beijing (PEK)
Tijuana (TIJ) to Beijing (PEK)
8:05 AM
→
1:00 PM
8:05 AM to 1:00 PM on Tue, Mar 9 (12h 55m)
Hainan 7926
Boeing 787
Business (R)
Layover in PEK (7h 30m)
Beijing (PEK)
→
Hong Kong (HKG) on Tue, Mar 9
8:30 PM
→
12:10 AM
8:30 PM to 12:10 AM (3h 40m)
Hong Kong Airlines 307
Airbus A320
Business (J)
Hong Kong (HKG)
→
Los Angeles (LAX) on Mon, Mar 29
Hong Kong (HKG)
→
Chengdu (CTU)
Hong Kong (HKG) to Chengdu (CTU)
6:40 PM
→
9:10 PM
6:40 PM to 9:10 PM (2h 30m)
Sichuan Airlines 8396
Airbus A320neo
Business (P)
Change of airport (25h 0m)
Chengdu (TFU)
→
Los Angeles (LAX) on Tue, Mar 30
10:10 PM
→
8:30 PM
10:10 PM to 8:30 PM on Tue, Mar 30 (13h 20m)
Sichuan Airlines 3837
Airbus A350
Business (A)`;
  const parsed = parseItineraryText(input);
  const codes = parsed.flights.map((f) => `${f.airline}${f.number}`);
  const routes = parsed.flights.map((f) => `${f.origin}-${f.dest}`);
  check("all five flights are parsed locally", codes.join(",") === "HU7926,HU7926,HX307,3U8396,3U3837", codes.join(","));
  check("all airports survive multiline route headings and airport change", routes.join(",") === "MEX-TIJ,TIJ-PEK,PEK-HKG,HKG-CTU,TFU-LAX", routes.join(","));
  check("second Hainan leg departs Mar 8 and arrives Mar 9", parsed.flights[1]?.date?.day === 8 && parsed.flights[1]?.arrDay === 1, JSON.stringify(parsed.flights[1]));
  check("booking classes and equipment stay with each leg", parsed.flights.map((f) => `${f.bookingClass}/${f.equip}`).join(",") === "R/787,R/787,J/320,P/32N,A/350");
  check("20-day HKG stay splits 3 outbound from 2 inbound legs", parsed.flights.filter((f) => f.direction === "OUT").length === 3 && parsed.flights.filter((f) => f.direction === "IN").length === 2, JSON.stringify(parsed.flights.map((f) => f.direction)));
  const result = convert(input);
  check("local conversion outputs all five legs without AI", (result.itinerary.match(/^\d+\s+[A-Z0-9]{2}\s+\d{1,4}\s/gm) ?? []).length === 5, result.itinerary);
}

/* ================================================================== */
/* Single compact GDS row can be parsed without a second segment       */
/* ================================================================== */
{
  console.log("\n[Compact GDS · single row] AF 60V CDG-BOS");
  const input = "2 AF  60V 08JUN T CDGBOS SS1   110P  305P /DCAF /E";
  const parsed = parseItineraryText(input);
  const flight = parsed.flights[0];
  check("single sell row is recognized by the strict compact-row parser", parsed.fastPath && parsed.flights.length === 1, JSON.stringify(parsed));
  check("AF 60 route/date/times and booking class V are preserved", flight?.airline === "AF" && flight.number === "60" && flight.origin === "CDG" && flight.dest === "BOS" && flight.date?.day === 8 && flight.date.month === 6 && flight.dep === 790 && flight.arr === 905 && flight.bookingClass === "V", JSON.stringify(flight));
  const result = convert(input);
  check("one-way Sabre sells are generated without AI", result.hasOutput && result.outbound === "0AF60V08JUNCDGBOSNN1" && result.individual === "1- 0AF60V08JUNCDGBOSGK1", JSON.stringify(result));
}

/* ================================================================== */
/* ITA is an airline name alias in copied Google Flights cards         */
/* ================================================================== */
{
  console.log("\n[Google Flights · ITA Airways] LAX-FCO-CTA round trip");
  const input = `Los Angeles (LAX)
→
Catania (CTA)
Los Angeles (LAX) to Catania (CTA) on Wed, Jun 9
Los Angeles (LAX)
→
Rome (FCO)
Los Angeles (LAX) to Rome (FCO)
3:15 PM
→
11:55 AM
3:15 PM to 11:55 AM (11h 40m)
ITA 621
Airbus A350
Business (Z)
Layover in FCO (1h 25m)
Rome (FCO)
→
Catania (CTA)
Rome (FCO) to Catania (CTA) on Thu, Jun 10
1:20 PM
→
2:40 PM
1:20 PM to 2:40 PM (1h 20m)
ITA 1745
Airbus A320neo
Business (Z)
Catania (CTA)
→
Los Angeles (LAX)
Catania (CTA) to Los Angeles (LAX) on Wed, Jun 30
Catania (CTA)
→
Rome (FCO)
Catania (CTA) to Rome (FCO)
6:00 AM
→
7:25 AM
6:00 AM to 7:25 AM (1h 25m)
ITA 1722
Airbus A320neo
Business (P)
Layover in FCO (2h 5m)
Rome (FCO)
→
Los Angeles (LAX)
Rome (FCO) to Los Angeles (LAX)
9:30 AM
→
1:15 PM
9:30 AM to 1:15 PM (12h 45m)
ITA 620
Airbus A350
Business (P)`;
  const parsed = parseItineraryText(input);
  const codes = parsed.flights.map((f) => `${f.airline}${f.number}`).join(",");
  const routes = parsed.flights.map((f) => `${f.origin}-${f.dest}`).join(",");
  check("all four ITA flights are recognized as AZ locally", codes === "AZ621,AZ1745,AZ1722,AZ620", codes);
  check("routes and dates are preserved", routes === "LAX-FCO,FCO-CTA,CTA-FCO,FCO-LAX" && parsed.flights.map((f) => f.date?.day).join(",") === "9,10,30,30", JSON.stringify(parsed.flights));
  check("booking classes and aircraft stay with their legs", parsed.flights.map((f) => `${f.bookingClass}/${f.equip}`).join(",") === "Z/350,Z/32N,P/32N,P/350");
  check("local conversion produces 2 outbound and 2 inbound legs", parsed.flights.filter((f) => f.direction === "OUT").length === 2 && parsed.flights.filter((f) => f.direction === "IN").length === 2, JSON.stringify(parsed.flights.map((f) => f.direction)));
  const result = convert(input);
  check("no AI call is needed for this fully specified itinerary", result.hasOutput && ["1 AZ 621", "2 AZ 1745", "3 AZ 1722", "4 AZ 620"].every((flight) => result.itinerary.includes(flight)), result.itinerary);
}

/* ================================================================== */
/* Thai Airways (THAI) shorthand carrier alias in Google Flights       */
/* ================================================================== */
{
  console.log("\n[Google Flights · THAI] PER-ATH via BKK/IST round trip");
  const input = `Perth (PER)
→
Athens (ATH)
Perth (PER) to Athens (ATH) on Mon, May 17
Perth (PER)
→
Bangkok (BKK)
Perth (PER) to Bangkok (BKK)
4:20 PM
→
10:20 PM
4:20 PM to 10:20 PM (7h 0m)
THAI 482
Boeing 787
Business (Z)
Layover in BKK (1h 15m)
Bangkok (BKK)
→
Istanbul (IST)
Bangkok (BKK) to Istanbul (IST)
11:35 PM
→
5:35 AM
11:35 PM to 5:35 AM on Tue, May 18 (10h 0m)
THAI 900
Airbus A350
Business (Z)
Layover in IST (1h 50m)
Istanbul (IST)
→
Athens (ATH)
Istanbul (IST) to Athens (ATH) on Tue, May 18
7:25 AM
→
8:55 AM
7:25 AM to 8:55 AM (1h 30m)
THAI 9136 (operated by Turkish Airlines)
Boeing 777
Business (Z)
Athens (ATH)
→
Perth (PER)
Athens (ATH) to Perth (PER) on Tue, Aug 3
Athens (ATH)
→
Istanbul (IST)
Athens (ATH) to Istanbul (IST)
10:25 AM
→
12:05 PM
10:25 AM to 12:05 PM (1h 40m)
THAI 9167 (operated by Turkish Airlines)
Boeing 777
Business (Z)
Layover in IST (4h 25m)
Istanbul (IST)
→
Bangkok (BKK)
Istanbul (IST) to Bangkok (BKK)
4:30 PM
→
5:30 AM
4:30 PM to 5:30 AM on Wed, Aug 4 (9h 0m)
THAI 901
Airbus A350
Business (Z)
Layover in BKK (2h 0m)
Bangkok (BKK)
→
Perth (PER)
Bangkok (BKK) to Perth (PER) on Wed, Aug 4
7:30 AM
→
3:05 PM
7:30 AM to 3:05 PM (6h 35m)
THAI 481
Boeing 787
Business (Z)`;
  const parsed = parseItineraryText(input);
  check("all six THAI flights are recognized as Thai Airways TG", parsed.flights.map((f) => `${f.airline}${f.number}`).join(",") === "TG482,TG900,TG9136,TG9167,TG901,TG481", JSON.stringify(parsed.flights.map((f) => `${f.airline}${f.number}`)));
  check("routes, travel dates and cabin/equipment are retained", parsed.flights.map((f) => `${f.origin}-${f.dest}`).join(",") === "PER-BKK,BKK-IST,IST-ATH,ATH-IST,IST-BKK,BKK-PER" && parsed.flights.map((f) => `${f.bookingClass}/${f.equip}`).join(",") === "Z/787,Z/350,Z/777,Z/777,Z/350,Z/787", JSON.stringify(parsed.flights));
  check("Turkish-operated codeshares are recorded for the two connecting legs", parsed.flights.filter((f) => f.operatedBy).map((f) => f.operatedBy).join(",") === "TURKISH AIRLINES,TURKISH AIRLINES", JSON.stringify(parsed.flights.map((f) => f.operatedBy)));
  check("three outbound and three inbound legs are grouped locally", parsed.flights.filter((f) => f.direction === "OUT").length === 3 && parsed.flights.filter((f) => f.direction === "IN").length === 3, JSON.stringify(parsed.flights.map((f) => f.direction)));
}

/* ================================================================== */
/* 10. Gemini 503 -> retry, fallback model, clear message              */
/* ================================================================== */
{
  console.log("\n[AI 503] transient errors retry, fall back, and never look like parse errors");
  const { callModelWithRetry, extractFlightsWithAI, AiError, isTransientStatus, backoffDelay, modelChain } =
    await import("../src/lib/ai");

  check("503 classified transient", isTransientStatus(503));
  check("429 classified transient", isTransientStatus(429));
  check("500 classified transient", isTransientStatus(500));
  check("400 NOT transient", !isTransientStatus(400));
  check("404 NOT transient", !isTransientStatus(404));
  check("backoff grows", backoffDelay(2, 700) > backoffDelay(1, 700) - 1);
  check("Retry-After honoured", backoffDelay(1, 700, 3) === 3000);

  const settings = {
    enabled: true,
    provider: "gemini" as const,
    apiKey: "test-key",
    model: "gemini-2.5-pro",
    baseUrl: "",
    fallbackModels: "gemini-2.0-flash",
    searchOnline: false, // not exercised by these retry/model-chain tests
  };
  check("model chain starts with the configured model", modelChain(settings)[0] === "gemini-2.5-pro", modelChain(settings).join(","));
  check("model chain includes the user fallback", modelChain(settings).includes("gemini-2.0-flash"));
  check("built-in Gemini fallbacks include the current suggested models", ["gemini-3.8-flash", "gemini-3.7-flash", "gemini-3.6-flash"].every((model) => modelChain({ ...settings, fallbackModels: "" }).includes(model)), modelChain({ ...settings, fallbackModels: "" }).join(","));

  const realFetch = globalThis.fetch;
  const noSleep = async () => {};

  // A. always 503 -> friendly "temporarily unavailable", never a parse error
  {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return new Response(
        JSON.stringify({ error: { code: 503, status: "UNAVAILABLE", message: "This model is currently experiencing high demand." } }),
        { status: 503, headers: { "Content-Type": "application/json" } }
      );
    }) as typeof fetch;
    let err: unknown = null;
    try {
      await callModelWithRetry("some itinerary", settings, { sleep: noSleep, attemptsPerModel: 2 });
    } catch (e) {
      err = e;
    }
    globalThis.fetch = realFetch;
    check("persistent 503 throws AiError", err instanceof AiError, String(err));
    check("persistent 503 is marked transient", (err as InstanceType<typeof AiError>)?.transient === true);
    check("message says temporarily unavailable", /temporarily unavailable/i.test((err as Error)?.message ?? ""), (err as Error)?.message);
    check("message does NOT blame the itinerary", !/itinerary parsing|invalid itinerary|could not parse/i.test((err as Error)?.message ?? ""));
    check("retried across attempts and models", calls >= 4, `calls=${calls}`);
  }

  // A2. A provider that never settles is canceled by the total deadline.
  {
    globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error("request aborted")), { once: true });
    })) as typeof fetch;
    const started = Date.now();
    let err: unknown = null;
    try {
      await callModelWithRetry("some itinerary", settings, { totalTimeoutMs: 25, requestTimeoutMs: 1000 });
    } catch (e) {
      err = e;
    }
    const elapsed = Date.now() - started;
    globalThis.fetch = realFetch;
    check("hung provider request is canceled at the overall deadline", err instanceof AiError && (err as InstanceType<typeof AiError>).timedOut, String(err));
    check("overall AI deadline returns promptly", elapsed < 500, `elapsed=${elapsed}ms`);
  }

  // B. 503 once, then success -> recovers silently
  {
    let calls = 0;
    const notes: string[] = [];
    globalThis.fetch = (async () => {
      calls++;
      if (calls === 1) return new Response("{}", { status: 503 });
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      flights: [
                        { airline: "BA", flightNumber: "296", origin: "ORD", destination: "LHR", date: { day: 20, month: 10 }, departure: "09:00", arrival: "23:00", cabin: "BUSINESS" },
                      ],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as typeof fetch;
    const flights = await extractFlightsWithAI("text", settings, {
      sleep: noSleep,
      onAttempt: (i) => notes.push(i.message),
    });
    globalThis.fetch = realFetch;
    check("recovers after one 503", flights.length === 1 && flights[0].airline === "BA", JSON.stringify(flights));
    check("user saw a retry note, not a raw error", notes.some((n) => /busy|retrying/i.test(n)), JSON.stringify(notes));
  }

  // C. model 404 -> next model in the chain is used
  {
    let calls = 0;
    globalThis.fetch = (async (url: string | URL | Request) => {
      calls++;
      const u = String(url);
      if (u.includes("gemini-2.5-pro")) return new Response("{}", { status: 404 });
      return new Response(
        JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ flights: [{ airline: "EY", flightNumber: "10", origin: "JFK", destination: "AUH", date: { day: 20, month: 10 }, departure: "09:00", arrival: "08:30", arrivalDayOffset: 1, cabin: "BUSINESS" }] }) }] } }] }),
        { status: 200 }
      );
    }) as typeof fetch;
    const flights = await extractFlightsWithAI("text", settings, { sleep: noSleep });
    globalThis.fetch = realFetch;
    check("unavailable model skipped, fallback used", flights[0]?.airline === "EY", JSON.stringify(flights));
    check("404 model not retried repeatedly", calls <= 3, `calls=${calls}`);
  }

  // D. A stale saved model 404 falls through to a current built-in model.
  {
    const currentModelSettings = { ...settings, model: "gemini-3.5-flash", fallbackModels: "" };
    const attempted: string[] = [];
    globalThis.fetch = (async (url: string | URL | Request) => {
      const urlText = String(url);
      if (urlText.includes("/v1beta/models?")) {
        return new Response(JSON.stringify({ models: [{ name: "models/gemini-3.8-flash", supportedGenerationMethods: ["generateContent"] }] }), { status: 200 });
      }
      const model = urlText.match(/models\/([^:]+):/)?.[1] ?? "unknown";
      attempted.push(decodeURIComponent(model));
      if (model.includes("gemini-3.5-flash")) return new Response("{}", { status: 404 });
      return new Response(
        JSON.stringify({ candidates: [{ content: { parts: [{ text: "{}" }] } }] }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as typeof fetch;
    const result = await callModelWithRetry("text", currentModelSettings, { sleep: noSleep, attemptsPerModel: 1 });
    globalThis.fetch = realFetch;
    check("404 on saved Gemini model automatically succeeds with current fallback", result.model === "gemini-3.8-flash", result.model);
    check("fallback chain only advances after one 404", attempted.join(",") === "gemini-3.5-flash,gemini-3.8-flash", attempted.join(","));
  }

  // E. A model absent from the built-in aliases is discovered from Google's model list.
  {
    const unknownModelSettings = { ...settings, model: "gemini-retired-test-model", fallbackModels: "" };
    const generationModels: string[] = [];
    globalThis.fetch = (async (url: string | URL | Request) => {
      const urlText = String(url);
      if (urlText.includes("/v1beta/models?")) {
        return new Response(JSON.stringify({
          models: [{ name: "models/gemini-account-flash", supportedGenerationMethods: ["generateContent"] }],
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      const model = urlText.match(/models\/([^:]+):/)?.[1] ?? "unknown";
      generationModels.push(decodeURIComponent(model));
      if (model === "gemini-retired-test-model") return new Response("model not found", { status: 404 });
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "{}" }] } }] }), { status: 200 });
    }) as typeof fetch;
    const result = await callModelWithRetry("text", unknownModelSettings, { sleep: noSleep, attemptsPerModel: 1 });
    globalThis.fetch = realFetch;
    check("automatically discovers a Gemini model enabled for the API key", result.model === "gemini-account-flash", result.model);
    check("discovered model is tried immediately after the configured model", generationModels.join(",") === "gemini-retired-test-model,gemini-account-flash", generationModels.join(","));
  }

  // F. If every model is missing, report a permanent model error, not a temporary outage.
  {
    const missingModelSettings = { ...settings, model: "gemini-retired-test-model", fallbackModels: "" };
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return new Response("model not found", { status: 404 });
    }) as typeof fetch;
    let err: unknown = null;
    try {
      await callModelWithRetry("text", missingModelSettings, { sleep: noSleep, attemptsPerModel: 1 });
    } catch (e) {
      err = e;
    }
    globalThis.fetch = realFetch;
    check("exhausted 404 chain is non-transient", err instanceof AiError && err.status === 404 && !err.transient, String(err));
    check("exhausted 404 explains that the model was not found", /No configured Gemini model was found/i.test((err as Error)?.message ?? ""), (err as Error)?.message);
    check("404 tries each distinct candidate once plus one live-model lookup", calls === modelChain(missingModelSettings).length + 1, `calls=${calls}`);
  }

  // F. A 400 is a request-validation error; preserve its response, do not hide it behind model fallbacks.
  {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return new Response(JSON.stringify({ error: { message: "temperature is not supported for this model" } }), { status: 400 });
    }) as typeof fetch;
    let err: unknown = null;
    try {
      await callModelWithRetry("text", { ...settings, model: "gemini-3.8-flash", fallbackModels: "" }, { sleep: noSleep, attemptsPerModel: 1 });
    } catch (e) {
      err = e;
    }
    globalThis.fetch = realFetch;
    check("400 request error is shown as non-transient with provider detail", err instanceof AiError && err.status === 400 && !err.transient && /temperature is not supported/i.test(err.message), String(err));
    check("400 does not fan out across model IDs", calls === 1, `calls=${calls}`);
  }

  // G. A TTS-only Gemini model's text-modality 400 skips to a text-capable fallback.
  {
    const ttsSettings = { ...settings, model: "gemini-2.5-flash-preview-tts", fallbackModels: "" };
    const attempted: string[] = [];
    const notes: string[] = [];
    globalThis.fetch = (async (url: string | URL | Request) => {
      const model = String(url).match(/models\/([^:]+):/)?.[1] ?? "unknown";
      attempted.push(decodeURIComponent(model));
      if (model.includes("preview-tts")) {
        return new Response(JSON.stringify({ error: { message: "The requested combination of response modalities (TEXT) is not supported by the model. It accepts the following combination of response modalities: AUDIO" } }), { status: 400 });
      }
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "{}" }] } }] }), { status: 200 });
    }) as typeof fetch;
    const result = await callModelWithRetry("text", ttsSettings, { attemptsPerModel: 1, onAttempt: (info) => notes.push(info.message) });
    globalThis.fetch = realFetch;
    check("text-incompatible TTS model falls back successfully", result.model === "gemini-3.8-flash", result.model);
    check("text modality incompatibility skips directly to the next model", attempted.join(",") === "gemini-2.5-flash-preview-tts,gemini-3.8-flash", attempted.join(","));
    check("UI progress explains the incompatible model fallback", notes.some((message) => /cannot return text/i.test(message)), JSON.stringify(notes));
  }

  // H. When enabled, Gemini extraction uses Google Search grounding, and falls back cleanly if grounding quota is exhausted.
  {
    const groundedSettings = { ...settings, model: "gemini-3.8-flash", fallbackModels: "", searchOnline: true };
    const requests: Array<{ tools?: unknown; generationConfig?: { responseMimeType?: string }; system_instruction?: { parts?: Array<{ text?: string }> } }> = [];
    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}"));
      requests.push(body);
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ flights: [] }) }] } }] }), { status: 200 });
    }) as typeof fetch;
    await callModelWithRetry("itinerary text", groundedSettings, { attemptsPerModel: 1, search: true });
    globalThis.fetch = realFetch;
    check("enabled Gemini extraction includes Google Search grounding tool", Array.isArray(requests[0]?.tools) && (requests[0]?.tools as Array<{ google_search?: unknown }>)[0]?.google_search !== undefined, JSON.stringify(requests[0]));
    check("grounded extraction avoids incompatible JSON mode while prompt still requests JSON", requests[0]?.generationConfig?.responseMimeType === undefined && requests[0]?.system_instruction?.parts?.[0]?.text?.includes("Output JSON only") === true);
  }

  // H2. 429 from grounded extraction retries once without the Search tool.
  {
    const groundedSettings = { ...settings, model: "gemini-3.8-flash", fallbackModels: "", searchOnline: true };
    const toolsByRequest: unknown[] = [];
    let calls = 0;
    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}"));
      toolsByRequest.push(body.tools);
      calls++;
      if (calls === 1) return new Response("quota", { status: 429 });
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ flights: [] }) }] } }] }), { status: 200 });
    }) as typeof fetch;
    const result = await callModelWithRetry("itinerary text", groundedSettings, { attemptsPerModel: 1, search: true });
    globalThis.fetch = realFetch;
    check("Search quota fallback still returns a successful extraction", result.content.includes("flights"), result.content);
    check("429 fallback retries without grounding exactly once", calls === 2 && Array.isArray(toolsByRequest[0]) && toolsByRequest[1] === undefined, JSON.stringify(toolsByRequest));
  }

  // I. 401 -> fatal, no pointless retries
  {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return new Response("{}", { status: 401 });
    }) as typeof fetch;
    let err: unknown = null;
    try {
      await callModelWithRetry("t", settings, { sleep: noSleep });
    } catch (e) {
      err = e;
    }
    globalThis.fetch = realFetch;
    check("401 is fatal", (err as InstanceType<typeof AiError>)?.fatal === true);
    check("401 tried exactly once", calls === 1, `calls=${calls}`);
  }

  // H. AI failure never fabricates segments
  {
    globalThis.fetch = (async () => new Response("{}", { status: 503 })) as typeof fetch;
    let err: unknown = null;
    let flights: unknown = null;
    try {
      flights = await extractFlightsWithAI("t", settings, { sleep: noSleep, attemptsPerModel: 1 });
    } catch (e) {
      err = e;
    }
    globalThis.fetch = realFetch;
    check("no flights invented on failure", flights === null && err !== null);
  }
}

/* ================================================================== */
/* OVERNIGHT CONNECTIONS — a leg can never depart before the previous  */
/* one lands (card prints the journey date once, per-leg clocks only)  */
/* ================================================================== */
{
  console.log("\n[Style C · dates] BA BOM-LAX round trip: LHR-BOM rolls to 18MAR");
  const input = `Mumbai to Los Angeles

Round-trip, 1 Traveler

British Airways

BOM → LAX

Wed, Oct 21

1 stop • 23h 10m

9:30 am - 3:00 pm(10h 00m)

Chhatrapati Shivaji Intl (BOM) - Heathrow (LHR)

British Airways 134

Business

Wide-body jet

Boeing 777

1h 55m•Change planes in London (LHR)

4:55 pm - 8:10 pm(11h 15m)

Heathrow (LHR) - Los Angeles (LAX)

British Airways 1609

Business

Operated by American Airlines

Wide-body jet

Boeing 777-300ER

British Airways

LAX → BOM

Wed, Mar 17

1 stop • 21h 45m

7:25 pm - 1:05 pm(10h 40m)

Arrives Thu, Mar 18

Los Angeles (LAX) - Heathrow (LHR)

Overnight flight

British Airways 1509

Business

Operated by American Airlines

Wide-body jet

Boeing 787-9 Dreamliner

2h 00m•Change planes in London (LHR)

3:05 pm - 5:40 am(9h 05m)

Arrives Fri, Mar 19

Heathrow (LHR) - Chhatrapati Shivaji Intl (BOM)

Overnight flight

British Airways 135

Business

Wide-body jet

Boeing 787-8 Dreamliner`;
  const r = convert(input);
  check(
    "itinerary + additional",
    r.itinerary ===
      `1 BA 134 21OCT BOM LHR 930A 300P 777 10.00 0 N  CABIN-BUSINESS
2 BA 1609 21OCT LHR LAX 455P 810P 77W 11.15 0 N  CABIN-BUSINESS
*LHR-LAX OPERATED BY AMERICAN AIRLINES
3 BA 1509 17MAR LAX LHR 725P 105P¥1 789 10.40 0 N  CABIN-BUSINESS
*LAX-LHR OPERATED BY AMERICAN AIRLINES
4 BA 135 18MAR LHR BOM 305P 540A¥1 788 9.05 0 N  CABIN-BUSINESS

<--additional-->
1 BA 134J 21OCT
2 BA 1609J 21OCT
3 BA 1509J 17MAR
4 BA 135J 18MAR`,
    r.itinerary
  );
  check("outbound chain", r.outbound === "0BA134J21OCTBOMLHRNN1§0BA1609J21OCTLHRLAXNN1", r.outbound);
  check("return chain", r.inbound === "0BA1509J17MARLAXLHRNN1§0BA135J18MARLHRBOMNN1", r.inbound);
  check(
    "individual sells",
    r.individual ===
      `1- 0BA134J21OCTBOMLHRGK1
2- 0BA1609J21OCTLHRLAXGK1
3- 0BA1509J17MARLAXLHRGK1
4- 0BA135J18MARLHRBOMGK1`,
    r.individual
  );
  check("same-day connection untouched (21OCT)", !/BA 1609 22OCT/.test(r.itinerary), r.itinerary);
}

{
  console.log("\n[Style C · dates] connection dated from the printed layover time");
  // No per-leg dates and no 'Arrives' line: the connection is dated from the
  // previous leg's landing, which is the next day after a red-eye.
  const input = `Departing flight Wed, Mar 17

LAX → BOM

7:25 pm - 1:05 pm(10h 40m)

Los Angeles (LAX) - Heathrow (LHR)

British Airways 1509

Business

Boeing 787-9 Dreamliner

2h 00m•Change planes in London (LHR)

3:05 pm - 5:40 am(9h 05m)

Heathrow (LHR) - Chhatrapati Shivaji Intl (BOM)

British Airways 135

Business

Boeing 787-8 Dreamliner`;
  const r = convert(input);
  check("red-eye keeps its own date", r.itinerary.includes("BA 1509 17MAR LAX LHR 725P 105P¥1"), r.itinerary);
  check("connection rolls to 18MAR", r.itinerary.includes("BA 135 18MAR LHR BOM 305P 540A¥1"), r.itinerary);
}

{
  console.log("\n[Style C · dates] 26-hour layover dated from the printed connection time");
  const input = `Departing flight Wed, Mar 17

LAX → BOM

7:25 pm - 1:05 pm(10h 40m)

Los Angeles (LAX) - Heathrow (LHR)

British Airways 1509

Business

Boeing 787-9 Dreamliner

26h 00m•Change planes in London (LHR)

3:05 pm - 5:40 am(9h 05m)

Heathrow (LHR) - Chhatrapati Shivaji Intl (BOM)

British Airways 135

Business

Boeing 787-8 Dreamliner`;
  const r = convert(input);
  check("overnight stopover rolls two days", r.itinerary.includes("BA 135 19MAR LHR BOM 305P 540A¥1"), r.itinerary);
}

{
  console.log("\n[Style C · dates] a printed per-leg date is never overridden");
  // HND → YYZ crosses the date line and lands the same calendar day, so the
  // connection printed for Feb 27 must stay on Feb 27.
  const input = `Tokyo (HND) → Toronto (YYZ)
Thu, Feb 27
Air Canada 2
Boeing 777
Departure 6:50 PM · Arrival 4:55 PM
Premium Economy (A)
Duration: 12 hr 5 min

Toronto (YYZ) → Charlotte (CLT)
Thu, Feb 27
Air Canada 8749
Embraer 175
Departure 6:55 PM · Arrival 9:06 PM
Economy (G)
Duration: 2 hr 11 min`;
  const r = convert(input);
  check("printed 27FEB kept", r.itinerary.includes("AC 8749 27FEB YYZ CLT 655P 906P"), r.itinerary);
}

{
  console.log("\n[Style C · dates] enforceConnectionDates unit rules");
  const leg = (over: Partial<RawFlight>): RawFlight => ({
    airline: "BA",
    number: "1",
    origin: "AAA",
    dest: "BBB",
    date: { day: 17, month: 3 },
    dep: 600,
    arr: 900,
    arrDay: 0,
    order: 0,
    direction: "OUT",
    ...over,
  });

  const chain = [
    leg({ number: "1509", origin: "LAX", dest: "LHR", dep: 1165, arr: 785, arrDay: 1 }),
    leg({ number: "135", origin: "LHR", dest: "BOM", dep: 905, arr: 340, arrDay: 1, order: 1 }),
  ];
  const fixes = enforceConnectionDates(chain);
  check("impossible connection rolled forward", chain[1].date!.day === 18 && fixes.length === 1, JSON.stringify(chain[1].date));
  check("reports the leg it connects from", fixes[0]?.prev.number === "1509" && fixes[0]?.landsOn.day === 18, JSON.stringify(fixes[0]?.landsOn));

  const explicit = [
    leg({ number: "2", origin: "HND", dest: "YYZ", dep: 1130, arr: 1015, arrDay: 1 }),
    leg({ number: "8749", origin: "YYZ", dest: "CLT", dep: 1135, arr: 1266, order: 1, dateExplicit: true }),
  ];
  enforceConnectionDates(explicit);
  check("printed date left alone", explicit[1].date!.day === 17, JSON.stringify(explicit[1].date));

  const separate = [
    leg({ number: "1509", origin: "LAX", dest: "LHR", dep: 1165, arr: 785, arrDay: 1 }),
    leg({ number: "135", origin: "LHR", dest: "BOM", dep: 905, arr: 340, arrDay: 1, order: 1, direction: "IN" }),
  ];
  enforceConnectionDates(separate);
  check("never chains across outbound/return", separate[1].date!.day === 17, JSON.stringify(separate[1].date));

  const notConnected = [
    leg({ number: "1509", origin: "LAX", dest: "LHR", dep: 1165, arr: 785, arrDay: 1 }),
    leg({ number: "135", origin: "CDG", dest: "BOM", dep: 905, arr: 340, arrDay: 1, order: 1 }),
  ];
  enforceConnectionDates(notConnected);
  check("never chains when it is not a connection", notConnected[1].date!.day === 17, JSON.stringify(notConnected[1].date));

  const fine = [
    leg({ number: "134", origin: "BOM", dest: "LHR", dep: 570, arr: 900 }),
    leg({ number: "1609", origin: "LHR", dest: "LAX", dep: 1015, arr: 1210, order: 1 }),
  ];
  check("valid connection untouched", enforceConnectionDates(fine).length === 0 && fine[1].date!.day === 17);
}

console.log(`\n==== ${pass} passed, ${fail} failed ====`);
process.exit(fail ? 1 : 0);
