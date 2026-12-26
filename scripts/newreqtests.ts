import { redactPersonalDetails } from "../src/lib/redact";
import { assembleFromSegments, convertFlights, convertToSabre as convert, mergeAiFallback, mergeSourceFlights } from "../src/lib/converter";
import { shouldAutoRunAi, toRawFlights } from "../src/lib/ai";
import { saveLearnedClass, clearLearnedClasses } from "../src/lib/cabinClasses";
import { canSaveItinerary, learnItinerary, learnFlight, findLearnedItinerary, forgetItineraryForText, clearLearned } from "../src/lib/learning";
import { shouldPrintOperatedBy } from "../src/lib/sabre";
import { inferFleetRouteEquipment, inferRouteEquipment, lookupKnownFlight } from "../src/lib/knownFlights";
import { ocrCleanText, parseItineraryText } from "../src/lib/parser";
import { needsFinePrintPass } from "../src/lib/ocr";
import { correctKnownFlightRoutes, reconcileFlightsWithJourneyHeadings } from "../src/lib/itineraryConsistency";

function assert(condition: boolean, msg: string) {
  if (!condition) {
    console.error(`FAIL: ${msg}`);
    process.exit(1);
  }
  console.log(`PASS: ${msg}`);
}

console.log("=== Testing Operator Priority & Carrier Aliases ===");
assert(!shouldPrintOperatedBy("AS", "Alaska Airlines"), "AS and Alaska Airlines are same carrier");
assert(!shouldPrintOperatedBy("AS", "ALASKA"), "AS and ALASKA are same carrier");
assert(!shouldPrintOperatedBy("AF", "Air France"), "AF and Air France are same carrier");
assert(!shouldPrintOperatedBy("LX", "Swiss"), "LX and Swiss are same carrier");
assert(!shouldPrintOperatedBy("LX", "SWISS INTERNATIONAL AIR LINES"), "LX and Swiss International Air Lines are same carrier");

console.log("=== SriLankan UL offline alias and supplied flight lookup ===");
const ulOfflineResult = convert("1 UL 173 L 11FEB CMB BLR SS1 105A 230A", null);
assert(ulOfflineResult.segments.length === 1 && ulOfflineResult.segments[0]?.airline === "UL", "UL 173 compact Sabre row is parsed locally without AI");
assert(ulOfflineResult.segments[0]?.equip === "320" && ulOfflineResult.segments[0]?.elapsed === 85, "Supplied UL 173 aircraft and duration are filled from the offline flight table");
const offlineLh760Correction = correctKnownFlightRoutes([{ airline: "LH", number: "760", origin: "FRA", dest: "MYR", arrDay: 1, order: 0 }]);
assert(offlineLh760Correction.flights[0]?.origin === "FRA" && offlineLh760Correction.flights[0]?.dest === "DEL", "Exact offline LH 760 route reference corrects the AI's unsupported MYR endpoint even when OCR drops trip headings");
const explicitLocalLh760 = mergeSourceFlights([{ airline: "LH", number: "760", origin: "FRA", dest: "BLR", date: { day: 14, month: 1 }, dep: 800, arr: 95, arrDay: 1, order: 0 }], offlineLh760Correction.flights);
assert(explicitLocalLh760[0]?.dest === "BLR", "An explicit current local route still takes priority over the offline LH 760 fallback");
assert(!shouldAutoRunAi(ulOfflineResult) && ulOfflineResult.issues.length === 0, "Known UL 173 schedule needs no online lookup");
assert(lookupKnownFlight("UL", "173", "CMB", "BLR")?.equip === "320", "UL 173 is in the offline exact-flight reference list");

console.log("=== Screenshot itinerary headings repair wrong AI endpoint and connection order ===");
const myrDelhiCmbMyrText = `Myrtle Beach (MYR) → Delhi (DEL) on Wed, Jan 13
Myrtle Beach (MYR) → Newark (EWR) on Wed, Jan 13
United 3420 operated by Republic Airways Dba United Express; 11:27 AM to 1:26 PM; Embraer 175; Economy (Q)
Newark (EWR) → Frankfurt (FRA); 6:00 PM to 7:20 AM; Lufthansa 403; Boeing 747; Premium Economy (N)
Frankfurt (FRA) → Delhi (DEL) on Thu, Jan 14; 1:20 PM to 1:35 AM; Lufthansa 760; Boeing 787; Premium Economy (N)
Colombo (CMB) → Myrtle Beach (MYR) on Thu, Feb 11
Colombo (CMB) → Bengaluru (BLR); 1:05 AM to 2:30 AM; SriLankan 173; Airbus A320; Economy (L)
Bengaluru (BLR) → Frankfurt (FRA); 3:30 AM to 9:10 AM; Lufthansa 755; Boeing 747; Premium Economy (E)
Frankfurt (FRA) → Newark (EWR); 11:05 AM to 1:55 PM; Lufthansa 7603; Boeing 777; Premium Economy (E); Operated by United
Newark (EWR) → Myrtle Beach (MYR); 3:20 PM to 5:29 PM; United 3557; Embraer 175; Economy (M)`;
const misreadScreenshotFlights = [
  { airline: "UA", number: "3420", origin: "MYR", dest: "EWR", date: { day: 13, month: 1 }, dep: 687, arr: 806, arrDay: 0 as const, bookingClass: "Q", cabin: "ECONOMY" as const, equip: "175", operatedBy: "REPUBLIC AIRWAYS DBA UNITED EXPRESS", order: 0 },
  { airline: "LH", number: "403", origin: "EWR", dest: "FRA", date: { day: 13, month: 1 }, dep: 1080, arr: 440, arrDay: 1 as const, bookingClass: "N", cabin: "PREMIUM ECONOMY" as const, equip: "744", order: 1 },
  { airline: "LH", number: "760", origin: "FRA", dest: "BLR", date: { day: 14, month: 1 }, dep: 800, arr: 95, arrDay: 1 as const, bookingClass: "N", cabin: "PREMIUM ECONOMY" as const, equip: "787", order: 2 },
  { airline: "LH", number: "755", origin: "BLR", dest: "FRA", date: { day: 11, month: 2 }, dep: 210, arr: 550, arrDay: 0 as const, bookingClass: "E", cabin: "PREMIUM ECONOMY" as const, equip: "744", order: 3 },
  { airline: "LH", number: "7603", origin: "FRA", dest: "EWR", date: { day: 11, month: 2 }, dep: 665, arr: 835, arrDay: 0 as const, bookingClass: "E", cabin: "PREMIUM ECONOMY" as const, equip: "777", operatedBy: "UNITED", order: 4 },
  { airline: "UA", number: "3557", origin: "EWR", dest: "MYR", date: { day: 11, month: 2 }, dep: 920, arr: 1029, arrDay: 0 as const, bookingClass: "M", cabin: "ECONOMY" as const, equip: "175", operatedBy: "REPUBLIC AIRWAYS DBA UNITED EXPRESS", order: 5 },
  { airline: "UL", number: "173", origin: "CMB", dest: "BLR", date: { day: 11, month: 2 }, dep: 65, arr: 150, arrDay: 0 as const, bookingClass: "L", cabin: "ECONOMY" as const, equip: "320", order: 6 },
];
const repairedScreenshot = reconcileFlightsWithJourneyHeadings(myrDelhiCmbMyrText, misreadScreenshotFlights);
assert(!repairedScreenshot.issues.some((issue) => issue.level === "error"), "Explicit trip headings validate and safely repair the AI result");
assert(repairedScreenshot.flights.map((flight) => `${flight.airline}${flight.number}:${flight.origin}-${flight.dest}`).join(",") === "UA3420:MYR-EWR,LH403:EWR-FRA,LH760:FRA-DEL,UL173:CMB-BLR,LH755:BLR-FRA,LH7603:FRA-EWR,UA3557:EWR-MYR", "Heading endpoints and unique airport connections restore all seven legs in correct journey order");
assert(repairedScreenshot.flights.map((flight) => flight.direction).join(",") === "OUT,OUT,OUT,IN,IN,IN,IN", "Repaired route order yields three outbound and four inbound flights");
const repairedScreenshotResult = convertFlights(repairedScreenshot.flights, null, repairedScreenshot.issues);
assert(repairedScreenshotResult.outbound === "0UA3420Q13JANMYREWRNN1§0LH403N13JANEWRFRANN1§0LH760N14JANFRADELNN1", "Outbound chained sells follow the heading-validated MYR-EWR-FRA-DEL route");
assert(repairedScreenshotResult.inbound === "0UL173L11FEBCMBBLRNN1§0LH755E11FEBBLRFRANN1§0LH7603E11FEBFRAEWRNN1\n0UA3557M11FEBEWRMYRNN1", "Return sells start at CMB and keep Sabre's three-segment chain limit");
assert(repairedScreenshotResult.segments[1]?.cabin === "PREMIUM ECONOMY" && repairedScreenshotResult.segments[4]?.cabin === "PREMIUM ECONOMY", "Premium Economy is preserved as its own cabin label, not shortened to Premium");
assert(toRawFlights({ flights: [{ airline: "LH", flightNumber: "403", origin: "EWR", destination: "FRA", cabin: "Premium Economy", bookingClass: "N" }] })[0]?.cabin === "PREMIUM ECONOMY", "AI structured output retains Premium Economy distinctly");
const brokenRouteGuard = reconcileFlightsWithJourneyHeadings(myrDelhiCmbMyrText, misreadScreenshotFlights.map((flight) => ({ ...flight, origin: flight.airline === "LH" && flight.number === "755" ? "KUL" : flight.origin })));
assert(brokenRouteGuard.issues.some((issue) => issue.level === "error"), "Ambiguous/disconnected AI routes are rejected rather than trusted for memory");
clearLearned();
learnItinerary(myrDelhiCmbMyrText, misreadScreenshotFlights);
const correctedCachedScreenshot = convert(myrDelhiCmbMyrText, null);
assert(correctedCachedScreenshot.segments.map((segment) => `${segment.airline}${segment.num}:${segment.origin}-${segment.dest}`).join(",").includes("LH760:FRA-DEL,UL173:CMB-BLR,LH755:BLR-FRA"), "Previously cached misordered screenshot memory is corrected before reuse");
clearLearned();

// A single, status-free itinerary row still contains enough information to
// build a sell; an unfamiliar carrier code must not make the parser return zero flights.
const nmSingleRow = convert("3 NM 179 D 23MAR BOB PPT 645P 735P", null);
assert(nmSingleRow.segments.length === 1, "Single NM 179 Sabre row is recognized locally");
assert(nmSingleRow.segments[0]?.origin === "BOB" && nmSingleRow.segments[0]?.dest === "PPT", "NM row preserves its separated airport pair");
assert(nmSingleRow.outbound === "0NM179D23MARBOBPPTNN1" && nmSingleRow.inbound === "", "Single NM row yields a one-way sell despite missing equipment");
assert(nmSingleRow.individual.includes("0NM179D23MARBOBPPTGK1"), "Single NM row yields its Individual sell");
assert(nmSingleRow.segments[0]?.equip === "---" && shouldAutoRunAi(nmSingleRow), "Missing NM equipment stays explicit and may use the configured lookup fallback");

