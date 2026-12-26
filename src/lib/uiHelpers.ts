import type { Segment } from "./types";

/* compare two segments field-by-field (ignores identity) */
export function shallowSame(a: Segment, b: Segment): boolean {
  return (
    a.airline === b.airline &&
    a.num === b.num &&
    a.date.day === b.date.day &&
    a.date.month === b.date.month &&
    a.origin === b.origin &&
    a.dest === b.dest &&
    a.dep === b.dep &&
    a.arr === b.arr &&
    a.arrDay === b.arrDay &&
    a.equip === b.equip &&
    a.elapsed === b.elapsed &&
    a.cabin === b.cabin &&
    a.bookingClass === b.bookingClass &&
    (a.operatedBy ?? "") === (b.operatedBy ?? "") &&
    a.direction === b.direction
  );
}

export const minToTimeInput = (min: number): string =>
  `${String(Math.floor(min / 60) % 24).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
export const timeInputToMin = (v: string): number => {
  const [h, m] = v.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
};

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
  }
}

export function looksLikeUrlOnly(text: string): boolean {
  const t = text.trim();
  return /^https?:\/\/\S+$/i.test(t) || /^data:image\//i.test(t);
}
