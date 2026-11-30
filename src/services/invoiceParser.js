// Where an invoice number is announced, most trustworthy first. A bare "invoice"
// is not enough: "TAX INVOICE" is a heading, followed by the seller's address.
const InvoiceNoLabels = [
  /\b(?:invoice|inv\.?)\s*(?:no\b\.?|number\b|num\b\.?|#)/gi,
  // "e-Way Bill No." belongs to the transport document, not the invoice.
  /(?<!way[\s-]*)\bbill\s*(?:no\b\.?|number\b|#)/gi,
  /\b(?:invoice|bill)\s*[:#]/gi,
  /\binvoice[ \t]+(?=[A-Za-z0-9/-]*\d)/gi,
];
const LOOK_AHEAD = 120; // characters after a label that may hold its value
const IdToken = /\b([A-Za-z0-9][A-Za-z0-9/-]{1,19})\b/g;
// India's tax registration number; its PAN part alone is also not an invoice number.
const TaxId = /^(?:\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]{2}|[A-Z]{5}\d{4}[A-Z])$/i;
const NumericDatePattern = /\b(\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4})\b/;
const TextMonthDatePattern =
  /\b(\d{1,2}[-\s](?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*[-\s]\d{2,4})\b/i;
const CurrencyAmountPattern = /\b\d{1,3}(?:,\d{2,3})*\.\d{2}\b/g;

/** False for the other numbers printed around the invoice number. */
function couldBeInvoiceNo(token, before, after) {
  if (!/\d/.test(token) || /^no$/i.test(token)) return false;
  if (NumericDatePattern.test(token) || TextMonthDatePattern.test(token))
    return false;
  // Phone, e-way bill and account numbers are long runs of digits.
  if (/^\d{10,}$/.test(token) || TaxId.test(token)) return false;
  // Part of an amount or a dotted date, such as the 12 and 500 in "12,500.00".
  return !/\d[.,]$/.test(before) && !/^[.,]\d/.test(after);
}

function parseInvoiceNo(rawText) {
  for (const label of InvoiceNoLabels) {
    for (const found of rawText.matchAll(label)) {
      const start = found.index + found[0].length;
      const text = rawText.substring(start, start + LOOK_AHEAD);
      for (const { 1: token, index } of text.matchAll(IdToken)) {
        const before = text.substring(Math.max(0, index - 2), index);
        const after = text.substring(index + token.length).slice(0, 2);
        if (couldBeInvoiceNo(token, before, after)) return token;
      }
    }
  }
  return null; // the office types it: better than saving a wrong one
}

function tryParseDate(str, formats) {
  const cleaned = str.trim();

  // Text month: d-MMM-yyyy / d MMM yyyy / etc.
  const textMonth = cleaned.match(/^(\d{1,2})[-\s]([A-Za-z]+)[-\s](\d{2,4})$/);
  if (textMonth && formats.some((f) => f.includes("MMM"))) {
    const day = Number(textMonth[1]);
    const monStr = textMonth[2].slice(0, 3).toLowerCase();
    const months = {
      jan: 0,
      feb: 1,
      mar: 2,
      apr: 3,
      may: 4,
      jun: 5,
      jul: 6,
      aug: 7,
      sep: 8,
      oct: 9,
      nov: 10,
      dec: 11,
    };
    const month = months[monStr];
    if (month === undefined) return null;
    let year = Number(textMonth[3]);
    if (year < 100) year += 2000;
    const d = new Date(Date.UTC(year, month, day));
    if (
      d.getUTCFullYear() === year &&
      d.getUTCMonth() === month &&
      d.getUTCDate() === day
    ) {
      return d;
    }
    return null;
  }

  // Numeric: dd/MM/yyyy, dd-MM-yyyy, dd.MM.yyyy, short years
  const numeric = cleaned.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/);
  if (numeric && formats.some((f) => f.includes("dd") || f.includes("d/"))) {
    const day = Number(numeric[1]);
    const month = Number(numeric[2]) - 1;
    let year = Number(numeric[3]);
    if (year < 100) year += 2000;
    const d = new Date(Date.UTC(year, month, day));
    if (
      d.getUTCFullYear() === year &&
      d.getUTCMonth() === month &&
      d.getUTCDate() === day
    ) {
      return d;
    }
  }
  return null;
}

function parseInvoiceDate(rawText) {
  const textMonthFormats = [
    "d-MMM-yyyy",
    "d MMM yyyy",
    "d-MMMM-yyyy",
    "d MMMM yyyy",
    "d-MMM-yy",
    "d MMM yy",
  ];
  const numericFormats = [
    "dd/MM/yyyy",
    "dd-MM-yyyy",
    "dd.MM.yyyy",
    "d/M/yyyy",
    "d-M-yyyy",
    "dd/MM/yy",
    "dd-MM-yy",
  ];

  const textMonthMatch = rawText.match(TextMonthDatePattern);
  if (textMonthMatch) {
    const d = tryParseDate(textMonthMatch[1], textMonthFormats);
    if (d) return d;
  }

  const numericMatch = rawText.match(NumericDatePattern);
  if (numericMatch) {
    const d = tryParseDate(numericMatch[1], numericFormats);
    if (d) return d;
  }

  return null;
}

function parseAmount(rawText) {
  let max = null;
  CurrencyAmountPattern.lastIndex = 0;
  let m;
  while ((m = CurrencyAmountPattern.exec(rawText)) !== null) {
    const value = Number(m[0].replace(/,/g, ""));
    if (!Number.isNaN(value) && (max === null || value > max)) max = value;
  }
  return max;
}

export function parseInvoiceFields(rawText) {
  if (!rawText || !String(rawText).trim()) {
    return { invoiceNo: null, invoiceDate: null, amount: null };
  }
  return {
    invoiceNo: parseInvoiceNo(rawText),
    invoiceDate: parseInvoiceDate(rawText),
    amount: parseAmount(rawText),
  };
}