// A carrier label immediately followed by a clock must not be parsed as a
// flight number (e.g. OCR text: "+ Swiss 4:50 AM"). Leg route rows remain the
// only route evidence until the AI can resolve the missing scheduled numbers.
const swissCardOcr = `$1,488 Off Retail AWD\n+ Swiss 4:50 AM — 5:30 PM · 23h 10m · BLR to MIA via ZRH\nBangalore (BLR) to Zürich (ZRH) · Mon, Dec 14\nLX 141 (Operated by Swiss)\n4:50 AM to 10:50 AM (10h 30m)\nAirbus A330-300 | Business Class (J)\n2h Layover · Zürich, Switzerland. This is a connecting flight in ZRH.\nZürich (ZRH) to Miami (MIA) · Mon, Dec 14\nLX 64 (Operated by Swiss)\n12:50 PM to 5:30 PM (10h 40m)\nBoeing 777-300ER | Business Class (Z)`;
const swissCardResult = convert(swissCardOcr, null);
assert(swissCardResult.segments.length === 2, `Swiss search card yields both legs, got ${swissCardResult.segments.length}`);
assert(!swissCardResult.segments.some((s) => s.airline === "LX" && s.num === "4"), "Swiss 4:50 AM is recognized as a time, never bogus flight LX 4");
const compactSwissClock = convert("+ Swiss 450AM to 530PM · 23h 10m · BLR to MIA via ZRH", null);
assert(!compactSwissClock.segments.some((s) => s.airline === "LX" && s.num === "450"), "OCR compact clock Swiss 450AM is never misread as flight LX 450");
assert(swissCardResult.itinerary === `1 LX 141 14DEC BLR ZRH 450A 1050A 333 10.30 0 N  CABIN-BUSINESS\n2 LX 64 14DEC ZRH MIA 1250P 530P 77W 10.40 0 N  CABIN-BUSINESS\n\n<--additional-->\n1 LX 141J 14DEC\n2 LX 64Z 14DEC`, "Swiss card produces both exact Sabre legs with separate classes and equipment");
assert(swissCardResult.outbound === "0LX141J14DECBLRZRHNN1§0LX64Z14DECZRHMIANN1", "Swiss connection outbound chain contains both NN1 sells");
assert(swissCardResult.individual === "1- 0LX141J14DECBLRZRHGK1\n2- 0LX64Z14DECZRHMIAGK1", "Swiss individual sells contain both numbered GK1 legs");

// Screenshot regression: the local parser used to drop both Air Tanzania legs.
// Their route/time rows were then absorbed into the neighboring QR flight,
// corrupting QR 1487's arrival and elapsed time as well.
const qatarTanzaniaOcr = `San Francisco (SFO) to Zanzibar (ZNZ) on Mon, Mar 8
San Francisco (SFO) to Doha (DOH) on Mon, Mar 8 3:35 PM to 6:00 PM (15h 25m)
= San Francisco (SFO) to Doha (DOH) on Mon, Mar 8 3:35 PM to 6:00 PM (15h 25m)
= Qatar Airways 738 Airbus A350 Business (P)
--- LAYOVER IN DOH (8H 5M) ---
Doha (DOH) to Zanzibar (ZNZ) on Wed, Mar 10 2:05 AM to 7:30 AM (5h 25m)
= Doha (DOH) to Zanzibar (ZNZ) on Wed, Mar 10 2:05 AM to 7:30 AM (5h 25m)
= Qatar Airways 1487 Boeing 787 Business (P)
Zanzibar (ZNZ) to Arusha (ARK) on Wed, Mar 10
4 Zanzibar (ZNZ) to Arusha (ARK) on Wed, Mar 10 1:50 PM to 3:00 PM (1h 10m)
4 Air Tanzania 136 De Havilland-Bombardier Dash-8 Business (D)
Arusha (ARK) to San Francisco (SFO) on Wed, Mar 17
4 Arusha (ARK) to Zanzibar (ZNZ) on Wed, Mar 17 12:40 PM to 1:40 PM (1h 0m)
Air Tanzania 145 De Havilland-Bombardier Dash-8 Business (D)
--- LAYOVER IN ZNZ (3H 35M) ---
Zanzibar (ZNZ) to Doha (DOH) on Wed, Mar 17 5:15 PM to 10:50 PM (5h 35m)
= Zanzibar (ZNZ) to Doha (DOH) on Wed, Mar 17 5:15 PM to 10:50 PM (5h 35m)
= Qatar Airways 1488 Boeing 787 Business (P)
--- LAYOVER IN DOH (8H 50M) ---
Doha (DOH) to San Francisco (SFO) on Thu, Mar 18 7:40 AM to 2:15 PM (16h 35m)
= Doha (DOH) to San Francisco (SFO) on Thu, Mar 18 7:40 AM to 2:15 PM (16h 35m)
= Qatar Airways 737 Airbus A350 Business (P)`;
const qatarTanzania = convert(ocrCleanText(qatarTanzaniaOcr), null);
assert(qatarTanzania.segments.length === 6, `Qatar/Air Tanzania screenshot retains all six physical legs, got ${qatarTanzania.segments.length}`);
assert(qatarTanzania.itinerary === `1 QR 738 08MAR SFO DOH 335P 600P¥1 350 15.25 0 N  CABIN-BUSINESS
2 QR 1487 10MAR DOH ZNZ 205A 730A 787 5.25 0 N  CABIN-BUSINESS
3 TC 136 10MAR ZNZ ARK 150P 300P DH8 1.10 0 N  CABIN-BUSINESS
4 TC 145 17MAR ARK ZNZ 1240P 140P DH8 1.00 0 N  CABIN-BUSINESS
5 QR 1488 17MAR ZNZ DOH 515P 1050P 787 5.35 0 N  CABIN-BUSINESS
6 QR 737 18MAR DOH SFO 740A 215P 350 16.35 0 N  CABIN-BUSINESS

<--additional-->
1 QR 738P 08MAR
2 QR 1487P 10MAR
3 TC 136D 10MAR
4 TC 145D 17MAR
5 QR 1488P 17MAR
6 QR 737P 18MAR`, "Qatar/Air Tanzania screenshot preserves dates, arrivals, generic Dash-8 code, durations and booking classes");
assert(qatarTanzania.outbound === "0QR738P08MARSFODOHNN1§0QR1487P10MARDOHZNZNN1§0TC136D10MARZNZARKNN1", "SFO–DOH–ZNZ–ARK is the exact three-leg outbound chain");
assert(qatarTanzania.inbound === "0TC145D17MARARKZNZNN1§0QR1488P17MARZNZDOHNN1§0QR737P18MARDOHSFONN1", "ARK–ZNZ–DOH–SFO is the exact three-leg return chain");
assert(qatarTanzania.individual.split("\n").map((line) => line.replace(/^\d+-\s*/, "")).join("\n") === `0QR738P08MARSFODOHGK1
0QR1487P10MARDOHZNZGK1
0TC136D10MARZNZARKGK1
0TC145D17MARARKZNZGK1
0QR1488P17MARZNZDOHGK1
0QR737P18MARDOHSFOGK1`, "All six individual GDS sell commands are clean and correctly ordered");
assert(!qatarTanzania.itinerary.includes("OPERATED BY") && !shouldAutoRunAi(qatarTanzania), "Marketing-carrier flights need no operated-by lines or AI extraction");

// Same six flights as compact Sabre rows, this time without aircraft or elapsed
// columns. Exact user-provided flight references must fill the missing fields
// locally rather than producing --- equipment or triggering an online lookup.
const qatarGdsRows = `1   QR 738   P 08MAR   SFO DOH   335P 600P¥1
2   QR 1487   P 10MAR   DOH ZNZ   205A 730A
3   TC 136   D 10MAR   ZNZ ARK   150P 300P
4   TC 145   D 17MAR   ARK ZNZ   1240P 140P
5   QR 1488   P 17MAR   ZNZ DOH   515P 1050P
6   QR 737   P 18MAR   DOH SFO   740A 215P`;
const qatarGdsResult = convert(ocrCleanText(qatarGdsRows), null);
assert(qatarGdsResult.itinerary === `1 QR 738 08MAR SFO DOH 335P 600P¥1 350 15.25 0 N  CABIN-BUSINESS
2 QR 1487 10MAR DOH ZNZ 205A 730A 787 5.25 0 N  CABIN-BUSINESS
3 TC 136 10MAR ZNZ ARK 150P 300P DH8 1.10 0 N  CABIN-BUSINESS
4 TC 145 17MAR ARK ZNZ 1240P 140P DH8 1.00 0 N  CABIN-BUSINESS
5 QR 1488 17MAR ZNZ DOH 515P 1050P 787 5.35 0 N  CABIN-BUSINESS
6 QR 737 18MAR DOH SFO 740A 215P 350 16.35 0 N  CABIN-BUSINESS

<--additional-->
1 QR 738P 08MAR
2 QR 1487P 10MAR
3 TC 136D 10MAR
4 TC 145D 17MAR
5 QR 1488P 17MAR
6 QR 737P 18MAR`, "Aircraft-free QR/TC GDS rows resolve the exact six-flight itinerary and output fields");
assert(qatarGdsResult.outbound === "0QR738P08MARSFODOHNN1§0QR1487P10MARDOHZNZNN1§0TC136D10MARZNZARKNN1", "Aircraft-free GDS rows retain the exact 3-leg outbound sell chain");
assert(qatarGdsResult.inbound === "0TC145D17MARARKZNZNN1§0QR1488P17MARZNZDOHNN1§0QR737P18MARDOHSFONN1", "Aircraft-free GDS rows retain the exact 3-leg return sell chain");
assert(qatarGdsResult.individual.split("\n").map((line) => line.replace(/^\d+-\s*/, "")).join("\n") === `0QR738P08MARSFODOHGK1
0QR1487P10MARDOHZNZGK1
0TC136D10MARZNZARKGK1
0TC145D17MARARKZNZGK1
0QR1488P17MARZNZDOHGK1
0QR737P18MARDOHSFOGK1`, "Aircraft-free GDS rows produce all six clean Individual sells");
assert(qatarGdsResult.issues.length === 0 && !shouldAutoRunAi(qatarGdsResult), "Exact flight references fill aircraft and duration locally with no AI or online lookup");

const aaBaUaRows = `1   AA 3066   N 02SEP   TUS ORD   1219P 616P
2   BA*8996   I 02SEP   ORD LHR   1000P 1200N¥1
3   BA 632   Y 03SEP   LHR ATH   200P 755P
4   BA 611   Y 17SEP   VCE LHR   735A 900A
5   BA*8995   I 17SEP   LHR ORD   1110A 150P
6   UA 768   N 17SEP   ORD TUS   750P 1011P`;
const aaBaUaParsed = parseItineraryText(aaBaUaRows);
const aaBaUa = convert(ocrCleanText(aaBaUaRows), null);
assert(aaBaUaParsed.fastPath && aaBaUa.segments.length === 6, "Compact Sabre rows with spaced airport pairs and a midnight N retain all six flights locally");
assert(aaBaUa.itinerary === `1 AA 3066 02SEP TUS ORD 1219P 616P 319 3.57 0 N  CABIN-ECONOMY
2 BA 8996 02SEP ORD LHR 1000P 1200N¥1 77W 8.00 0 N  CABIN-BUSINESS
3 BA 632 03SEP LHR ATH 200P 755P 32Q 3.55 0 N  CABIN-ECONOMY
4 BA 611 17SEP VCE LHR 735A 900A 32N 2.25 0 N  CABIN-ECONOMY
5 BA 8995 17SEP LHR ORD 1110A 150P 772 8.40 0 N  CABIN-BUSINESS
6 UA 768 17SEP ORD TUS 750P 1011P 738 4.21 0 N  CABIN-ECONOMY

<--additional-->
1 AA 3066N 02SEP
2 BA 8996I 02SEP
3 BA 632Y 03SEP
4 BA 611Y 17SEP
5 BA 8995I 17SEP
6 UA 768N 17SEP`, "AA/BA/UA itinerary uses saved local equipment/durations, per-flight classes and overnight marker");
assert(aaBaUa.outbound === "0AA3066N02SEPTUSORDNN1§0BA8996I02SEPORDLHRNN1§0BA632Y03SEPLHRATHNN1", "AA/BA outbound chain contains the three expected sells");
assert(aaBaUa.inbound === "0BA611Y17SEPVCELHRNN1§0BA8995I17SEPLHRORDNN1§0UA768N17SEPORDTUSNN1", "BA/UA return chain contains the three expected sells");
assert(aaBaUa.individual.split("\n").map((line) => line.replace(/^\d+-\s*/, "")).join("\n") === `0AA3066N02SEPTUSORDGK1
0BA8996I02SEPORDLHRGK1
0BA632Y03SEPLHRATHGK1
0BA611Y17SEPVCELHRGK1
0BA8995I17SEPLHRORDGK1
0UA768N17SEPORDTUSGK1`, "AA/BA/UA Individual sells match all six exact commands");
assert(!aaBaUa.itinerary.includes("OPERATED BY") && aaBaUa.issues.length === 0 && !shouldAutoRunAi(aaBaUa), "Unknown BA codeshare operators are not invented or sent to an online lookup");

