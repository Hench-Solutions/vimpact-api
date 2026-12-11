// One spreadsheet cell to one database value. Dates stay as the text the file
// shows ("2026-11-25"), so no computer's time zone can move them.
import { DECIMAL_PLACES, TEXT_LIMITS } from "./types.js";

const BLANKS = new Set(["", "NA", "N/A", "NULL", "-"]);
const MAX_MONEY = 1e13;
const MAX_QTY = 2_000_000_000;

export const isBlank = (value) =>
  value === undefined || value === null || String(value).trim() === "";

const bad = (reason) => ({ error: reason });
const ok = (value) => ({ value });

function toNumber(raw) {
  if (typeof raw === "number") return raw;
  const text = String(raw).trim().replace(/,/g, "");
  return /^-?\d+(\.\d+)?$/.test(text) ? Number(text) : NaN;
}

/** Whole cents, so sums and comparisons are exact. */
export const cents = (n) => Math.round(n * 100);

/** An Excel date number as "YYYY-MM-DD HH:mm:ss", or null if out of range. */
function fromSerial(serial) {
  // 1954 to 2119: anything else is a number that is not a date.
  if (!(serial > 20_000 && serial < 80_000)) return null;
  const date = new Date(Math.round((serial - 25569) * 86_400) * 1000);
  return date.toISOString().slice(0, 19).replace("T", " ");
}

/** "dd/mm/yy", "dd-mm-yyyy" and so on, day first, as "YYYY-MM-DD", or null. */
export function fromDayFirst(raw) {
  const match = /^(\d{2})[/-](\d{2})[/-](\d{2}|\d{4})$/.exec(
    String(raw).trim(),
  );
  if (!match) return null;
  const [, day, month, year] = match;
  const iso = `${year.length === 2 ? `20${year}` : year}-${month}-${day}`;
  const date = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(iso) ?
      iso
    : null;
}

function readText(raw, limit) {
  if (
    typeof raw === "number" &&
    Number.isInteger(raw) &&
    !Number.isSafeInteger(raw)
  )
    return bad("is a number too long to read exactly; format the cell as text");
  const text = String(raw).trim();
  return text.length > limit ?
      bad(`is longer than ${limit} characters`)
    : ok(text);
}

function readDecimal(raw, places) {
  const n = toNumber(raw);
  if (!(Math.abs(n) < MAX_MONEY)) return bad("is not an amount");
  // 7000.150000000001 is a computer's rounding; 12.345 as money is a third
  // decimal, which the database cannot hold, and is not rounded away unasked.
  const scale = 10 ** places;
  const scaled = Math.abs(n * scale);
  return (
      Math.abs(scaled - Math.round(scaled)) > Math.max(1e-6, scaled * 4e-15)
    ) ?
      bad(`has more than ${places} decimal places`)
    : ok(Math.round(n * scale) / scale);
}

const READERS = {
  text: (raw) => readText(raw, TEXT_LIMITS.text),
  long: (raw) => readText(raw, TEXT_LIMITS.long),
  money: (raw) => readDecimal(raw, DECIMAL_PLACES.money),
  decimal: (raw) => readDecimal(raw, DECIMAL_PLACES.decimal),
  qty(raw) {
    const n = toNumber(raw);
    return Number.isInteger(n) && Math.abs(n) <= MAX_QTY ?
        ok(n)
      : bad("is not a whole number");
  },
  date(raw) {
    // BUSY exports hold a real date, or text that Excel did not turn into one.
    const text = typeof raw === "number" ? fromSerial(raw) : fromDayFirst(raw);
    return text ? ok(text.slice(0, 10)) : bad("is not a date");
  },
  datetime(raw) {
    const text = typeof raw === "number" ? fromSerial(raw) : null;
    return text ? ok(text) : bad("is not a date");
  },
  bankdate(raw) {
    const iso = fromDayFirst(raw);
    return iso ? ok(iso) : bad("is not a dd/mm/yy date");
  },
};

/** { value } or { error }. "NA" and "null" count as blank except in text. */
export function readCell(raw, { kind, required }) {
  if (raw?.excelError) return bad(`has an Excel error (${raw.excelError})`);
  const textKind = kind === "text" || kind === "long";
  const blank =
    isBlank(raw) || (!textKind && BLANKS.has(String(raw).trim().toUpperCase()));
  if (blank) return required ? bad("is missing") : ok(null);
  return READERS[kind](raw);
}
