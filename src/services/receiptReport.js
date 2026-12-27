// The Receipt Check report: every paid or part paid invoice, with its
// receipts beside what the reconciliation has as paid.
import { succeeded } from "../utils/response.js";
import { currentReceipts } from "./dumps/receipts.js";
import { billKey } from "./reconciliation/build.js";
import { reconciledInvoices } from "./reconciliation/report.js";

const isPaid = (invoice) => /^(Fully|Partly) paid/.test(invoice.Status);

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
  const receipts = new Map(lines.map((l) => [l.BillNo, l.VoucherDate]));
  return {
    receipts: [...receipts].map(([no, date]) => ({ no, date })),
    account: lines[0].Account,
    amount: sum(lines, "Credit"),
    narration: distinct(lines, "Narration"),
    paid: unmatched ? null : sum(lines, "PaidInBank"),
    utr: distinct(lines, "UtrNo"),
    diff: unmatched ? null : sum(lines, "Diff"),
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
 * gap is "missing" (paid, in no receipt), "unmatched" (in a receipt, no such
 * payment) or null.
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
