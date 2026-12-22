// The client's reconciliation: one row per BUSY invoice, followed through the
// Flipkart IRN report, the payment report and the bank statement, as the
// client's "Flipkart Reconciliation Logic" document sets out.
import { cents } from "../dumps/cells.js";

/** A bank credit lands within these days of the payment date. */
const BANK_DAYS = 2;
/** A credit matched without a reference may differ by this share. */
const PROBABLE_SHARE = 0.01;
/** A wait older than this is pending (IRN) or due (payment); the office can change both. */
export const DEFAULT_DAYS = { irnDays: 7, paymentDays: 7 };
/** Flipkart pays within this many days of the invoice, or the payment is missing. */
const PAYMENT_DAYS = 10;
/** IRN receipts the client counts as received: what is left is the payment. */
const RECEIVED = [
  "Completed",
  "Pending Reconciliation",
  "Receiving In Progress",
];
/** The office's day; statuses age against it, however old the files are. */
export const todayInIndia = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(
    new Date(),
  );
/** One rupee of rounding, and the gap between invoice amounts worth a look, in cents. */
const ROUNDING = 100;
/** The payment partner holds back up to this share until Flipkart confirms delivery; still fully paid. */
const HELD_SHARE = 0.11;
const AMOUNT_GAP = 1000;

export const GROUPS = [
  ["BUSY INVOICE", "SNo"],
  ["FLIPKART IRN (receipt)", "IrnId"],
  ["FLIPKART PAYMENTS & DEBIT NOTES", "FkInvoiceAmount"],
  ["BANK STATEMENT", "BankAmount"],
  ["RESULT", "Status"],
];

export const COLUMNS = [
  ["SNo", "S. No.", "qty"],
  ["InvoiceDate", "Invoice Date", "date"],
  ["BillNo", "Vch/Bill No", "text"],
  ["Party", "Party (Particulars)", "text"],
  ["BusyAmount", "BUSY Amount (excl. GST)", "money"],
  ["AmountWithGst", "BUSY Amount + 18% GST (calc.)", "money"],
  ["IrnId", "IRN ID", "text"],
  ["IrnDate", "IRN Created Date", "date"],
  ["InvoiceQty", "FK Invoice Qty", "qty"],
  ["ReceivedQty", "Received Qty", "qty"],
  ["RejectedQty", "Rejected Qty", "qty"],
  ["RejectionReason", "Rejection Reason", "text"],
  ["IrnAmount", "IRN Invoice Amount", "money"],
  ["FkInvoiceAmount", "FK Invoice Amount", "money"],
  ["Tds", "TDS", "money"],
  ["DebitNoteCount", "Debit Notes (count)", "qty"],
  ["DebitNoteAmount", "Debit Notes Amount", "money"],
  ["Settled", "Total Settled", "money"],
  ["BankCharges", "Bank Charges", "money"],
  ["Utrs", "UTR(s)", "text"],
  ["BankAmount", "Received in Bank (payment − charges)", "money"],
  ["BankDates", "Bank Credit Date(s)", "text"],
  ["Status", "Overall Status", "text"],
  ["SetOff", "Set-off (no money moved)", "money"],
  ["Balance", "Balance", "money"],
  ["NetBalance", "Net after Debit Notes", "money"],
  ["Checks", "Checks", "text"],
].map(([name, heading, kind]) => ({ name, heading, kind }));

/** Text columns keep the report's "NA" and "null"; the reconciliation shows blank. */
const real = (value) =>
  value === null || /^(na|null)?$/i.test(String(value).trim()) ? null : value;

const sumCents = (rows, name) =>
  rows.reduce((total, row) => total + cents(Number(row[name] ?? 0)), 0);

const days = (from, to) => (Date.parse(to) - Date.parse(from)) / 86_400_000;
const dayFirst = (day) => day.split("-").reverse().join("-");
const unique = (values) => [...new Set(values)];

