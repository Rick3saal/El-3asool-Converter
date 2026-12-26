/**
 * Many ways the same kind of trip gets pasted. A layout must either be read
 * exactly, or stop with an error so the agent (or AI Assist) steps in.
 * It must never produce a wrong flight quietly.
 */
import { AiError, checkAiKey, extractFlightsWithAI, factsNotInSource, type AiSettings } from "../src/lib/ai";
import { aiDisagreements, convertFlights, convertToSabre, mergeAiFallback } from "../src/lib/converter";
import { tzOffsetMinutes } from "../src/lib/airports";
import {
  clearLearned, exportRules, forgetFlight, forgetItinerary, learnAircraft, learnFlight, learnFlightKnowledge, learnItinerary,
  learnedCount, listLearnedFlights, listLearnedItineraries, lookupFlightKnowledge, flightKey,
} from "../src/lib/learning";
import { clearLearnedClasses, getLearnedClasses, saveLearnedClass } from "../src/lib/cabinClasses";
import { createBackup, restoreBackup } from "../src/lib/rulesBackup";
import { lastWorkingModel, rememberWorkingModel } from "../src/lib/settings";

/** Layouts that are honestly incomplete, ambiguous, or prose: flagging is the right answer. */
const MUST_FLAG = new Set(["no-codes", "mixed-one-bad", "ambiguous-date", "missing-time", "amadeus-availability"]);

