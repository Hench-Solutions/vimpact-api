// Shared stock numbers, units and dates. Extra decimals are refused, not rounded.
import { realDay, viewerOffset } from "../utils/listFilters.js";

export const HIDDEN_GROUPS = new Set(["FIXED ASSET", "General"]);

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
const MAX_MONEY = 1e13;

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

export function todayIso(tz) {
  const offset = viewerOffset(tz);
  return new Date(Date.now() + offset * 60_000).toISOString().slice(0, 10);
}

export function countDate(value, tz) {
  const day = realDay(value);
  if (!day) return { error: "Choose the counting date." };
  if (day > todayIso(tz))
    return { error: "The counting date cannot be after today." };
  return { value: day };
}

function toNumber(raw) {
  if (typeof raw === "number") return raw;
  const text = String(raw ?? "")
    .trim()
    .replace(/,/g, "");
  return /^-?\d+(\.\d+)?$/.test(text) ? Number(text) : NaN;
}

function readDecimal(raw, places) {
  const n = toNumber(raw);
  if (!(Math.abs(n) < MAX_MONEY)) return { error: "is not an amount" };
  const scale = 10 ** places;
  const scaled = Math.abs(n * scale);
  if (Math.abs(scaled - Math.round(scaled)) > Math.max(1e-6, scaled * 4e-15))
    return { error: `has more than ${places} decimal places` };
  return { value: Math.round(n * scale) / scale };
}

export function readPrice(raw) {
  if (raw === "" || raw == null) return { error: "Price is required." };
  const read = readDecimal(raw, 2);
  if (read.error) return { error: `Price ${read.error}.` };
  if (read.value < 0) return { error: "Price cannot be negative." };
  return read;
}

export function readQuantity(raw, allowsDecimals) {
  if (raw === "" || raw == null) return { error: "Enter the quantity." };
  const n = toNumber(raw);
  if (!Number.isFinite(n) || n < 0)
    return { error: "Quantity cannot be negative." };
  if (n > MAX_QTY) return { error: "Quantity is too large." };
  if (!allowsDecimals) {
    if (!Number.isInteger(n))
      return { error: "This unit uses whole numbers only." };
    return { value: n };
  }
  const read = readDecimal(n, 3);
  if (read.error) return { error: `Quantity ${read.error}.` };
  return read;
}

export const lineAmount = (qty, price) => {
  const qtyMilli = Math.round(Number(qty) * 1000);
  const pricePaise = Math.round(Number(price) * 100);
  return Math.round((qtyMilli * pricePaise) / 1000) / 100;
};

export function readPcsPerCase(raw) {
  if (raw === "" || raw == null) return { value: null };
  const n = toNumber(raw);
  if (!Number.isInteger(n) || n < 1)
    return { error: "Pieces per case must be a whole number above zero." };
  return { value: n };
}

/** BUSY packaging "N CASE M PCS" plus quantity → pieces per case, or null. */
export function inferPcsPerCase(packaging, qty) {
  const match = /([-\d.,]+)\s*CASE\s+([-\d.,]+)\s*PCS/i.exec(
    String(packaging ?? ""),
  );
  if (!match || qty == null || qty === "") return null;
  const cases = Number(String(match[1]).replace(/,/g, ""));
  const extra = Number(String(match[2]).replace(/,/g, ""));
  const total = Number(qty);
  if (!cases || !Number.isFinite(extra) || !Number.isFinite(total)) return null;
  const per = (total - extra) / cases;
  if (!Number.isInteger(per) || per < 1) return null;
  return per;
}
