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