const afKlmRows = `4 AF 570Z 21MAY F CDGCAI SS1   810P  130A  22MAY J /DCAF /E
5 DL9514V 01SEP W DXBAMS UC1   100A  625A /DCDL /E
OPERATED BY KLM ROYAL DUTCH AIRLINES
6 DL9348V 01SEP W AMSJFK SS1  1235P  235P /DCDL /E
OPERATED BY KLM ROYAL DUTCH AIRLINES`;
const afKlm = convert(ocrCleanText(afKlmRows), null);
assert(afKlm.segments.length === 3, "AF/DL compact Sabre rows retain all flights, including UC1 status");
assert(afKlm.itinerary === `1 AF 570 21MAY CDG CAI 810P 130A¥1 789 4.20 0 N  CABIN-BUSINESS
2 DL 9514 01SEP DXB AMS 100A 625A 77W 7.25 0 N  CABIN-ECONOMY
*DXB-AMS OPERATED BY KLM ROYAL DUTCH AIRLINES
3 DL 9348 01SEP AMS JFK 1235P 235P 78X 8.00 0 N  CABIN-ECONOMY
*AMS-JFK OPERATED BY KLM ROYAL DUTCH AIRLINES

<--additional-->
1 AF 570Z 21MAY
2 DL 9514V 01SEP
3 DL 9348V 01SEP`, "AF/KLM itinerary preserves overnight date, cabins, explicit operators and route-fleet estimates");
assert(afKlm.outbound === "0AF570Z21MAYCDGCAINN1", "AF 570 is the standalone outbound chain");
assert(afKlm.inbound === "0DL9514V01SEPDXBAMSNN1§0DL9348V01SEPAMSJFKNN1", "DL codeshares are chained together on the return");
assert(afKlm.individual.split("\n").map((line) => line.replace(/^\d+-\s*/, "")).join("\n") === `0AF570Z21MAYCDGCAIGK1
0DL9514V01SEPDXBAMSGK1
0DL9348V01SEPAMSJFKGK1`, "AF/DL Individual entries are clean GDS sell commands");
assert(afKlm.segments[1]?.operatedBy === "KLM ROYAL DUTCH AIRLINES" && afKlm.segments[2]?.operatedBy === "KLM ROYAL DUTCH AIRLINES", "KLM-operated lines attach to their own DL flight rows");
assert(!shouldAutoRunAi(afKlm) && !afKlm.issues.some((issue) => issue.level === "error"), "Complete AF/KLM rows need no AI extraction or online lookup");

// Raw Tesseract output captured from the user's screenshot (including the
// merged card-row order, summary durations, OCR noise, and O→0 class confusion).
// This prevents a clean, hand-normalized fixture from hiding OCR-path bugs.
const fiveLegOcr = `al i . 7:25 AM 6:35 PM (12-04) 24h 40m MIA to BLR YYZ, DXB LS\n$7,492 @ Emirates, Air Canada\nLJ 8:20 PM (12-14) 9:50 AM (12-15) 24h Om BLR to MIA DXB 9\nMiami (MIA) to Bengaluru (BLR) on Thu, Dec 3 eo\n& Miami (MIA) to Toronto (YYZ) on Thu, Dec 3 7:25 AM to 10:39 AM (3h 14m)\nAir Canada 1643 (operated by Air Canada Rouge) Airbus A321 Business (P) # ¥{\n——— LAYOVER IN YYZ (3H 16M) ———\na Toronto (YYZ) to Dubai (DXB) on Thu, Dec 3 1:55 PM to 11:40 AM on Fri, Dec 4 (12h 45m)\nEmirates Emirates 242 Airbus A380 Business (0) ff\n———— LAYOVER IN DXB (1H 55M) ———\na Dubai (DXB) to Bengaluru (BLR) on Fri, Dec 4 1:35 PM to 6:35 PM (3h 30m)\nEmicates Emirates 566 Boeing 777 Business (0) ¥{\nBengaluru (BLR) to Miami (MIA) on Mon, Dec 14 9\na Bengaluru (BLR) to Dubai (DXB) on Mon, Dec 14 8:20 PM to 11:00 PM (4h 10m)\nEmirates Emirates 567 Boeing 777 Business (0) {\n——— LAYOVER IN DXB (3H 15M) ———\na Dubai (DXB) to Miami (MIA) on Tue, Dec 15 2:15 AM to 9:50 AM (16h 35m)\nEmicates Emirates 213 Boeing 777 Business (0) ¥{`;
const fiveLegResult = convert(ocrCleanText(fiveLegOcr), null);
assert(fiveLegResult.itinerary === `1 AC 1643 03DEC MIA YYZ 725A 1039A 321 3.14 0 N  CABIN-BUSINESS\n*MIA-YYZ OPERATED BY AIR CANADA ROUGE\n2 EK 242 03DEC YYZ DXB 155P 1140A¥1 388 12.45 0 N  CABIN-BUSINESS\n3 EK 566 04DEC DXB BLR 135P 635P 77W 3.30 0 N  CABIN-BUSINESS\n4 EK 567 14DEC BLR DXB 820P 1100P 77W 4.10 0 N  CABIN-BUSINESS\n5 EK 213 15DEC DXB MIA 215A 950A 77L 16.35 0 N  CABIN-BUSINESS\n\n<--additional-->\n1 AC 1643P 03DEC\n2 EK 242O 03DEC\n3 EK 566O 04DEC\n4 EK 567O 14DEC\n5 EK 213O 15DEC`, "Five-leg itinerary uses exact schedule equipment, dates, classes and Rouge operator");
assert(fiveLegResult.outbound === "0AC1643P03DECMIAYYZNN1§0EK242O03DECYYZDXBNN1§0EK566O04DECDXBBLRNN1", "Five-leg outbound chain has the three outbound flights");
assert(fiveLegResult.inbound === "0EK567O14DECBLRDXBNN1§0EK213O15DECDXBMIANN1", "Five-leg inbound chain has the two return flights");
assert(fiveLegResult.individual === "1- 0AC1643P03DECMIAYYZGK1\n2- 0EK242O03DECYYZDXBGK1\n3- 0EK566O04DECDXBBLRGK1\n4- 0EK567O14DECBLRDXBGK1\n5- 0EK213O15DECDXBMIAGK1", "Five individual GK1 entries remain numbered in itinerary order");

const pastedThreeLegs = convert(ocrCleanText(`1 AC*1643 P 04DEC MIA YYZ 725A 1039A\nAIR CANADA ROUGE &&\n2 EK 242 I 04DEC YYZ DXB 155P 1140A 1\n3 EK 566 I 05DEC DXB BLR 135P 635P`), null);
assert(pastedThreeLegs.segments.length === 3, "Pasted source produces the three legs actually present; absent return lines are not invented");
assert(pastedThreeLegs.segments.map((s) => s.equip).join(",") === "321,388,77W", "Pasted AC/EK GDS rows use exact schedule equipment locally");
assert(pastedThreeLegs.segments[0]?.cabin === "BUSINESS", "Air Canada P maps to Business for AC 1643");
assert(!shouldAutoRunAi(pastedThreeLegs), "Exact AC/EK schedule rows need no AI lookup");
const fullGdsItinerary = convert(ocrCleanText(`1 AC*1643 P 04DEC MIA YYZ 725A 1039A\nAIR CANADA ROUGE &&\n2 EK 242 I 04DEC YYZ DXB 155P 1140A 1\n3 EK 566 I 05DEC DXB BLR 135P 635P\n4 EK 567 O 14DEC BLR DXB 820P 1100P\n5 EK 213 O 15DEC DXB MIA 215A 950A`), null);
assert(fullGdsItinerary.segments.length === 5, "Adding the two return sell lines produces all five itinerary legs");
assert(fullGdsItinerary.segments.map((s) => s.equip).join(",") === "321,388,77W,77W,77L", "All five supplied GDS aircraft codes are preserved");
assert(fullGdsItinerary.segments.every((s) => s.cabin === "BUSINESS"), "AC P and EK I/O booking classes resolve to Business cabins");
assert(fullGdsItinerary.segments.map((s) => s.bookingClass).join(",") === "P,I,I,O,O", "All supplied booking letters remain unchanged");
saveLearnedClass("AC", "P", "FIRST");
const conflictingLearnedClass = convert("1 AC*1643 P 04DEC MIA YYZ 725A 1039A\nAIR CANADA ROUGE", null);
assert(conflictingLearnedClass.segments[0]?.cabin === "BUSINESS", "Verified Air Canada P mapping resists a stale learned FIRST guess");
clearLearnedClasses();

assert(
  ocrCleanText("Business Class (0) · Business Class (2) · Al 2409 · 9:50 PM*!") ===
    "Business Class (O) · Business Class (Z) · AI 2409 · 9:50 PM+1",
  "OCR class, Air India code, and overnight marker confusions are repaired from context"
);

// This reproduces the next screenshot's full-page OCR plus the recovered
// fine-print lines from the overlapping detail pass. It ensures summary-bar
// clocks like Swiss 450AM cannot become a bogus LX 450 flight or overwrite the
// preceding Air India leg's arrival time.
const uaSwissOcr = `»/,690 UIT Retall AWD ©)\n2:42 PM 8:50 AM\nMultiple Airlin... — 31h 38m MIA to BLR EWR, DEL ®o\nES P Dec 05, 2026 ’ Dec 07, 2026 ' nd\nMiami (MIA) to Bangalore (BLR) on Sat, Dec 5\nfe) &) Miami (MIA) to New York (EWR) © Sat, Dec 5 0] 2:42 PM to 5:53 PM ¢ (3h 11m)\nUA 2231 (Operated by United Airlines) Boeing 737 MAX 9 | First Class (J)\n| 2h 42m Layover ® New York, United States. This is a connecting flight in EWR.\nfe) 8 New York (EWR) to New Delhi (DEL) « Sat, Dec 5 0] 8:35 PM to 9:50 PM*! © (14h 45m)\nUA 82 (Operated by United Airlines) Boeing 787-9 | Business Class\n| 8h 10m Layover e New Delhi, India. This is a connecting flight in DEL.\nfe) [«] New Delhi (DEL) to Bangalore (BLR) * Mon, Dec 7 () 6:00 AM to 8:50 AM « (2h 50m)\nAl 2409 (Operated by Air India) Airbus A321-100/200 | Business Class (D)\n== Swiss 450AM 530PM 23h 10m BLR to MIA ZRH\nDec 14, 2026 Dec 14, 2026\nBangalore (BLR) to Miami (MIA) on Mon, Dec 14\n®) == Bangalore (BLR) to Zurich (ZRH) * Mon, Dec 14 0) 4:50 AM to 10:50 AM » (10h 30m)\nLX 141 (Operated by Swiss) Airbus A330-300 | Business Class (2)\n| 2h Layover e Zurich, Switzerland. This is a connecting flight in ZRH.\nO | Zurich (ZRH) to Miami (MIA) « Mon, Dec 14 (J 12:50 PM to 5:30 PM « (10h 40m)\nLX 64 (Operated by Swiss) Boeing 777-300ER | Business Class (2)`;
const uaSwissResult = convert(ocrCleanText(uaSwissOcr), null);
assert(uaSwissResult.segments.length === 5, `All five flights survive actual OCR layout, got ${uaSwissResult.segments.length}`);
assert(uaSwissResult.segments.map((s) => `${s.airline}${s.num}`).join(",") === "UA2231,UA82,AI2409,LX141,LX64", "OCR flight identities remain in order with no false LX450");
assert(uaSwissResult.segments[2]?.arr === 8 * 60 + 50, "AI 2409 arrival is 8:50 AM from its individual leg row");
assert(uaSwissResult.segments[1]?.bookingClass === "J", "UA 82 uses default J for the stated Business cabin, not a fare-verified class");
assert(uaSwissResult.segments[3]?.bookingClass === "Z" && uaSwissResult.segments[4]?.bookingClass === "Z", "Swiss Z-class OCR confusion resolves to Z for both Z-class legs");
assert(uaSwissResult.itinerary === `1 UA 2231 05DEC MIA EWR 242P 553P 7M9 3.11 0 N  CABIN-FIRST\n2 UA 82 05DEC EWR DEL 835P 950P¥1 789 14.45 0 N  CABIN-BUSINESS\n3 AI 2409 07DEC DEL BLR 600A 850A 321 2.50 0 N  CABIN-BUSINESS\n4 LX 141 14DEC BLR ZRH 450A 1050A 333 10.30 0 N  CABIN-BUSINESS\n5 LX 64 14DEC ZRH MIA 1250P 530P 77W 10.40 0 N  CABIN-BUSINESS\n\n<--additional-->\n1 UA 2231J 05DEC\n2 UA 82J 05DEC\n3 AI 2409D 07DEC\n4 LX 141Z 14DEC\n5 LX 64Z 14DEC`, "Screenshot itinerary yields correct dates, equipment, cabins, and classes");
assert(uaSwissResult.outbound === "0UA2231J05DECMIAEWRNN1§0UA82J05DECEWRDELNN1§0AI2409D07DECDELBLRNN1", "United/Air India outbound three-leg chain matches sequence");
assert(uaSwissResult.inbound === "0LX141Z14DECBLRZRHNN1§0LX64Z14DECZRHMIANN1", "Swiss inbound two-leg chain preserves Z class");
assert(uaSwissResult.individual === "1- 0UA2231J05DECMIAEWRGK1\n2- 0UA82J05DECEWRDELGK1\n3- 0AI2409D07DECDELBLRGK1\n4- 0LX141Z14DECBLRZRHGK1\n5- 0LX64Z14DECZRHMIAGK1", "All five numbered GK1 commands match the requested output");

