import { parseChileanDate, parseClpAmount } from "../core/chilean.js";
import type { ParsedStatement, ParsedTransaction } from "../core/types.js";
import {
  extractInstallmentInfo,
  normalizeMerchantDescription,
} from "./normalize.js";
import type { StatementInput, StatementSource } from "./statement-source.js";

/**
 * Text-table adapter for Banco Falabella Cuenta Corriente cartolas.
 */
export class BancoFalabellaCuentaCorrienteSource implements StatementSource {
  readonly id = "banco-falabella-cc-text" as const;

  canParse(input: StatementInput): boolean {
    if (input.pdf) return false;
    const upper = input.textContent.toUpperCase();
    return (
      upper.includes("BANCO FALABELLA") &&
      (upper.includes("CUENTA CORRIENTE") || upper.includes("CARTOLA"))
    );
  }

  parse(input: StatementInput): ParsedStatement {
    const lines = input.textContent
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);

    let openingBalance: number | undefined;
    let closingBalance: number | undefined;
    let periodStart: string | undefined;
    let periodEnd: string | undefined;
    const transactions: ParsedTransaction[] = [];

    for (const line of lines) {
      const openingMatch = /^SALDO ANTERIOR:\s*(.+)$/i.exec(line);
      if (openingMatch) {
        openingBalance = parseClpAmount(openingMatch[1]!);
        continue;
      }

      const closingMatch = /^SALDO FINAL:\s*(.+)$/i.exec(line);
      if (closingMatch) {
        closingBalance = parseClpAmount(closingMatch[1]!);
        continue;
      }

      const periodMatch =
        /^PERIODO:\s*(\d{2}[/-]\d{2}[/-]\d{4})\s*-\s*(\d{2}[/-]\d{2}[/-]\d{4})$/i.exec(
          line,
        );
      if (periodMatch) {
        periodStart = parseChileanDate(periodMatch[1]!);
        periodEnd = parseChileanDate(periodMatch[2]!);
        continue;
      }

      const txParts = line.split("|").map((part) => part.trim());
      if (txParts.length === 3 && /^\d{2}[/-]\d{2}[/-]\d{4}$/.test(txParts[0]!)) {
        const occurredOn = parseChileanDate(txParts[0]!);
        const rawDescription = txParts[1]!;
        const signedAmount = parseClpAmount(txParts[2]!);
        const installment = extractInstallmentInfo(rawDescription);

        transactions.push({
          occurredOn,
          rawDescription,
          normalizedMerchant: normalizeMerchantDescription(rawDescription),
          direction: signedAmount >= 0 ? "credit" : "debit",
          amount: Math.abs(signedAmount),
          currency: "CLP",
          ...(installment ? { installment } : {}),
        });
      }
    }

    if (
      openingBalance === undefined ||
      closingBalance === undefined ||
      periodStart === undefined ||
      periodEnd === undefined
    ) {
      throw new Error(
        `Missing required Banco Falabella statement header fields in "${input.filename}"`,
      );
    }

    return {
      sourceId: this.id,
      periodStart,
      periodEnd,
      currency: "CLP",
      openingBalance,
      closingBalance,
      transactions,
    };
  }
}