type Case = [name: string, text: string, want: string[]];
const CASES: Case[] = [
["gmail-confirm",`Your trip confirmation
Flight 1: Delta Air Lines DL 401
Departs: New York (JFK) Tuesday, March 16, 2027 at 7:30 PM
Arrives: London (LHR) Wednesday, March 17, 2027 at 7:40 AM
Cabin: Delta One (J)
Aircraft: Airbus A330-900neo
Flight 2: Delta Air Lines DL 402
Departs: London (LHR) Tuesday, March 23, 2027 at 9:45 AM
Arrives: New York (JFK) Tuesday, March 23, 2027 at 1:05 PM
Cabin: Delta One (J)
Aircraft: Airbus A330-900neo`,["DL401 JFK-LHR 16/3 1930-0740","DL402 LHR-JFK 23/3 945-1305"]],
["amadeus",` 1  BA 117 J 16MAR 2 LHRJFK HK1  0825 1125  16MAR  E  BA/ABC123
 2  BA 178 J 23MAR 2 JFKLHR HK1  0755 1945  23MAR  E  BA/ABC123`,["BA117 LHR-JFK 16/3 825-1125","BA178 JFK-LHR 23/3 755-1945"]],
["galileo",` 1. LH  400 C  16MAR FRAJFK HS1  1055A  130P O        TU
 2. LH  401 C  23MAR JFKFRA HS1   355P #530A O        TU`,["LH400 FRA-JFK 16/3 1055-1330","LH401 JFK-FRA 23/3 1555-0530"]],
["worldspan",`1 AF 007 J 16MAR TU JFKCDG HK1 1900 0820+1
2 AF 006 J 23MAR TU CDGJFK HK1 1330 1555`,["AF7 JFK-CDG 16/3 1900-0820","AF6 CDG-JFK 23/3 1330-1555"]],
["iso-csv",`airline,flight,from,to,depart,arrive,cabin
EK,202,JFK,DXB,2027-03-16 23:00,2027-03-17 19:55,Business
EK,201,DXB,JFK,2027-03-23 08:30,2027-03-23 14:25,Business`,["EK202 JFK-DXB 16/3 2300-1955","EK201 DXB-JFK 23/3 830-1425"]],
["table-pipes",`| Flight | Date | From | To | Dep | Arr | Class |
|---|---|---|---|---|---|---|
| QR 702 | 16 Mar 2027 | JFK | DOH | 21:15 | 17:10 +1 | Business |
| QR 701 | 23 Mar 2027 | DOH | JFK | 08:05 | 14:40 | Business |`,["QR702 JFK-DOH 16/3 2115-1710","QR701 DOH-JFK 23/3 805-1440"]],
["tabs",`TK 1\t16/03/2027\tIST\tJFK\t08:20\t12:05\tBusiness
TK 2\t23/03/2027\tJFK\tIST\t13:30\t06:20+1\tBusiness`,["TK1 IST-JFK 16/3 820-1205","TK2 JFK-IST 23/3 1330-0620"]],
["whatsapp",`Hi need price for
MS985 16 Mar CAI-JFK 10:00-14:35 business
MS986 23 Mar JFK-CAI 18:30-11:20+1 business`,["MS985 CAI-JFK 16/3 1000-1435","MS986 JFK-CAI 23/3 1830-1120"]],
["arrow",`16 March 2027
SV 21 JED → JFK 10:55 → 16:30 (Business)
23 March 2027
SV 20 JFK → JED 18:45 → 13:45+1 (Business)`,["SV21 JED-JFK 16/3 1055-1630","SV20 JFK-JED 23/3 1845-1345"]],
["google-flights",`Departure · Tue, Mar 16
6:30 PM
John F. Kennedy International Airport (JFK)
Travel time: 7 hr 10 min
Overnight
6:40 AM+1
Heathrow Airport (LHR)
Virgin Atlantic · Upper Class · Airbus A350 · VS 4`,["VS4 JFK-LHR 16/3 1830-0640"]],
["us-numeric",`AA 100  03/16/2027  JFK-LHR  6:15 PM - 6:25 AM +1  Business
AA 101  03/23/2027  LHR-JFK  10:30 AM - 1:35 PM  Business`,["AA100 JFK-LHR 16/3 1815-0625","AA101 LHR-JFK 23/3 1030-1335"]],
["arabic",`رحلة مصر للطيران MS 985
التاريخ: 16 مارس 2027
من القاهرة (CAI) 10:00
إلى نيويورك (JFK) 14:35
درجة رجال الأعمال`,["MS985 CAI-JFK 16/3 1000-1435"]],
["french",`Vol AF 7 - mardi 16 mars 2027
Départ : New York (JFK) 19h00
Arrivée : Paris (CDG) 08h20 (+1)
Classe : Affaires`,["AF7 JFK-CDG 16/3 1900-0820"]],
["german",`Flug LH 401 am 23. März 2027
Abflug: New York (JFK) 15:55 Uhr
Ankunft: Frankfurt (FRA) 05:30 Uhr +1
Business Class`,["LH401 JFK-FRA 23/3 1555-0530"]],
["cities-only",`Singapore Airlines SQ 24
Tue 16 Mar 2027
New York JFK 21:30
Singapore SIN 05:10 (+2)
Business Class, Airbus A350-900`,["SQ24 JFK-SIN 16/3 2130-0510"]],
["no-codes",`Emirates EK202, Tuesday March 16 2027
New York 11:00 PM to Dubai 7:55 PM next day
Business class`,["EK202 JFK-DXB 16/3 2300-1955"]],
["json",`[{"carrier":"KL","number":"642","from":"JFK","to":"AMS","dep":"2027-03-16T18:25","arr":"2027-03-17T06:40","cabin":"business"}]`,["KL642 JFK-AMS 16/3 1825-0640"]],
["three-leg-connect",`DL 1488 Y 17MAR RDU ATL 3:40P 5:10P
DL 72 Z 17MAR ATL AMS 6:20P 8:35A+1
KL 1613 D 18MAR AMS IST 11:50A 5:15P`,["DL1488 RDU-ATL 17/3 1540-1710","DL72 ATL-AMS 17/3 1820-0835","KL1613 AMS-IST 18/3 1150-1715"]],
["labels-block",`Airline: United
Flight No: 14
Date: 16-Mar-2027
From: EWR 19:00
To: LHR 07:10 (+1)
Class: Business`,["UA14 EWR-LHR 16/3 1900-0710"]],
["compact-gds",`EY 100 J 16MAR AUHJFK 0310 0955 77W
EY 101 J 23MAR JFKAUH 1410 1115+1 77W`,["EY100 AUH-JFK 16/3 310-0955","EY101 JFK-AUH 23/3 1410-1115"]],
["mixed-one-bad",`QR 702 16 Mar 2027 JFK-DOH 21:15-17:10+1 Business
then connecting Doha to Cairo on QR 1301, leaving 7.30pm and landing 9.55pm on the 17th business`,["QR702 JFK-DOH 16/3 2115-1710","QR1301 DOH-CAI 17/3 1930-2155"]],
["12h-dots",`BA 178, 23 Mar, JFK-LHR, 7.55am - 7.45pm, Club World`,["BA178 JFK-LHR 23/3 755-1945"]],
["ordinal",`On the 16th of March 2027 fly TK 4 from JFK at 1650 arriving IST 0955 the next day, business`,["TK4 JFK-IST 16/3 1650-0955"]],
["expedia",`Tue, Mar 16
JFK - LHR
American Airlines 104
6:55 PM - 7:05 AM (arrives Wed, Mar 17)
7h 10m, Nonstop
Business (I)
Boeing 777-300ER`,["AA104 JFK-LHR 16/3 1855-0705"]],
["apple-cal",`Flight to London (BA 112)
Tue 16 Mar 2027 18:30 – Wed 17 Mar 2027 06:35
JFK Terminal 8 – LHR Terminal 5
Business`,["BA112 JFK-LHR 16/3 1830-0635"]],
["egyptair-eticket",`FROM/TO FLIGHT CL DATE DEP ARR STATUS
CAIRO CAI/NEW YORK JFK MS 985 C 16MAR27 1000 1435 OK
NEW YORK JFK/CAIRO CAI MS 986 C 23MAR27 1830 1120+1 OK`,["MS985 CAI-JFK 16/3 1000-1435","MS986 JFK-CAI 23/3 1830-1120"]],
["sabre-ia",` 1 AA 100J 16MAR T JFKLHR SS1   615P  625A  17MAR W /DCAA /E
 2 AA 101J 23MAR T LHRJFK SS1  1030A  135P /DCAA /E`,["AA100 JFK-LHR 16/3 1815-0625","AA101 LHR-JFK 23/3 1030-1335"]],
["amadeus-rp",`RP/CAI1A2345/
1.HASSAN/OMAR MR
2  MS 777 C 16MAR 2 CAILHR HK1  0915 1310  16MAR  E  MS/XYZABC
3  MS 778 C 23MAR 2 LHRCAI HK1  1510 2145  23MAR  E  MS/XYZABC`,["MS777 CAI-LHR 16/3 915-1310","MS778 LHR-CAI 23/3 1510-2145"]],
["amadeus-availability",`1  LH 583 J9 C9 D9 CAIFRA 0310 0635 321
16MAR`,["LH583 CAI-FRA 16/3 310-0635"]],
["saudia-mail",`Dear Guest,
Flight SV0308
Cairo (CAI) - Jeddah (JED)
Departure: 16 Mar 2027 13:05
Arrival: 16 Mar 2027 16:15
Class: Business`,["SV308 CAI-JED 16/3 1305-1615"]],
["emirates-mail",`EK 924  Cairo (CAI) to Dubai (DXB)
Depart Tue 16 Mar 27, 13:10  Arrive Tue 16 Mar 27, 18:35
Business Class  Boeing 777-300ER
EK 203  Dubai (DXB) to New York (JFK)
Depart Wed 17 Mar 27, 02:15  Arrive Wed 17 Mar 27, 08:00
Business Class  Airbus A380-800`,["EK924 CAI-DXB 16/3 1310-1835","EK203 DXB-JFK 17/3 215-800"]],
["qatar-chat",`QR1302 CAI DOH 16MAR 1500 2005 J
QR703 DOH JFK 17MAR 0150 0905 J`,["QR1302 CAI-DOH 16/3 1500-2005","QR703 DOH-JFK 17/3 150-905"]],
["bullets",`• Tue 16 Mar – LH 583 – Cairo (CAI) 03:10 → Frankfurt (FRA) 06:35 – Business
• Tue 16 Mar – LH 400 – Frankfurt (FRA) 10:55 → New York (JFK) 13:30 – Business`,["LH583 CAI-FRA 16/3 310-0635","LH400 FRA-JFK 16/3 1055-1330"]],
["united-mail",`Tue, Mar 16, 2027                Tue, Mar 16, 2027
05:05 PM                 08:15 PM
Houston, TX, US (IAH)    Newark, NJ, US (EWR)
Flight 1 of 1 UA1234 Class: United First (P)`,["UA1234 IAH-EWR 16/3 1705-2015"]],
["klm-dutch-free",`KL0592 | Cairo CAI 04:25 - Amsterdam AMS 08:20 | 16-03-2027 | Economy
KL0641 | Amsterdam AMS 13:10 - New York JFK 15:55 | 16-03-2027 | Economy`,["KL592 CAI-AMS 16/3 425-820","KL641 AMS-JFK 16/3 1310-1555"]],
["html-ish",`<tr><td>AF 503</td><td>CAI</td><td>CDG</td><td>16 Mar</td><td>07:50</td><td>11:55</td><td>Business</td></tr>`,["AF503 CAI-CDG 16/3 750-1155"]],
["ics",`SUMMARY:Flight BA 154 CAI-LHR
DTSTART:20270316T083000
DTEND:20270316T122500
business`,["BA154 CAI-LHR 16/3 830-1225"]],
["terse",`tk 695 cai ist 16mar 2:25 5:50 business`,["TK695 CAI-IST 16/3 225-0550"]],
["routes-first",`CAI-IST TK 695 16 Mar 02:25-05:50
IST-JFK TK 3 16 Mar 06:45-10:25
business`,["TK695 CAI-IST 16/3 225-0550","TK3 IST-JFK 16/3 645-1025"]],
["price-noise",`Option 2: $2,450 pp, 2 bags 23kg
TK 695 16MAR CAI-IST 0225-0550
TK 3 16MAR IST-JFK 0645-1025
Total 18h 30m business, refundable $300`,["TK695 CAI-IST 16/3 225-0550","TK3 IST-JFK 16/3 645-1025"]],
["spanish",`Vuelo IB 6253, 16 de marzo de 2027
Salida: Madrid (MAD) 16:15
Llegada: Nueva York (JFK) 19:05
Clase: Business`,["IB6253 MAD-JFK 16/3 1615-1905"]],
["arabic2",`رقم الرحلة: SV 308
١٦ مارس ٢٠٢٧
المغادرة القاهرة CAI ١٣:٠٥
الوصول جدة JED ١٦:١٥
سياحية`,["SV308 CAI-JED 16/3 1305-1615"]],
["ambiguous-date",`BA 154 CAI LHR 03/04/2027 08:30 12:25 business`,["__FLAG__"]],
["two-options",`TK 695 CAI-IST 16MAR 0225-0550 or TK 691 CAI-IST 16MAR 1000-1325 business`,["TK695 CAI-IST 16/3 225-0550","TK691 CAI-IST 16/3 1000-1325"]],
["layover-lines",`MS 985 | CAI 10:00 → JFK 14:35 | 16 Mar 2027 | Business
Layover 3h 10m in JFK
B6 623 | JFK 17:45 → LAX 21:05 | 16 Mar 2027 | Economy`,["MS985 CAI-JFK 16/3 1000-1435","B6623 JFK-LAX 16/3 1745-2105"]],
["terminal-gate",`LH 401
JFK Terminal 1 Gate 4
Mar 23, 3:55 PM
FRA Terminal 1
Mar 24, 5:30 AM
Business`,["LH401 JFK-FRA 23/3 1555-0530"]],
["boarding",`Boarding pass  VS 4  JFK to LHR
Date 16MAR  Boarding 17:45  Departs 18:30  Arrives 06:40
Upper Class  Seat 5A`,["VS4 JFK-LHR 16/3 1830-0640"]],
["codeshare",`AA 6930 operated by British Airways BA 183
LHR-JFK 16 Mar 2027 18:20 - 22:20 Business`,["AA6930 LHR-JFK 16/3 1820-2220"]],
["overnight-text",`WY 408 CAI-MCT 16 Mar 2027 dep 14:30 arr 20:40
WY 101 MCT-LHR 17 Mar 2027 dep 13:45 arr 18:20
Business`,["WY408 CAI-MCT 16/3 1430-2040","WY101 MCT-LHR 17/3 1345-1820"]],
["missing-time",`AF 503 CAI-CDG 16 Mar 07:50 business`,["__FLAG__"]]
];

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else {
    failed++;
    console.log(`  ✗ ${name} ${detail}`);
  }
}