// AI once learned Swiss's journey-summary 5:30 PM as AI 2409's arrival.
// Verify both a manual AI fallback and that stale browser memory cannot replace
// the explicit 8:50 AM arrival printed in AI 2409's own leg row.
const staleAiFlights = uaSwissResult.segments.map((segment, index) => ({
  airline: segment.airline,
  number: segment.num,
  origin: segment.origin,
  dest: segment.dest,
  date: segment.date,
  dep: segment.dep,
  arr: index === 2 ? 17 * 60 + 30 : segment.arr,
  arrDay: segment.arrDay,
  cabin: segment.cabin,
  bookingClass: segment.bookingClass,
  equip: segment.equip,
  equipRaw: segment.equipRaw,
  elapsed: segment.elapsed,
  elapsedExplicit: true,
  operatedBy: segment.operatedBy,
  order: index,
  direction: segment.direction,
}));
const normalizedSwissText = ocrCleanText(uaSwissOcr);
assert(mergeAiFallback(normalizedSwissText, staleAiFlights)[2]?.arr === 8 * 60 + 50, "AI fallback cannot replace source-row arrival with Swiss summary clock");
clearLearned();
assert(learnItinerary(normalizedSwissText, staleAiFlights) !== null, "Seed stale AI itinerary memory for screenshot regression");
assert(convert(normalizedSwissText, null).segments[2]?.arr === 8 * 60 + 50, "Cached AI 5:30 PM cannot override the current 8:50 AM leg row");
clearLearned();
const sv867PhysicalLeg = {
  airline: "SV", number: "867", origin: "BLR", dest: "JED",
  date: { day: 27, month: 12 }, dep: 11 * 60 + 30, arr: 15 * 60 + 25,
  arrDay: 0 as const, cabin: "BUSINESS" as const, bookingClass: "I",
  equip: "330", elapsed: 385, elapsedExplicit: true, order: 0, direction: "IN" as const,
};
const duplicateAdNoise = {
  ...sv867PhysicalLeg, airline: "AD", number: "2", equip: "73H",
  cabin: "ECONOMY" as const, bookingClass: "Y",
};
const deltaSaudiaMerge = mergeSourceFlights([duplicateAdNoise, sv867PhysicalLeg], [sv867PhysicalLeg]);
assert(deltaSaudiaMerge.length === 1 && deltaSaudiaMerge[0]?.airline === "SV" && deltaSaudiaMerge[0]?.number === "867", "Duplicate AD 2 OCR noise collapses into the actual SV 867 leg");

console.log("=== Testing user-supplied fleet/route aircraft priors ===");
assert(inferFleetRouteEquipment("BA", "LHR", "ATH")?.equip === "32N", "BA LHR-Europe prior selects A320neo family");
assert(inferFleetRouteEquipment("BA", "JFK", "LHR", undefined, 500, 2)?.equip === "772", "BA JFK-LHR winter prior uses 777-200");
assert(inferFleetRouteEquipment("BA", "JFK", "LHR", undefined, 500, 6)?.equip === "77W", "BA JFK-LHR summer prior uses 777-300ER family");
assert(inferFleetRouteEquipment("UA", "EWR", "DEL")?.equip === "789", "United Newark-India prior selects 787-9");
assert(inferFleetRouteEquipment("SV", "JED", "BLR")?.equip === "333", "Saudia Jeddah-India prior selects A330-300");
assert(inferFleetRouteEquipment("AA", "LHR", "JFK", undefined, 500, 2, true) === undefined, "Unknown codeshare operator blocks marketing-airline fleet guess");
assert(lookupKnownFlight("AA", "6994", "LHR", "JFK")?.operator === "BRITISH AIRWAYS", "AA 6994 codeshare uses the supplied BA operating-carrier mapping");
assert(lookupKnownFlight("IB", "7873", "AMM", "MAD")?.operator === "ROYAL JORDANIAN", "Iberia 78xx to Amman resolves to Royal Jordanian");
assert(inferRouteEquipment("IB", "AMM", "MAD", "ROYAL JORDANIAN", 300, 3, true) === "320", "IB 78xx equipment uses the RJ fleet prior");
const airlineFleetCases: Array<[string, string, string, string]> = [
  ["AA", "JFK", "LHR", "789"], ["DL", "ATL", "CDG", "333"],
  ["UA", "EWR", "DEL", "789"], ["B6", "JFK", "LHR", "321"],
  ["AS", "SEA", "HNL", "7M9"], ["HA", "HNL", "LAX", "332"],
  ["WN", "DAL", "HOU", "73W"], ["IB", "MAD", "JFK", "333"],
  ["SV", "JED", "CAI", "333"], ["RJ", "AMM", "JFK", "788"],
  ["LH", "FRA", "JFK", "359"], ["AF", "CDG", "JFK", "77W"],
  ["KL", "AMS", "DEL", "77W"], ["VS", "LHR", "BOS", "359"],
  ["TK", "IST", "JFK", "77W"], ["EK", "DXB", "JFK", "77W"],
  ["QR", "DOH", "JFK", "77W"], ["EY", "AUH", "JFK", "789"],
  ["MS", "CAI", "JFK", "788"], ["AI", "DEL", "JFK", "77W"],
  ["AC", "YYZ", "LHR", "333"], ["AM", "MEX", "LAX", "738"],
  ["CM", "PTY", "MIA", "738"], ["LA", "SCL", "LIM", "320"],
  ["AV", "BOG", "JFK", "789"],
];
for (const [airline, origin, dest, expected] of airlineFleetCases) {
  assert(
    inferFleetRouteEquipment(airline, origin, dest)?.equip === expected,
    `${airline} ${origin}-${dest} fleet prior is ${expected}`
  );
}
assert(inferFleetRouteEquipment("AA", "JFK", "DCA", undefined, 75)?.equip === "E75", "Short US regional hops use the supplied E75 prior");
const baNoAircraft = convert(`British Airways 641\nATH → LHR\nWed, Feb 28\nDeparture 7:55 AM · Arrival 10:10 AM\nEconomy (Y)`, null);
assert(baNoAircraft.segments[0]?.equip === "32N" && !baNoAircraft.failedEquipmentFlights.length, "Route-only BA fleet prior fills missing equipment without online lookup");
assert(baNoAircraft.issues.some((issue) => issue.text.includes("not live-verified")), "Route prior is labeled as a non-live estimate");
const routeEquipmentGds = convert(`1 BA 641 J 28FEB ATH LHR 755A 1010A\n2 AA*6994 I 28FEB LHR JFK 1255P 400P\n3 BA 112 O 20MAR JFK LHR 710P 615A¥1\n4 BA 396 O 21MAR LHR CAI 855A 400P`, null);
assert(routeEquipmentGds.segments.map((s) => `${s.airline}${s.num}:${s.equip}`).join(",") === "BA641:32N,AA6994:772,BA112:772,BA396:32N", "Missing aircraft in GDS-format itinerary are filled from route priors");
assert(routeEquipmentGds.segments.find((s) => s.airline === "AA")?.operatedBy === "BRITISH AIRWAYS", "Known AA 6994 codeshare resolves its BA operator before fleet lookup");
assert(routeEquipmentGds.failedEquipmentFlights.length === 0, "Known routes avoid online aircraft lookup");
saveLearnedClass("DL", "Z", "BUSINESS");
const deltaAfCodeshares = convert(`1 DL*8698 Z 03DEC MIA CDG 800P 1055A 1\n2 DL*8461 Z 04DEC CDG BLR 1235P 250A 1\n3 DL*8471 Z 14DEC BLR CDG 445A 1105A\n4 DL*8699 Z 14DEC CDG MIA 110P 540P\n5 DL 1211 Z 15DEC MIA ATL 713A 914A`, null);
assert(deltaAfCodeshares.segments.map((s) => `${s.airline}${s.num}:${s.equip}`).join(",") === "DL8698:77W,DL8461:789,DL8471:789,DL8699:77W,DL1211:757", "Supplied Delta/Air France schedule equipment codes are used offline");
assert(deltaAfCodeshares.failedEquipmentFlights.length === 0 && deltaAfCodeshares.failedOperatorFlights.length === 0, "Delta/Air France codeshares need no aircraft or operator lookup");
assert(deltaAfCodeshares.segments.filter((s) => s.num !== "1211").every((s) => s.operatedBy === "AIR FRANCE"), "Four starred Delta legs resolve to Air France");
assert(!shouldAutoRunAi(deltaAfCodeshares), "Known DL Z cabin and route aircraft avoid an AI call");
clearLearnedClasses();

assert(shouldPrintOperatedBy("AS", "Horizon Air"), "AS and Horizon Air are different (regional subsidiary)");
assert(shouldPrintOperatedBy("AF", "Indigo"), "AF and Indigo are different");
assert(shouldPrintOperatedBy("UA", "SkyWest Airlines"), "UA and SkyWest are different");

// Priority 1: Stated operator in text
const statedIndigo = `Air France 3775
BLR → VTZ
Wed, Dec 4
Departure 9:05 AM · Arrival 10:45 AM
Economy (B)
Duration: 1 hr 40 min
A320
Operated by IndiGo`;
const rStated = convert(statedIndigo, null);
assert(rStated.itinerary.includes("*BLR-VTZ OPERATED BY INDIGO"), "Priority 1: Stated operator printed in UPPERCASE");

// Same airline stated in text -> no operated-by line
const statedSame = `Alaska Airlines 119
SEA → SFO
Wed, Dec 4
Departure 9:00 AM · Arrival 11:00 AM
Economy (Y)
Duration: 2 hr 0 min
Boeing 737
Operated by Alaska Airlines`;
const rSame = convert(statedSame, null);
assert(!rSame.itinerary.includes("OPERATED BY"), "Same airline in text prints NO operated-by line");

