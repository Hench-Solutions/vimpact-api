// BUSY's receipt vouchers ask what the bank really got: each invoice line is
// matched to the Flipkart payment report, each bank line to the statement.
// Worked out when viewed, so a newer file fills more lines; nothing is saved.
import { gunzipSync } from "node:zlib";

import { query, queryFirst } from "../../db/index.js";
import { billKey, billOf, last8 } from "../reconciliation/build.js";
import { cents } from "./cells.js";

/** A receipt is booked in whole rupees; the payment has paise. */
const ROUNDING = 100;
/** A voucher may be dated a little off the day the bank got the money. */
const BANK_DAYS = 3;

const days = (a, b) => Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;

const filled = (book, paid, utr) => ({
  PaidInBank: paid / 100,
  UtrNo: utr,
  Diff: (book - paid) / 100,
});

/** Deposit lines of the voucher sheet, each to one statement deposit. */
function matchBankLines(lines, deposits, found, used) {
  // Same-day deposits are given out first, so a nearby one cannot take them.
  for (const within of [0, BANK_DAYS]) {
    for (const row of lines) {
      if (found.has(row.RowId)) continue;
      const book = cents(Number(row.Debit));
      const fits = deposits.filter(
        (d) =>
          !used.has(d) &&
          cents(Number(d.Deposit)) === book &&
          days(d.TxnDate, row.VoucherDate) <= within,
      );
      // Off the day, two equal deposits cannot be told apart.
      if (!fits.length || (within && fits.length > 1)) continue;
      used.add(fits[0]);
      found.set(row.RowId, filled(book, book, fits[0].RefNo || null));
    }
  }
}

/**
 * The payment for one invoice line: the closest amount, preferring the one with
 * the bank's reference. Nothing when two that differ are equally good.
 */
function paymentFor(payments, book, bankRef) {
  const gap = (p) => Math.abs(cents(Number(p.PaymentAmount)) - book);
  let fits = payments.filter((p) => gap(p) <= ROUNDING);
  const same = fits.filter((p) => bankRef && last8(p.UtrNumber) === bankRef);
  if (same.length) fits = same;
  const closest = Math.min(...fits.map(gap));
  const [best, ...others] = fits.filter((p) => gap(p) === closest);
  return others.some((p) => p.UtrNumber !== best.UtrNumber) ? null : best;
}

/** A payment further off than this share of a receipt line is some other one. */
const NEAR = 0.05;

/**
 * For the lines no one payment fits: two payments that add up to the line, else
 * on it as Closest the nearest payment, so the gap can be shown. Only the
 * Receipt Check uses this; the filled Excel stays with exact matches.
 */
function explainRest(lines, payments, found, used) {
  const paid = (p) => cents(Number(p.PaymentAmount));
  const rest = lines
    .filter((row) => !found.has(row.RowId) && row.InvoiceNo)
    .filter((row) => Number(row.Credit) > 0)
    .map((row) => ({
      row,
      book: cents(Number(row.Credit)),
      free: () =>
        payments.filter(
          (p) =>
            !used.has(p) &&
            billKey(billOf(p.InvoiceNumber)) === billKey(row.InvoiceNo),
        ),
    }));
  // Sums first, so a nearest pick cannot take a part of one.
  for (const { row, book, free } of rest) {
    const list = free();
    const pair = list
      .flatMap((a, i) => list.slice(i + 1).map((b) => [a, b]))
      .find(([a, b]) => Math.abs(paid(a) + paid(b) - book) <= ROUNDING);
    if (!pair) continue;
    pair.forEach((p) => used.add(p));
    const utrs = [...new Set(pair.map((p) => p.UtrNumber).filter(Boolean))];
    found.set(
      row.RowId,
      filled(book, paid(pair[0]) + paid(pair[1]), utrs.join(", ") || null),
    );
  }
  for (const { row, book, free } of rest) {
    if (found.has(row.RowId)) continue;
    const [best] = free().sort(
      (a, b) => Math.abs(paid(a) - book) - Math.abs(paid(b) - book),
    );
    if (!best || Math.abs(paid(best) - book) > book * NEAR) continue;
    used.add(best);
    row.Closest = paid(best) / 100;
    row.ClosestUtr = best.UtrNumber || null;
  }
}

/**
 * Map of RowId to the three columns, for these lines in file order.
 * A payment or a deposit is given to one line only.
 */
