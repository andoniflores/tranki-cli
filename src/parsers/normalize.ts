import type { InstallmentInfo } from "../core/types.js";

/**
 * Extracts Chilean installment notation (e.g., "03/12" or "CUOTA 3 DE 12").
 */
export function extractInstallmentInfo(
  description: string,
): InstallmentInfo | undefined {
  const slashMatch = /\b(\d{1,2})\/(\d{1,2})\b/.exec(description);
  if (slashMatch) {
    const current = Number.parseInt(slashMatch[1]!, 10);
    const total = Number.parseInt(slashMatch[2]!, 10);
    if (current >= 1 && total >= current && total <= 60) {
      return { currentInstallment: current, totalInstallments: total };
    }
  }

  const spanishMatch = /\bCUOTA\s+(\d{1,2})\s+DE\s+(\d{1,2})\b/i.exec(
    description,
  );
  if (spanishMatch) {
    const current = Number.parseInt(spanishMatch[1]!, 10);
    const total = Number.parseInt(spanishMatch[2]!, 10);
    if (current >= 1 && total >= current && total <= 60) {
      return { currentInstallment: current, totalInstallments: total };
    }
  }

  return undefined;
}

/**
 * Normalizes noisy bank descriptions into a cleaner merchant lookup key
 * while preserving the raw string separately on ParsedTransaction.
 */
export function normalizeMerchantDescription(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/\bCUOTA\s+\d{1,2}\s+DE\s+\d{1,2}\b/gi, " ")
    .replace(/\b\d{1,2}\/\d{1,2}\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
