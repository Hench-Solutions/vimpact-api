// The Missing Receipt & Gaps report: each invoice's receipts beside what the
// reconciliation has as paid, and the paid invoices no receipt names.
import { succeeded } from "../utils/response.js";
import { currentReceipts } from "./dumps/receipts.js";
import { billKey } from "./reconciliation/build.js";
import { reconciledInvoices } from "./reconciliation/report.js";

/** Money booked to an account; a voucher's bank and rounding lines are not. */
const isReceived = (line) =>
  Number(line.Credit) > 0 && !/^rounded off$/i.test(line.Account);

const isPaid = (invoice) => /^(Fully|Partly) paid/.test(invoice?.Status);

/** With no invoice date known, the receipt's own date places the line. */
const dateOf = (item) => item.invoiceDate ?? item.receiptDate;

/** By date, then invoice number; one invoice's lines stay as receipts came. */
const byInvoice = (a, b) =>
  dateOf(a).localeCompare(dateOf(b)) ||
  (a.invoiceNo ?? "").localeCompare(b.invoiceNo ?? "", "en", { numeric: true });

/**
 * gap is "missing" (paid, in no receipt), "unmatched" (in a receipt, no such
 * payment) or null.
 * shortcut: every line is sent at once; page here when a reply nears 4.5 MB.
 */
export async function receiptReport() {
  const [lines, reconciled] = await Promise.all([
    currentReceipts(),
    reconciledInvoices(),
  ]);
  if (!lines.length) return succeeded({ items: [], receiptsUpTo: null });
  const invoices = new Map(reconciled.map((row) => [billKey(row.BillNo), row]));
  const received = lines.filter(isReceived);
  const recorded = new Set(received.map((line) => billKey(line.InvoiceNo)));

  const booked = received.map((line) => {
    const invoice = invoices.get(billKey(line.InvoiceNo));
    return {
      id: line.RowId,
      invoiceNo: line.InvoiceNo,
      invoiceDate: invoice?.InvoiceDate ?? line.InvoiceDate,
      receiptNo: line.BillNo,
      receiptDate: line.VoucherDate,
      account: line.Account,
      amount: line.Credit,
      narration: line.Narration,
      paid: line.PaidInBank,
      utr: line.UtrNo,
      diff: line.Diff,
      gap: line.PaidInBank === null ? "unmatched" : null,
      settled: invoice?.Settled ?? null,
    };
  });
  const missing = [...invoices]
    .filter(([key, invoice]) => isPaid(invoice) && !recorded.has(key))
    .map(([, invoice]) => ({
      id: invoice.BillNo,
      invoiceNo: invoice.BillNo,
      invoiceDate: invoice.InvoiceDate,
      receiptNo: null,
      receiptDate: null,
      account: invoice.Party,
      amount: null,
      narration: "Missed in receipt",
      paid: invoice.Settled,
      utr: invoice.Utrs,
      diff: -invoice.Settled,
      gap: "missing",
      settled: invoice.Settled,
    }));
  return succeeded({
    items: [...booked, ...missing].sort(byInvoice),
    receiptsUpTo: lines.at(-1).VoucherDate,
  });
}