function matchReceipts(rows, payments, deposits, used = new Set()) {
  const found = new Map();
  const byBill = new Map();
  for (const p of payments) {
    const key = billKey(billOf(p.InvoiceNumber));
    if (!byBill.has(key)) byBill.set(key, []);
    byBill.get(key).push(p);
  }
  const vouchers = new Map();
  for (const row of rows) {
    if (!vouchers.has(row.BillNo))
      vouchers.set(row.BillNo, { bank: [], others: [] });
    const voucher = vouchers.get(row.BillNo);
    if (/bank\s+a\/c/i.test(row.Account) && Number(row.Debit) > 0)
      voucher.bank.push(row);
    else if (Number(row.Credit) > 0 && !/^rounded off$/i.test(row.Account))
      voucher.others.push(row);
  }
  matchBankLines(
    [...vouchers.values()].flatMap((v) => v.bank),
    deposits,
    found,
    used,
  );
  for (const { bank, others } of vouchers.values()) {
    const deposit = bank.length === 1 ? found.get(bank[0].RowId) : undefined;
    for (const row of others) {
      const book = cents(Number(row.Credit));
      const best =
        row.InvoiceNo &&
        paymentFor(
          (byBill.get(billKey(row.InvoiceNo)) ?? []).filter(
            (p) => !used.has(p),
          ),
          book,
          last8(deposit?.UtrNo),
        );
      if (best) {
        used.add(best);
        found.set(
          row.RowId,
          filled(
            book,
            cents(Number(best.PaymentAmount)),
            best.UtrNumber || null,
          ),
        );
      } else if (
        // A voucher with one line: what the bank got is what that line got.
        others.length === 1 &&
        deposit &&
        Math.abs(cents(deposit.PaidInBank) - book) <= ROUNDING
      )
        found.set(
          row.RowId,
          filled(book, cents(deposit.PaidInBank), deposit.UtrNo),
        );
    }
  }
  return found;
}

/** Current rows of uploads that are not deleted and fully saved. */
const CURRENT = `IsActive = 1 AND DumpId IN (SELECT DumpId FROM dbo.TrnDump WHERE IsActive = 1 AND Status = 'completed')`;

const recordset = async (text, params) =>
  (await query(text, params)).recordset || [];

/** Thousands of rows cross the network compressed; SQL Server's text is UTF-16. */
async function packed(text, params) {
  const row = await queryFirst(
    `SELECT COMPRESS((${text} FOR JSON PATH, INCLUDE_NULL_VALUES)) AS Data`,
    params,
  );
  return row?.Data ? JSON.parse(gunzipSync(row.Data).toString("utf16le")) : [];
}

const COLUMNS = `RowId, DumpId, BillNo, CONVERT(varchar(10), VoucherDate, 23) AS VoucherDate,
         InvoiceNo, Account, Debit, Credit, Narration`;
const BLANK = { PaidInBank: null, UtrNo: null, Diff: null };

/** The payments and the bank deposits the lines are matched to, in a fixed order. */
export const loadPaid = () =>
  Promise.all([
    packed(
      `SELECT InvoiceNumber, PaymentAmount, UtrNumber FROM dbo.TrnDumpPayoutRow
       WHERE ${CURRENT} AND InvoiceType <> 'CREDIT' AND PaymentAmount > 0 ORDER BY DumpId, RowId`,
    ),
    recordset(
      `SELECT CONVERT(varchar(10), TxnDate, 23) AS TxnDate, RefNo, Deposit
       FROM dbo.TrnDumpBankRow WHERE ${CURRENT} AND Deposit > 0 ORDER BY DumpId, RowId`,
    ),
  ]);

/** Fills the three columns of these receipt lines, in place. */
export async function fillReceipts(items) {
  const ids = [...new Set(items.map((item) => item.DumpId))];
  if (!ids.length) return;
  const [rows, [payments, deposits]] = await Promise.all([
    // Every line of their uploads: who takes a payment depends on those before.
    packed(
      `SELECT ${COLUMNS} FROM dbo.TrnDumpReceiptRow
       WHERE DumpId IN (${ids.map((_, i) => `@Id${i}`).join(", ")})
       ORDER BY RowId`,
      Object.fromEntries(ids.map((id, i) => [`Id${i}`, id])),
    ),
    loadPaid(),
  ]);
  fillFrom(items, rows, ids, [payments, deposits]);
}

/** The same, from every line of the uploads `ids` in file order. */
export function fillFrom(items, rows, ids, [payments, deposits]) {
  const found = new Map(
    ids.flatMap((id) => [
      ...matchReceipts(
        rows.filter((row) => row.DumpId === id),
        payments,
        deposits,
      ),
    ]),
  );
  // The driver gives a bigint as text and JSON as a number.
  const byId = new Map([...found].map(([id, cells]) => [String(id), cells]));
  for (const item of items)
    Object.assign(item, byId.get(String(item.RowId)) ?? BLANK);
}

/** Every live receipt line, oldest first, filled as if all were one upload. */
export async function currentReceipts() {
  const [rows, [payments, deposits]] = await Promise.all([
    packed(
      `SELECT ${COLUMNS} FROM dbo.TrnDumpReceiptRow
       WHERE ${CURRENT} ORDER BY VoucherDate, RowId`,
    ),
    loadPaid(),
  ]);
  const used = new Set();
  const found = matchReceipts(rows, payments, deposits, used);
  explainRest(rows, payments, found, used);
  return rows.map((row) => ({ ...row, ...(found.get(row.RowId) ?? BLANK) }));
}
