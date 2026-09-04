/**
 * Best-effort invoice field extraction from OCR text — port of InvoiceFieldParser.cs
 */

const InvoiceKeyword = /(?:invoice|bill)\s*(?:no\.?|number|#)?/i;
const IdToken = /\b([A-Za-z0-9][A-Za-z0-9/-]{1,19})\b/g;
const NumericDatePattern = /\b(\d{1,2}[/.\-]\d{1,2}[/.\-]\d{2,4})\b/;
const TextMonthDatePattern =
  /\b(\d{1,2}[-\s](?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*[-\s]\d{2,4})\b/i;
const CurrencyAmountPattern = /\b\d{1,3}(?:,\d{2,3})*\.\d{2}\b/g;

function parseInvoiceNo(rawText) {
  const keywordMatch = InvoiceKeyword.exec(rawText);
  if (!keywordMatch) return null;

  const windowStart = keywordMatch.index + keywordMatch[0].length;
  const window = rawText.substring(windowStart, windowStart + 120);

  IdToken.lastIndex = 0;
  let m;
  while ((m = IdToken.exec(window)) !== null) {
    const token = m[1];
    if (NumericDatePattern.test(token)) continue;
    if (token.toLowerCase() === 'no') continue;
    if (![...token].some((c) => c >= '0' && c <= '9')) continue;
    return token;
  }
  return null;
}

function tryParseDate(str, formats) {
  // Minimal port of DateTime.TryParseExact for the formats we care about
  const cleaned = str.trim();

  // Text month: d-MMM-yyyy / d MMM yyyy / etc.
  const textMonth = cleaned.match(
    /^(\d{1,2})[-\s]([A-Za-z]+)[-\s](\d{2,4})$/,
  );
  if (textMonth && formats.some((f) => f.includes('MMM'))) {
    const day = Number(textMonth[1]);
    const monStr = textMonth[2].slice(0, 3).toLowerCase();
    const months = {
      jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
      jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
    };
    const month = months[monStr];
    if (month === undefined) return null;
    let year = Number(textMonth[3]);
    if (year < 100) year += 2000;
    const d = new Date(Date.UTC(year, month, day));
    if (d.getUTCFullYear() === year && d.getUTCMonth() === month && d.getUTCDate() === day) {
      return d;
    }
    return null;
  }

  // Numeric: dd/MM/yyyy, dd-MM-yyyy, dd.MM.yyyy, short years
  const numeric = cleaned.match(/^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2,4})$/);
  if (numeric && formats.some((f) => f.includes('dd') || f.includes('d/'))) {
    const day = Number(numeric[1]);
    const month = Number(numeric[2]) - 1;
    let year = Number(numeric[3]);
    if (year < 100) year += 2000;
    const d = new Date(Date.UTC(year, month, day));
    if (d.getUTCFullYear() === year && d.getUTCMonth() === month && d.getUTCDate() === day) {
      return d;
    }
  }
  return null;
}

function parseInvoiceDate(rawText) {
  const textMonthFormats = [
    'd-MMM-yyyy', 'd MMM yyyy', 'd-MMMM-yyyy', 'd MMMM yyyy', 'd-MMM-yy', 'd MMM yy',
  ];
  const numericFormats = [
    'dd/MM/yyyy', 'dd-MM-yyyy', 'dd.MM.yyyy', 'd/M/yyyy', 'd-M-yyyy', 'dd/MM/yy', 'dd-MM-yy',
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
    const value = Number(m[0].replace(/,/g, ''));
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