const clock = (min: number) => String(Math.floor(min / 60) * 100 + (min % 60));
const plain = (s: string) => s.replace(/([ -])0+(\d)/g, "$1$2");

for (const [name, text, want] of CASES) {
  const out = convertToSabre(text, null, 1);
  const got = out.segments.map(
    (s) => `${s.airline}${Number(s.num)} ${s.origin}-${s.dest} ${s.date.day}/${s.date.month} ${clock(s.dep)}-${clock(s.arr)}`
  );
  const flagged = !out.hasOutput || out.issues.some((i) => i.level === "error");
  const exact = got.length === want.length && want.every((w, i) => plain(w) === plain(got[i]));
  if (MUST_FLAG.has(name)) check(`${name} is flagged`, flagged, JSON.stringify(got));
  else check(`${name} is read exactly`, exact && !flagged, `\n    got  ${got.join(" | ")}\n    want ${want.join(" | ")}`);
}

/* ---- the aircraft printed on the row wins over the estimate ---- */
check("printed aircraft is kept", convertToSabre("1 MS 988 04NOV JFK CAI 500P 810A¥1 789", null, 1).segments[0]?.equip === "789");

/* ---- AI Assist, with simulated replies ---- */
const settings: AiSettings = {
  enabled: true, provider: "gemini", apiKey: "test-key", model: "gemini-3.6-flash",
  baseUrl: "", fallbackModels: "", searchOnline: true,
};
const realFetch = globalThis.fetch;
type Sent = { url: string; headers: Record<string, string>; body: any };
async function withReplies<T>(replies: Array<{ status?: number; flights?: unknown[]; body?: string }>, run: () => Promise<T>) {
  const sent: Sent[] = [];
  globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
    sent.push({ url: String(url), headers: (init?.headers ?? {}) as Record<string, string>, body: init?.body ? JSON.parse(String(init.body)) : null });
    const r = replies[Math.min(sent.length - 1, replies.length - 1)];
    const body = r.body ?? JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ flights: r.flights ?? [] }) }] } }] });
    return new Response(body, { status: r.status ?? 200 });
  }) as typeof fetch;
  try {
    return { value: await run().catch((e: unknown) => e), sent };
  } finally {
    globalThis.fetch = realFetch;
  }
}
const flight = (o: object = {}) => ({
  airline: "EK", flightNumber: "202", origin: "JFK", destination: "DXB", date: { day: 16, month: 3 },
  departure: "23:00", arrival: "19:55", arrivalDayOffset: 1, cabin: "BUSINESS", ...o,
});
const noSleep = async () => {};

