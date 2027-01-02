// The Receipt Check report: every paid or part paid invoice, with its
// receipts beside what the reconciliation has as paid. One settled by debit
// notes alone, and in no receipt, is left out: no money is due a receipt.
import { succeeded } from "../utils/response.js";
import { currentReceipts } from "./dumps/receipts.js";
import { billKey, isSettled, SET_OFF_ONLY } from "./reconciliation/build.js";
import { reconciledInvoices } from "./reconciliation/report.js";

const isPaid = ({ Status }) =>
  isSettled(Status) || Status.startsWith("Partly paid");

/** Money booked to an account; a voucher's bank and rounding lines are not. */
const isReceived = (line) =>
  Number(line.Credit) > 0 && !/^rounded off$/i.test(line.Account);

const byInvoice = (a, b) =>
  a.invoiceDate.localeCompare(b.invoiceDate) ||
  a.invoiceNo.localeCompare(b.invoiceNo, "en", { numeric: true });

/** Rupees, added in paise. */
const sum = (lines, name) =>
  lines.reduce((total, line) => total + Math.round(line[name] * 100), 0) / 100;

const distinct = (lines, name) =>
  [...new Set(lines.map((line) => line[name]).filter(Boolean))].join(", ") ||
  null;

/** What the receipts of one invoice say; null for one that is in none. */
function recorded(lines) {
  if (!lines) return null;
  const unmatched = lines.some((line) => line.PaidInBank === null);
  // What was paid against each line: its match, else the nearest payment.
  const against = lines.map((line) => ({
    paid: line.PaidInBank ?? line.Closest ?? null,
    utr: line.UtrNo ?? line.ClosestUtr ?? null,
  }));
  const known = against.every((line) => line.paid !== null);
  const paid = known ? sum(against, "paid") : null;
  const amount = sum(lines, "Credit");
  const receipts = new Map(lines.map((l) => [l.BillNo, l.VoucherDate]));
  return {
    receipts: [...receipts].map(([no, date]) => ({ no, date })),
    account: lines[0].Account,
    amount,
    narration: distinct(lines, "Narration"),
    paid,
    utr: distinct(against, "utr"),
    diff:
      known ? (Math.round(amount * 100) - Math.round(paid * 100)) / 100 : null,
    gap: unmatched ? "unmatched" : null,
  };
}

const missed = (invoice) => ({
  receipts: [],
  account: invoice.Party,
  amount: null,
  narration: "Missed in receipt",
  paid: invoice.Settled,
  utr: invoice.Utrs,
  diff: -invoice.Settled,
  gap: "missing",
});

/**
 * gap is "missing" (paid, in no receipt), "unmatched" (in a receipt, no payment
 * of that amount) or null.
 * shortcut: every row is sent at once; page here when a reply nears 4.5 MB.
 */
export async function receiptReport() {
  const [lines, reconciled] = await Promise.all([
    currentReceipts(),
    reconciledInvoices(),
  ]);
  if (!lines.length) return succeeded({ items: [], receiptsUpTo: null });
  const byBill = Map.groupBy(lines.filter(isReceived), (line) =>
    billKey(line.InvoiceNo),
  );
  return succeeded({
    items: reconciled
      .filter(isPaid)
      .filter(
        (invoice) =>
          invoice.Utrs !== SET_OFF_ONLY || byBill.has(billKey(invoice.BillNo)),
      )
      .map((invoice) => ({
        invoiceNo: invoice.BillNo,
        invoiceDate: invoice.InvoiceDate,
        settled: invoice.Settled,
        ...(recorded(byBill.get(billKey(invoice.BillNo))) ?? missed(invoice)),
      }))
      .sort(byInvoice),
    receiptsUpTo: lines.at(-1).VoucherDate,
  });
}
