/** AI and layout preferences, kept in this browser's local storage. */
import { DEFAULT_AI_SETTINGS, type AiSettings } from "./ai";

const AI_LS_KEY = "el3asool.ai.settings.v1";

export function loadAiSettings(): AiSettings {
  try {
    const raw = localStorage.getItem(AI_LS_KEY);
    if (raw) return { ...DEFAULT_AI_SETTINGS, ...JSON.parse(raw) };
  } catch {
    /* ignore */
  }
  return { ...DEFAULT_AI_SETTINGS };
}

export function saveAiSettings(s: AiSettings): void {
  try {
    localStorage.setItem(AI_LS_KEY, JSON.stringify(s));
  } catch {
    /* ignore */
  }
}

/* ---- the model that answered last, so a busy one is not asked first again ---- */
const MODEL_LS_KEY = "el3asool.ai.lastModel.v1";
/** After this long the chosen model gets another chance to go first. */
const MODEL_TTL_MS = 6 * 60 * 60 * 1000;

interface LastModel { provider: string; chosen: string; model: string; since: number }

function readLastModel(s: AiSettings, now: number): LastModel | null {
  try {
    const v = JSON.parse(localStorage.getItem(MODEL_LS_KEY) ?? "null") as LastModel | null;
    const fresh = !!v && now >= v.since && now - v.since < MODEL_TTL_MS;
    return fresh && v.provider === s.provider && v.chosen === s.model && typeof v.model === "string" ? v : null;
  } catch {
    return null;
  }
}

export function lastWorkingModel(s: AiSettings, now = Date.now()): string | undefined {
  return readLastModel(s, now)?.model;
}

export function rememberWorkingModel(s: AiSettings, model: string, now = Date.now()): void {
  if (readLastModel(s, now)?.model === model) return; // keep the original time, or the chosen model never returns
  try {
    if (model === s.model) localStorage.removeItem(MODEL_LS_KEY);
    else localStorage.setItem(MODEL_LS_KEY, JSON.stringify({ provider: s.provider, chosen: s.model, model, since: now }));
  } catch {
    /* ignore */
  }
}

/* ------------------------------------------------------------------ */
/* workspace preferences (layout, text size, wrapping)                 */
/*                                                                     */
/* Purely visual and kept in their own key, so nothing else in local    */
/* storage (AI settings, learned rules) is touched.                     */
/* ------------------------------------------------------------------ */

const VIEW_LS_KEY = "el3asool.view.v2";

export type ViewMode = "split" | "stack";
export type PaneTab = "source" | "edit";
export type OutTab = "all" | "itinerary" | "outbound" | "inbound" | "individual";

export const DENSITY_STEPS = [
  { id: "compact", label: "90%", title: "Compact text — fits the most at once" },
  { id: "normal", label: "100%", title: "Normal text" },
  { id: "roomy", label: "115%", title: "Large text" },
  { id: "xl", label: "135%", title: "Extra large text" },
] as const;
type DensityId = (typeof DENSITY_STEPS)[number]["id"];

export const OUT_TABS: Array<{ id: OutTab; label: string; hint: string }> = [
  { id: "all", label: "All", hint: "Everything at once — itinerary, chains and sell entries" },
  { id: "itinerary", label: "Itinerary", hint: "The main entry (with its <--additional--> block)" },
  { id: "outbound", label: "Outbound", hint: "Outbound NN chain" },
  { id: "inbound", label: "Inbound", hint: "Inbound NN chain" },
  { id: "individual", label: "Individual", hint: "One GK sell entry per flight" },
];

export interface ViewPrefs {
  mode: ViewMode;
  density: DensityId;
  wrap: boolean;
  hero: boolean;
  tab: OutTab;
}

const DEFAULT_VIEW: ViewPrefs = {
  mode: "split",
  density: "normal",
  wrap: true,
  hero: false,
  tab: "all",
};

export function loadViewPrefs(): ViewPrefs {
  try {
    const raw = localStorage.getItem(VIEW_LS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ViewPrefs>;
      const merged = { ...DEFAULT_VIEW, ...parsed };
      if (!DENSITY_STEPS.some((d) => d.id === merged.density)) merged.density = DEFAULT_VIEW.density;
      if (merged.mode !== "split" && merged.mode !== "stack") merged.mode = DEFAULT_VIEW.mode;
      // the section tab is deliberately NOT remembered: every visit opens on
      // "All", so the whole result is never hidden behind a forgotten tab.
      merged.tab = DEFAULT_VIEW.tab;
      return merged;
    }
  } catch {
    /* ignore */
  }
  return { ...DEFAULT_VIEW };
}

export function saveViewPrefs(p: ViewPrefs): void {
  try {
    localStorage.setItem(VIEW_LS_KEY, JSON.stringify(p));
  } catch {
    /* ignore */
  }
}
