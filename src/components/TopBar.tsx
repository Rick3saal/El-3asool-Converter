import { DENSITY_STEPS, type ViewMode } from "../lib/settings";
import { cn } from "../utils/cn";

/* ---- top bar controls ---- */

export const segBtnCls = (on: boolean) =>
  cn(
    "px-2.5 py-1.5 text-[10.5px] font-bold tracking-wide transition",
    on ? "bg-honey/15 text-honey" : "text-slate-400 hover:bg-white/[0.06] hover:text-white"
  );

const miniIconBtnCls =
  "rounded-lg border border-white/10 bg-white/[0.03] px-2 py-1.5 text-[11px] font-bold leading-none text-slate-300 transition hover:-translate-y-px hover:border-white/25 hover:bg-white/[0.07] hover:text-white";

export function TopBar({
  hero,
  onToggleHero,
  mode,
  onMode,
  densityIndex,
  onDensityIndex,
  wrap,
  onToggleWrap,
  isFullscreen,
  onToggleFullscreen,
  salat,
}: {
  hero: boolean;
  onToggleHero: () => void;
  mode: ViewMode;
  onMode: (m: ViewMode) => void;
  densityIndex: number;
  onDensityIndex: (i: number) => void;
  wrap: boolean;
  onToggleWrap: () => void;
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
  salat: string;
}) {
  const step = DENSITY_STEPS[densityIndex];
  return (
    <header className="relative z-20 shrink-0 border-b border-white/[0.07] bg-[#06090f]/85 backdrop-blur-md">
      <div className="mx-auto flex max-w-[1800px] flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5 sm:px-5">
        {/* brand — click to open the full title screen */}
        <button
          type="button"
          onClick={onToggleHero}
          title={hero ? "Hide the full title screen" : "Show the full title screen"}
          className="group flex shrink-0 items-center gap-2.5 text-left"
        >
          <span className="text-[19px] leading-none drop-shadow-[0_3px_12px_rgba(245,197,24,0.45)]">🍯</span>
          <span className="text-[15px] font-extrabold leading-none tracking-tight">
            <span className="text-gold">El 3asool Converter</span>
          </span>
          <span className="hidden items-center gap-1.5 rounded-full border border-honey/25 bg-honey/[0.07] px-2 py-0.5 text-[9px] font-bold tracking-[0.22em] text-honey lg:inline-flex">
            <span className="glow-pulse h-1 w-1 rounded-full bg-honey" />
            SABRE / GDS
          </span>
          <span
            className={cn(
              "text-[9px] text-slate-500 transition-transform group-hover:text-honey",
              hero ? "rotate-180" : "rotate-0"
            )}
          >
            ▼
          </span>
        </button>

        {/* remembrance — always visible, sized to fit the bar */}
        <div className="order-last w-full text-center sm:order-none sm:w-auto sm:min-w-0 sm:flex-1">
          <span
            dir="rtl"
            lang="ar"
            className="font-arabic text-[15px] leading-tight text-amber-50/90 [text-shadow:0_2px_16px_rgba(245,197,24,0.25)] sm:text-[17px]"
          >
            {salat}
          </span>
        </div>

        {/* workspace controls */}
        <div className="ml-auto flex shrink-0 flex-wrap items-center justify-end gap-2">
          <div className="flex items-center overflow-hidden rounded-lg border border-white/10 bg-white/[0.03]">
            <button
              type="button"
              onClick={() => onDensityIndex(Math.max(0, densityIndex - 1))}
              disabled={densityIndex === 0}
              title="Smaller text"
              className="px-2 py-1.5 text-[11px] font-bold text-slate-300 transition hover:bg-white/[0.07] hover:text-white disabled:cursor-not-allowed disabled:opacity-30"
            >
              A−
            </button>
            <span
              title={`Text size inside the app — ${step.title}. Nothing about the copied Sabre text changes.`}
              className="min-w-[52px] border-x border-white/10 px-1.5 py-1.5 text-center text-[10px] font-bold tabular-nums text-slate-400"
            >
              {step.label}
            </span>
            <button
              type="button"
              onClick={() => onDensityIndex(Math.min(DENSITY_STEPS.length - 1, densityIndex + 1))}
              disabled={densityIndex === DENSITY_STEPS.length - 1}
              title="Larger text"
              className="px-2 py-1.5 text-[11px] font-bold text-slate-300 transition hover:bg-white/[0.07] hover:text-white disabled:cursor-not-allowed disabled:opacity-30"
            >
              A+
            </button>
          </div>

          <div className="flex items-center overflow-hidden rounded-lg border border-white/10 bg-white/[0.03]">
            <button
              type="button"
              onClick={() => onMode("split")}
              title="Split workspace — source on the left, Sabre result on the right, all on one screen"
              className={segBtnCls(mode === "split")}
            >
              ▤ Split
            </button>
            <button
              type="button"
              onClick={() => onMode("stack")}
              title="Classic stacked layout — everything in one scrolling column"
              className={cn(segBtnCls(mode === "stack"), "border-l border-white/10")}
            >
              ☰ Classic
            </button>
          </div>

          <button
            type="button"
            onClick={onToggleWrap}
            title={wrap ? "Line wrapping is on — long entries wrap instead of hiding off-screen" : "Line wrapping is off — every entry stays on one line"}
            className={cn(miniIconBtnCls, wrap && "border-honey/40 bg-honey/10 text-honey hover:border-honey/60")}
          >
            ⏎ Wrap
          </button>

          <button
            type="button"
            onClick={onToggleFullscreen}
            title={isFullscreen ? "Leave fullscreen" : "Fullscreen — hide the browser chrome for maximum room"}
            className={miniIconBtnCls}
          >
            {isFullscreen ? "⤡" : "⤢"}
          </button>
        </div>
      </div>
    </header>
  );
}

