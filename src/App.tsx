import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AiPanel } from "./components/AiPanel";
import { FlightEditor } from "./components/FlightEditor";
import { LearningPanel } from "./components/LearningPanel";
import { IssueRow, NotesList } from "./components/Notes";
import { OutputCard } from "./components/OutputCard";
import { HeroStrip, TopBar, segBtnCls } from "./components/TopBar";
import {
  AiError,
  type AiSettings,
  type OnlineLookupItem,
  extractFlightsWithAI,
  factsNotInSource,
  lookupFlightsOnline,
} from "./lib/ai";
import { saveLearnedClass } from "./lib/cabinClasses";
import { aiDisagreements, assembleFromSegments, convertFlights, convertToSabre, mergeAiFallback } from "./lib/converter";
import { correctKnownFlightRoutes, reconcileFlightsWithJourneyHeadings } from "./lib/itineraryConsistency";
import {
  clearLearned,
  forgetAircraft,
  forgetFlight,
  forgetItinerary,
  isLearningEnabled,
  learnAircraft,
  learnFlight,
  learnItinerary,
  listLearnedAircraft,
  listLearnedFlights,
  listLearnedItineraries,
  setLearningEnabled,
} from "./lib/learning";
import { ocrImage } from "./lib/ocr";
import {
  DENSITY_STEPS,
  OUT_TABS,
  type OutTab,
  type PaneTab,
  type ViewPrefs,
  lastWorkingModel,
  loadAiSettings,
  loadViewPrefs,
  rememberWorkingModel,
  saveAiSettings,
  saveViewPrefs,
} from "./lib/settings";
import type { Cabin, ConverterResult, Issue, Segment } from "./lib/types";
import { CABIN_OPTIONS, SALAT, SAMPLE } from "./lib/uiConstants";
import { copyToClipboard, looksLikeUrlOnly, shallowSame } from "./lib/uiHelpers";
import { cn } from "./utils/cn";

type OcrStatus = "idle" | "processing" | "done" | "error";

interface ImageState {
  url: string;
  name: string;
  key: string;
}

/* ------------------------------------------------------------------ */
/* app                                                                 */
/* ------------------------------------------------------------------ */

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(new Error("Could not read the picture."));
    reader.readAsDataURL(file);
  });
}