// Regional subsidiary stated in text -> printed
const statedRegional = `Alaska Airlines 2010
SEA → YVR
Wed, Dec 4
Departure 1:00 PM · Arrival 2:00 PM
Economy (Y)
Duration: 1 hr 0 min
Embraer 175
Operated by Horizon Air`;
const rReg = convert(statedRegional, null);
assert(rReg.itinerary.includes("*SEA-YVR OPERATED BY HORIZON AIR"), "Regional carrier prints operated-by line");

// Priority 2 & 3: Star flag + Known flights table
const gdsStarIndigo = `3 AF*3775 B 04DEC BLR VTZ 0905 1045
320 1.40 0 N CABIN-ECONOMY`;
const rGdsStar = convert(gdsStarIndigo, null);
assert(rGdsStar.itinerary.includes("*BLR-VTZ OPERATED BY INDIGO"), "Star flag on AF*3775 resolves INDIGO via known flight table");

console.log("=== Testing 6-flight Itinerary with Unknown Class Z ===");
const af6Flight = `1 AF 6453 B 04DEC VTZ BLR 0600 0745
320 1.45 0 N CABIN-ECONOMY
2 AF 3775 B 04DEC BLR VTZ 0905 1045
320 1.40 0 N CABIN-ECONOMY
3 AF*3775 B 04DEC BLR VTZ 0905 1045
*VTZ-BLR OPERATED BY INDIGO
4 AF*6453 B 07DEC VTZ BLR 1735 1920
*BLR-VTZ OPERATED BY INDIGO
5 AF 191 Z 05APR BLR CDG 0145 0800
777 9.45 0 N CABIN-BUSINESS
6 AF 050 Z 05APR CDG ORD 1145 1355
777 9.10 0 N CABIN-BUSINESS`;

clearLearnedClasses();
const r6 = convert(af6Flight, null);
assert(r6.segments.length === 6, `All 6 segments parsed immediately, got ${r6.segments.length}`);
assert(r6.unknownClassQuestions.length === 1, `Unknown class question generated for AF Z, got ${r6.unknownClassQuestions.length}`);
assert(r6.unknownClassQuestions[0].airline === "AF" && r6.unknownClassQuestions[0].classLetter === "Z", "Question targets AF Z");
assert(r6.segments[4].bookingClass === "Z" && r6.segments[5].bookingClass === "Z", "Booking class letter Z preserved, never replaced");

// Learn AF Z = BUSINESS
saveLearnedClass("AF", "Z", "BUSINESS");
const r6Learned = convert(af6Flight, null);
assert(r6Learned.unknownClassQuestions.length === 0, "No unknown class question after learning AF Z");
assert(r6Learned.segments[4].cabin === "BUSINESS", "Learned cabin applied to segment 5");

console.log("=== Testing Auto-run AI Criteria ===");
// Case A: Missing equipment "---"
const equipMissingText = `AF 123
AMM → BOM
Wed, Dec 4
Departure 6:00 PM · Arrival 7:00 AM +1
Economy (Y)
Duration: 7 hr 0 min`;
const rMissingEquip = convert(equipMissingText, null);
assert(rMissingEquip.segments[0].equip === "---", "Equip is ---");
assert(shouldAutoRunAi(rMissingEquip), "shouldAutoRunAi is true when equip is ---");

// Case B: Star flight missing operator
const starMissingOpText = `AF*9999 04DEC CDG JFK 1000 1300 777 8.00 0 N CABIN-ECONOMY`;
const rStarMissing = convert(starMissingOpText, null);
assert(rStarMissing.segments[0].hasStarFlag === true, "Segment has star flag");
assert(!rStarMissing.segments[0].operatedBy, "Operator is unknown");
assert(shouldAutoRunAi(rStarMissing), "shouldAutoRunAi is true when star flight lacks operator");

// Case C: Unknown class letter
clearLearnedClasses();
const unknownClassText = `AF 191 Z 05APR BLR CDG 0145 0800 777 9.45 0 N CABIN-BUSINESS`;
const rUnknownClass = convert(unknownClassText, null);
assert(rUnknownClass.unknownClassQuestions.length > 0, "Has unknown class question");
assert(shouldAutoRunAi(rUnknownClass), "shouldAutoRunAi is true when class letter is unconfirmed/unlearned");

console.log("=== Testing Safe-Save Safeguards ===");
clearLearned();
// Reject save with "---"
const badRawFlights = [
  {
    airline: "AF",
    flightNumber: 123,
    origin: "JFK",
    dest: "CDG",
    equip: "---",
    dep: 600,
    arr: 1200,
  } as any,
];
assert(!canSaveItinerary(badRawFlights), "canSaveItinerary returns false when equip is ---");
const learnedBad = learnItinerary(equipMissingText, badRawFlights);
assert(learnedBad === null, "learnItinerary does not persist incomplete data");

// Reject save with star flag and missing operator
const badStarFlight = [
  {
    airline: "AF",
    flightNumber: 9999,
    origin: "CDG",
    dest: "JFK",
    equip: "777",
    hasStarFlag: true,
    operatedBy: undefined,
  } as any,
];
assert(!canSaveItinerary(badStarFlight), "canSaveItinerary returns false when star flight missing operator");

// Valid flight can be saved and cleared
const goodText = `United Airlines 123
JFK → SFO
Wed, Dec 4
Departure 8:00 AM · Arrival 11:00 AM
Boeing 777
Economy (Y)`;

const goodFlights = [
  {
    airline: "UA",
    flightNumber: 123,
    origin: "JFK",
    dest: "SFO",
    equip: "777",
    dep: 480,
    arr: 660,
  } as any,
];
assert(canSaveItinerary(goodFlights), "canSaveItinerary returns true for valid flights");
const learnedGood = learnItinerary(goodText, goodFlights);
assert(learnedGood !== null, "learnItinerary persists valid data");
assert(findLearnedItinerary(goodText) !== null, "findLearnedItinerary finds it");
forgetItineraryForText(goodText);
assert(findLearnedItinerary(goodText) === null, "forgetItineraryForText clears it");

console.log("=== Testing Duration Warning Removal ===");
const noDurationText = `United Airlines 100
JFK → SFO
Wed, Dec 4
Departure 9:00 AM · Arrival 12:00 PM
Boeing 777
Economy (Y)`;
const rNoDur = convert(noDurationText, null);
assert(!rNoDur.issues.some((i) => i.text.toLowerCase().includes("duration not stated")), "Duration not stated warning never raised");

console.log("=== Testing compact Sabre rows with attached RBDs and compressed airport pairs ===");
const compactSabreText = `1 DL 389Z 03DEC Q DTWPVG SS1 1005A 315P 04DEC F /E\n2 DL6409Z 04DEC F PVGCAN SS1 915P 1210A 05DEC J /E\n3 DL6551Z 22DEC T CANPVG SS1 100P 300P /E\n4 DL 280Z 22DEC T PVGSEA SS1 525P 1205P /E\n5 DL1706Z 22DEC T SEADTW SS1 130P 850P /E`;
const compactParsed = parseItineraryText(compactSabreText);
assert(compactParsed.flights.length === 5, `All compact Sabre rows parsed locally, got ${compactParsed.flights.length}`);
assert(compactParsed.flights.every((f) => f.bookingClass === "Z"), "Attached Z booking classes are preserved for all five flights");
assert(compactParsed.flights.map((f) => f.direction).join(",") === "OUT,OUT,IN,IN,IN", "Long-stay return boundary splits the two outbound from three inbound legs");
assert(compactParsed.flights[3]?.arrDay === 0, "PVG-SEA arrival uses same local date despite crossing midnight in UTC");
const aiCorrupted = compactParsed.flights.map((f) => ({ ...f, bookingClass: "Y", direction: "OUT" as const }));
const protectedCompact = mergeSourceFlights(compactParsed.flights, aiCorrupted);
assert(protectedCompact.every((f) => f.bookingClass === "Z"), "AI fallback cannot replace printed Z booking classes with Y");
assert(protectedCompact.map((f) => f.direction).join(",") === "OUT,OUT,IN,IN,IN", "AI fallback cannot flatten the inbound half into outbound");
const aiOnlyAllOutbound = convertFlights(compactParsed.flights.map((flight) => ({ ...flight, direction: "OUT" as const })), null);
assert(aiOnlyAllOutbound.segments.map((s) => s.direction).join(",") === "OUT,OUT,IN,IN,IN", "Converter repairs AI-only all-OUT labels from the round-trip route/date sequence");
assert(aiOnlyAllOutbound.segments.every((s) => s.bookingClass === "Z"), "Direction repair leaves all AI-path printed Z classes intact");
const vegasHongKongWithMisplacedHint = convertFlights([
  { airline: "UA", number: "2356", origin: "LAS", dest: "SFO", date: { day: 8, month: 3 }, dep: 435, arr: 538, arrDay: 0, cabin: "FIRST", bookingClass: "P", equip: "7M9", order: 0, direction: "OUT", directionHint: "OUT" },
  { airline: "UA", number: "869", origin: "SFO", dest: "HKG", date: { day: 9, month: 3 }, dep: 705, arr: 1160, arrDay: 0, cabin: "BUSINESS", bookingClass: "P", equip: "777", order: 1, direction: "OUT", directionHint: "IN" },
  { airline: "UA", number: "862", origin: "HKG", dest: "SFO", date: { day: 29, month: 3 }, dep: 705, arr: 565, arrDay: 0, cabin: "BUSINESS", bookingClass: "P", equip: "777", order: 2, direction: "OUT", directionHint: "IN" },
  { airline: "UA", number: "595", origin: "SFO", dest: "LAS", date: { day: 29, month: 3 }, dep: 765, arr: 879, arrDay: 0, cabin: "FIRST", bookingClass: "P", equip: "7M8", order: 3, direction: "OUT", directionHint: "IN" },
], null);
assert(vegasHongKongWithMisplacedHint.segments.map((s) => s.direction).join(",") === "OUT,OUT,IN,IN", "Long-stay round-trip dates override a direction hint misplaced on the overnight outbound connection");
assert(vegasHongKongWithMisplacedHint.outbound.includes("UA2356") && vegasHongKongWithMisplacedHint.outbound.includes("UA869") && !vegasHongKongWithMisplacedHint.outbound.includes("UA862"), "LAS-SFO-HKG overnight connection remains together in outbound sell");
assert(vegasHongKongWithMisplacedHint.inbound.includes("UA862") && vegasHongKongWithMisplacedHint.inbound.includes("UA595") && !vegasHongKongWithMisplacedHint.inbound.includes("UA869"), "HKG-SFO-LAS legs are the two inbound sells");