/* ---- optional full title screen (the original header, slimmer) ---- */

export function HeroStrip({ salat }: { salat: string }) {
  return (
    <div className="fade-up relative shrink-0 overflow-hidden border-b border-white/[0.05]">
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(60%_100%_at_50%_0%,rgba(245,197,24,0.12),transparent_72%)]" />
      <div className="relative mx-auto max-w-3xl px-4 pb-3.5 pt-3 text-center">
        <div className="flex items-center justify-center gap-4 px-2">
          <span className="gold-rule hidden h-px flex-1 sm:block" />
          <span className="text-[10px] text-honey/60">✦</span>
          <span className="gold-rule hidden h-px flex-1 sm:block" />
        </div>
        <div
          dir="rtl"
          lang="ar"
          className="font-arabic px-3 py-1.5 text-[1.5rem] leading-[2.3rem] text-amber-50 [text-shadow:0_2px_26px_rgba(245,197,24,0.28)] sm:text-[1.9rem] sm:leading-[2.8rem]"
        >
          {salat}
        </div>
        <div className="flex items-center justify-center gap-4 px-2">
          <span className="gold-rule hidden h-px flex-1 sm:block" />
          <span className="text-[10px] text-honey/60">✦</span>
          <span className="gold-rule hidden h-px sm:block sm:flex-1" />
        </div>
        <h1 className="mt-2.5 text-[1.7rem] font-extrabold leading-tight tracking-tight sm:text-[2.15rem]">
          <span className="text-gold">El 3asool Converter</span>{" "}
          <span role="img" aria-label="honey" className="inline-block align-middle drop-shadow-[0_4px_18px_rgba(245,197,24,0.45)]">
            🍯
          </span>
        </h1>
        <p className="mt-1.5 text-[11.5px] font-medium text-slate-400">
          Made by{" "}
          <span className="bg-gradient-to-r from-amber-100 to-honey bg-clip-text font-semibold text-transparent">
            Ziad El Asaal
          </span>
        </p>
      </div>
    </div>
  );
}
