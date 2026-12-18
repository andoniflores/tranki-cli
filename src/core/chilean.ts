import type { Locale } from "./types.js";

/**
 * Parses a Chilean CLP amount string into an integer peso value.
 * Supports formats like "$ 12.990", "-1.250.000", "(45.000)", "12.990,00", "350k", "1.2m".
 */
export function parseClpAmount(raw: string): number {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new Error("Empty CLP amount");
  }

  // Optional CLI shorthand like "350k" or "1.5m" (only when suffix present)
  const shorthand = /^([+-]?)\$?\s*(\d+(?:[.,]\d+)?)\s*([km])$/i.exec(trimmed);
  if (shorthand) {
    const sign = shorthand[1] === "-" ? -1 : 1;
    const num = Number.parseFloat(shorthand[2]!.replace(",", "."));
    const mult = shorthand[3]!.toLowerCase() === "m" ? 1_000_000 : 1_000;
    const val = Math.round(num * mult);
    if (!Number.isSafeInteger(val)) {
      throw new Error(`CLP amount out of safe integer range: "${raw}"`);
    }
    return val === 0 ? 0 : sign * val;
  }

  const isParenthesizedNegative =
    trimmed.startsWith("(") && trimmed.endsWith(")");
  const stripped = trimmed
    .replace(/^\(/, "")
    .replace(/\)$/, "")
    .replace(/\$/g, "")
    .replace(/\s+/g, "");

  const isNegative = isParenthesizedNegative || stripped.startsWith("-");
  const unsigned = stripped.replace(/^[+-]/, "");

  // Reject decimal cents for CLP unless explicitly ",00"
  const commaParts = unsigned.split(",");
  if (commaParts.length > 2) {
    throw new Error(`Invalid CLP amount: "${raw}"`);
  }
  const integerPartRaw = commaParts[0] ?? "";
  const decimalPartRaw = commaParts[1];
  if (decimalPartRaw !== undefined && !/^0+$/.test(decimalPartRaw)) {
    throw new Error(`Non-zero fractional pesos not supported for CLP: "${raw}"`);
  }

  if (!/^\d{1,3}(\.\d{3})*$|^\d+$/.test(integerPartRaw)) {
    throw new Error(`Invalid CLP integer format: "${raw}"`);
  }

  const digits = integerPartRaw.replace(/\./g, "");
  const value = Number.parseInt(digits, 10);
  if (!Number.isSafeInteger(value)) {
    throw new Error(`CLP amount out of safe integer range: "${raw}"`);
  }

  if (value === 0) {
    return 0;
  }
  return isNegative ? -value : value;
}

/**
 * Parses a Chilean date string (DD/MM/YYYY or DD-MM-YYYY) or ISO (YYYY-MM-DD) into ISO YYYY-MM-DD.
 */
export function parseChileanDate(raw: string): string {
  const trimmed = raw.trim();

  // Accept ISO YYYY-MM-DD as well for CLI convenience
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (isoMatch) {
    const year = Number.parseInt(isoMatch[1]!, 10);
    const month = Number.parseInt(isoMatch[2]!, 10);
    const day = Number.parseInt(isoMatch[3]!, 10);
    assertValidCalendarDate(year, month, day, raw);
    return trimmed;
  }

  const match = /^(\d{2})[/-](\d{2})[/-](\d{4})$/.exec(trimmed);
  if (!match) {
    throw new Error(`Invalid Chilean date format: "${raw}"`);
  }

  const day = Number.parseInt(match[1]!, 10);
  const month = Number.parseInt(match[2]!, 10);
  const year = Number.parseInt(match[3]!, 10);
  assertValidCalendarDate(year, month, day, raw);

  const mm = String(month).padStart(2, "0");
  const dd = String(day).padStart(2, "0");
  return `${year}-${mm}-${dd}`;
}

function assertValidCalendarDate(
  year: number,
  month: number,
  day: number,
  raw: string,
): void {
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    throw new Error(`Non-existent calendar date: "${raw}"`);
  }
}

/**
 * Formats an integer CLP amount according to the user's locale.
 * Uses clean "$12.990" / "-$12.990" formatting readable in terminal tables.
 */
export function formatClp(amount: number, locale: Locale = "es"): string {
  if (!Number.isInteger(amount)) {
    throw new Error(`CLP amount must be an integer, received ${amount}`);
  }
  const abs = Math.abs(amount);
  const sep = locale === "es" ? "." : ",";
  const formatted = String(abs).replace(/\B(?=(\d{3})+(?!\d))/g, sep);
  return amount < 0 ? `-$${formatted}` : `$${formatted}`;
}

/**
 * Validates and normalizes a YYYY-MM month key.
 */
export function normalizeMonth(raw: string): string {
  const trimmed = raw.trim();
  const match = /^(\d{4})-(\d{1,2})$/.exec(trimmed);
  if (!match) {
    throw new Error(`Invalid month format "${raw}". Expected YYYY-MM (e.g., 2026-11).`);
  }
  const year = Number.parseInt(match[1]!, 10);
  const month = Number.parseInt(match[2]!, 10);
  if (month < 1 || month > 12 || year < 2000 || year > 2100) {
    throw new Error(`Month out of range: "${raw}"`);
  }
  return `${year}-${String(month).padStart(2, "0")}`;
}

/**
 * Shifts a YYYY-MM month by `deltaMonths` (positive or negative).
 */
export function addMonths(monthKey: string, deltaMonths: number): string {
  const norm = normalizeMonth(monthKey);
  const [yStr, mStr] = norm.split("-");
  const y = Number.parseInt(yStr!, 10);
  const m = Number.parseInt(mStr!, 10);
  const totalMonths = y * 12 + (m - 1) + deltaMonths;
  const nextYear = Math.floor(totalMonths / 12);
  const nextMonth = ((totalMonths % 12) + 12) % 12 + 1;
  return `${nextYear}-${String(nextMonth).padStart(2, "0")}`;
}

/**
 * Returns the current local YYYY-MM string.
 */
export function currentMonthKey(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

/**
 * Returns the inclusive ISO date range [start, end] for a YYYY-MM month.
 */
export function monthDateRange(monthKey: string): { start: string; end: string } {
  const norm = normalizeMonth(monthKey);
  const [yStr, mStr] = norm.split("-");
  const y = Number.parseInt(yStr!, 10);
  const m = Number.parseInt(mStr!, 10);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return {
    start: `${norm}-01`,
    end: `${norm}-${String(lastDay).padStart(2, "0")}`,
  };
}

/**
 * Computes day difference `a - b` between two ISO YYYY-MM-DD dates.
 */
export function diffDays(isoA: string, isoB: string): number {
  const a = Date.parse(`${isoA}T00:00:00Z`);
  const b = Date.parse(`${isoB}T00:00:00Z`);
  return Math.round((a - b) / 86_400_000);
}