console.log("=== Testing partner-qualified compact GDS rows with operated-by continuation lines ===");
const partnerQualifiedGds = `1  DL  /AF    8739  Z 07JAN Q  JFK  CDG 0930P 1050A 77W 0 /E
OPERATED BY AIR FRANCE
1  DL  /AF    8421  Z 08JAN F  CDG  BLQ 1210P 0155P 223 0 /E
OPERATED BY AIR FRANCE
2  AF  /6E    6470  B 02FEB T  AMD  BOM 0735P 0905P 32N 0 /E
OPERATED BY INDIGO/INTERGLOBE AVIATION LTD DBA
2  AF          217  Z 03FEB W  BOM  CDG 0200A 0740A 359 0 /E
2  AF            4  Z 03FEB W  CDG  JFK 1030A 1255P 77W 0 /E`;
const partnerParsed = parseItineraryText(partnerQualifiedGds);
assert(partnerParsed.fastPath && partnerParsed.flights.length === 5, `All partner-qualified rows are parsed locally, got ${partnerParsed.flights.length}`);
assert(partnerParsed.flights.map((f) => `${f.airline}${f.number}`).join(",") === "DL8739,DL8421,AF6470,AF217,AF4", "Marketing airline and flight numbers remain first on slash-qualified rows");
assert(partnerParsed.flights.map((f) => f.equip).join(",") === "77W,223,32N,359,77W", "Aircraft equipment codes are preserved from the compact source rows");
assert(partnerParsed.flights.map((f) => f.direction).join(",") === "OUT,OUT,IN,IN,IN", "Compact GDS rows split at the January-to-February return boundary");
assert(partnerParsed.flights[0]?.arrDay === 1 && partnerParsed.flights[0]?.operatedBy === "AIR FRANCE" && partnerParsed.flights[2]?.operatedBy === "INDIGO", "Arrival-day marker is inferred and operator continuation lines are normalized");
const partnerResult = convert(partnerQualifiedGds, null);
assert(partnerResult.itinerary === `1 DL 8739 07JAN JFK CDG 930P 1050A¥1 77W 7.20 0 N  CABIN-BUSINESS\n*JFK-CDG OPERATED BY AIR FRANCE\n2 DL 8421 08JAN CDG BLQ 1210P 155P 223 1.45 0 N  CABIN-BUSINESS\n*CDG-BLQ OPERATED BY AIR FRANCE\n3 AF 6470 02FEB AMD BOM 735P 905P 32N 1.30 0 N  CABIN-ECONOMY\n*AMD-BOM OPERATED BY INDIGO\n4 AF 217 03FEB BOM CDG 200A 740A 359 10.10 0 N  CABIN-BUSINESS\n5 AF 4 03FEB CDG JFK 1030A 1255P 77W 8.25 0 N  CABIN-BUSINESS\n\n<--additional-->\n1 DL 8739Z 07JAN\n2 DL 8421Z 08JAN\n3 AF 6470B 02FEB\n4 AF 217Z 03FEB\n5 AF 4Z 03FEB`, "Partner-qualified GDS paste matches the five-segment expected itinerary exactly");
assert(partnerResult.outbound === "0DL8739Z07JANJFKCDGNN1§0DL8421Z08JANCDGBLQNN1" && partnerResult.inbound === "0AF6470B02FEBAMDBOMNN1§0AF217Z03FEBBOMCDGNN1§0AF4Z03FEBCDGJFKNN1", "Expected outbound and three-leg inbound chains are generated");
assert(shouldAutoRunAi(partnerResult), "Unconfirmed DL/AF Z-class cabins request the enabled airline-specific online lookup");

console.log("=== Testing Emirates/Flydubai compact GDS rows with route-specific equipment references ===");
const emiratesCompactGds = `1 EK 226O 04MAR Q SFODXB*SS1   340P  745P  05MAR F /DCEK /E
2 EK2052O 06MAR J DXBZNZ*SS1   230A  700A /DCEK /E
OPERATED BY FLYDUBAI
3 EK2191O 19MAR F ZNZDXB*SS1   935P  405A  20MAR J /DCEK /E
OPERATED BY FLYDUBAI
4 EK 225O 20MAR J DXBSFO*SS1   850A  235P /DCEK /E
5 TC 137Y 19MAR F ARKZNZ SS1   340P  450P /DCTC /E`;
const emiratesParsed = parseItineraryText(emiratesCompactGds);
assert(emiratesParsed.fastPath && emiratesParsed.flights.length === 5, "All five compact Emirates/Tanzania rows parse locally");
assert(emiratesParsed.flights.map((flight) => `${flight.airline}${flight.number}`).join(",") === "EK226,EK2052,EK2191,EK225,TC137", "Compressed flight numbers and attached classes are parsed intact");
assert(emiratesParsed.flights[1]?.operatedBy === "FLYDUBAI" && emiratesParsed.flights[2]?.operatedBy === "FLYDUBAI", "Flydubai continuation lines attach only to their two Emirates flights");
const emiratesResult = convert(emiratesCompactGds, null);
assert(emiratesResult.itinerary === `1 EK 226 04MAR SFO DXB 340P 745P¥1 388 16.05 0 N  CABIN-BUSINESS
2 EK 2052 06MAR DXB ZNZ 230A 700A 7M9 5.30 0 N  CABIN-BUSINESS
*DXB-ZNZ OPERATED BY FLYDUBAI
3 EK 2191 19MAR ZNZ DXB 935P 405A¥1 7M8 5.30 0 N  CABIN-BUSINESS
*ZNZ-DXB OPERATED BY FLYDUBAI
4 EK 225 20MAR DXB SFO 850A 235P 388 16.45 0 N  CABIN-BUSINESS
5 TC 137 19MAR ARK ZNZ 340P 450P DH8 1.10 0 N  CABIN-ECONOMY

<--additional-->
1 EK 226O 04MAR
2 EK 2052O 06MAR
3 EK 2191O 19MAR
4 EK 225O 20MAR
5 TC 137Y 19MAR`, "SFO-DXB-ZNZ and ARK-ZNZ rows match the expected aircraft, durations, cabins and operator lines");
assert(emiratesResult.failedEquipmentFlights.length === 0 && !shouldAutoRunAi(emiratesResult), "Known schedule equipment resolves without warnings or requiring AI");

const elpSgnSearchCard = `El Paso (ELP)→Ho Chi Minh City (SGN) El Paso (ELP) to Ho Chi Minh City (SGN) on Mon, Apr 12

El Paso (ELP)→Dallas/Fort Worth (DFW) El Paso (ELP) to Dallas/Fort Worth (DFW)

7:00 AM→9:53 AM 7:00 AM to 9:53 AM (1h 53m)

American 2902

Boeing 737

First (R)

Layover in DFW (0h 47m)

Dallas/Fort Worth (DFW)→Seoul (ICN) Dallas/Fort Worth (DFW) to Seoul (ICN)

10:40 AM→3:45 PM 10:40 AM to 3:45 PM on Tue, Apr 13 (15h 5m)

American 281

Boeing 787

Business (R)

Layover in ICN (2h 10m)

Seoul (ICN)→Ho Chi Minh City (SGN) Seoul (ICN) to Ho Chi Minh City (SGN) on Tue, Apr 13

5:55 PM→9:20 PM 5:55 PM to 9:20 PM (5h 25m)

Vietnam Airlines 403

Airbus A321

Business (D)

Ho Chi Minh City (SGN)→El Paso (ELP) Ho Chi Minh City (SGN) to El Paso (ELP) on Wed, May 26

Ho Chi Minh City (SGN)→Tokyo (NRT) Ho Chi Minh City (SGN) to Tokyo (NRT)

8:20 AM→4:00 PM 8:20 AM to 4:00 PM (5h 40m)

JAL 750

Boeing 787

Business (I)

Layover in NRT (1h 45m)

Tokyo (NRT)→Seattle (SEA) Tokyo (NRT) to Seattle (SEA)

5:45 PM→10:35 AM 5:45 PM to 10:35 AM (8h 50m)

JAL 68

Boeing 787

Business (I)

Layover in SEA (3h 38m)

Seattle (SEA)→El Paso (ELP) Seattle (SEA) to El Paso (ELP)

2:13 PM→6:40 PM 2:13 PM to 6:40 PM (3h 27m)

Alaska 2170 (operated by Horizon Air As Alaskahorizon)

Embraer 175

First (I)`;
const elpSgn = convert(elpSgnSearchCard, null);
assert(elpSgn.segments.length === 6, `ELP-SGN search card retains all six flights, got ${elpSgn.segments.length}`);
assert(elpSgn.itinerary === `1 AA 2902 12APR ELP DFW 700A 953A 737 1.53 0 N  CABIN-FIRST
2 AA 281 12APR DFW ICN 1040A 345P¥1 787 15.05 0 N  CABIN-BUSINESS
3 VN 403 13APR ICN SGN 555P 920P 321 5.25 0 N  CABIN-BUSINESS
4 JL 750 26MAY SGN NRT 820A 400P 787 5.40 0 N  CABIN-BUSINESS
5 JL 68 26MAY NRT SEA 545P 1035A 787 8.50 0 N  CABIN-BUSINESS
6 AS 2170 26MAY SEA ELP 213P 640P 175 3.27 0 N  CABIN-FIRST
*SEA-ELP OPERATED BY HORIZON AIR

<--additional-->
1 AA 2902R 12APR
2 AA 281R 12APR
3 VN 403D 13APR
4 JL 750I 26MAY
5 JL 68I 26MAY
6 AS 2170I 26MAY`, "ELP-SGN card keeps departure dates, next-day arrival marker, numeric equipment style and operator");
assert(elpSgn.outbound === "0AA2902R12APRELPDFWNN1§0AA281R12APRDFWICNNN1§0VN403D13APRICNSGNNN1", "ELP-SGN outbound chain contains all three connecting flights with correct date");
assert(elpSgn.inbound === "0JL750I26MAYSGNNRTNN1§0JL68I26MAYNRTSEANN1§0AS2170I26MAYSEAELPNN1", "SGN-ELP return chain contains all three connecting flights");
assert(elpSgn.individual.replace(/^\d+- /gm, "") === `0AA2902R12APRELPDFWGK1
0AA281R12APRDFWICNGK1
0VN403D13APRICNSGNGK1
0JL750I26MAYSGNNRTGK1
0JL68I26MAYNRTSEAGK1
0AS2170I26MAYSEAELPGK1`, "ELP-SGN individual entries are six clean GDS sells");
assert(!elpSgn.issues.some((issue) => issue.level === "error") && !shouldAutoRunAi(elpSgn), "Complete ELP-SGN search card converts locally without errors or AI lookup");
const compactResult = convert(compactSabreText, null);
assert(compactResult.outbound.includes("DL389Z03DECDTWPVGNN1") && compactResult.outbound.includes("DL6409Z04DECPVGCANNN1"), "Outbound chain contains only the first two compact GDS sells");
assert(compactResult.inbound.includes("DL6551Z22DECCANPVGNN1") && compactResult.inbound.includes("DL1706Z22DECSEADTWNN1"), "Inbound chain contains the final three compact GDS sells");

const jalEnvoySabre = `1 JL*8352 X 25JAN BWI ORD 723A 900A
ENVOY AIR AS AMERICAN EAGLE &&
2 JL 9 X 25JAN ORD HND 130P 550P ¥1
3 JL 10 X 03FEB HND ORD 110P 1000A
4 JL*7686 X 03FEB ORD BWI 245P 551P
ENVOY AIR AS AMERICAN EAGLE &&`;
const jalExpected = `1 JL 8352 25JAN BWI ORD 723A 900A 175 2.37 0 N  CABIN-FIRST
*BWI-ORD OPERATED BY ENVOY AIR AS AMERICAN EAGLE
2 JL 9 25JAN ORD HND 130P 550P¥1 77W 13.20 0 N  CABIN-BUSINESS
3 JL 10 03FEB HND ORD 110P 1000A 77W 11.50 0 N  CABIN-BUSINESS
4 JL 7686 03FEB ORD BWI 245P 551P 175 2.06 0 N  CABIN-FIRST
*ORD-BWI OPERATED BY ENVOY AIR AS AMERICAN EAGLE

<--additional-->
1 JL 8352X 25JAN
2 JL 9X 25JAN
3 JL 10X 03FEB
4 JL 7686X 03FEB`;
assert(needsFinePrintPass(jalEnvoySabre), "GDS screenshots get a high-resolution OCR strip pass even without city-name headings");
const jalResult = convert(jalEnvoySabre, null);
assert(jalResult.segments.length === 4 && jalResult.itinerary === jalExpected, "JAL/Envoy Sabre rows preserve all four flights, operator, cabin, fleet and durations");
assert(jalResult.outbound === "0JL8352X25JANBWIORDNN1§0JL9X25JANORDHNDNN1", "JAL outbound chain contains the BWI-ORD and ORD-HND segments");
assert(jalResult.inbound === "0JL10X03FEBHNDORDNN1§0JL7686X03FEBORDBWINN1", "JAL return chain contains the HND-ORD and ORD-BWI segments");
assert(jalResult.individual.replace(/^\d+- /gm, "") === `0JL8352X25JANBWIORDGK1
0JL9X25JANORDHNDGK1
0JL10X03FEBHNDORDGK1
0JL7686X03FEBORDBWIGK1`, "JAL/Envoy Individual commands are clean");
const noisyJalOcr = jalEnvoySabre
  .replace("BWI ORD", "BWI ORC")
  .replace("ORD HND", "ORD HNC")
  .replace("03FEB", "B3FEB");