{
  const { value, sent } = await withReplies([{ flights: [flight()] }], () => extractFlightsWithAI("EK 202", settings, { sleep: noSleep }));
  check("a complete answer takes one request, without Google Search", Array.isArray(value) && sent.length === 1 && sent[0].body.tools === undefined, String(value));
  check("the key is in a header, never in the address", !sent[0].url.includes("test-key") && sent[0].headers["x-goog-api-key"] === "test-key");
}
{
  const left: string[] = [];
  const { value, sent } = await withReplies(
    [{ flights: [flight(), flight({ flightNumber: null, origin: "DXB", destination: "CAI" })] }, { status: 429 }],
    () => extractFlightsWithAI("x", settings, { sleep: noSleep, attemptsPerModel: 1, onUnidentified: (l) => left.push(...l) })
  );
  check("a missing number triggers one search attempt", sent.length > 1 && Array.isArray(sent[1].body.tools));
  check("a refused search keeps the first answer", Array.isArray(value) && value.length === 1, String(value));
  check("the flight left out is reported", left.length === 1 && left[0].includes("DXB → CAI"), left.join());
}
{
  const { value } = await withReplies([{ flights: [flight({ flightNumber: null })] }], () => extractFlightsWithAI("x", settings, { sleep: noSleep }));
  check("no flight number at all is explained, not invented", value instanceof AiError && /flight number/.test(value.message), String(value));
}
{
  const { sent } = await withReplies([{ flights: [flight()] }], () =>
    extractFlightsWithAI("", settings, { sleep: noSleep, image: { mimeType: "image/png", data: "AAAA" } }));
  check("a picture is sent as a picture", sent[0].body.contents[0].parts[0].inline_data?.data === "AAAA");
}
{
  const { value } = await withReplies([{ flights: [flight()] }], () => extractFlightsWithAI("x", settings, { sleep: noSleep }));
  const flights = value as Parameters<typeof factsNotInSource>[1];
  check("printed facts are not reported", factsNotInSource("EK202 JFK DXB 16MAR 11:00 PM 7:55pm", flights).length === 0, factsNotInSource("EK202 JFK DXB 16MAR 11:00 PM 7:55pm", flights).join());
  check("invented facts are reported", /flight number.*arrival time/.test(factsNotInSource("Emirates JFK to DXB leaving 2300", flights).join()));
}
/* ---- a trip described in prose: memory and misread clocks must not win over the AI ---- */
{
  const prose = `Emirates 202 leaves New York on 16 March at 11pm and lands in Dubai the next evening at 7:55pm, business.
Then Emirates 923 from Dubai on 19 March, leaving at quarter past eight in the morning and reaching Cairo at 10:15 the same morning, economy.
Home with Egyptair 985 on the 28th, Cairo to New York, half past nine in the morning until 2:50 in the afternoon, business.
After that a JetBlue flight from New York to Boston the same evening, 6:05pm to 7:20pm, economy. I don't have the flight number.`;
  clearLearned();
  learnFlightKnowledge({ airline: "MS", number: "985", origin: "CAI", dest: "JFK", dep: 600, arr: 875, arrDay: 0, order: 0 });
  const out = convertToSabre(prose, null, 1);
  check("a remembered route is never passed off as read", out.issues.some((i) => i.level === "error" && /MS 985.*memory/.test(i.text)), JSON.stringify(out.issues));
  const ai = [
    flight(),
    flight({ flightNumber: "923", origin: "DXB", destination: "CAI", date: { day: 19, month: 3 }, departure: "08:15", arrival: "10:15", arrivalDayOffset: 0, cabin: "ECONOMY" }),
    flight({ airline: "MS", flightNumber: "985", origin: "CAI", destination: "JFK", date: { day: 28, month: 3 }, departure: "09:30", arrival: "14:50", arrivalDayOffset: 0 }),
  ];
  const { value } = await withReplies([{ flights: ai }], () => extractFlightsWithAI(prose, settings, { sleep: noSleep }));
  const merged = convertFlights(mergeAiFallback(prose, value as Parameters<typeof mergeAiFallback>[1]), null, [], 1);
  const got = merged.segments.map((s) => `${s.airline}${s.num} ${s.origin}-${s.dest} ${s.date.day}/${s.date.month} ${clock(s.dep)}-${clock(s.arr)}+${s.arrDay} ${s.cabin}`).join(" | ");
  check("the AI can correct a flight the converter misread",
    got === "EK202 JFK-DXB 16/3 2300-1955+1 BUSINESS | EK923 DXB-CAI 19/3 815-1015+0 ECONOMY | MS985 CAI-JFK 28/3 930-1450+0 BUSINESS", got);
  clearLearned();
  const row = "1 BA 154 16MAR CAI LHR 830A 1225P";
  const wrong = await withReplies([{ flights: [flight({ airline: "BA", flightNumber: "154", origin: "CAI", destination: "LHR", departure: "08:30", arrival: "13:25", arrivalDayOffset: 0 })] }],
    () => extractFlightsWithAI(row, settings, { sleep: noSleep }));
  const wrongFlights = wrong.value as Parameters<typeof mergeAiFallback>[1];
  check("a complete printed row still beats the AI", mergeAiFallback(row, wrongFlights)[0].arr === 745);
  check("and the disagreement is reported", /BA 154: arrival time/.test(aiDisagreements(row, wrongFlights).join()));
}
check("a flight time printed on the row is used", convertToSabre("1 BA 085 04NOV LHR EWR 1040A 150P 777 8.10", null, 1).segments[0]?.elapsed === 490);

