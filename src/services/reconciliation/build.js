// The client's reconciliation: one row per BUSY invoice, followed through the
// Flipkart IRN report, the payment report, the bank statement and the sales
// returns, with the sums and statuses of the client's own Reconciliation sheet.
import { createHash } from "node:crypto";

import { cents } from "../dumps/cells.js";

/** A bank credit lands within these days of the payment date. */
const BANK_DAYS = 2;
/** The payment partner's financing charge, kept from a day's payments with no UTR, is at most this share. */
const FINANCING_SHARE = 0.01;
/** A wait older than this is pending (IRN) or due (payment); the office can change both. */
export const DEFAULT_DAYS = { irnDays: 12, paymentDays: 7 };
/** Flipkart pays within this many days of the invoice, or the payment is missing. */
const PAYMENT_DAYS = 10;
/** IRN receipts still under way: the client counts them as waiting for the IRN. */
const RECEIVING = ["Pending Reconciliation", "Receiving In Progress"];
/** The office's day; statuses age against it, however old the files are. */
export const todayInIndia = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(
    new Date(),
  );
/** One rupee of rounding, and the gap between invoice amounts worth a look, in cents. */
const ROUNDING = 100;
const AMOUNT_GAP = 1000;
/** Payments missing from the bank are let pass up to this share of the amount due. */
const UNSEEN_SHARE = 0.11;

/** The party whose IRN and payment reports are uploaded; the others cannot be followed. */
export const TRACKED_PARTY = "Flipkart";
export const NOT_TRACKED = "Party not tracked";
/** The company behind a BUSY party name, which also carries its location. */
export function mainParty(party) {
  const name = String(party ?? "").trim();
  if (/flipkart/i.test(name)) return TRACKED_PARTY;
  return name.replace(/\s*\([^)]*\)\s*$/, "");
}

export const GROUPS = [
  ["BUSY INVOICE", "SNo"],
  ["IRN (receipt)", "IrnId"],
  ["PAYMENTS & DEBIT NOTES", "ErpId"],
  ["BANK STATEMENT", "BankAmount"],
  ["SALES RETURN", "ReturnNos"],
  ["RESULT", "Status"],
];