const repairedJalOcr = convert(ocrCleanText(noisyJalOcr), null);
assert(repairedJalOcr.segments.length === 4 && repairedJalOcr.itinerary === jalExpected, "OCR repair restores misread ORD/HND codes and B3FEB dates from itinerary continuity/context");
const noisyJalClock = convert(ocrCleanText(noisyJalOcr.replace("1000A", "10088A")), null);
assert(noisyJalClock.segments.length === 4 && noisyJalClock.segments[2]?.arr === 608, "OCR clock with one trailing duplicate digit is salvaged instead of dropping JL 10");

const tkCompactRows = `1 TK  34D 10DEC Q IAHIST*SS1   900P  600P  11DEC F /DCTK /E
2 TK 714D 11DEC F ISTLHE*SS1   900P  430A  12DEC J /DCTK /E`;
const tkCompactParsed = parseItineraryText(tkCompactRows);
assert(tkCompactParsed.fastPath && tkCompactParsed.flights.map((f) => `${f.origin}-${f.dest}`).join(",") === "IAH-IST,IST-LHE", "Compact Sabre rows with attached route-status stars retain both airport pairs locally");
assert(tkCompactParsed.flights.map((f) => f.bookingClass).join(",") === "D,D", "Compact Turkish Sabre rows preserve attached D booking classes");
const tkCompactResult = convert(tkCompactRows, null);
assert(tkCompactResult.itinerary === `1 TK 34 10DEC IAH IST 900P 600P¥1 77W 12.00 0 N  CABIN-BUSINESS
2 TK 714 11DEC IST LHE 900P 430A¥1 333 5.30 0 N  CABIN-BUSINESS

<--additional-->
1 TK 34D 10DEC
2 TK 714D 11DEC`, "Turkish one-way compact Sabre itinerary builds its expected main and additional entries");
assert(tkCompactResult.outbound === "0TK34D10DECIAHISTNN1§0TK714D11DECISTLHENN1" && tkCompactResult.inbound === "", "Turkish compact one-way itinerary emits only the outbound NN1 chain");
assert(tkCompactResult.individual.includes("0TK34D10DECIAHISTGK1") && tkCompactResult.individual.includes("0TK714D11DECISTLHEGK1"), "Turkish individual sells are generated locally");
assert(!shouldAutoRunAi(tkCompactResult) && !tkCompactResult.issues.some((issue) => issue.level === "error"), "Complete Turkish compact rows need no AI extraction or online lookup");

const chinaBangkokSabre = `1 CI 3 25DEC SFO TPE 1140P 545A¥2 77W 14.05 0 N  CABIN-BUSINESS
2 CI 833 27DEC TPE BKK 700A 950A 32Q 3.50 0 N  CABIN-BUSINESS
3 PG 905 27DEC BKK SAI 1120A 1240P AT7 1.20 0 N  CABIN-ECONOMY
4 PG 906 31DEC SAI BKK 120P 245P AT7 1.25 0 N  CABIN-ECONOMY
5 CI 836 31DEC BKK TPE 550P 1025P 32Q 3.35 0 N  CABIN-BUSINESS
6 CI 4 31DEC TPE SFO 1145P 645P 77W 11.00 0 N  CABIN-BUSINESS
<--additional-->
1 CI 3D 25DEC
2 CI 833D 27DEC
3 PG 905Y 27DEC
4 PG 906Y 31DEC
5 CI 836J 31DEC
6 CI 4J 31DEC`;
const chinaBangkokResult = convert(chinaBangkokSabre, null);
assert(chinaBangkokResult.segments.map((s) => `${s.airline} ${s.num}`).join(",") === "CI 3,CI 833,PG 905,PG 906,CI 836,CI 4", "China Airlines/Bangkok Airways Sabre itinerary keeps all six legs in source order");
assert(chinaBangkokResult.segments.map((s) => s.direction).join(",") === "OUT,OUT,OUT,IN,IN,IN", "China Airlines/Bangkok Airways itinerary splits three outbound and three inbound");
assert(chinaBangkokResult.segments.map((s) => s.bookingClass).join(",") === "D,D,Y,Y,J,J", "All six printed booking classes are retained");
assert(chinaBangkokResult.itinerary === `1 CI 3 25DEC SFO TPE 1140P 545A¥2 77W 14.05 0 N  CABIN-BUSINESS
2 CI 833 27DEC TPE BKK 700A 950A 32Q 3.50 0 N  CABIN-BUSINESS
3 PG 905 27DEC BKK SAI 1120A 1240P AT7 1.20 0 N  CABIN-ECONOMY
4 PG 906 31DEC SAI BKK 120P 245P AT7 1.25 0 N  CABIN-ECONOMY
5 CI 836 31DEC BKK TPE 550P 1025P 32Q 3.35 0 N  CABIN-BUSINESS
6 CI 4 31DEC TPE SFO 1145P 645P 77W 11.00 0 N  CABIN-BUSINESS

<--additional-->
1 CI 3D 25DEC
2 CI 833D 27DEC
3 PG 905Y 27DEC
4 PG 906Y 31DEC
5 CI 836J 31DEC
6 CI 4J 31DEC`, "Sabre main itinerary and additional class lines round-trip exactly");
assert(chinaBangkokResult.outbound === "0CI3D25DECSFOTPENN1§0CI833D27DECTPEBKKNN1§0PG905Y27DECBKKSAINN1", "China Airlines/Bangkok Airways outbound chain matches the supplied format");
assert(chinaBangkokResult.inbound === "0PG906Y31DECSAIBKKNN1§0CI836J31DECBKKTPENN1§0CI4J31DECTPESFONN1", "China Airlines/Bangkok Airways return chain matches the supplied format");
assert(chinaBangkokResult.individual.replace(/^\d+- /gm, "") === `0CI3D25DECSFOTPEGK1
0CI833D27DECTPEBKKGK1
0PG905Y27DECBKKSAIGK1
0PG906Y31DECSAIBKKGK1
0CI836J31DECBKKTPEGK1
0CI4J31DECTPESFOGK1`, "Individual Copy entries match all six supplied clean sell commands");
const twoPassengerChinaBangkok = convert(chinaBangkokSabre, null, 2);
assert(twoPassengerChinaBangkok.outbound.includes("BKKSAINN2") && twoPassengerChinaBangkok.inbound.includes("TPESFONN2"), "Passenger count 2 is appended to every outbound and return NN sell");
assert(twoPassengerChinaBangkok.individual.replace(/^\d+- /gm, "").split("\n").every((line) => line.endsWith("GK2")), "Passenger count 2 is appended to every clean individual GK sell");
assert(!twoPassengerChinaBangkok.issues.some((issue) => issue.text.startsWith("Internal:")), "Passenger-count sell suffixes pass output validation");
const bangkokAirwaysName = convert(`Bangkok Airways 905
BKK → SAI
Sun, Dec 27
Departure 11:20 AM · Arrival 12:40 PM (1h 20m)
ATR 72
Economy (Y)`, null);
assert(bangkokAirwaysName.segments[0]?.airline === "PG" && bangkokAirwaysName.segments[0]?.num === "905", "Bangkok Airways name resolves to IATA code PG in generic itinerary text");

const skywestCrj700Card = `Midland (MAF) to Seoul (ICN) on Wed, Mar 3 Long layover Change of terminal Preferred class unavailable

Midland (MAF) to Dallas/Fort Worth (DFW) on Wed, Mar 3
7:00 AM to 8:30 AM (1h 30m)
American 6206 (operated by Skywest Airlines As American Eagle)
Canadair RJ 700
First (D)
Layover in DFW (2h 10m)

Dallas/Fort Worth (DFW) to Seoul (ICN) on Wed, Mar 3
10:40 AM to 4:45 PM on Thu, Mar 4 (15h 5m)
American 281
Boeing 787
Business (D)

Seoul (ICN) to Midland (MAF) on Sat, Mar 13 Change of terminal Overnight flight Preferred class unavailable

Seoul (ICN) to Dallas/Fort Worth (DFW) on Sat, Mar 13
6:50 PM to 4:55 PM on Sat, Mar 13 (13h 5m)
American 280
Boeing 787
Business (D)
Layover in DFW (1h 55m)

Dallas/Fort Worth (DFW) to Midland (MAF) on Sat, Mar 13
6:50 PM to 8:16 PM (1h 26m)
American 4918 (operated by Skywest Airlines As American Eagle)
Canadair RJ 700
First (D)`;
const skywestCrj700Result = convert(skywestCrj700Card, null);
assert(skywestCrj700Result.segments.map((s) => s.equip).join(",") === "CR7,787,787,CR7", "Explicit Canadair RJ 700 and Boeing 787 aircraft are mapped locally on all four legs");
assert(skywestCrj700Result.failedEquipmentFlights.length === 0 && !shouldAutoRunAi(skywestCrj700Result), "Explicit aircraft on the SkyWest card require no online lookup");
assert(skywestCrj700Result.segments.map((s) => s.direction).join(",") === "OUT,OUT,IN,IN", "SkyWest MAF-DFW-ICN round trip retains its two-and-two direction split");

const expandedRoundTrip = `Detroit (DTW) to Guangzhou (CAN) on Thu, Dec 3 Long layover\nDetroit (DTW) to Shanghai (PVG) on Thu, Dec 3\n10:05 AM to 3:15 PM on Fri, Dec 4 (16h 10m)\nDelta 389\nAirbus A350\nBusiness (Z)\nLayover in PVG (6h 0m)\nShanghai (PVG) to Guangzhou (CAN) on Fri, Dec 4\n9:15 PM to 12:10 AM (2h 55m)\nDelta 6409 (operated by China Eastern)\nAirbus A321\nBusiness (Z)\nGuangzhou (CAN) to Detroit (DTW) on Tue, Dec 22\nGuangzhou (CAN) to Shanghai (PVG) on Tue, Dec 22\n1:00 PM to 3:00 PM (2h 0m)\nDelta 6551 (operated by Shanghai Airlines)\nBoeing 787\nBusiness (Z)\nLayover in PVG (2h 25m)\nShanghai (PVG) to Seattle (SEA) on Tue, Dec 22\n5:25 PM to 12:05 PM (10h 40m)\nDelta 280\nAirbus A350\nBusiness (Z)\nLayover in SEA (1h 25m)\nSeattle (SEA) to Detroit (DTW) on Tue, Dec 22\n1:30 PM to 8:50 PM on Tue, Dec 22 (4h 20m)\nDelta 1706\nBoeing 737\nFirst (Z)`;
const expandedParsed = parseItineraryText(expandedRoundTrip);
assert(expandedParsed.flights.length === 5, "Expanded itinerary parses all five legs locally");
assert(expandedParsed.flights.map((f) => f.direction).join(",") === "OUT,OUT,IN,IN,IN", "Expanded reverse-route heading marks three inbound legs");
assert(expandedParsed.flights.every((f) => f.bookingClass === "Z"), "Expanded Business/First labels preserve every Z booking class");
assert(expandedParsed.flights[4]?.cabin === "FIRST", "Explicit First cabin on DL 1706 is retained independently of class Z");
const expandedAiConflict = mergeSourceFlights(expandedParsed.flights, expandedParsed.flights.map((f) => ({ ...f, bookingClass: "Y", direction: "OUT" as const })));
assert(expandedAiConflict.map((f) => f.direction).join(",") === "OUT,OUT,IN,IN,IN" && expandedAiConflict.every((f) => f.bookingClass === "Z"), "Expanded-source directions and classes beat stale AI memory");
learnItinerary(expandedRoundTrip, expandedParsed.flights.map((f) => ({ ...f, bookingClass: "Y", direction: "OUT" as const })));
const expandedFromStaleMemory = convert(expandedRoundTrip, null);
assert(expandedFromStaleMemory.segments.map((s) => s.direction).join(",") === "OUT,OUT,IN,IN,IN" && expandedFromStaleMemory.segments.every((s) => s.bookingClass === "Z"), "Cached all-outbound/Y extraction cannot corrupt the expanded current source");
forgetItineraryForText(expandedRoundTrip);
const expandedCurrent = convert(expandedRoundTrip, null);
assert(expandedCurrent.segments[3]?.arrDay === 0, "Expanded PVG-SEA leg arrives on the same local date");
expandedCurrent.segments.forEach((segment) => learnFlight({ ...segment, direction: "OUT", arrDay: 1 }, { source: "ai" }));
const expandedAfterFlightMemory = convert(expandedRoundTrip, null);
assert(expandedAfterFlightMemory.segments.map((s) => s.direction).join(",") === "OUT,OUT,IN,IN,IN", "Per-flight AI memory cannot overwrite current inferred direction");
assert(expandedAfterFlightMemory.segments[3]?.arrDay === 0, "Per-flight AI memory cannot add a false next-day marker to PVG-SEA");
clearLearned();