/* ---- clock changes follow the real calendar (checked against the system time zones) ---- */
{
  const zones: Record<string, string> = {
    JFK: "America/New_York", LAX: "America/Los_Angeles", PHX: "America/Phoenix", LHR: "Europe/London", CDG: "Europe/Paris",
    ATH: "Europe/Athens", CAI: "Africa/Cairo", DXB: "Asia/Dubai", SYD: "Australia/Sydney", BNE: "Australia/Brisbane", AKL: "Pacific/Auckland",
  };
  const wrong: string[] = [];
  for (const [code, timeZone] of Object.entries(zones)) {
    const parts = new Intl.DateTimeFormat("en-GB", { timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" });
    for (const year of [2027, 2028]) {
      for (let d = 0; d < 365; d++) {
        // about midday local time, well clear of the 2 a.m. switch
        const noon = new Date(Date.UTC(year, 0, 1 + d, ["SYD", "BNE", "AKL"].includes(code) ? 1 : 12));
        const p = Object.fromEntries(parts.formatToParts(noon).map((x) => [x.type, Number(x.value)]));
        const real = (Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - noon.getTime()) / 60_000;
        const day = { year: p.year, month: p.month, day: p.day };
        if (tzOffsetMinutes(code, day) !== real) wrong.push(`${code} ${day.day}/${day.month}/${year}`);
      }
    }
  }
  check("time zones match the real clocks on every day", wrong.length === 0, `${wrong.length}: ${wrong.slice(0, 12).join(", ")}`);
}
/* ---- the AI's own arithmetic does not decide the flight time ---- */
{
  const tk = flight({ airline: "TK", flightNumber: "695", origin: "CAI", destination: "IST", date: { day: 14, month: 4 }, departure: "02:25", arrival: "05:50", arrivalDayOffset: 0, durationMinutes: 205 });
  const { value } = await withReplies([{ flights: [tk] }], () => extractFlightsWithAI("x", settings, { sleep: noSleep }));
  const seg = convertFlights(value as Parameters<typeof convertFlights>[0], null, [], 1).segments[0];
  check("a duration the AI got wrong is worked out from the times", seg.elapsed === 145, String(seg.elapsed));
}
/* ---- a remembered duration belongs to its own times ---- */
{
  clearLearned();
  const at = (times: string) => convertToSabre(`1 MS 985 28MAR CAI JFK ${times}`, null, 1).segments[0];
  learnFlight({ ...at("1000A 400P"), elapsed: 720 });
  check("a human's duration is kept for the same times", at("1000A 400P").elapsed === 720, String(at("1000A 400P").elapsed));
  check("other times get their own duration", at("930A 250P").elapsed === 680, String(at("930A 250P").elapsed));
  clearLearned();
}
{
  const { value, sent } = await withReplies([{ status: 503 }, { flights: [flight()] }], () => extractFlightsWithAI("x", settings, { sleep: noSleep }));
  check("a busy model is left at once for the next one", Array.isArray(value) && sent.length === 2 && sent[0].url !== sent[1].url);
  const down = await withReplies([{ status: 503 }], () => extractFlightsWithAI("x", settings, { sleep: noSleep }));
  check("when all are busy it goes round again, then stops", down.value instanceof AiError && new Set(down.sent.map((c) => c.url)).size * 3 === down.sent.length, String(down.sent.length));
}
for (const [status, body, ok, words] of [
  [200, "{}", true, /works/], [400, "API key not valid", false, /not accepted/], [401, "{}", false, /wait one minute/],
  [403, "{}", false, /verified/], [429, "{}", true, /limit/], [500, "{}", false, /500/],
] as const) {
  const { value } = await withReplies([{ status, body }], () => checkAiKey(settings));
  const r = value as { ok: boolean; message: string };
  check(`key check explains ${status}`, r.ok === ok && words.test(r.message), JSON.stringify(r));
}

/* ---- the model that answered last goes first ---- */
{
  const worked: string[] = [];
  const run = (startModel?: string, cancelled?: () => boolean, replies = [{ flights: [flight()] }] as Parameters<typeof withReplies>[0]) =>
    withReplies(replies, () => extractFlightsWithAI("x", settings, { sleep: noSleep, startModel, cancelled, onWorked: (m) => worked.push(m) }));
  await run(undefined, undefined, [{ status: 503 }, { flights: [flight()] }]);
  const again = await run(worked[0]);
  check("the model that worked is asked first next time", worked[0] !== settings.model && again.sent.length === 1 && again.sent[0].url.includes(`${worked[0]}:`), worked.join());
  const fail = await run(worked[0], undefined, [{ status: 503 }, { flights: [flight()] }]);
  check("if it is busy, the chosen model is next", fail.sent.length === 2 && fail.sent[1].url.includes(`${settings.model}:`));
  let asked = 0;
  const stopped = await run(undefined, () => asked++ > 0, [{ status: 503 }]);
  check("after a stop no other model is asked", stopped.value instanceof AiError && stopped.sent.length === 1, String(stopped.sent.length));

  const store = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k),
  };
  const h = 3_600_000;
  rememberWorkingModel(settings, "other", 1000);
  rememberWorkingModel(settings, "other", 1000 + 5 * h);
  check("it is remembered for six hours, not forever", lastWorkingModel(settings, 1000 + 5 * h) === "other" && lastWorkingModel(settings, 1000 + 7 * h) === undefined);
  check("choosing another model cancels it", lastWorkingModel({ ...settings, model: "mine" }, 2000) === undefined);
  delete (globalThis as { localStorage?: unknown }).localStorage;
}
/* ---- Forget removes the flights too, unless they are still needed ---- */
{
  clearLearned();
  const trip = (...n: string[]) => n.map((x) => ({ ...convertToSabre(`1 MS ${x} 28MAR CAI JFK 930A 250P`, null, 1).segments[0], number: x, order: 0 })) as unknown as Parameters<typeof learnItinerary>[1];
  const seg = (x: string) => convertToSabre(`1 MS ${x} 28MAR CAI JFK 930A 250P`, null, 1).segments[0];
  const a = learnItinerary("first saved trip with enough text", trip("985", "987", "989"));
  learnItinerary("second saved trip with enough text", trip("987"));
  for (const n of ["985", "987"]) learnFlight(seg(n), { source: "ai" });
  learnFlight(seg("989"));
  check("the test trip is saved", a !== null && listLearnedFlights().length === 3);
  forgetItinerary(a!.id);
  const left = listLearnedFlights().map((f) => f.num).sort().join();
  check("forgetting a trip forgets its flights", lookupFlightKnowledge("MS", "985") === undefined && !left.includes("985"), left);
  check("a flight of another saved trip stays", !!lookupFlightKnowledge("MS", "987") && left.includes("987"), left);
  check("a flight corrected by hand stays", !!lookupFlightKnowledge("MS", "989") && left.includes("989"), left);
  forgetFlight(flightKey("MS", "989", "CAI", "JFK"));
  check("forgetting that flight removes it completely", !lookupFlightKnowledge("MS", "989") && listLearnedFlights().length === 1);
}
/* ---- backup ---- */
{
  clearLearned();
  clearLearnedClasses();
  const seg = convertToSabre("1 MS 985 28MAR CAI JFK 930A 250P", null, 1).segments[0];
  learnItinerary("a saved trip with enough text in it", [{ ...seg, number: "985", order: 0 }] as unknown as Parameters<typeof learnItinerary>[1]);
  learnFlight({ ...seg, cabin: "PREMIUM ECONOMY", bookingClass: "" });
  learnAircraft("Dreamliner nine", "789");
  saveLearnedClass("MS", "J", "BUSINESS");
  const { content, name } = createBackup(new Date(2027, 0, 5));
  const before = JSON.stringify(exportRules());
  const count = learnedCount();
  check("a backup is named after the day", name === "el3asool-rules-2027-01-05.json", name);
  clearLearned();
  clearLearnedClasses();
  const back = restoreBackup(content);
  check("a backup brings everything back", JSON.stringify(exportRules()) === before && back.added === count && back.skipped === 0 && getLearnedClasses().get("MS:J") === "BUSINESS", JSON.stringify(back));
  check("loading it twice adds nothing", restoreBackup(content).added === 0 && learnedCount() === count);

  const older = JSON.parse(content);
  older.flights[0] = { ...older.flights[0], equip: "773", updatedAt: 1 };
  older.itineraries[0] = { ...older.itineraries[0], id: "another-browser", updatedAt: 1 };
  restoreBackup(JSON.stringify(older));
  check("an older backup does not replace newer rules", listLearnedFlights()[0].equip === seg.equip && listLearnedItineraries().length === 1);

  const damaged = JSON.parse(content);
  damaged.flights = [{ airline: "MS" }, null, { ...damaged.flights[0], num: "777", elapsed: "long" }];
  damaged.itineraries = [{ ...damaged.itineraries[0], normalizedKey: "x", flights: [null] }];
  const r = restoreBackup(JSON.stringify(damaged));
  check("damaged rules are left out", r.skipped === 4 && r.added === 0, JSON.stringify(r));
  for (const bad of ["", "[]", "{}", "not json", JSON.stringify({ app: "other" })]) {
    let said = "";
    try { restoreBackup(bad); } catch (e) { said = (e as Error).message; }
    check(`another file is refused: ${bad.slice(0, 12) || "empty"}`, /not a rules backup/.test(said) && learnedCount() === count, said);
  }
  clearLearned();
  clearLearnedClasses();
}

console.log(`==== formats and AI: ${passed} passed, ${failed} failed ====`);
if (failed) process.exit(1);
