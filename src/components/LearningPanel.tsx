import { useRef, useState } from "react";
import {
  type AircraftCorrection,
  type FlightCorrection,
  type LearnedItinerary,
  flightKey,
} from "../lib/learning";
import { createBackup, restoreBackup } from "../lib/rulesBackup";
import { cn } from "../utils/cn";

/* ================================================================== */
/* Self-learning manager — learned flight & aircraft corrections.      */
/* ================================================================== */

interface LearningPanelProps {
  open: boolean;
  onToggle: () => void;
  learningOn: boolean;
  onToggleLearning: (on: boolean) => void;
  itineraries: LearnedItinerary[];
  flights: FlightCorrection[];
  aircraft: AircraftCorrection[];
  onForgetItinerary: (id: string) => void;
  onForgetFlight: (key: string) => void;
  onForgetAircraft: (phrase: string) => void;
  onClearAll: () => void;
  /** a backup was loaded */
  onRulesLoaded: () => void;
  /** "bar" = compact strip + upward drawer (split workspace), "card" = classic collapsible card */
  variant?: "card" | "bar";
}

export function LearningPanel({
  open,
  onToggle,
  learningOn,
  onToggleLearning,
  itineraries,
  flights,
  aircraft,
  onForgetItinerary,
  onForgetFlight,
  onForgetAircraft,
  onClearAll,
  onRulesLoaded,
  variant = "card",
}: LearningPanelProps) {
  const total = itineraries.length + flights.length + aircraft.length;
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [askClear, setAskClear] = useState(false);

  const saveBackup = () => {
    const { name, content } = createBackup();
    const url = URL.createObjectURL(new Blob([content], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    setMessage({ ok: true, text: `Look for ${name} in your downloads.` });
  };
  const loadBackup = async (file: File) => {
    try {
      const { added, skipped } = restoreBackup(await file.text());
      onRulesLoaded();
      setMessage({
        ok: true,
        text: `Backup loaded: ${added} new rule${added === 1 ? "" : "s"}. The rules you had are still here.${skipped ? ` ${skipped} damaged one${skipped === 1 ? " was" : "s were"} left out.` : ""}`,
      });
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : "The file could not be read." });
    }
  };
  const smallBtn =
    "rounded-lg border border-white/10 px-3 py-1.5 text-[11px] font-semibold text-slate-300 transition hover:border-honey/40 hover:text-honey";

  const countChip = (
    <span className="rounded-full border border-white/10 bg-white/5 px-2 py-0.5 text-[10px] font-semibold text-slate-400">
      {total} rule{total === 1 ? "" : "s"}
    </span>
  );

  const list = (
    <div className="space-y-3">
        <div className="rounded-lg border border-white/10 bg-slate-950/50 px-3 py-2.5">
          <div className="flex flex-wrap items-center gap-2">
            {total > 0 && <button type="button" onClick={saveBackup} className={smallBtn}>Save a backup file</button>}
            <button type="button" onClick={() => fileRef.current?.click()} className={smallBtn}>Load a backup file</button>
            <input
              ref={fileRef}
              type="file"
              accept=".json,application/json"
              aria-label="Rules backup file"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void loadBackup(file);
              }}
            />
          </div>
          <p className="mt-1.5 text-[10.5px] leading-relaxed text-slate-500">
            Your rules are kept only in this browser. The backup holds the text of trips you pasted, including any names, so keep it private. Your API key is not in it.
          </p>
          {message && (
            <p role="status" className={cn("mt-1 text-[11px]", message.ok ? "text-emerald-300/90" : "text-rose-300/90")}>{message.text}</p>
          )}
        </div>

        {total === 0 && (
          <p className="text-[11.5px] leading-relaxed text-slate-500">
            Nothing learned yet. When you use AI Assist to extract flights or edit any flight in “Review &amp; edit
            flights”, the tool automatically saves the itinerary, flights, and aircraft so future conversions of that
            same flight or itinerary work instantly without AI.
          </p>
        )}

        {itineraries.length > 0 && (
          <div>
            <p className="mb-1.5 text-[10px] font-bold uppercase tracking-[0.18em] text-slate-500">
              Learned Itineraries (from AI)
            </p>
            <ul className="space-y-1.5">
              {itineraries.map((it) => (
                <li
                  key={it.id}
                  className="flex items-start justify-between gap-3 rounded-lg border border-white/10 bg-slate-950/50 px-3 py-2"
                >
                  <div className="min-w-0 text-[11.5px] leading-relaxed text-slate-300">
                    <div className="font-bold text-slate-100 flex items-center gap-1.5">
                      <span className="text-honey">⚡</span> {it.summary}
                    </div>
                    <p className="truncate text-[10.5px] text-slate-500 mt-0.5">
                      “{it.originalSnippet}” · Learned {new Date(it.updatedAt).toLocaleDateString()}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onForgetItinerary(it.id)}
                    className="shrink-0 rounded-md border border-white/10 px-2 py-0.5 text-[10.5px] font-semibold text-slate-400 transition hover:border-rose-300/40 hover:text-rose-200"
                  >
                    Forget
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        {flights.length > 0 && (
          <div>
            <p className="mb-1.5 text-[10px] font-bold uppercase tracking-[0.18em] text-slate-500">
              Flight corrections
            </p>
            <ul className="space-y-1.5">
              {flights.map((f) => (
                <li
                  key={flightKey(f.airline, f.num, f.origin, f.dest)}
                  className="flex items-start justify-between gap-3 rounded-lg border border-white/10 bg-slate-950/50 px-3 py-2"
                >
                  <div className="min-w-0 text-[11.5px] leading-relaxed text-slate-300">
                    <span className="font-bold text-slate-100">
                      {f.airline} {f.num} · {f.origin} → {f.dest}
                    </span>
                    <span className="ml-2 text-slate-500">
                      {f.cabin} / {f.bookingClass} · {f.equip}
                      {f.operatedBy ? ` · op: ${f.operatedBy}` : ""}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => onForgetFlight(flightKey(f.airline, f.num, f.origin, f.dest))}
                    className="shrink-0 rounded-md border border-white/10 px-2 py-0.5 text-[10.5px] font-semibold text-slate-400 transition hover:border-rose-300/40 hover:text-rose-200"
                  >
                    Forget
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        {aircraft.length > 0 && (
          <div>
            <p className="mb-1.5 text-[10px] font-bold uppercase tracking-[0.18em] text-slate-500">
              Aircraft phrases
            </p>
            <ul className="space-y-1.5">
              {aircraft.map((a) => (
                <li
                  key={a.phrase}
                  className="flex items-center justify-between gap-3 rounded-lg border border-white/10 bg-slate-950/50 px-3 py-2 text-[11.5px] text-slate-300"
                >
                  <span className="truncate">
                    “{a.phrase}” <span className="text-slate-500">→</span>{" "}
                    <span className="font-bold text-slate-100">{a.equip}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => onForgetAircraft(a.phrase)}
                    className="shrink-0 rounded-md border border-white/10 px-2 py-0.5 text-[10.5px] font-semibold text-slate-400 transition hover:border-rose-300/40 hover:text-rose-200"
                  >
                    Forget
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        {total > 0 && askClear && (
          <div role="alert" className="rounded-lg border border-rose-300/30 bg-rose-400/[0.07] px-3 py-2.5 text-[11.5px] text-rose-100">
            <p>Delete all {total} rules? This cannot be undone without a backup file.</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" onClick={() => setAskClear(false)} className={smallBtn}>Keep my rules</button>
              <button
                type="button"
                onClick={() => {
                  setAskClear(false);
                  setMessage(null);
                  onClearAll();
                }}
                className="rounded-lg border border-rose-300/40 bg-rose-400/15 px-3 py-1.5 text-[11px] font-semibold text-rose-100 transition hover:bg-rose-400/25"
              >
                Delete all {total}
              </button>
            </div>
          </div>
        )}

        {total > 0 && !askClear && (
          <button
            type="button"
            onClick={() => setAskClear(true)}
            className="rounded-lg border border-rose-300/25 bg-rose-400/5 px-3 py-1.5 text-[11px] font-semibold text-rose-200/90 transition hover:border-rose-300/50 hover:bg-rose-400/10"
          >
            Clear all learned rules
          </button>
        )}
    </div>
  );

  const switchRow = (
    <div className="flex items-center justify-between gap-3">
      <span className="text-[11.5px] text-slate-400">
        Learn my corrections
        <span className="ml-1.5 hidden text-[10.5px] text-slate-600 sm:inline">
          (stored in this browser, applied to future conversions automatically)
        </span>
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={learningOn}
        onClick={() => onToggleLearning(!learningOn)}
        className={cn(
          "relative h-6 w-11 shrink-0 rounded-full transition-colors",
          learningOn ? "bg-honey" : "bg-slate-700"
        )}
      >
        <span
          className={cn(
            "absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all",
            learningOn ? "left-[22px]" : "left-0.5"
          )}
        />
      </button>
    </div>
  );

  /* ---- compact bar + drawer, used under the split workspace ---- */
  if (variant === "bar") {
    return (
      <div className="relative shrink-0">
        {open && (
          <div className="glass sabre-scroll absolute bottom-full left-0 right-0 z-30 mb-2 max-h-[58vh] overflow-y-auto rounded-2xl p-3.5 shadow-[0_-26px_70px_-24px_rgba(0,0,0,0.95)]">
            {list}
          </div>
        )}
        <div className="glass flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-xl px-3.5 py-2">
          <button
            type="button"
            onClick={onToggle}
            className="flex items-center gap-2 text-[11px] font-bold tracking-[0.22em] text-slate-300 transition hover:text-white"
          >
            <span aria-hidden>🧠</span> SELF-LEARNING
            {countChip}
            <span className="text-[9px] text-slate-500">{open ? "▼" : "▲"}</span>
          </button>
          {switchRow}
        </div>
      </div>
    );
  }

  /* ---- classic collapsible card ---- */
  return (
    <div className="glass overflow-hidden rounded-2xl">
      <button
        type="button"
        onClick={onToggle}
        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition hover:bg-white/[0.03]"
      >
        <span className="flex items-center gap-2 text-[11px] font-bold tracking-[0.25em] text-slate-300">
          <span aria-hidden>🧠</span> SELF-LEARNING
          {countChip}
        </span>
        <svg
          className={cn("h-4 w-4 text-slate-500 transition-transform", open && "rotate-180")}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>

      <div className="border-t border-white/10 px-4 py-2.5">{switchRow}</div>

      {open && <div className="border-t border-white/10 p-3 sm:p-4">{list}</div>}
    </div>
  );
}