const differentRoundTrip = `1 UA 84J 03JAN Q JFKLHR SS1 800A 800P\n2 UA 85J 12JAN M LHRJFK SS1 1000A 125P`;
const differentRoundTripLocal = convert(differentRoundTrip, null);
assert(differentRoundTripLocal.segments.map((s) => s.direction).join(",") === "OUT,IN", "A separate United round trip is split outbound/inbound without flight-specific rules");
differentRoundTripLocal.segments.forEach((segment) => learnFlight({ ...segment, direction: "OUT", arrDay: 1 }, { source: "ai" }));
const differentRoundTripCached = convert(differentRoundTrip, null);
assert(differentRoundTripCached.segments.map((s) => s.direction).join(",") === "OUT,IN", "Stale AI directions cannot flatten another carrier's return trip");
assert(differentRoundTripCached.segments.every((s) => s.bookingClass === "J"), "Another carrier's cached AI read preserves both source booking classes");
clearLearned();

// Existing browsers can contain v1 flight corrections written before the
// provenance flags existed. Historically those could be AI guesses, so absence
// of provenance must not make an old all-OUT answer authoritative.
const savedWindowDescriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
const legacyStorageValues = new Map<string, string>([
  ["el3asool.learned.enabled.v1", "1"],
  ["el3asool.learned.flights.v1", JSON.stringify([{
    airline: "DL", num: "6551", origin: "CAN", dest: "PVG",
    airlineOverride: "DL", numOverride: "6551", equip: "787", elapsed: 120,
    cabin: "BUSINESS", bookingClass: "Z", direction: "OUT", arrDay: 1, updatedAt: 1,
  }])],
]);
const legacyLocalStorage = {
  getItem: (key: string) => legacyStorageValues.get(key) ?? null,
  setItem: (key: string, value: string) => { legacyStorageValues.set(key, value); },
  removeItem: (key: string) => { legacyStorageValues.delete(key); },
};
Object.defineProperty(globalThis, "window", {
  configurable: true,
  value: { localStorage: legacyLocalStorage },
});
const legacyDirectionResult = convert(compactSabreText, null);
assert(legacyDirectionResult.segments.map((s) => s.direction).join(",") === "OUT,OUT,IN,IN,IN", "Legacy provenance-free all-OUT cache cannot flatten the current Delta return");
assert(legacyDirectionResult.segments[2]?.arrDay === 0, "Legacy provenance-free arrival-day guess cannot override the current parsed leg");
if (savedWindowDescriptor) Object.defineProperty(globalThis, "window", savedWindowDescriptor);
else Reflect.deleteProperty(globalThis, "window");

console.log("=== Testing GDS Codeshare & Screenshot Scenarios ===");
const dl8727Text = `1  DL*8727  Z 02MAR  LAX CDG  655P 250P¥1
AIR FRANCE &&`;
const rDl = convert(dl8727Text, null);
assert(rDl.segments.length === 1, "DL 8727 parsed");
assert(rDl.segments[0].operatedBy === "AIR FRANCE", "Operator resolved from AIR FRANCE && line");
assert(rDl.segments[0].equip === "77W", "Equipment resolved as 77W");
assert(rDl.itinerary.includes("02MAR"), "02MAR formatted with leading zero");
assert(rDl.itinerary.includes("*LAX-CDG OPERATED BY AIR FRANCE"), "Emits operated-by line for Air France");
assert(!rDl.itinerary.includes("---"), "Output does not contain --- equipment");

const uaCodesharesText = `1  UA*8466  P 03MAR  LAX YUL  830A 443P
AIR CANADA &&
2  UA*8062  P 03MAR  YUL CDG  615P 720A¥1
AIR CANADA &&
3  UA*9516  P 18MAR  CDG FRA  640A 755A
LUFTHANSA UTSCHE LUFTHANSA AG &&
4  UA*8845  P 18MAR  FRA LAX  1025A 205P
LUFTHANSA UTSCHE LUFTHANSA AG`;
const rUa = convert(uaCodesharesText, null);
assert(rUa.segments.length === 4, "All 4 UA codeshare flights parsed");
assert(rUa.segments[0].operatedBy === "AIR CANADA", "UA 8466 operator is AIR CANADA");
assert(rUa.segments[0].equip === "223", "UA 8466 equip resolved");
assert(rUa.segments[1].operatedBy === "AIR CANADA", "UA 8062 operator is AIR CANADA");
assert(rUa.segments[1].equip === "77W", "UA 8062 equip resolved");
assert(Boolean(rUa.segments[2].operatedBy?.includes("LUFTHANSA")), "UA 9516 operator is LUFTHANSA");
assert(rUa.segments[2].equip === "320", "UA 9516 equip resolved");
assert(Boolean(rUa.segments[3].operatedBy?.includes("LUFTHANSA")), "UA 8845 operator is LUFTHANSA");
assert(rUa.segments[3].equip === "748", "UA 8845 equip resolved");
assert(!rUa.itinerary.includes("---"), "All equipment resolved without ---");

const baText = `1   BA  043   T 03MAY   LHR CPT   910P 950A¥1
2   BA  056   T 16MAY  JNB LHR   725P 535A¥1`;
const rBa = convert(baText, null);
assert(rBa.segments.length === 2, "BA segments parsed");
assert(rBa.segments[0].cabin === "PREMIUM", "BA 043 class T is PREMIUM");
assert(rBa.segments[0].equip === "788", "BA 043 equip is 788");
assert(rBa.segments[0].elapsed === 700, "BA 043 elapsed is 11.40 (700 min)");
assert(rBa.segments[1].cabin === "PREMIUM", "BA 056 class T is PREMIUM");
assert(rBa.segments[1].equip === "388", "BA 056 equip is 388");
assert(rBa.segments[1].elapsed === 670, "BA 056 elapsed is 11.10 (670 min)");
assert(rBa.itinerary.includes("1 BA 043 03MAY LHR CPT 910P 950A¥1 788 11.40 0 N  CABIN-PREMIUM"), "BA 043 itinerary line matches");
assert(rBa.itinerary.includes("2 BA 056 16MAY JNB LHR 725P 535A¥1 388 11.10 0 N  CABIN-PREMIUM"), "BA 056 itinerary line matches");
assert(rBa.outbound === "0BA043T03MAYLHRCPTNN1", "BA outbound NN1 matches");
assert(rBa.inbound === "0BA056T16MAYJNBLHRNN1", "BA inbound NN1 matches");
assert(rBa.individual.includes("0BA043T03MAYLHRCPTGK1"), "BA 043 GK1 matches");
assert(rBa.individual.includes("0BA056T16MAYJNBLHRGK1"), "BA 056 GK1 matches");
assert(!rBa.itinerary.includes("OPERATED BY"), "No operated by line for British Airways");

console.log("=== Aircraft guesses are always labelled ===");
const oneFlight = (name: string, from: string, to: string) =>
  convert(`Mon, Mar 15\n${name}\nX (${from}) → Y (${to})\nDeparture 7:00 PM · Arrival 7:10 AM\nBusiness (J)`, null);
for (const [name, from, to, equip] of [
  ["British Airways 59", "LHR", "CPT", "788"],
  ["Lufthansa 456", "FRA", "LAX", "748"],
  ["United Airlines 8123", "YUL", "LAX", "223"],
]) {
  const guessed = oneFlight(name, from, to);
  assert(guessed.segments[0]?.equip === equip, `${name} is estimated as ${equip}`);
  assert(guessed.issues.filter((i) => i.text.includes("not live-verified")).length === 1, `${name} estimate is labelled once`);
}

console.log("=== Flight number equal to its line number is not an error ===");
const deltaOne = oneFlight("Delta 1", "JFK", "LHR");
assert(deltaOne.segments[0]?.num === "1" && !deltaOne.issues.some((i) => i.level === "error"), "DL 1 on line 1 raises no internal error");

console.log("=== Impossible dates are rejected, never rolled forward ===");
const onDate = (date: string) =>
  convert(`${date}\nDelta 20\nX (JFK) → Y (LHR)\nDeparture 7:00 PM · Arrival 7:10 AM\nBusiness (J)`, null);
for (const bad of ["Mon, Feb 30", "Mon, Apr 31"]) {
  const r = onDate(bad);
  assert(r.segments.length === 0 && r.issues.some((i) => i.level === "error" && i.text.includes("not a real date")), `${bad} is rejected`);
}
assert(onDate("Feb 29").segments.length === 1, "Feb 29 is accepted (the year is unknown)");
const badChain = convert("1 DL 20 J 30FEB JFK LHR SS1 700P 710A\n2 DL 21 J 01MAR LHR JFK SS1 200P 500P", null);
assert(badChain.segments.length === 1 && badChain.segments[0]?.num === "21", "Only the flight with the impossible date is dropped");
const good = onDate("Mar 15");
const editedBad = assembleFromSegments(good.segments.map((s) => ({ ...s, date: { day: 31, month: 4 } })));
assert(editedBad.issues.some((i) => i.text.includes("not a real date")), "A hand-edited impossible date is flagged");

console.log("=== A date edited by hand reaches every output line ===");
const gdsRow = convert("1 DL 20 J 15MAR JFK LHR SS1 700P 710A", null);
const moved = assembleFromSegments(gdsRow.segments.map((s) => ({ ...s, date: { ...s.date, day: 18 } })));
for (const part of [moved.itinerary, moved.outbound, moved.individual]) {
  assert(part.includes("18MAR") && !part.includes("15MAR"), "Edited GDS date is used, not the pasted one");
}

console.log("=== Personal details are removed before AI Assist ===");
const personal = redactPersonalDetails(`Dear Omar Hassan,
Passenger: John Smith
Traveler 2: Sara O'Neil  Seat 4A
Passengers
1. Maria Garcia Lopez
2. Ahmed Ali
Booking reference: K7XQ2P
Confirmation code: QWERTY
E-ticket 001-2345678901
Date of birth: 12 Mar 1985
Passport no: A1234567
Email john.smith@example.com, phone +20 100 123 4567
AAdvantage number: 8XK2M94
1.1SMITH/JOHN MR
Mr Khaled Mostafa flight AA 100
MS 986 10NOV JFK CAI 700P 1205P+1`);
for (const secret of ["Omar", "Hassan", "John", "Smith", "SMITH", "Sara", "Neil", "Maria", "Garcia", "Ahmed", "K7XQ2P", "QWERTY", "2345678901", "1985", "A1234567", "example.com", "4567", "8XK2M94", "Khaled", "Mostafa"]) {
  assert(!personal.includes(secret), `${secret} is not sent`);
}
for (const kept of ["Seat 4A", "flight AA 100", "MS 986 10NOV JFK CAI 700P 1205P+1"]) {
  assert(personal.includes(kept), `"${kept}" survives`);
}
for (const line of ["1 BA 641 J 28FEB ATH LHR 755A 1010A+1 1025 1145 320", "Name: Delta Air Lines", "Adult: Economy", "Passengers: 2", "Booking UNITED 100", "JFK/LHR BUSINESS/ECONOMY", "MR 100"]) {
  assert(redactPersonalDetails(line) === line, `"${line}" is left alone`);
}

console.log("ALL REQUIREMENTS VERIFIED SUCCESSFULLY!");
