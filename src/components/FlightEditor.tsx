import type { Cabin, Segment } from "../lib/types";
import { CABIN_OPTIONS } from "../lib/uiConstants";
import { minToTimeInput, shallowSame, timeInputToMin } from "../lib/uiHelpers";
import { cn } from "../utils/cn";
import { inputCls, labelCls } from "./formStyles";

/* ================================================================== */
/* Flight editor — review & correct every parsed segment, live.       */
/* ================================================================== */

const MONTHS = ["JAN","FEB","MAR","APR","MAY","JUN","JUL","AUG","SEP","OCT","NOV","DEC"];

interface FlightEditorProps {
  open: boolean;
  onToggle: () => void;
  segments: Segment[];
  resultSegments: Segment[];
  editedCount: number;
  onUpdate: (idx: number, patch: Partial<Segment>) => void;
  onReset: () => void;
  learningOn: boolean;
  /** rendered inside the source pane of the split workspace: always visible, no header */
  embedded?: boolean;
  className?: string;
}

export function FlightEditor({
  open,
  onToggle,
  segments,
  resultSegments,
  editedCount,
  onUpdate,
  onReset,
  learningOn,
  embedded = false,
  className,
}: FlightEditorProps) {
  const gridCls = embedded
    ? "grid grid-cols-2 gap-2.5 sm:grid-cols-3 2xl:grid-cols-4"
    : "grid grid-cols-2 gap-2.5 sm:grid-cols-4";
  const wideCls = embedded ? "col-span-2 sm:col-span-3 2xl:col-span-4" : "col-span-2 sm:col-span-4";

  const intro = (
    <div className="flex flex-wrap items-start justify-between gap-2">
      <p className="text-[11px] leading-relaxed text-slate-500">
        Every field below is editable — the Sabre output updates instantly.
        {learningOn
          ? " With self-learning on, your corrections are remembered per flight and applied automatically next time."
          : " Turn self-learning on to remember these corrections for future conversions."}
      </p>
      {embedded && editedCount > 0 && (
        <button
          type="button"
          onClick={onReset}
          className="shrink-0 rounded-md border border-white/10 px-2 py-1 text-[10.5px] font-semibold text-slate-400 transition hover:border-white/25 hover:text-white"
        >
          Reset {editedCount} edit{editedCount > 1 ? "s" : ""}
        </button>
      )}
    </div>
  );

  return (
    <div className={cn(embedded ? "min-w-0" : "glass overflow-hidden rounded-2xl", className)}>
      {!embedded && (
      <button
        type="button"
        onClick={onToggle}
        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition hover:bg-white/[0.03]"
      >
        <span className="flex items-center gap-2 text-[11px] font-bold tracking-[0.25em] text-slate-300">
          <span aria-hidden>✏️</span> REVIEW &amp; EDIT FLIGHTS
          <span className="rounded-full border border-white/10 bg-white/5 px-2 py-0.5 text-[10px] text-slate-400">
            {segments.length}
          </span>
          {editedCount > 0 && (
            <span className="rounded-full border border-honey/40 bg-honey/10 px-2 py-0.5 text-[10px] font-bold text-honey">
              {editedCount} edited
            </span>
          )}
        </span>
        <span className="flex items-center gap-2">
          {editedCount > 0 && (
            <span
              role="button"
              tabIndex={0}
              onClick={(e) => {
                e.stopPropagation();
                onReset();
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.stopPropagation();
                  onReset();
                }
              }}
              className="rounded-md border border-white/10 px-2 py-1 text-[10.5px] font-semibold text-slate-400 transition hover:border-white/25 hover:text-white"
            >
              Reset edits
            </span>
          )}
          <svg
            className={cn("h-4 w-4 text-slate-500 transition-transform", open && "rotate-180")}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
          >
            <path d="m6 9 6 6 6-6" />
          </svg>
        </span>
      </button>
      )}

      {(embedded || open) && (
        <div className={cn("space-y-3", embedded ? "min-w-0" : "border-t border-white/10 p-3 sm:p-4")}>
          {intro}
          {segments.map((s, idx) => {
            const original = resultSegments[idx];
            const isEdited = original && !shallowSame(s, original);
            return (
              <div
                key={idx}
                className={cn(
                  "rounded-xl border bg-slate-950/50 p-3 transition-colors",
                  isEdited ? "border-honey/40" : "border-white/10"
                )}
              >
                <div className="mb-2.5 flex items-center justify-between">
                  <span className="text-[11px] font-bold text-slate-300">
                    Flight {idx + 1} · {s.airline} {s.num}
                    {isEdited && <span className="ml-2 text-[10px] font-semibold text-honey">edited ✓</span>}
                  </span>
                  <span
                    className={cn(
                      "rounded px-1.5 py-0.5 text-[9.5px] font-bold",
                      s.direction === "OUT" ? "bg-emerald-400/10 text-emerald-300" : "bg-sky-400/10 text-sky-300"
                    )}
                  >
                    {s.direction === "OUT" ? "OUTBOUND" : "INBOUND"}
                  </span>
                </div>

                <div className={gridCls}>
                  <div>
                    <label className={labelCls}>Airline</label>
                    <input
                      className={cn(inputCls, "uppercase")}
                      value={s.airline}
                      maxLength={3}
                      onChange={(e) => onUpdate(idx, { airline: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "") })}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>Flight no</label>
                    <input
                      className={cn(inputCls, "uppercase")}
                      value={s.num}
                      maxLength={5}
                      onChange={(e) => onUpdate(idx, { num: e.target.value.toUpperCase().replace(/[^0-9A-Z]/g, "") })}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>Date day</label>
                    <input
                      type="number"
                      min={1}
                      max={31}
                      className={inputCls}
                      value={s.date.day}
                      onChange={(e) =>
                        onUpdate(idx, { date: { ...s.date, day: Math.min(31, Math.max(1, Number(e.target.value) || 1)) } })
                      }
                    />
                  </div>
                  <div>
                    <label className={labelCls}>Month</label>
                    <select
                      className={inputCls}
                      value={s.date.month}
                      onChange={(e) => onUpdate(idx, { date: { ...s.date, month: Number(e.target.value) } })}
                    >
                      {MONTHS.map((m, i) => (
                        <option key={m} value={i + 1}>
                          {m}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className={labelCls}>From</label>
                    <input
                      className={cn(inputCls, "uppercase")}
                      value={s.origin}
                      maxLength={3}
                      onChange={(e) => onUpdate(idx, { origin: e.target.value.toUpperCase().replace(/[^A-Z]/g, "") })}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>To</label>
                    <input
                      className={cn(inputCls, "uppercase")}
                      value={s.dest}
                      maxLength={3}
                      onChange={(e) => onUpdate(idx, { dest: e.target.value.toUpperCase().replace(/[^A-Z]/g, "") })}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>Departure</label>
                    <input
                      type="time"
                      className={inputCls}
                      value={minToTimeInput(s.dep)}
                      onChange={(e) => e.target.value && onUpdate(idx, { dep: timeInputToMin(e.target.value) })}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>Arrival</label>
                    <input
                      type="time"
                      className={inputCls}
                      value={minToTimeInput(s.arr)}
                      onChange={(e) => e.target.value && onUpdate(idx, { arr: timeInputToMin(e.target.value) })}
                    />
                  </div>

                  <div>
                    <label className={labelCls}>Arrives</label>
                    <select
                      className={inputCls}
                      value={s.arrDay}
                      onChange={(e) => onUpdate(idx, { arrDay: Number(e.target.value) as 0 | 1 | 2 })}
                    >
                      <option value={0}>same day</option>
                      <option value={1}>+1 day (¥1)</option>
                      <option value={2}>+2 days (¥2)</option>
                    </select>
                  </div>
                  <div>
                    <label className={labelCls}>Equipment</label>
                    <input
                      className={cn(inputCls, "uppercase")}
                      value={s.equip}
                      maxLength={4}
                      onChange={(e) => onUpdate(idx, { equip: e.target.value.toUpperCase() })}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>Elapsed (min)</label>
                    <input
                      type="number"
                      min={0}
                      className={inputCls}
                      value={s.elapsed}
                      onChange={(e) => onUpdate(idx, { elapsed: Math.max(0, Number(e.target.value) || 0) })}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>Cabin</label>
                    <select
                      className={inputCls}
                      value={s.cabin}
                      onChange={(e) => onUpdate(idx, { cabin: e.target.value as Cabin })}
                    >
                      {CABIN_OPTIONS.map((c) => (
                        <option key={c.value} value={c.value}>
                          {c.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className={labelCls}>Class</label>
                    <input
                      className={cn(inputCls, "uppercase")}
                      value={s.bookingClass}
                      maxLength={2}
                      onChange={(e) => onUpdate(idx, { bookingClass: e.target.value.toUpperCase().replace(/[^A-Z]/g, "") })}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>Direction</label>
                    <select
                      className={inputCls}
                      value={s.direction}
                      onChange={(e) => onUpdate(idx, { direction: e.target.value as "OUT" | "IN" })}
                    >
                      <option value="OUT">Outbound</option>
                      <option value="IN">Inbound</option>
                    </select>
                  </div>
                  <div className={wideCls}>
                    <label className={labelCls}>Operated by</label>
                    <input
                      className={inputCls}
                      value={s.operatedBy ?? ""}
                      placeholder="—"
                      onChange={(e) => onUpdate(idx, { operatedBy: e.target.value.toUpperCase() })}
                    />
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