export const COLUMNS = [
  ["SNo", "#", "qty"],
  ["InvoiceDate", "Invoice Date", "date"],
  ["BillNo", "Vch/Bill No", "text"],
  ["AmountWithGst", "BUSY Amount + 18% GST (calc.)", "money"],
  ["Party", "Party (Particulars)", "text"],
  ["IsFlipkart", "Tracked Party?", "text"],
  ["PoNumber", "PO Number", "text"],
  ["DocketNo", "Docket No.", "text"],
  ["Transporter", "Transporter Name", "text"],
  ["BusyAmount", "BUSY Amount (excl. GST)", "money"],
  ["IrnId", "IRN ID", "text"],
  ["IrnStatus", "IRN Status", "text"],
  ["IrnDate", "IRN Created Date", "date"],
  ["Warehouse", "Warehouse", "text"],
  ["InvoiceQty", "IRN Invoice Qty", "qty"],
  ["ReceivedQty", "Received Qty", "qty"],
  ["RejectedQty", "Rejected Qty", "qty"],
  ["RejectionReason", "Rejection Reason", "text"],
  ["IrnAmount", "IRN Invoice Amount", "money"],
  ["ErpId", "Invoice ID (Erp Id)", "text"],
  ["FkInvoiceAmount", "Payment Report Invoice Amount", "money"],
  ["ReportTds", "TDS (payment report, −)", "money"],
  ["DebitNoteCount", "Debit Notes (count)", "qty"],
  ["DebitNoteAmount", "Debit Notes Amount", "money"],
  ["Settled", "Total Settled", "money"],
  ["ReportCharges", "Bank Charges (payment report)", "money"],
  ["Utrs", "UTR(s)", "text"],
  ["LastPaymentDate", "Last Payment Date", "date"],
  ["BankAmount", "Received in Bank (payment − charges)", "money"],
  ["BankDates", "Bank Credit Date(s)", "text"],
  ["BankRefs", "Bank Reference(s)", "text"],
  ["ReturnNos", "Sales Return No(s)", "text"],
  ["ReturnDates", "Sales Return Date(s)", "text"],
  ["ReturnQty", "Sales Return Qty", "decimal"],
  ["ReturnAmount", "Sales Return Amount (excl. GST)", "money"],
  ["ReturnType", "Sales Return Type", "text"],
  ["Status", "Status", "text"],
  ["ReturnWithGst", "Sales Return (incl. GST)", "money"],
  ["NetInvoice", "Net Invoice (after Sales Return)", "money"],
  ["HairCut", "Hair Cut", "money"],
  ["Charges", "Bank Charges", "money"],
  ["Tds", "TDS", "money"],
  ["SetOff", "Set-off (Debit Notes)", "money"],
  ["NetPayable", "Net Payable", "money"],
  ["Paid", "Paid (received in bank)", "money"],
  ["Outstanding", "Outstanding Balance", "money"],
  ["ToReceive", "Total to Receive", "money"],
  ["PaidNoUtr", "of which paid without UTR", "money"],
  ["Financing", "of which Credable financing charge", "money"],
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
export const last8 = (value) => {
  const digits = String(value ?? "").replace(/\D/g, "");
  return digits.length >= 8 ? digits.slice(-8) : null;
};

/** A payment is looked for by its UTR; with none, by its check. */
const bankKey = (p) => p.UtrNumber || `check ${p.CheckNumber}`;

/**
 * bankKey -> { date, line, expected } or { amountDiffers }; `probable` where
 * only the amount tells. In this order: the last 8 digits and the date; the same
 * amount; one day's other UTRs together; then each day's payments with no UTR
 * against a credit, or what the UTRs leave of one, less the financing charge.
 * Uses every payment, so the dates asked for change nothing.
 */
function matchBank(payments, bank) {
  const items = [...groupBy(payments, bankKey)].map(([key, lines]) => ({
    key,
    noUtr: !lines[0].UtrNumber,
    date: lines[0].PaymentDate,
    net: lines.reduce((total, p) => total + net(p), 0),
  }));
  const credits = bank.filter((line) => Number(line.Deposit) > 0);
  /** What a credit still holds for others; a credit nobody matched is whole. */
  const left = new Map(credits.map((l) => [l, cents(Number(l.Deposit))]));
  const used = new Set();
  const found = new Map();
  const near = (line, date) => Math.abs(days(date, line.TxnDate)) <= BANK_DAYS;
  const free = (line, date) => !used.has(line) && near(line, date);
  const gap = (line, amount) => Math.abs(left.get(line) - amount);
  const settle = (line, item, more) => {
    found.set(item.key, {
      date: line.TxnDate,
      line,
      expected: item.net,
      ...more,
    });
  };

  const withUtr = items.filter((item) => !item.noUtr);
  for (const item of withUtr) {
    const digits = last8(item.key);
    const same = credits.filter(
      (l) => digits && free(l, item.date) && last8(l.RefNo) === digits,
    );
    const line =
      same.find((l) => gap(l, item.net) <= ROUNDING) ??
      // The bank got more than the file lists: these lines are part of it.
      same.find((l) => left.get(l) > item.net);
    if (line) {
      const exact = gap(line, item.net) <= ROUNDING;
      settle(line, item, !exact && { larger: Number(line.Deposit) });
      left.set(line, left.get(line) - item.net);
      used.add(line);
    } else if (same.length) {
      used.add(same[0]);
      found.set(item.key, {
        amountDiffers: Number(same[0].Deposit),
        line: same[0],
        expected: item.net,
      });
    }
  }

  /** Two credits that both fit prove neither. */
  const only = (fits) => (fits.length === 1 ? fits[0] : null);
  const together = (group) => {
    const total = group.reduce((sum, item) => sum + item.net, 0);
    const line = only(
      credits.filter(
        (l) => free(l, group[0].date) && gap(l, total) <= ROUNDING,
      ),
    );
    if (!line) return;
    used.add(line);
    for (const item of group)
      settle(line, item, {
        probable: true,
        expected: total,
        together: group.length,
      });
  };
  const open = () => withUtr.filter((item) => !found.has(item.key));
  for (const item of open()) together([item]);
  for (const group of groupBy(open(), (item) => item.date).values())
    together(group);

  const larger = [...found.values()].filter((m) => m.larger !== undefined);
  const noUtrDays = [
    ...groupBy(
      items.filter((item) => item.noUtr),
      (item) => item.date,
    ),
  ].sort(([a], [b]) => a.localeCompare(b));
  const taken = new Set();
  for (const [date, group] of noUtrDays) {
    const total = group.reduce((sum, item) => sum + item.net, 0);
    const line = only(
      credits.filter((l) => {
        const kept = total - left.get(l);
        return (
          !taken.has(l) &&
          near(l, date) &&
          (!used.has(l) || larger.some((m) => m.line === l)) &&
          kept >= -ROUNDING &&
          kept <= total * FINANCING_SHARE
        );
      }),
    );
    if (!line) continue;
    const kept = Math.max(0, total - left.get(line));
    taken.add(line);
    used.add(line);
    // The rest of a larger credit is explained now.
    for (const match of larger) if (match.line === line) delete match.larger;
    for (const item of group)
      settle(line, item, {
        probable: true,
        expected: total,
        together: group.length,
        financing: kept / total,
      });
  }
  return found;
}

/** What an invoice settled by debit notes alone shows in place of a UTR. */
export const SET_OFF_ONLY = "No money moved (set-off)";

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
export const billOf = (invoiceNumber) =>
  invoiceNumber.replace(/^\d{8}-\d+-/, "").trim();

/**
 * One bill, however Flipkart typed its year: "VIJ/807/26-27", "VIJ/842/2026-237"
 * and "10542026-27" (no slashes) -> "VIJ/807/27", "VIJ/842/27", "VIJ/1054/27".
 */
export const billKey = (bill) => {
  const text = String(bill ?? "")
    .trim()
    .toUpperCase();
  const [, series, number, start, end] =
    /^([A-Z]+)\/(\d+)\/(\d+)[-/](\d+)$/.exec(text) ??
    /^()(\d+)(20\d\d)[-/](\d\d)$/.exec(text) ??
    [];
  if (!number) return text;
  const year = end.length === 2 ? end : (Number(start) % 100) + 1;
  return `${series || "VIJ"}/${number}/${year}`;
};

const withGst = (amount) => Math.round((amount * 118) / 100);

/** One bill's returns added up; its return vouchers, each listed once. */
function returnsOf(lines, invoiceQty) {
  if (!lines?.length) return null;
  const pieces = (list) =>
    list.reduce(
      (sum, r) => sum + Math.round(Number(r.Quantity ?? 0) * 1000),
      0,
    ) / 1000;
  const vouchers = [...groupBy(lines, (r) => r.BillNo).values()].map(
    (list) => ({ ...list[0], qty: pieces(list) }),
  );
  const qty = pieces(lines);
  // Every voucher brought the whole invoice back, even if that is twice.
  const fullyBack = vouchers.every((v) => v.qty === invoiceQty);
  const share = fullyBack ? "full qty" : `${qty} of ${invoiceQty} qty`;
  return {
    nos: vouchers.map((r) => r.BillNo).join(", "),
    dates: vouchers.map((r) => dayFirst(r.ReturnDate)).join(", "),
    qty,
    amount: sumCents(lines, "Amount"),
    type:
      vouchers.length > 1 ?
        `${vouchers.length} returns (${share})`
      : `Returned (${share})`,
  };
}

/** The status, as the client's sheet decides it. */
/** Nothing came or is to come: debit notes covered all that was paid. */
export const BY_DEBIT_NOTE = "Settled by debit note";

/** Done with nothing held back: paid in full, or covered by debit notes. */
export const isSettled = (status) =>
  status.startsWith("Fully paid") || status === BY_DEBIT_NOTE;

function statusOf({
  isTracked,
  paid,
  unseen,
  due,
  held,
  noUtr,
  setOffOnly,
  returnedWhole,
  irn,
  ages,
}) {
  if (!isTracked) return NOT_TRACKED;
  if (paid) {
    if (unseen > Math.max(ROUNDING, due * UNSEEN_SHARE))
      return "Paid, not in bank";
    if (setOffOnly && !held) return BY_DEBIT_NOTE;
    return `${held ? "Partly" : "Fully"} paid (${noUtr ? "Refer CREDABLE" : "UTR Received"})`;
  }
  // All of it came back: there is no IRN or payment left to ask Flipkart for.
  if (returnedWhole) return "Fully returned";
  if (!irn) return ages.irnLate ? "IRN Pending" : "Awaiting IRN";
  const irnStatus = real(irn.IrnStatus);
  if (irnStatus === "Completed")
    return ages.paymentLate ? "Payment Due" : "Awaiting payment";
  return !irnStatus || RECEIVING.includes(irnStatus) ?
      "Awaiting IRN"
    : `IRN ${irnStatus}`;
}

/** Settled rows are finished, unless something they came from changes. */
const isLocked = (row) => isSettled(row.Status);

/** Names everything one invoice's row is worked out from, whatever the order it was read in. */
const printOf = (...lists) =>
  createHash("sha256")
    .update(
      JSON.stringify(
        lists.map((list) => list.map((item) => JSON.stringify(item)).sort()),
      ),
    )
    .digest("base64")
    .slice(0, 16);

/**
 * Current rows of the five documents in, reconciliation rows out.
 * invoices: one per bill, oldest first. Dates are "YYYY-MM-DD".
 * Ages are counted to today.
 * saved: bill -> its earlier row. A fully paid one is returned as it was while
 * its Print, added to each paid row when saved is given, stays the same.
 * working adds each row's Working: the payments and bank lines behind its sums.
 */
export function reconcile({
  invoices,
  irns,
  payments,
  bank,
  returns = [],
  saved,
  working,
  days: limits = DEFAULT_DAYS,
  today = todayInIndia(),
}) {
  const irnByBill = groupBy(irns, (i) => billKey(i.VendorInvoiceId));
  const standard = payments.filter((p) => p.InvoiceType === "STANDARD");
  const stdByErp = groupBy(standard, (p) => real(p.ErpId));
  const stdByBill = groupBy(standard, (p) => billKey(billOf(p.InvoiceNumber)));
  // A debit note's number ends in the ERP id of the invoice it is against.
  const notes = groupBy(
    payments.filter((p) => p.InvoiceType === "CREDIT"),
    (p) => p.InvoiceNumber.split("-").at(-1),
  );
  const returnsByBill = groupBy(returns, (r) => billKey(r.SaleBillNo));
  const setOff = setOffLines(payments);
  // A debit note taken off a UTR lowers what that UTR brought in.
  const found = matchBank(
    payments.filter(
      (p) =>
        !setOff.has(p) &&
        p.PaymentAmount !== null &&
        (p.UtrNumber || (p.InvoiceType === "STANDARD" && net(p) > 0)),
    ),
    bank,
  );

  return invoices.map((invoice, index) => {
    const { BillNo: bill, InvoiceDate: date } = invoice;
    const isTracked = mainParty(invoice.Party) === TRACKED_PARTY;
    const amount = cents(Number(invoice.Amount));
    const gross = withGst(amount);
    const checks = [];
    // The newest IRN; of two made the same day, not a rejected one.
    const matches =
      !isTracked ?
        []
      : [...(irnByBill.get(billKey(bill)) ?? [])].sort(
          (a, b) =>
            String(b.IrnDate).localeCompare(String(a.IrnDate)) ||
            (a.IrnStatus === "Rejected") - (b.IrnStatus === "Rejected"),
        );
    const irn = matches[0];
    if (matches.length > 1) checks.push(`${matches.length} IRNs for this bill`);
    if (irn && irn.VendorInvoiceId !== bill)
      checks.push(`IRN report has it as ${irn.VendorInvoiceId}`);

    const lines =
      (isTracked &&
        (stdByErp.get(real(irn?.InvoiceId ?? null)) ??
          stdByBill.get(billKey(bill)))) ||
      [];
    // An approved line with no payment yet is not a settlement.
    const paid = lines.filter((p) => Number(p.PaymentAmount ?? 0) !== 0);
    // An ERP id may name two numbers, "FKIIN1_2"; a note is against either.
    const ids = unique(
      [...lines.map((p) => p.ErpId), irn?.InvoiceId]
        .filter((id) => real(id ?? null))
        .flatMap((id) => [id, ...id.split("_")]),
    );
    const debit = [
      ...new Map(
        ids
          .flatMap((id) => notes.get(id) ?? [])
          .map((n) => [n.InvoiceNumber, n]),
      ).values(),
    ];
    const billReturns = returnsByBill.get(billKey(bill)) ?? [];
    // Every payment is matched to the bank first: invoices share its credits.
    const print =
      saved && paid.length ?
        printOf(
          [invoice],
          matches,
          lines.map((p) => [p, setOff.has(p), found.get(bankKey(p))]),
          debit,
          billReturns,
        )
      : undefined;
    const before = print && saved.get(bill);
    if (before && before.Print === print && isLocked(before)) return before;

    const cash = paid.filter((p) => !setOff.has(p));
    const adjusted = paid.filter((p) => setOff.has(p));
    const seen = cash.filter((p) => found.get(bankKey(p))?.date);
    for (const p of cash) {
      const match = found.get(bankKey(p));
      const name = p.UtrNumber || `${p.PaymentAmount} paid with no UTR:`;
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
    const reportTds = lines[0]?.TdsAmount ?? null;
    const settled = sumCents(paid, "PaymentAmount");
    const due = cents(Number(fk ?? 0)) + cents(Number(reportTds ?? 0));
    const balance = due - settled;
    const debitTotal = sumCents(debit, "InvoiceAmount");
    if (fk !== null && Math.abs(cents(Number(fk)) - gross) > AMOUNT_GAP)
      checks.push("Payment report amount differs from BUSY amount + GST");

    // The client's sums. What Flipkart still holds back is the hair cut.
    const back = returnsOf(billReturns, Number(invoice.Quantity ?? 0));
    const returned = back ? withGst(back.amount) : 0;
    if (back && paid.length)
      checks.push("Returned but paid: check for a debit note");
    if (returned > gross + ROUNDING)
      checks.push("Returns are more than the invoice");
    const netInvoice = gross - returned;
    const returnedWhole = back !== null && netInvoice <= ROUNDING;
    if (
      !paid.length &&
      !returnedWhole &&
      irn?.IrnStatus === "Completed" &&
      days(date, today) > PAYMENT_DAYS
    )
      checks.push("Payment missing");
    const hairCut = paid.length && balance > ROUNDING ? balance : 0;
    const financing = Math.round(
      seen.reduce(
        (sum, p) => sum + net(p) * (found.get(bankKey(p)).financing ?? 0),
        0,
      ),
    );
    const reportCharges = paid.reduce((sum, p) => sum + charge(p), 0);
    const charges = reportCharges + financing;
    const tds = paid.length ? -cents(Number(reportTds ?? 0)) : 0;
    const setOffTotal = sumCents(adjusted, "PaymentAmount");
    const netPayable = netInvoice - hairCut - charges - tds - setOffTotal;
    const received = seen.reduce((sum, p) => sum + net(p), 0);
    const outstanding = netPayable - (received - financing);
    const noUtr = cash.filter((p) => !p.UtrNumber);

    const status = statusOf({
      isTracked,
      paid: paid.length > 0,
      unseen: sumCents(cash, "PaymentAmount") - sumCents(seen, "PaymentAmount"),
      due,
      held: hairCut > 0,
      noUtr: noUtr.length > 0,
      setOffOnly: cash.length === 0,
      returnedWhole,
      irn,
      ages: {
        irnLate: days(date, today) > limits.irnDays,
        paymentLate: irn && days(irn.IrnDate, today) > limits.paymentDays,
      },
    });
    /** Blank instead of 0, as the client's sheet leaves what does not apply. */
    const some = (value) => (value ? value / 100 : null);

    return {
      SNo: index + 1,
      InvoiceDate: date,
      BillNo: bill,
      AmountWithGst: gross / 100,
      Party: invoice.Party,
      IsFlipkart: isTracked ? "Yes" : "No",
      PoNumber: invoice.PoNumber ?? null,
      DocketNo: invoice.DocketNo ?? null,
      Transporter: invoice.Transporter ?? null,
      BusyAmount: amount / 100,
      IrnId: irn?.IrnId ?? (paid.length ? "Not in IRN report" : "No IRN yet"),
      IrnStatus: irn ? real(irn.IrnStatus ?? null) : null,
      IrnDate: irn?.IrnDate ?? null,
      Warehouse: irn ? real(irn.WarehouseName ?? null) : null,
      InvoiceQty: irn?.InvoiceQuantity ?? null,
      ReceivedQty: irn?.ReceivedQuantity ?? null,
      RejectedQty: irn?.RejectedQuantity ?? null,
      RejectionReason: irn ? real(irn.RejectionReason ?? null) : null,
      IrnAmount: irn?.InvoiceAmount ?? null,
      ErpId: real(lines[0]?.ErpId ?? irn?.InvoiceId ?? null),
      FkInvoiceAmount: fk,
      ReportTds: reportTds,
      DebitNoteCount: debit.length || null,
      DebitNoteAmount: some(debitTotal),
      Settled: paid.length ? settled / 100 : null,
      ReportCharges: paid.length ? reportCharges / 100 : null,
      Utrs:
        !paid.length ? ""
        : cash.length ?
          unique(
            cash.map((p) => p.UtrNumber || "No UTR (Credable payment)"),
          ).join(", ")
        : SET_OFF_ONLY,
      LastPaymentDate:
        paid
          .map((p) => p.PaymentDate)
          .filter(Boolean)
          .sort()
          .at(-1) ?? null,
      BankAmount: seen.length ? received / 100 : null,
      BankDates: unique(
        seen.map((p) => dayFirst(found.get(bankKey(p)).date)),
      ).join(", "),
      BankRefs: unique(seen.map((p) => found.get(bankKey(p)).line.RefNo)).join(
        ", ",
      ),
      ReturnNos: back?.nos ?? null,
      ReturnDates: back?.dates ?? null,
      ReturnQty: back?.qty ?? null,
      ReturnAmount: back ? back.amount / 100 : null,
      ReturnType: back?.type ?? null,
      Status: status,
      ReturnWithGst: some(returned),
      NetInvoice: netInvoice / 100,
      HairCut: some(hairCut),
      Charges: some(charges),
      Tds: some(tds),
      SetOff: some(setOffTotal),
      NetPayable: netPayable / 100,
      Paid: (received - financing) / 100,
      Outstanding: outstanding / 100,
      ToReceive: (outstanding + hairCut) / 100,
      PaidNoUtr: some(
        noUtr
          .filter((p) => seen.includes(p))
          .reduce((sum, p) => sum + net(p), 0),
      ),
      Financing: some(financing),
      Checks: unique(checks).join("; "),
      ...(print && { Print: print }),
      ...(working && {
        Working: {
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
}
