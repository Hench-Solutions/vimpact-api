// Shared stock numbers, units and dates. Extra decimals are refused, not rounded.
import { realDay, viewerOffset } from "../utils/listFilters.js";

const UNIT_ALIASES = {
  KG: "KG",
  KGS: "KG",
  "KGS.": "KG",
  G: "G",
  GMS: "G",
  "GMS.": "G",
  LTR: "LTR",
  L: "LTR",
  LITRE: "LTR",
  LITER: "LTR",
  ML: "ML",
  PCS: "PCS",
  PC: "PCS",
  MTRS: "MTRS",
  MTR: "MTRS",
  M: "MTRS",
  METRE: "MTRS",
  METER: "MTRS",
};

const MAX_QTY = 2_000_000_000;

export const bit = (value) => value === true || value === 1 || value === "1";

export const trim = (value, limit) => {
  const text = String(value ?? "").trim();
  if (!text) return { error: "is required" };
  if (text.length > limit)
    return { error: `is longer than ${limit} characters` };
  return { value: text };
};

export function canonicalUnit(raw) {
  const key = String(raw ?? "")
    .trim()
    .replace(/\s+/g, "")
    .toUpperCase();
  return UNIT_ALIASES[key] ?? null;
}

function todayIso(tz) {
  const offset = viewerOffset(tz);
  return new Date(Date.now() + offset * 60_000).toISOString().slice(0, 10);
}

export function countDate(value, tz) {
  const day = realDay(value);
  if (!day) return { error: "Choose the date." };
  if (day > todayIso(tz)) return { error: "The date cannot be after today." };
  return { value: day };
}

// Commas only group digits, as 1,234,567 or 12,34,567: "1,5" is not 15.
const NUMBER = /^-?(\d+|\d{1,3}(,\d{2,3})*,\d{3})(\.\d+)?$/;

function toNumber(raw) {
  if (typeof raw === "number") return raw;
  const text = String(raw ?? "").trim();
  return NUMBER.test(text) ? Number(text.replace(/,/g, "")) : NaN;
}

export function readQuantity(raw, allowsDecimals) {
  if (raw === "" || raw == null) return { error: "Enter the quantity." };
  const n = toNumber(raw);
  if (!Number.isFinite(n)) return { error: "Enter the quantity as a number." };
  if (n < 0) return { error: "Quantity cannot be negative." };
  if (n > MAX_QTY) return { error: "Quantity is too large." };
  if (!allowsDecimals) {
    if (!Number.isInteger(n))
      return { error: "This unit uses whole numbers only." };
    return { value: n };
  }
  const scaled = n * 1000;
  if (Math.abs(scaled - Math.round(scaled)) > Math.max(1e-6, scaled * 4e-15))
    return { error: "Quantity has more than 3 decimal places." };
  return { value: Math.round(scaled) / 1000 };
}