export default function App() {
  const [text, setText] = useState("");
  const [image, setImage] = useState<ImageState | null>(null);
  const [ocrStatus, setOcrStatus] = useState<OcrStatus>("idle");
  const [ocrProgress, setOcrProgress] = useState(0);
  const [ocrError, setOcrError] = useState("");
  const [fallbackCabin, setFallbackCabin] = useState<Cabin | null>(null);
  const [passengerCount, setPassengerCount] = useState(1);
  const passengerCountRef = useRef(passengerCount);
  passengerCountRef.current = passengerCount;
  const [result, setResult] = useState<ConverterResult | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [pasteHint, setPasteHint] = useState("");

  /* ---- edit & self-learning state ---- */
  const [edited, setEdited] = useState<Segment[] | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [learningOn, setLearningOn] = useState(isLearningEnabled());
  const [learnedOpen, setLearnedOpen] = useState(false);
  const [learnedVersion, setLearnedVersion] = useState(0);

  /* ---- workspace / design state (purely visual, remembered per browser) ---- */
  const [view, setView] = useState<ViewPrefs>(() => loadViewPrefs());
  const [paneTab, setPaneTab] = useState<PaneTab>("source");
  const [isFullscreen, setIsFullscreen] = useState(false);
  const split = view.mode === "split";

  const setViewPref = useCallback(<K extends keyof ViewPrefs>(key: K, value: ViewPrefs[K]) => {
    setView((prev) => {
      const next = { ...prev, [key]: value };
      saveViewPrefs(next);
      return next;
    });
  }, []);

  /* ---- AI-assist state ---- */
  const [ai, setAi] = useState<AiSettings>(() => loadAiSettings());
  const [aiOpen, setAiOpen] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiError, setAiError] = useState("");
  const [aiNote, setAiNote] = useState("");
  /** transient "busy / retrying…" status while backoff + model fallback run */
  const [aiRetry, setAiRetry] = useState("");
  const aiAutoRef = useRef<string>("");
  /** number of the latest AI run; an older one must not touch the page */
  const aiRunRef = useRef(0);

  const cacheRef = useRef(new Map<string, ConverterResult>());
  const lastImageRef = useRef<{ key: string; ocrText: string } | null>(null);
  const imageFileRef = useRef<File | null>(null);
  const copyTimer = useRef<number | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  /** Saved rules changed: earlier conversions may no longer be right. */
  const rulesChanged = useCallback(() => {
    cacheRef.current.clear();
    setLearnedVersion((v) => v + 1);
  }, []);

  /* ---------- conversion (300ms debounce, cached) ---------- */
  const convert = useCallback((raw: string, cabin: Cabin | null): ConverterResult => {
    const key = `${cabin ?? "·"}::pax${passengerCount}::${raw}`;
    const hit = cacheRef.current.get(key);
    if (hit) return hit;
    const out = convertToSabre(raw, cabin, passengerCount);
    if (cacheRef.current.size > 60) cacheRef.current.clear();
    cacheRef.current.set(key, out);
    return out;
  }, [passengerCount]);

  useEffect(() => {
    if (!text.trim()) {
      setResult(null);
      return;
    }
    const timer = window.setTimeout(() => {
      setResult(convert(text, fallbackCabin));
    }, 300);
    return () => window.clearTimeout(timer);
  }, [text, fallbackCabin, convert]);

  /* ---- edited segments: a fresh parse resets the working copy ---- */
  useEffect(() => {
    setEdited(result ? result.segments.map((s) => ({ ...s })) : null);
  }, [result]);

  /* ---- online equipment & cabin lookup (restored option) ----
   * When AI Assist is on (with a key) and the "look up missing aircraft &
   * cabins online" switch is enabled, every segment whose equipment is still
   * "---" — i.e. the itinerary states no aircraft — and every segment whose
   * bare booking-class letter has no confirmed/learned cabin, is sent to the
   * AI in ONE call (Gemini + Google Search grounding = a real online check of
   * the schedule/aircraft for that flight on that date, or of the airline's
   * own published fare chart for the letter). The found aircraft goes through
   * the SAME equipment mapper the local parser uses, and the result is
   * re-assembled through the SAME formatter/validator.
   * One attempt per input; found aircraft and class letters are memorized
   * when learning is on, so the next conversion needs no AI call. */
  const [enrichBusy, setEnrichBusy] = useState(false);
  const enrichedKeyRef = useRef<string>("");
  useEffect(() => {
    if (!result || !result.hasOutput) return;
    // Segments whose cabin letter is neither confirmed nor learned (the
    // converter built them with a provisional cabin and recorded the question).
    const unresolvedPairs = new Set(
      result.unknownClassQuestions.map((q) => `${q.airline}:${q.classLetter}`)
    );
    const isUnresolvedCabin = (s: Segment) =>
      /^[A-Z]$/.test(s.bookingClass) && unresolvedPairs.has(`${s.airline}:${s.bookingClass}`);
    const missingAircraft = result.segments.filter((s) => s.equip === "---");
    const unresolvedCabins = result.segments.filter(isUnresolvedCabin);
    if (missingAircraft.length === 0 && unresolvedCabins.length === 0) return;
    if (!ai.enabled || !ai.apiKey || !ai.searchOnline) return;
    const key = `${text}::${fallbackCabin ?? "·"}::pax${passengerCount}::${ai.model}`;
    if (enrichedKeyRef.current === key) return; // already attempted for this input
    let cancelled = false;
    setEnrichBusy(true);
    (async () => {
      try {
        const items: OnlineLookupItem[] = [];
        for (const s of result.segments) {
          const needAircraft = s.equip === "---";
          const needCabin = isUnresolvedCabin(s);
          if (!needAircraft && !needCabin) continue;
          items.push({
            airline: s.airline,
            number: s.num,
            origin: s.origin,
            dest: s.dest,
            day: s.date.day,
            month: s.date.month,
            needAircraft: needAircraft || undefined,
            bookingClass: needCabin ? s.bookingClass : undefined,
          });
        }
        const outcome = await lookupFlightsOnline(items, ai);
        if (cancelled) return;

        const src = outcome.grounded
          ? "checked online"
          : outcome.usedFallback
            ? "from model knowledge (quota fallback — ran without live search)"
            : "from model knowledge";

        // Patch segments: equipment "---" with the found code, and unresolved
        // class letters with the found cabin (the letter itself is kept as-is).
        const aircraftNotes: string[] = [];
        const cabinNotes: string[] = [];
        const equipFound: Segment[] = [];
        const changedSegs: Segment[] = [];
        const resolvedCabinPairs: Array<{ airline: string; letter: string; cabin: Cabin }> = [];
        const newSegs = result.segments.map((s) => {
          let next: Segment = s;
          const lookupKey = `${s.airline}${parseInt(s.num, 10)}`;
          if (s.equip === "---") {
            const r = outcome.aircraft.get(lookupKey);
            if (r?.equip) {
              next = { ...next, equip: r.equip, equipRaw: r.aircraft ?? s.equipRaw };
              equipFound.push(next);
              aircraftNotes.push(`${s.airline} ${s.num} = ${next.equipRaw ?? next.equip} (${next.equip})`);
            }
          }
          if (isUnresolvedCabin(s)) {
            const cr = outcome.cabins.get(lookupKey);
            if (cr?.cabin) {
              next = { ...next, cabin: cr.cabin };
              cabinNotes.push(
                `${s.airline} ${s.num} ${s.bookingClass} → ${cr.cabin}${cr.reasoning ? ` (${cr.reasoning})` : ""}`
              );
              resolvedCabinPairs.push({ airline: s.airline, letter: s.bookingClass, cabin: cr.cabin });
            }
          }
          if (next !== s) changedSegs.push(next);
          return next;
        });
        if (changedSegs.length === 0) return; // nothing found — keep "---" and the questions

        const foundKeys = new Set(equipFound.map((s) => `${s.airline} ${s.num}`));
        const keptIssues = result.issues.filter(
          (i) =>
            !(i.text.includes("equipment not found") && [...foundKeys].some((k) => i.text.includes(k)))
        );
        const nextFailedEquipment = result.failedEquipmentFlights.filter(
          (l) => ![...foundKeys].some((k) => l.includes(k))
        );
        const resolvedPairs = new Set(resolvedCabinPairs.map((c) => `${c.airline}:${c.letter}`));
        const nextQuestions = result.unknownClassQuestions.filter(
          (q) => !resolvedPairs.has(`${q.airline}:${q.classLetter}`)
        );
        const nextIssues: Issue[] = [];
        if (aircraftNotes.length > 0) {
          nextIssues.push({ level: "info", text: `🌐 Aircraft ${src}: ${aircraftNotes.join(" · ")}.` });
        }
        if (cabinNotes.length > 0) {
          nextIssues.push({ level: "info", text: `🌐 Cabin resolved online: ${cabinNotes.join(" · ")}.` });
        }
        nextIssues.push(...keptIssues);
        const next = assembleFromSegments(
          newSegs,
          nextIssues,
          result.missingCabinFlights,
          nextQuestions,
          result.failedOperatorFlights,
          nextFailedEquipment,
          passengerCount
        );
        enrichedKeyRef.current = key;
        setResult(next);
        if (learningOn) {
          // learnFlight skips segments whose equipment is still "---" — safe.
          changedSegs.forEach((s) => learnFlight(s, { source: "ai" }));
          // Remember resolved class letters so the next conversion of any
          // flight with that airline + letter resolves offline.
          const seen = new Set<string>();
          for (const c of resolvedCabinPairs) {
            const k = `${c.airline}:${c.letter}`;
            if (!seen.has(k)) {
              seen.add(k);
              saveLearnedClass(c.airline, c.letter, c.cabin);
            }
          }
          rulesChanged();
        }
      } catch (e) {
        if (!cancelled) setAiNote(`Online lookup failed: ${e instanceof Error ? e.message : String(e)}`);
      } finally {
        if (!cancelled) setEnrichBusy(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [result, ai, text, fallbackCabin, learningOn, passengerCount]);

  /* ---- live result: edited segments re-enter the SAME formatter/validator ---- */
  const liveResult: ConverterResult | null = useMemo(() => {
    if (!result) return result;
    if (!edited) return result;
    const same =
      edited.length === result.segments.length &&
      edited.every((s, i) => s === result.segments[i] || shallowSame(s, result.segments[i]));
    if (same) return result;
    // re-validate the EDITED output; stale internal checks from the original
    // parse are replaced by fresh ones, parse-time notes are kept.
    const carriedIssues = result.issues.filter((i) => !i.text.startsWith("Internal:"));
    return assembleFromSegments(
      edited,
      carriedIssues,
      result.missingCabinFlights,
      result.unknownClassQuestions,
      result.failedOperatorFlights,
      result.failedEquipmentFlights,
      passengerCount
    );
  }, [result, edited, passengerCount]);

  const editedCount = useMemo(() => {
    if (!result || !edited) return 0;
    let n = 0;
    for (let i = 0; i < Math.min(edited.length, result.segments.length); i++) {
      if (!shallowSame(edited[i], result.segments[i])) n++;
    }
    return n;
  }, [result, edited]);

  /* ---- edit one field of one segment; learn it when self-learning is on ---- */
  const updateSegment = useCallback(
    (idx: number, patch: Partial<Segment>) => {
      setEdited((prev) => {
        if (!prev) return prev;
        const next = prev.map((s, i) => (i === idx ? { ...s, ...patch } : s));
        if (learningOn) {
          const seg = next[idx];
          learnFlight(seg);
          if (patch.equip && seg.equipRaw && patch.equip !== result?.segments[idx]?.equip) {
            learnAircraft(seg.equipRaw, seg.equip);
          }
          rulesChanged();
        }
        return next;
      });
    },
    [learningOn, result, rulesChanged]
  );

  const resetEdits = useCallback(() => {
    setEdited(result ? result.segments.map((s) => ({ ...s })) : null);
  }, [result]);

  const learnedRules = useMemo(
    () => ({
      itineraries: listLearnedItineraries(),
      flights: listLearnedFlights(),
      aircraft: listLearnedAircraft(),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [learnedVersion, result]
  );

  const handleForgetItinerary = useCallback((id: string) => { forgetItinerary(id); rulesChanged(); }, [rulesChanged]);
  const handleForgetFlight = useCallback((key: string) => { forgetFlight(key); rulesChanged(); }, [rulesChanged]);
  const handleForgetAircraft = useCallback((phrase: string) => { forgetAircraft(phrase); rulesChanged(); }, [rulesChanged]);
  const handleClearLearned = useCallback(() => { clearLearned(); rulesChanged(); }, [rulesChanged]);
  const toggleLearning = useCallback((on: boolean) => {
    setLearningOn(on);
    setLearningEnabled(on);
  }, []);

  /* ---- AI assist ---- */
  const updateAi = useCallback((patch: Partial<AiSettings>) => {
    setAi((prev) => {
      const next = { ...prev, ...patch };
      saveAiSettings(next);
      return next;
    });
  }, []);

  const runAi = useCallback(
    async (rawText: string, picture?: File) => {
      if (!ai.apiKey) {
        setAiOpen(true);
        return;
      }
      if (!rawText.trim() && !picture) return;
      const run = ++aiRunRef.current;
      const outdated = () => run !== aiRunRef.current;
      aiAutoRef.current = rawText; // no second, automatic run next to this one
      setAiBusy(true);
      setAiError("");
      setAiNote("");
      setAiRetry("");
      const unidentified: string[] = [];
      try {
        // Transient provider failures (503 UNAVAILABLE, 429, network drops) are
        // retried with exponential backoff and then across the fallback models.
        // The user sees a calm "busy / retrying" note instead of a raw error.
        const extractedFlights = await extractFlightsWithAI(rawText, ai, {
          startModel: lastWorkingModel(ai),
          onWorked: (model) => rememberWorkingModel(ai, model),
          cancelled: outdated,
          onAttempt: (info) => {
            if (!outdated()) setAiRetry(info.message);
          },
          onUnidentified: (labels) => unidentified.push(...labels),
          image: picture ? { mimeType: picture.type || "image/png", data: await fileToBase64(picture) } : undefined,
        });
        if (outdated()) return;
        setAiRetry("");
        // AI is useful for unfamiliar layouts and missing fields, but the local
        // reader owns anything it can tie to an individual flight row. This
        // prevents journey-summary clocks (e.g. Swiss 5:30 PM) replacing a
        // leg's printed arrival (AI 2409 8:50 AM).
        const knownRoutes = correctKnownFlightRoutes(extractedFlights);
        // The text of a screenshot is a rougher copy of what the AI just saw.
        const mergedFlights = picture ? knownRoutes.flights : mergeAiFallback(rawText, knownRoutes.flights);
        const reconciled = reconcileFlightsWithJourneyHeadings(picture ? "" : rawText, mergedFlights);
        if (reconciled.issues.some((issue) => issue.level === "error")) {
          setAiError("AI extraction conflicts with the itinerary's trip headings or connection order. I left the local result unchanged and did not save this extraction to memory. Please review the source or retry AI Assist.");
          return;
        }
        const flights = reconciled.flights;
        const disagreements = picture ? [] : aiDisagreements(rawText, knownRoutes.flights);
        const added = picture ? [] : factsNotInSource(rawText, flights);
        const aiIssues: Issue[] = [
          { level: "warn", text: "Read by AI: compare each flight with your source before selling." },
          ...(added.length
            ? [{ level: "warn" as const, text: `Not printed in your text, filled in by AI: ${added.join(" · ")}.` }]
            : []),
          ...(disagreements.length
            ? [{ level: "warn" as const, text: `AI read these differently from the converter, so check them: ${disagreements.join(" · ")}. The converter's reading is shown.` }]
            : []),
          ...(unidentified.length
            ? [{ level: "warn" as const, text: `Left out, flight number not found: ${unidentified.join(" · ")}.` }]
            : []),
        ];
        const out = convertFlights(flights, fallbackCabin, [...aiIssues, ...knownRoutes.issues, ...reconciled.issues], passengerCountRef.current);
        setResult(out);

        // Auto-learn only after the route structure passes the heading and
        // connection checks. This prevents one screenshot misread from being
        // silently reused on future conversions.

        // Facts the AI added itself are not remembered: they may be wrong.
        if (learningOn && !picture && added.length === 0 && unidentified.length === 0 && disagreements.length === 0) {
          const saved = learnItinerary(rawText, flights) !== null;
          // AI-read flights: remember routing/aircraft, but never let a model's
          // cabin/booking-class guess override a future pasted itinerary.
          out.segments.forEach((seg) => learnFlight(seg, { source: "ai" }));
          rulesChanged();
          setAiNote(
            `🧠 AI read ${flights.length} flight${flights.length > 1 ? "s" : ""}${
              saved
                ? " and saved the trip. The same itinerary will convert without AI next time."
                : ". The flights were remembered, but not the whole trip, because its aircraft is not stated."
            }`
          );
        } else {
          setAiNote(`AI read ${flights.length} flight${flights.length > 1 ? "s" : ""}. Review the output below.`);
        }
      } catch (e) {
        if (outdated()) return;
        setAiRetry("");
        // A temporarily overloaded model must never look like a converter or
        // itinerary failure, and never corrupts the local parser's result.
        if (e instanceof AiError && e.timedOut) {
          setAiError("⏱️ AI Assist took too long and was stopped. Your local conversion is still available; you can retry AI later.");
        } else if (e instanceof AiError && e.transient) {
          setAiError(
            e.status === 503 || e.status === undefined
              ? "🧭 AI Assist is temporarily unavailable (the model is overloaded). This is not a problem with your itinerary or the converter — the local result below is unaffected. Try again in a moment."
              : `🧭 AI Assist is temporarily unavailable (${e.status}). The local result below is unaffected — try again shortly.`
          );
        } else {
          setAiError(
            e instanceof AiError && e.fatal
              ? "The AI service did not accept your key. If the key is new, wait one minute and try again. Otherwise open AI Assist → Advanced → Change key."
              : e instanceof Error ? e.message : "AI extraction failed."
          );
        }
      } finally {
        if (!outdated()) setAiBusy(false);
      }
    },
    [ai, fallbackCabin, learningOn, rulesChanged]
  );

  const stopAi = useCallback(() => {
    aiRunRef.current++;
    setAiBusy(false);
    setAiRetry("");
    setAiNote("");
    setAiError("");
  }, []);
  /* New text: whatever the AI is still reading belongs to the previous trip. */
  useEffect(() => {
    stopAi();
    if (!text.trim()) aiAutoRef.current = ""; // pasting the same trip again may ask the AI again
  }, [text, stopAi]);

  /* Auto-run AI when it is enabled and the local parser could not build a
   * complete result (missing fields / skipped flights). Manual button always
   * available. Never fires twice for the same unchanged input. */
  useEffect(() => {
    if (!ai.enabled || !ai.apiKey || !text.trim()) return;
    if (!result) return;
    const hasError = result.issues.some((i) => i.level === "error");
    const nothingBuilt = !result.hasOutput;
    if (!hasError && !nothingBuilt) return;
    const key = `${text}`;
    if (aiAutoRef.current === key) return;
    const t = window.setTimeout(() => {
      aiAutoRef.current = key;
      void runAi(text);
    }, 1200); // wait until typing has stopped: free keys have a daily limit
    return () => window.clearTimeout(t);
  }, [ai.enabled, ai.apiKey, text, result, runAi]);

  /* ---------- image processing (OCR path, same converter) ---------- */
  const handleImageFile = useCallback(async (file: File) => {
    const key = `${file.size}-${file.name}-${file.lastModified}`;
    if (lastImageRef.current?.key === key) {
      // do not reprocess an unchanged image
      setOcrStatus("done");
      setText(lastImageRef.current.ocrText);
      return;
    }
    const url = URL.createObjectURL(file);
    imageFileRef.current = file;
    setImage({ url, name: file.name, key });
    setOcrStatus("processing");
    setOcrProgress(0);
    setOcrError("");
    try {
      const ocrText = await ocrImage(url, (p) => setOcrProgress(p));
      lastImageRef.current = { key, ocrText };
      setOcrStatus("done");
      setText(ocrText);
    } catch {
      setOcrStatus("error");
      setOcrError(
        "The OCR engine could not read this image (it may require an internet connection on first use). Try pasting the itinerary as text instead."
      );
    }
  }, []);

  /* ---------- global clipboard detection ---------- */
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const cd = e.clipboardData;
      if (!cd) return;
      let imageFile: File | null = null;
      let textData = "";
      try {
        for (const item of Array.from(cd.items)) {
          if (item.type.startsWith("image/")) {
            imageFile = item.getAsFile();
          } else if (item.type === "text/plain") {
            textData = cd.getData("text/plain") || "";
          }
        }
      } catch {
        /* ignore clipboard read errors */
      }
      const target = e.target as HTMLElement | null;
      // Preserve native paste into every editable control, especially the
      // password input: API keys must never be redirected into the itinerary.
      const inEditableField = !!target && !!target.closest(
        'textarea, input, select, [contenteditable="true"], [role="textbox"]'
      );
      const meaningfulText = textData.trim().length >= 40 && !looksLikeUrlOnly(textData);

      if (imageFile && !meaningfulText) {
        // screenshot / image on the clipboard → OCR path
        e.preventDefault();
        void handleImageFile(imageFile);
        return;
      }
      if (meaningfulText && !inEditableField) {
        // text pasted anywhere in the app → straight into the local parser
        e.preventDefault();
        setText(textData);
        return;
      }
      // text pasted into the textarea uses the native flow; the debounce
      // handler above converts it locally.
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [handleImageFile]);

  /* ---------- drag & drop / upload ---------- */
  const onDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      const file = Array.from(e.dataTransfer.files).find((f) => f.type.startsWith("image/"));
      if (file) void handleImageFile(file);
    },
    [handleImageFile]
  );

  const onPickFile = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (file) void handleImageFile(file);
      e.target.value = "";
    },
    [handleImageFile]
  );

  const readClipboardImage = useCallback(async () => {
    try {
      if (!navigator.clipboard?.read) {
        setPasteHint("Clipboard reading is unavailable here — just press ⌘V / Ctrl+V.");
        return;
      }
      const items = await navigator.clipboard.read();
      for (const item of items) {
        const type = item.types.find((t) => t.startsWith("image/"));
        if (type) {
          const blob = await item.getType(type);
          void handleImageFile(new File([blob], "clipboard-image.png", { type }));
          setPasteHint("");
          return;
        }
      }
      setPasteHint("No image found on the clipboard — copy a screenshot first, then ⌘V / Ctrl+V.");
    } catch {
      setPasteHint("Clipboard reading was blocked — press ⌘V / Ctrl+V instead.");
    }
  }, [handleImageFile]);

  /* ---------- copy ---------- */
  const [askCopy, setAskCopy] = useState<string | null>(null);
  /** the result the user agreed to copy although it still has an error */
  const copyAgreedRef = useRef<ConverterResult | null>(null);
  useEffect(() => setAskCopy(null), [result, aiBusy]);
  const handleCopy = useCallback(
    async (key: string, value: string) => {
      if (!value || aiBusy) return;
      if (result?.issues.some((i) => i.level === "error") && copyAgreedRef.current !== result) {
        if (askCopy !== key) {
          setAskCopy(key);
          return;
        }
        copyAgreedRef.current = result;
        setAskCopy(null);
      }
      const ok = await copyToClipboard(value);
      if (!ok) {
        setPasteHint("Could not access the clipboard — allow clipboard access and try again.");
        return;
      }
      setCopied(key);
      if (copyTimer.current) window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopied(null), 1800);
    },
    [aiBusy, askCopy, result]
  );

  /* ---------- clear ---------- */
  const clearAll = useCallback(() => {
    stopAi();
    setText("");
    setImage((prev) => {
      if (prev) URL.revokeObjectURL(prev.url);
      return null;
    });
    setOcrStatus("idle");
    setOcrProgress(0);
    setOcrError("");
    setFallbackCabin(null);
    setResult(null);
    setCopied(null);
    setPasteHint("");
    setEdited(null);
    lastImageRef.current = null;
    cacheRef.current.clear();
    inputRef.current?.focus();
  }, [stopAi]);

  const showIssues = useMemo(() => {
    if (!liveResult) return [];
    return liveResult.issues.filter((i) => i.level !== "info");
  }, [liveResult]);

  const infoIssue = useMemo(() => {
    if (!liveResult) return null;
    return liveResult.issues.find((i) => i.level === "info") ?? null;
  }, [liveResult]);

  const outCount = liveResult?.segments.filter((s) => s.direction === "OUT").length ?? 0;
  const inCount = liveResult ? liveResult.segments.length - outCount : 0;

  const processing = ocrStatus === "processing";

  /* ---- a pending cabin choice lives in the source tab: never leave it hidden ---- */
  useEffect(() => {
    if (!split) return;
    if (result && result.missingCabinFlights.length > 0 && !fallbackCabin) setPaneTab("source");
  }, [split, result, fallbackCabin]);

  /* ---- which of the four output sections are on screen right now ---- */
  const showCard = (id: OutTab): boolean => (split ? view.tab === "all" || view.tab === id : true);

  /* ---- text-size control (index into DENSITY_STEPS) ---- */
  const densityIndex = Math.max(
    0,
    DENSITY_STEPS.findIndex((d) => d.id === view.density)
  );

  /* ---- fullscreen ---- */
  const toggleFullscreen = useCallback(() => {
    try {
      if (document.fullscreenElement) {
        void document.exitFullscreen().catch(() => undefined);
      } else {
        void document.documentElement.requestFullscreen().catch(() => {
          setPasteHint("Fullscreen was blocked by the browser — press F11 (or ⌃⌘F) instead.");
        });
      }
    } catch {
      setPasteHint("Fullscreen is not available here — press F11 (or ⌃⌘F) instead.");
    }
  }, []);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  /* ---- one button for all four sections (handy for notes / e-mail) ---- */
  const copyAllText = useMemo(() => {
    if (!liveResult) return "";
    return [liveResult.itinerary, liveResult.outbound, liveResult.inbound, liveResult.individual]
      .filter((part) => part.trim().length > 0)
      .join("\n\n");
  }, [liveResult]);

  /* ---- shared props for the self-learning panel ---- */
  const learningPanelProps = {
    open: learnedOpen,
    onToggle: () => setLearnedOpen((v) => !v),
    learningOn,
    onToggleLearning: toggleLearning,
    itineraries: learnedRules.itineraries,
    flights: learnedRules.flights,
    aircraft: learnedRules.aircraft,
    onForgetItinerary: handleForgetItinerary,
    onForgetFlight: handleForgetFlight,
    onForgetAircraft: handleForgetAircraft,
    onClearAll: handleClearLearned,
    onRulesLoaded: rulesChanged,
  };

  /* ---- the input toolbar: identical in both layouts ---- */
  const actionButtons = (
    <>
      <button
        type="button"
        onClick={() => setAiOpen((v) => !v)}
        className={cn(
          "rounded-lg border px-2.5 py-1.5 text-[11.5px] font-semibold transition hover:-translate-y-px",
          ai.enabled && ai.apiKey
            ? "border-honey/45 bg-honey/[0.12] text-honey shadow-[0_0_18px_rgba(245,197,24,0.16)] hover:bg-honey/20"
            : "border-white/10 bg-white/[0.03] text-slate-300 hover:border-white/25 hover:bg-white/[0.07] hover:text-white"
        )}
        title="Use an AI model to read unfamiliar itinerary layouts"
      >
        🧭 AI Assist{ai.enabled && ai.apiKey ? " · on" : ""}
      </button>
      <label
        className="flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] px-2.5 py-1.5 text-[11.5px] font-semibold text-slate-300"
        title="Number of passengers — updates the NN and GK sell quantities (1–9)"
      >
        <span>PAX</span>
        <input
          aria-label="Number of passengers"
          type="number"
          min={1}
          max={9}
          step={1}
          value={passengerCount}
          onChange={(event) => {
            const value = Number(event.currentTarget.value);
            setPassengerCount(Number.isFinite(value) ? Math.min(9, Math.max(1, Math.floor(value))) : 1);
          }}
          className="w-9 border-0 bg-transparent text-center tabular-nums text-white outline-none"
        />
      </label>
      <button
        type="button"
        onClick={readClipboardImage}
        className="rounded-lg border border-white/10 bg-white/[0.03] px-2.5 py-1.5 text-[11.5px] font-semibold text-slate-300 transition hover:-translate-y-px hover:border-white/25 hover:bg-white/[0.07] hover:text-white"
      >
        Paste screenshot
      </button>
      <label className="cursor-pointer rounded-lg border border-white/10 bg-white/[0.03] px-2.5 py-1.5 text-[11.5px] font-semibold text-slate-300 transition hover:-translate-y-px hover:border-white/25 hover:bg-white/[0.07] hover:text-white">
        Upload image
        <input type="file" accept="image/*" className="hidden" onChange={onPickFile} />
      </label>
      <button
        type="button"
        onClick={clearAll}
        className="rounded-lg border border-white/10 bg-white/[0.03] px-3 py-1.5 text-[11.5px] font-semibold text-rose-200/90 transition hover:-translate-y-px hover:border-rose-300/45 hover:bg-rose-400/10 hover:text-rose-100"
      >
        Clear
      </button>
    </>
  );

  return (
    <div
      data-density={view.density}
      className={cn(
        "app-shell relative min-h-screen overflow-x-hidden",
        split && "lg:flex lg:h-[100dvh] lg:min-h-0 lg:flex-col lg:overflow-hidden"
      )}
    >
      {/* backdrop */}
      <div className="pointer-events-none fixed inset-0">
        <div className="app-grid absolute inset-0" />
        <div className="absolute inset-x-0 top-0 h-[520px] bg-[radial-gradient(75%_60%_at_50%_-12%,rgba(245,197,24,0.16),transparent_70%)]" />
        <div className="aurora absolute -left-48 top-10 h-[420px] w-[420px] rounded-full bg-honey/[0.07] blur-[110px]" />
        <div className="aurora-slow absolute -right-48 top-72 h-[480px] w-[480px] rounded-full bg-amber-500/[0.06] blur-[120px]" />
        <div className="aurora absolute left-1/3 top-[60%] h-[380px] w-[380px] rounded-full bg-orange-400/[0.04] blur-[120px]" />
        <div className="absolute inset-x-0 bottom-0 h-80 bg-gradient-to-t from-[#05070d] to-transparent" />
      </div>

      {/* ============ top bar — brand, remembrance, workspace controls ============ */}
      <TopBar
        salat={SALAT}
        hero={view.hero}
        onToggleHero={() => setViewPref("hero", !view.hero)}
        mode={view.mode}
        onMode={(m) => setViewPref("mode", m)}
        densityIndex={densityIndex}
        onDensityIndex={(i) => setViewPref("density", DENSITY_STEPS[i].id)}
        wrap={view.wrap}
        onToggleWrap={() => setViewPref("wrap", !view.wrap)}
        isFullscreen={isFullscreen}
        onToggleFullscreen={toggleFullscreen}
      />

      {/* the full title screen, only when the user asks for it */}
      {view.hero && <HeroStrip salat={SALAT} />}

      <main
        className={cn(
          "relative mx-auto w-full max-w-5xl px-4 pb-20 pt-9 sm:px-6",
          split && "lg:flex lg:max-w-[1800px] lg:min-h-0 lg:flex-1 lg:flex-col lg:gap-3 lg:px-5 lg:pb-2.5 lg:pt-3"
        )}
      >
        <div
          className={cn(
            split
              ? "space-y-4 lg:grid lg:min-h-0 lg:flex-1 lg:grid-cols-[minmax(0,0.94fr)_minmax(0,1.06fr)] lg:items-stretch lg:gap-3.5 lg:space-y-0"
              : "space-y-5"
          )}
        >
          {/* ============ LEFT PANE — the itinerary you paste ============ */}
          <section
            className={cn("glass fade-up flex min-w-0 flex-col overflow-hidden rounded-2xl", split && "lg:min-h-0")}
          >
          <div className="shrink-0 border-b border-white/[0.07] px-3.5 py-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              {split ? (
                <div className="flex items-center overflow-hidden rounded-lg border border-white/10 bg-white/[0.03]">
                  <button
                    type="button"
                    onClick={() => setPaneTab("source")}
                    title="The itinerary text or screenshot you pasted"
                    className={segBtnCls(paneTab === "source")}
                  >
                    <span className="text-honey/70">❯</span> SOURCE
                  </button>
                  <button
                    type="button"
                    onClick={() => setPaneTab("edit")}
                    title="Review and correct every parsed flight — the Sabre result updates as you type"
                    className={cn(
                      segBtnCls(paneTab === "edit"),
                      "flex items-center gap-1.5 border-l border-white/10"
                    )}
                  >
                    <span aria-hidden>✏️</span> EDIT FLIGHTS
                    <span className="rounded-full border border-white/10 bg-white/5 px-1.5 py-0.5 text-[9.5px] font-semibold tabular-nums text-slate-400">
                      {liveResult?.segments.length ?? 0}
                    </span>
                    {editedCount > 0 && (
                      <span className="rounded-full border border-honey/40 bg-honey/10 px-1.5 py-0.5 text-[9.5px] font-bold text-honey">
                        {editedCount}
                      </span>
                    )}
                  </button>
                </div>
              ) : (
                <h2 className="flex items-center gap-2 text-[11px] font-bold tracking-[0.25em] text-slate-300">
                  <span className="text-honey/70">❯</span>
                  PASTE ITINERARY — TEXT OR SCREENSHOT
                </h2>
              )}
              {!split && <div className="flex flex-wrap items-center gap-1.5">{actionButtons}</div>}
            </div>
            {split && <div className="mt-2 flex flex-wrap items-center gap-1.5">{actionButtons}</div>}
          </div>

          {/* pane body */}
          <div className={cn("flex min-w-0 flex-col gap-3 p-3.5", split && "lg:min-h-0 lg:flex-1 lg:overflow-y-auto")}>
            {(!split || paneTab === "source") && (
              <div className={cn("flex min-w-0 flex-col gap-3", split && "lg:flex-1")}>

          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={onDrop}
            className={cn(
              "relative rounded-xl border transition-all duration-300",
              split && "lg:flex lg:min-h-[9.5rem] lg:flex-1 lg:flex-col",
              processing
                ? "border-honey/45 bg-honey/[0.04]"
                : "border-white/10 bg-slate-950/70 focus-within:border-honey/55 focus-within:shadow-[0_0_0_4px_rgba(245,197,24,0.07)]"
            )}
          >
            <textarea
              ref={inputRef}
              value={text}
              onChange={(e) => setText(e.target.value)}
              spellCheck={false}
              placeholder={"Paste a flight itinerary here…\n\nText works: ⌘V / Ctrl+V\nScreenshots work too: ⌘V / Ctrl+V directly in this box\n\nOr drag & drop an image."}
              className={cn(
                "sabre-scroll in-textarea block w-full resize-y rounded-xl bg-transparent p-3.5 font-mono text-slate-100 placeholder:text-slate-600 focus:outline-none",
                split ? "lg:min-h-0 lg:flex-1 lg:resize-none" : "min-h-[190px]"
              )}
            />

            {/* OCR overlay */}
            {processing && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-xl bg-slate-950/70 backdrop-blur-[2px]">
                <div className="flex items-center gap-3 rounded-xl border border-honey/30 bg-slate-900/90 px-5 py-3.5 shadow-xl">
                  <svg className="spin-slow h-5 w-5 text-honey" viewBox="0 0 24 24" fill="none">
                    <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
                    <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
                  </svg>
                  <div>
                    <p className="text-sm font-semibold text-amber-100">Reading screenshot…</p>
                    <p className="text-xs text-slate-400">Extracting itinerary {ocrProgress > 0 ? `· ${ocrProgress}%` : ""}</p>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* image preview */}
          {image && (
            <div className="mt-3 flex items-start gap-3 rounded-xl border border-white/10 bg-slate-950/50 p-3">
              <img
                src={image.url}
                alt="Pasted itinerary screenshot"
                className="max-h-28 max-w-[45%] rounded-lg border border-white/10 object-contain"
              />
              <div className="min-w-0 flex-1 pt-0.5">
                <p className="truncate text-xs font-semibold text-slate-200">{image.name}</p>
                {ocrStatus === "done" && (
                  <p className="mt-1 text-xs leading-relaxed text-emerald-300/90">
                    Screenshot read ✓ — extracted text is in the box above (editable) and was converted with the
                    same Sabre engine as typed text.
                  </p>
                )}
                {ai.apiKey && ocrStatus !== "processing" && (
                  <div className="mt-2">
                    <button
                      type="button"
                      disabled={aiBusy}
                      onClick={() => imageFileRef.current && void runAi(text, imageFileRef.current)}
                      className="rounded-md border border-honey/40 bg-honey/10 px-2.5 py-1 text-[11px] font-semibold text-honey transition hover:bg-honey/20 disabled:opacity-40"
                    >
                      {aiBusy ? "Reading…" : "Wrong or missing flights? Let AI read the picture"}
                    </button>
                    <p className="mt-1 text-[10.5px] text-slate-500">
                      Sends the whole picture, including any names on it.
                    </p>
                  </div>
                )}
                {ocrStatus === "error" && <p className="mt-1 text-xs leading-relaxed text-rose-300">{ocrError}</p>}
                <button
                  type="button"
                  onClick={() => {
                    setImage((prev) => {
                      if (prev) URL.revokeObjectURL(prev.url);
                      return null;
                    });
                  }}
                  className="mt-2 rounded-md border border-white/10 px-2.5 py-1 text-[11px] font-semibold text-slate-400 transition hover:text-white"
                >
                  Remove image
                </button>
              </div>
            </div>
          )}

          {/* fallback cabin prompt (only when genuinely needed) */}
          {result && result.missingCabinFlights.length > 0 && !fallbackCabin && (
            <div className="fade-up mt-4 rounded-xl border border-amber-300/25 bg-amber-300/[0.05] p-4">
              <p className="text-sm font-semibold text-amber-200">
                Cabin not stated in the itinerary{" "}
                <span className="font-normal text-amber-200/70">
                  ({result.missingCabinFlights.length} flight{result.missingCabinFlights.length > 1 ? "s" : ""}:{" "}
                  {result.missingCabinFlights.join(" · ")})
                </span>
              </p>
              <p className="mt-1 text-xs text-amber-200/60">
                Choose the cabin to assign its default booking class:
              </p>
              <div className="mt-2.5 flex flex-wrap gap-2">
                {CABIN_OPTIONS.map((c) => (
                  <button
                    key={c.value}
                    type="button"
                    onClick={() => setFallbackCabin(c.value)}
                    className="rounded-lg border border-honey/40 bg-honey/10 px-3.5 py-1.5 text-xs font-bold text-honey transition hover:bg-honey/20"
                  >
                    {c.label} <span className="font-normal opacity-70">· {c.hint}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
          {fallbackCabin && result && result.missingCabinFlights.length === 0 && (
            <div className="mt-3 flex items-center justify-between rounded-lg border border-emerald-300/20 bg-emerald-300/[0.05] px-3.5 py-2">
              <p className="text-xs text-emerald-200/90">
                Cabin <span className="font-bold">{CABIN_OPTIONS.find((c) => c.value === fallbackCabin)?.label}</span>{" "}
                applied to flights without a stated cabin.
              </p>
              <button
                type="button"
                onClick={() => setFallbackCabin(null)}
                className="text-[11px] font-semibold text-slate-400 underline-offset-2 hover:text-white hover:underline"
              >
                Undo
              </button>
            </div>
          )}

          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
            <p>
              Paste with <kbd className="rounded border border-white/10 bg-white/5 px-1.5 py-0.5 font-mono">⌘V</kbd> /{" "}
              <kbd className="rounded border border-white/10 bg-white/5 px-1.5 py-0.5 font-mono">Ctrl+V</kbd> · text
              converts locally &amp; instantly · screenshots go through in-browser OCR
            </p>
            <button
              type="button"
              onClick={() => setText(SAMPLE)}
              className="font-semibold text-honey/80 underline-offset-2 transition hover:text-honey hover:underline"
            >
              Try an example
            </button>
          </div>
          {pasteHint && <p className="mt-2 text-[11.5px] text-rose-300/90">{pasteHint}</p>}

          {aiNote && <p className="mt-2 text-[11.5px] text-emerald-300/90">{aiNote}</p>}
          {aiRetry && <p className="mt-2 text-[11.5px] text-amber-300/90">{aiRetry}</p>}
          {aiError && <p className="mt-2 text-[11.5px] text-rose-300/90">{aiError}</p>}

          {/* ---- parse notes: warnings, errors and the learned-memory hint ---- */}
          <NotesList issues={showIssues} info={infoIssue} />

          {/* ---- point newcomers to AI only when it would have helped ---- */}
          {!ai.apiKey && !aiOpen && text.trim() !== "" && result && (!result.hasOutput || result.issues.some((i) => i.level === "error")) && (
            <button
              type="button"
              onClick={() => setAiOpen(true)}
              className="mt-3 w-full rounded-xl border border-honey/30 bg-honey/[0.06] px-4 py-3 text-left text-[12px] text-amber-100 transition hover:bg-honey/[0.12]"
            >
              <b>The converter could not read all of this.</b> AI Assist can try. Setting it up is free and takes about 2 minutes →
            </button>
          )}

          {/* ---- AI Assist panel ---- */}
          {aiOpen && (
            <AiPanel
              ai={ai}
              busy={aiBusy}
              canRead={!!text.trim()}
              onUpdate={updateAi}
              onRead={() => void runAi(text)}
            />
            )}
              </div>
            )}

            {split && paneTab === "edit" && (
              <>
                <FlightEditor
                  embedded
                  open
                  onToggle={() => setPaneTab("source")}
                  segments={edited ?? liveResult?.segments ?? []}
                  resultSegments={result?.segments ?? []}
                  editedCount={editedCount}
                  onUpdate={updateSegment}
                  onReset={resetEdits}
                  learningOn={learningOn}
                />
                <NotesList issues={showIssues} info={infoIssue} />
              </>
            )}
          </div>
          </section>

          {/* ============ notes (classic layout keeps them between the panes) ============ */}
          {!split && (showIssues.length > 0 || infoIssue) && (
            <div className="space-y-2">
              {showIssues.map((issue, idx) => (
                <IssueRow key={idx} issue={issue} />
              ))}
              {infoIssue && <IssueRow issue={infoIssue} />}
            </div>
          )}

          {/* ============ RIGHT PANE — the Sabre result ============ */}
          <section
            className={cn(
              "fade-up flex min-w-0 flex-col",
              split ? "glass overflow-hidden rounded-2xl lg:min-h-0" : "space-y-5"
            )}
          >
            {/* toolbar: sections count, section tabs, copy-all */}
            <div className={cn("shrink-0", split && "border-b border-white/[0.07] px-3.5 py-2.5")}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="hidden items-center gap-2 text-[11px] font-bold tracking-[0.22em] text-slate-300 sm:flex">
                  <span className="text-honey/70">◈</span> SABRE OUTPUT
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {liveResult?.hasOutput && (
                    <>
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-honey/25 bg-honey/[0.07] px-3 py-1 text-[10.5px] font-bold tracking-[0.12em] text-honey">
                        <span className="h-1.5 w-1.5 rounded-full bg-honey" />
                        {liveResult.segments.length} SEGMENT{liveResult.segments.length > 1 ? "S" : ""}
                      </span>
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1 text-[10.5px] font-semibold tracking-[0.12em] text-slate-300">
                        <span className="h-1.5 w-1.5 rounded-full bg-sky-400/80" />
                        {outCount} OUTBOUND
                      </span>
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1 text-[10.5px] font-semibold tracking-[0.12em] text-slate-300">
                        <span className="h-1.5 w-1.5 rounded-full bg-violet-400/80" />
                        {inCount} INBOUND
                      </span>
                    </>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {split && (
                    <button
                      type="button"
                      onClick={() => setPaneTab(paneTab === "edit" ? "source" : "edit")}
                      title="Review and correct every parsed flight on the left — the Sabre result follows as you type"
                      className={cn(
                        "rounded-lg border px-2.5 py-1.5 text-[10.5px] font-bold tracking-wide transition",
                        paneTab === "edit"
                          ? "border-honey/50 bg-honey/15 text-honey hover:bg-honey/25"
                          : "border-white/10 bg-white/[0.03] text-slate-300 hover:border-white/25 hover:text-white"
                      )}
                    >
                      ✏️ Edit flights
                      {editedCount > 0 && (
                        <span className="ml-1.5 rounded-full bg-honey/20 px-1.5 py-0.5 text-[9.5px] font-bold text-honey">
                          {editedCount}
                        </span>
                      )}
                    </button>
                  )}
                  {editedCount > 0 && (
                    <button
                      type="button"
                      onClick={resetEdits}
                      className="rounded-lg border border-white/10 px-2.5 py-1.5 text-[10.5px] font-semibold text-slate-400 transition hover:border-white/25 hover:text-white"
                      title="Throw away your corrections and go back to the parsed flights"
                    >
                      Reset {editedCount} edit{editedCount > 1 ? "s" : ""}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleCopy("all", copyAllText)}
                    disabled={!copyAllText || aiBusy}
                    title="Copy all four sections at once — itinerary, outbound, inbound, individual"
                    className={cn(
                      "rounded-lg border px-2.5 py-1.5 text-[10.5px] font-bold tracking-wide transition",
                      copied === "all"
                        ? "border-emerald-400/45 bg-emerald-400/15 text-emerald-300"
                        : "border-honey/35 bg-honey/[0.08] text-honey hover:border-honey/60 hover:bg-honey/20",
                      (!copyAllText || aiBusy) && "cursor-not-allowed opacity-35 hover:border-honey/35 hover:bg-honey/[0.08]"
                    )}
                  >
                    {copied === "all" ? "Copied ✓" : askCopy === "all" ? "Copy anyway?" : "⧉ Copy all 4"}
                  </button>
                </div>
              </div>

              {split && (
                <div className="mt-2 flex items-center gap-2 overflow-x-auto pb-0.5">
                  <div className="flex items-center overflow-hidden rounded-lg border border-white/10 bg-white/[0.03]">
                    {OUT_TABS.map((t, i) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => setViewPref("tab", t.id)}
                        title={t.hint}
                        className={cn(
                          segBtnCls(view.tab === t.id),
                          "whitespace-nowrap",
                          i > 0 && "border-l border-white/10"
                        )}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>
                  <span className="ml-auto hidden whitespace-nowrap text-[10px] font-semibold text-slate-500 xl:inline">
                    {view.wrap ? "long entries wrap onto the next line" : "one entry per line"}
                  </span>
                </div>
              )}
            </div>

            {aiBusy && (
              <div role="status" className="mt-2 flex items-center gap-2 rounded-xl border border-honey/25 bg-honey/[0.05] px-4 py-2.5 text-[12px] text-amber-100/90">
                <span className="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-honey/30 border-t-honey" />
                <span className="flex-1">AI is still reading. Copy unlocks when it finishes.</span>
                <button
                  type="button"
                  onClick={stopAi}
                  className="shrink-0 rounded-md border border-honey/40 px-2.5 py-1 text-[11px] font-semibold text-honey transition hover:bg-honey/20"
                >
                  Stop AI
                </button>
              </div>
            )}
            {askCopy && (
              <p role="alert" className="mt-2 rounded-xl border border-rose-300/30 bg-rose-400/[0.07] px-4 py-2.5 text-[12px] text-rose-100">
                This trip still has a red warning, so a flight may be missing or wrong. Check it first, or press “Copy anyway?”.
              </p>
            )}

            {/* ---- online equipment lookup in progress ---- */}
            {enrichBusy && (
              <div className="mt-2 flex items-center gap-2 rounded-xl border border-honey/25 bg-honey/[0.05] px-4 py-3 text-[12.5px] text-amber-100/90">
                <span className="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-honey/30 border-t-honey" />
                Looking up missing aircraft &amp; cabins online…
              </div>
            )}

            {liveResult && liveResult.hasOutput ? (
              <div
                className={cn(
                  "min-w-0",
                  split ? "flex min-h-0 flex-1 flex-col gap-3 p-3.5 lg:overflow-y-auto" : "space-y-5"
                )}
              >
                {/* ---- review & edit flights (classic layout keeps it above the output) ---- */}
                {!split && (
                  <FlightEditor
                    open={editorOpen}
                    onToggle={() => setEditorOpen((v) => !v)}
                    segments={edited ?? liveResult.segments}
                    resultSegments={result?.segments ?? []}
                    editedCount={editedCount}
                    onUpdate={updateSegment}
                    onReset={resetEdits}
                    learningOn={learningOn}
                  />
                )}

                {/* ---- the four Sabre sections ---- */}
                {showCard("itinerary") && (
                  <OutputCard
                    title="SABRE ITINERARY"
                    titleAttr="Main entry — the itinerary block you paste into Sabre"
                    text={liveResult.itinerary}
                    emptyText="Paste an itinerary to build the main entry."
                    copied={copied === "itin"}
                    locked={aiBusy}
                    asking={askCopy === "itin"}
                    onCopy={() => void handleCopy("itin", liveResult.itinerary)}
                    wrap={view.wrap}
                    onFocus={split && view.tab === "all" ? () => setViewPref("tab", "itinerary") : undefined}
                    className={cn(split && "lg:min-h-0", split && (view.tab === "all" ? "lg:flex-[1.6]" : "lg:flex-1"))}
                  />
                )}

                {(showCard("outbound") || showCard("inbound")) && (
                  <div
                    className={cn(
                      "grid min-w-0",
                      split ? "gap-3" : "gap-5",
                      split && "lg:min-h-0 lg:flex-1",
                      split && (view.tab === "all" ? "lg:grid-cols-2" : "lg:grid-cols-1")
                    )}
                  >
                    {showCard("outbound") && (
                      <OutputCard
                        title="OUTBOUND"
                        titleAttr={`Outbound chain — every flight carries its own NN${passengerCount}`}
                        text={liveResult.outbound}
                        emptyText="No outbound flights."
                        copied={copied === "out"}
                        locked={aiBusy}
                        asking={askCopy === "out"}
                        onCopy={() => void handleCopy("out", liveResult.outbound)}
                        wrap={view.wrap}
                        onFocus={split && view.tab === "all" ? () => setViewPref("tab", "outbound") : undefined}
                        className={cn(split && "lg:min-h-0")}
                      />
                    )}
                    {showCard("inbound") && (
                      <OutputCard
                        title="INBOUND"
                        titleAttr={`Inbound chain — every flight carries its own NN${passengerCount}`}
                        text={liveResult.inbound}
                        emptyText="No inbound flights."
                        copied={copied === "in"}
                        locked={aiBusy}
                        asking={askCopy === "in"}
                        onCopy={() => void handleCopy("in", liveResult.inbound)}
                        wrap={view.wrap}
                        onFocus={split && view.tab === "all" ? () => setViewPref("tab", "inbound") : undefined}
                        className={cn(split && "lg:min-h-0")}
                      />
                    )}
                  </div>
                )}

                {showCard("individual") && (
                  <OutputCard
                    title="INDIVIDUAL"
                    titleAttr={`One GK${passengerCount} sell entry per flight. The leading N- is list numbering, not part of the Sabre command.`}
                    text={liveResult.individual}
                    emptyText="—"
                    copied={copied === "ind"}
                    locked={aiBusy}
                    asking={askCopy === "ind"}
                    onCopy={() => void handleCopy("ind", liveResult.individual.replace(/^\d+- /gm, ""))}
                    wrap={view.wrap}
                    onFocus={split && view.tab === "all" ? () => setViewPref("tab", "individual") : undefined}
                    className={cn(split && "lg:min-h-0", split && "lg:flex-1")}
                  />
                )}

                {/* ---- self-learning manager (classic layout) ---- */}
                {!split && <LearningPanel {...learningPanelProps} variant="card" />}
              </div>
            ) : (
          <div
            className={cn(
              "fade-up rounded-2xl border border-dashed border-white/[0.09] bg-white/[0.015] px-6 py-16 text-center",
              split ? "mt-3.5 flex min-h-0 flex-1 flex-col items-center justify-center lg:py-10" : "mt-6"
            )}
          >
            {text.trim() ? (
              <p className="text-sm text-slate-500">
                Nothing convertible yet — check the notes above, or adjust the itinerary text.
              </p>
            ) : (
              <>
                <div className="relative mx-auto mb-4 flex h-16 w-16 items-center justify-center">
                  <span className="absolute inset-0 rounded-2xl bg-honey/10 blur-xl" />
                  <span className="glass relative flex h-16 w-16 items-center justify-center rounded-2xl text-3xl">
                    🍯
                  </span>
                </div>
                <p className="text-sm font-semibold text-slate-300">
                  Sabre output will appear here automatically
                </p>
                <p className="mt-1.5 text-xs text-slate-500">
                  Paste an itinerary — text or screenshot — no Convert button needed.
                </p>
                <div className="mt-5 flex flex-wrap items-center justify-center gap-2 text-[10px] font-semibold tracking-wider text-slate-500">
                  <span className="rounded-full border border-white/[0.08] bg-white/[0.03] px-2.5 py-1">ITINERARY</span>
                  <span className="rounded-full border border-white/[0.08] bg-white/[0.03] px-2.5 py-1">OUTBOUND</span>
                  <span className="rounded-full border border-white/[0.08] bg-white/[0.03] px-2.5 py-1">INBOUND</span>
                  <span className="rounded-full border border-white/[0.08] bg-white/[0.03] px-2.5 py-1">INDIVIDUAL</span>
                </div>
              </>
            )}
          </div>
        )}
          </section>
        </div>

        {/* ---- self-learning bar (split layout: stays out of the way) ---- */}
        {split && <LearningPanel {...learningPanelProps} variant="bar" />}
      </main>

      <footer className={cn("relative mt-12 pb-4 text-center", split && "lg:mt-0 lg:shrink-0 lg:pb-1.5")}>
        <div className={cn("gold-rule mx-auto mb-4 h-px w-40 opacity-50", split && "lg:hidden")} />
        <p className="text-[10.5px] tracking-wide text-slate-600">
          El 3asool Converter 🍯 · SABRE / GDS · Made by{" "}
          <span className="text-slate-500">Ziad El Asaal</span>
        </p>
      </footer>
    </div>
  );
}