function groupBy(rows, keyOf) {
  const groups = new Map();
  for (const row of rows) {
    const key = keyOf(row);
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return groups;
}

const charge = (p) => Math.abs(cents(Number(p.BankCharges ?? 0)));
const net = (p) => cents(Number(p.PaymentAmount)) - charge(p);

/** Banks rewrite Flipkart's reference, but keep the last 8 digits. */
const last8 = (value) => {
  const digits = String(value ?? "").replace(/\D/g, "");
  return digits.length >= 8 ? digits.slice(-8) : null;
};

/** A payment is looked for by its UTR; with none, by its check. */
const bankKey = (p) => p.UtrNumber || `check ${p.CheckNumber}`;

/**
 * bankKey -> { date, probable } or { amountDiffers }. First by the last 8 digits,
 * the date and the amount together. What is left carries no usable reference:
 * one day's unmatched payments are added up against one unused credit, those
 * with a UTR first, then those without.
 * Uses every payment, so the dates asked for change nothing.
 */
function matchBank(payments, bank) {
  const utrs = [...groupBy(payments, bankKey)].map(([utr, lines]) => ({
    utr,
    noUtr: !lines[0].UtrNumber,
    date: lines[0].PaymentDate,
    net: lines.reduce((total, p) => total + net(p), 0),
  }));
  const credits = bank.filter((line) => Number(line.Deposit) > 0);
  const used = new Set();
  const found = new Map();
  const free = (line, date) =>
    !used.has(line) && Math.abs(days(date, line.TxnDate)) <= BANK_DAYS;
  const gap = (line, amount) => Math.abs(cents(Number(line.Deposit)) - amount);

  for (const item of utrs) {
    const digits = last8(item.utr);
    const same = credits.filter(
      (l) => digits && free(l, item.date) && last8(l.RefNo) === digits,
    );
    const exact = same.find((l) => gap(l, item.net) <= ROUNDING);
    // The bank got more than the file lists: these lines are part of it.
    const line = exact ?? same.find((l) => cents(Number(l.Deposit)) > item.net);
    if (line) {
      used.add(line);
      found.set(item.utr, {
        date: line.TxnDate,
        ...(!exact && { larger: Number(line.Deposit) }),
        line,
        expected: item.net,
      });
    } else if (same.length) {
      used.add(same[0]);
      found.set(item.utr, {
        amountDiffers: Number(same[0].Deposit),
        line: same[0],
        expected: item.net,
      });
    }
  }
  const open = utrs.filter((item) => !found.has(item.utr));
  const byDay = [false, true].flatMap((noUtr) => [
    ...groupBy(
      open.filter((item) => item.noUtr === noUtr),
      (item) => item.date,
    ),
  ]);
  for (const [date, items] of byDay) {
    const total = items.reduce((sum, item) => sum + item.net, 0);
    const fits = credits.filter(
      (l) => free(l, date) && gap(l, total) <= total * PROBABLE_SHARE,
    );
    // Two credits that both fit prove neither.
    if (fits.length !== 1) continue;
    used.add(fits[0]);
    for (const item of items)
      found.set(item.utr, {
        date: fits[0].TxnDate,
        probable: true,
        line: fits[0],
        expected: total,
        together: items.length,
      });
  }
  return found;
}

/**
 * Payment lines adjusted against debit notes: a check with no UTR whose lines
 * add to nothing moved no money.
 */
function setOffLines(payments) {
  const lines = new Set();
  for (const check of groupBy(payments, (p) => p.CheckNumber).values())
    if (
      check.every((p) => !p.UtrNumber) &&
      check.some((p) => p.InvoiceType === "CREDIT") &&
      Math.abs(sumCents(check, "PaymentAmount")) < ROUNDING
    )
      for (const p of check) if (p.InvoiceType !== "CREDIT") lines.add(p);
  return lines;
}

/** How one payment line stands against the bank statement, for the working. */
function bankView(p, setOff, match) {
  if (setOff.has(p)) return { result: "Set-off: no money moved" };
  if (!match)
    return {
      result:
        p.UtrNumber ?
          "Not found in the bank statement"
        : "No UTR, and no bank credit fits its amount",
    };
  const { line, expected, together } = match;
  return {
    result:
      match.amountDiffers !== undefined ? "Found, but the amount differs"
      : match.larger !== undefined ? "Found, in a larger credit"
      : match.probable ? "Probable match, by amount only"
      : "Matched",
    date: line.TxnDate,
    reference: line.RefNo,
    credited: Number(line.Deposit),
    expected: expected / 100,
    together: together ?? 1,
  };
}

/** "20261001-2900447-VIJ/1125/2026-27" -> "VIJ/1125/2026-27". */
const billOf = (invoiceNumber) =>
  invoiceNumber.replace(/^\d{8}-\d+-/, "").trim();

/** "VIJ/1285/2025-27" and "VIJ/1285/2026-27" -> "VIJ/1285/27". */
const billKey = (bill) =>
  String(bill ?? "")
    .trim()
    .toUpperCase()
    .replace(/\/\d{4}-(\d{2})$/, "/$1");

/**
 * Current rows of the four documents in, reconciliation rows out.
 * invoices: one per bill, oldest first. Dates are "YYYY-MM-DD".
 * Returns { asOf, rows }; asOf is the newest IRN date. Ages are counted to today.
 * working adds each row's Working: the sums and bank lines behind its status.
 */
export function reconcile({
  invoices,
  irns,
  payments,
  bank,
  working,
  days: limits = DEFAULT_DAYS,
  today = todayInIndia(),
}) {
  const asOf = irns.reduce(
    (latest, i) => (i.IrnDate > latest ? i.IrnDate : latest),
    "",
  );
  const irnByBill = groupBy(irns, (i) => billKey(i.VendorInvoiceId));
  const standard = payments.filter((p) => p.InvoiceType === "STANDARD");
  const stdByErp = groupBy(standard, (p) => real(p.ErpId));
  const stdByBill = groupBy(standard, (p) => billKey(billOf(p.InvoiceNumber)));
  // A debit note's number ends in the ERP id of the invoice it is against.
  const notes = groupBy(
    payments.filter((p) => p.InvoiceType === "CREDIT"),
    (p) => p.InvoiceNumber.split("-").at(-1),
  );
  const setOff = setOffLines(payments);
  const found = matchBank(
    standard.filter(
      (p) =>
        !setOff.has(p) &&
        p.PaymentAmount !== null &&
        (p.UtrNumber || net(p) > 0),
    ),
    bank,
  );

  const rows = invoices.map((invoice, index) => {
    const { BillNo: bill, InvoiceDate: date } = invoice;
    const amount = cents(Number(invoice.Amount));
    const withGst = Math.round(amount * 1.18);
    const checks = [];
    // The bill as typed first, then with the year mistyped.
    const matches = [...(irnByBill.get(billKey(bill)) ?? [])].sort(
      (a, b) =>
        (b.VendorInvoiceId === bill) - (a.VendorInvoiceId === bill) ||
        String(b.IrnDate).localeCompare(String(a.IrnDate)) ||
        (a.IrnStatus === "Rejected") - (b.IrnStatus === "Rejected"),
    );
    const irn = matches[0];
    if (matches.length > 1) checks.push(`${matches.length} IRNs for this bill`);
    if (irn && irn.VendorInvoiceId !== bill)
      checks.push(`IRN report has it as ${irn.VendorInvoiceId}`);

    const lines =
      stdByErp.get(real(irn?.InvoiceId)) ?? stdByBill.get(billKey(bill)) ?? [];
    // An approved line with no payment yet is not a settlement.
    const paid = lines.filter((p) => Number(p.PaymentAmount ?? 0) !== 0);
    const ids = unique(
      [...lines.map((p) => p.ErpId), irn?.InvoiceId].filter(real),
    );
    const debit = [
      ...new Map(
        ids
          .flatMap((id) => notes.get(id) ?? [])
          .map((n) => [n.InvoiceNumber, n]),
      ).values(),
    ];
    const cash = paid.filter((p) => !setOff.has(p));
    const adjusted = paid.filter((p) => setOff.has(p));
    const seen = cash.filter((p) => found.get(bankKey(p))?.date);
    for (const p of cash) {
      const match = found.get(bankKey(p));
      const name = p.UtrNumber || `${p.PaymentAmount} paid with no UTR;`;
      if (!match)
        checks.push(
          p.UtrNumber ?
            `${name} not found in bank`
          : `${name} not seen in bank`,
        );
      else if (match.amountDiffers)
        checks.push(
          `${p.UtrNumber} is in bank with a different amount (${match.amountDiffers})`,
        );
      else if (match.larger !== undefined)
        checks.push(
          `${p.UtrNumber} is in bank with a larger amount (${match.larger})`,
        );
      else if (match.probable)
        checks.push(`${name} probable bank match (by amount only)`);
    }

    const fk = lines[0]?.InvoiceAmount ?? null;
    const tds = lines[0]?.TdsAmount ?? null;
    const settled = sumCents(paid, "PaymentAmount");
    const due = cents(Number(fk ?? 0)) + cents(Number(tds ?? 0));
    const balance = due - settled;
    const held = Math.max(ROUNDING, due * HELD_SHARE);
    // What the bank shows, plus what was adjusted without money moving.
    const confirmed = sumCents([...seen, ...adjusted], "PaymentAmount");
    const debitTotal = sumCents(debit, "InvoiceAmount");
    if (fk !== null && Math.abs(cents(Number(fk)) - withGst) > AMOUNT_GAP)
      checks.push("Flipkart amount differs from BUSY amount + GST");
    if (
      !paid.length &&
      irn?.IrnStatus === "Completed" &&
      days(date, today) > PAYMENT_DAYS
    )
      checks.push("Payment missing");
    const irnStatus = real(irn?.IrnStatus ?? null);
    if (
      !paid.length &&
      RECEIVED.includes(irnStatus) &&
      irnStatus !== "Completed"
    )
      checks.push(`IRN report says ${irnStatus}`);
    const status =
      paid.length ?
        balance > held ? "Partly paid"
        : due - confirmed > held ? "Paid, not in bank"
        : "Fully paid"
      : irn ?
        irnStatus && !RECEIVED.includes(irnStatus) ? `IRN ${irnStatus}`
        : days(irn.IrnDate, today) > limits.paymentDays ? "Payment Due"
        : "Awaiting payment"
      : days(date, today) > limits.irnDays ? "IRN Pending"
      : "Awaiting IRN";

    return {
      SNo: index + 1,
      InvoiceDate: date,
      BillNo: bill,
      Party: invoice.Party,
      BusyAmount: amount / 100,
      AmountWithGst: withGst / 100,
      IrnId: irn?.IrnId ?? null,
      IrnDate: irn?.IrnDate ?? null,
      InvoiceQty: irn?.InvoiceQuantity ?? null,
      ReceivedQty: irn?.ReceivedQuantity ?? null,
      RejectedQty: irn?.RejectedQuantity ?? null,
      RejectionReason: irn ? real(irn.RejectionReason) : null,
      IrnAmount: irn?.InvoiceAmount ?? null,
      FkInvoiceAmount: fk,
      Tds: tds,
      DebitNoteCount: debit.length || null,
      DebitNoteAmount: debit.length ? debitTotal / 100 : null,
      Settled: paid.length ? settled / 100 : null,
      BankCharges:
        paid.length ? paid.reduce((t, p) => t + charge(p), 0) / 100 : null,
      Utrs: unique(paid.map((p) => p.UtrNumber).filter(Boolean)).join(", "),
      BankAmount:
        seen.length ? seen.reduce((t, p) => t + net(p), 0) / 100 : null,
      BankDates: unique(
        seen.map((p) => dayFirst(found.get(bankKey(p)).date)),
      ).join(", "),
      Status: status,
      SetOff:
        adjusted.length ? sumCents(adjusted, "PaymentAmount") / 100 : null,
      Balance: paid.length ? balance / 100 : null,
      NetBalance: paid.length ? (balance + debitTotal) / 100 : null,
      Checks: unique(checks).join("; "),
      ...(working && {
        Working: {
          due: due / 100,
          settled: settled / 100,
          balance: balance / 100,
          payments: paid.map((p) => ({
            invoiceNumber: p.InvoiceNumber,
            date: p.PaymentDate,
            utr: p.UtrNumber || null,
            amount: Number(p.PaymentAmount),
            charges: charge(p) / 100,
            received: net(p) / 100,
            kind: setOff.has(p) ? "Set-off" : "Cash",
            bank: bankView(p, setOff, found.get(bankKey(p))),
          })),
          debitNotes: debit.map((n) => ({
            number: n.InvoiceNumber,
            amount: Number(n.InvoiceAmount),
          })),
        },
      }),
    };
  });
  return { asOf: asOf || null, rows };
}
