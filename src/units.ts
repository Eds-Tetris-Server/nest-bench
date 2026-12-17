// Lengths in the units a field is set to. Everything is kept in mm; a field shows and reads its value in the unit
// chosen for it (kept in this browser, per field), and also takes a unit typed with the number: "24 in", 1/4",
// "1 1/2 in", "2 ft", "610 mm", "61 cm".

export interface LengthUnit { id: string; name: string; mm: number }

export const LENGTH_UNITS: LengthUnit[] = [
  { id: "mm", name: "mm", mm: 1 },
  { id: "cm", name: "cm", mm: 10 },
  { id: "m", name: "m", mm: 1000 },
  { id: "in", name: "in", mm: 25.4 },
  { id: "ft", name: "ft", mm: 304.8 },
];

export const unitById = (id: string | null | undefined): LengthUnit => LENGTH_UNITS.find((u) => u.id === id) ?? LENGTH_UNITS[0];

// what may follow a number: the unit's own name, or a common way of writing it
const SUFFIX: Record<string, string> = {
  mm: "mm", millimeter: "mm", millimeters: "mm", millimetre: "mm", millimetres: "mm",
  cm: "cm", centimeter: "cm", centimeters: "cm", centimetre: "cm", centimetres: "cm",
  m: "m", meter: "m", meters: "m", metre: "m", metres: "m",
  in: "in", inch: "in", inches: "in", '"': "in", "”": "in", "″": "in",
  ft: "ft", foot: "ft", feet: "ft", "'": "ft", "’": "ft", "′": "ft",
};

/**
 * A length typed into a field whose unit is `unit`, in mm; undefined when it isn't one. A number alone is in the
 * field's unit; a unit after it wins. "1 1/2" and "3/8" are read as whole numbers and fractions. Negative numbers are
 * read (a zone may start left of the sheet); the caller says what it allows.
 */
export function parseLength(text: string, unit: LengthUnit): number | undefined {
  const s = text.trim().toLowerCase().replace(",", ".");
  if (!s) return undefined;
  const m = s.match(/^(-)?\s*(\d+(?:\.\d*)?|\.\d+)?\s*(?:(\d+)\s*\/\s*(\d+))?\s*([a-z"”″'’′]*)$/);
  if (!m || (m[2] === undefined && m[3] === undefined)) return undefined;
  let v: number;
  if (m[3] !== undefined) {
    if (!+m[4]) return undefined;
    // ("1.5 1/2" makes no sense: a whole number before a fraction)
    if (m[2] !== undefined && !/^\d+$/.test(m[2])) return undefined;
    v = (m[2] !== undefined ? +m[2] : 0) + +m[3] / +m[4];
  } else v = +m[2];
  const named = m[5] ? SUFFIX[m[5]] : undefined;
  if (m[5] && !named) return undefined;
  const per = named ? unitById(named).mm : unit.mm;
  const mm = (m[1] ? -v : v) * per;
  return Number.isFinite(mm) ? Math.round(mm * 1e6) / 1e6 : undefined;
}

/** How many decimals a unit shows: down to about a micrometre, without the noise of mm worked out in inches. */
const DECIMALS: Record<string, number> = { mm: 3, cm: 4, m: 6, in: 4, ft: 5 };

/** A length in mm as a field set to `unit` shows it: the number alone, rounded (609.6 mm in inches: "24"). */
export function showLength(mm: number, unit: LengthUnit): string {
  const d = DECIMALS[unit.id] ?? 3;
  const v = Math.round((mm / unit.mm) * 10 ** d) / 10 ** d;
  return String(Object.is(v, -0) ? 0 : v);
}

/** The key in this browser's storage of a field's unit. */
export const unitKey = (field: string) => `nest-bench unit ${field}`;

// ---------------------------------------------------------------- the Units window: what is in which unit

/**
 * Everything that has a unit, and what it may be. `typed`: a field one types into (its own menu changes the same
 * setting); otherwise only shown. `auto`: it may also be "auto", which has its own rule (`autoSays`).
 */
export interface UnitSetting { key: string; label: string; typed: boolean; auto?: boolean; autoSays?: string }

export const UNIT_SETTINGS: UnitSetting[] = [
  { key: "sw", label: "Sheet width", typed: true },
  { key: "sh", label: "Sheet height", typed: true },
  { key: "sm", label: "Margin", typed: true },
  { key: "sd", label: "Part gap", typed: true },
  { key: "skerf", label: "Kerf", typed: true },
  { key: "thickness", label: "Thickness", typed: true, auto: true, autoSays: "inches when a whole number of 64ths, else mm" },
  { key: "holding", label: "Workholding zones", typed: true },
  { key: "parts", label: "Part sizes, in the parts list", typed: false },
  { key: "sheets", label: "Sheet sizes shown (captions, library, messages)", typed: false },
  { key: "cutting", label: "Cutting saved, under the layout", typed: false, auto: true, autoSays: "mm, or m from 1 m" },
];

/** Where the settings are kept (localStorage in the page; a Map in tests). */
export interface UnitStore { getItem(k: string): string | null; setItem(k: string, v: string): void }

/** A setting's value: a unit's id, or "auto" where allowed. Not set: "auto" where allowed, else "mm". */
export function unitSetting(key: string, store: UnitStore | null): string {
  const s = UNIT_SETTINGS.find((x) => x.key === key);
  let v: string | null = null;
  try { v = store?.getItem(unitKey(key)) ?? null; } catch { /* not readable: the default */ }
  if (v === "auto" && s?.auto) return v;
  if (v && LENGTH_UNITS.some((u) => u.id === v)) return v;
  return s?.auto ? "auto" : "mm";
}

/** Sets one; an id it can't be is refused (false). */
export function setUnitSetting(key: string, value: string, store: UnitStore | null): boolean {
  const s = UNIT_SETTINGS.find((x) => x.key === key);
  if (!s || !(LENGTH_UNITS.some((u) => u.id === value) || (value === "auto" && s.auto))) return false;
  try { store?.setItem(unitKey(key), value); } catch { /* not kept */ }
  return true;
}

/** Every setting to one unit ("All mm", "All inches"); those with auto keep it when `keepAuto`. */
export function setAllUnits(unit: string, store: UnitStore | null, keepAuto = false) {
  for (const s of UNIT_SETTINGS) {
    if (keepAuto && s.auto && unitSetting(s.key, store) === "auto") continue;
    setUnitSetting(s.key, unit, store);
  }
}

/** How many decimals a length shown in a sentence has (fewer than a field: it is read, not edited). */
const SHOWN: Record<string, number> = { mm: 2, cm: 2, m: 3, in: 3, ft: 3 };

/** A length shown in a sentence: the number, grouped ("1,219.2"), then the unit ("1,219.2 mm", "48 in"). */
export function sayLength(mm: number, unit: LengthUnit): string {
  return `${sayNumber(mm, unit)} ${unit.name}`;
}
/** The number alone, as sayLength writes it. */
export function sayNumber(mm: number, unit: LengthUnit): string {
  const d = SHOWN[unit.id] ?? 2;
  const v = Math.round((mm / unit.mm) * 10 ** d) / 10 ** d;
  return (Object.is(v, -0) ? 0 : v).toLocaleString("en-US", { maximumFractionDigits: d });
}
/** A width and a height: "24 × 48 in". */
export const sayPair = (w: number, h: number, unit: LengthUnit) => `${sayNumber(w, unit)} × ${sayNumber(h, unit)} ${unit.name}`;
