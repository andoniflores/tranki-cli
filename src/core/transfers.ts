import { diffDays } from "./chilean.js";
import type { TransactionRecord } from "./types.js";

export interface InternalTransferCandidate {
  debitTx: TransactionRecord;
  creditTx: TransactionRecord;
  amount: number;
  dayDelta: number;
  confidence: "high" | "medium";
  reason: string;
}

const PAYMENT_OR_TRANSFER_KEYWORDS = [
  "PAGO CMR",
  "PAGO TARJETA",
  "PAGO TC",
  "ABONO PAGO",
  "PAGO EN LINEA",
  "PAGO AUTOMATICO",
  "PAC CMR",
  "TRASPASO",
  "TRANSFERENCIA ENTRE CUENTAS",
  "TRASPASO ENTRE CUENTAS",
  "TEF A CUENTA PROPIA",
  "MONTO CANCELADO",
];

function hasTransferKeyword(tx: TransactionRecord): boolean {
  const text = `${tx.normalizedMerchant} ${tx.rawDescription}`.toUpperCase();
  return PAYMENT_OR_TRANSFER_KEYWORDS.some((kw) => text.includes(kw));
}

/**
 * Deterministically detects unmatched InternalTransfer pairs across different Accounts
 * (e.g., paying a Tarjeta CMR bill from a Cuenta Corriente) to prevent double-counting.
 */
export function detectInternalTransfers(
  transactions: readonly TransactionRecord[],
  maxDayWindow = 5,
): InternalTransferCandidate[] {
  const unmatched = transactions.filter(
    (tx) =>
      !tx.internalTransferPairId &&
      !tx.isSyntheticAdjustment &&
      tx.amount > 0,
  );

  const debits = unmatched.filter((tx) => tx.direction === "debit");
  const credits = unmatched.filter((tx) => tx.direction === "credit");

  const scored: Array<InternalTransferCandidate & { score: number }> = [];

  for (const debit of debits) {
    for (const credit of credits) {
      if (debit.accountId === credit.accountId) continue;
      if (debit.amount !== credit.amount) continue;
      if (debit.currency !== credit.currency) continue;

      const dayDelta = Math.abs(diffDays(debit.occurredOn, credit.occurredOn));
      if (dayDelta > maxDayWindow) continue;

      const isCcPayment =
        (debit.accountKind === "checking" || debit.accountKind === "sight") &&
        credit.accountKind === "credit_card";
      const debitKw = hasTransferKeyword(debit);
      const creditKw = hasTransferKeyword(credit);

      // Require either CC payment direction or explicit transfer/payment keyword to avoid false positives
      if (!isCcPayment && !debitKw && !creditKw) {
        continue;
      }

      let score = 50 - dayDelta * 5;
      const reasons: string[] = [];
      if (isCcPayment) {
        score += 35;
        reasons.push("checking -> credit_card payment");
      }
      if (debitKw || creditKw) {
        score += 25;
        reasons.push("transfer/payment keyword");
      }
      if (dayDelta === 0) {
        score += 10;
        reasons.push("same day");
      }

      scored.push({
        debitTx: debit,
        creditTx: credit,
        amount: debit.amount,
        dayDelta,
        confidence: score >= 75 ? "high" : "medium",
        reason: reasons.join(", "),
        score,
      });
    }
  }

  // Greedy match highest-confidence pairs first
  scored.sort((a, b) => b.score - a.score || a.dayDelta - b.dayDelta);

  const usedIds = new Set<string>();
  const matches: InternalTransferCandidate[] = [];

  for (const cand of scored) {
    if (usedIds.has(cand.debitTx.id) || usedIds.has(cand.creditTx.id)) {
      continue;
    }
    usedIds.add(cand.debitTx.id);
    usedIds.add(cand.creditTx.id);
    matches.push({
      debitTx: cand.debitTx,
      creditTx: cand.creditTx,
      amount: cand.amount,
      dayDelta: cand.dayDelta,
      confidence: cand.confidence,
      reason: cand.reason,
    });
  }

  return matches;
}
