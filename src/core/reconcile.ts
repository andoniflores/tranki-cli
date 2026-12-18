import type { ParsedStatement, ReconciliationResult } from "./types.js";

/**
 * Verifies the deterministic accounting invariant for a parsed Statement:
 * openingBalance + totalCredits - totalDebits === closingBalance.
 */
export function reconcileStatement(
  statement: Pick<
    ParsedStatement,
    "openingBalance" | "closingBalance" | "transactions"
  >,
): ReconciliationResult {
  let totalCredits = 0;
  let totalDebits = 0;

  for (const tx of statement.transactions) {
    if (!Number.isInteger(tx.amount) || tx.amount < 0) {
      throw new Error(
        `Transaction amount must be a non-negative integer, received ${tx.amount}`,
      );
    }
    if (tx.direction === "credit") {
      totalCredits += tx.amount;
    } else {
      totalDebits += tx.amount;
    }
  }

  const expectedClosingBalance =
    statement.openingBalance + totalCredits - totalDebits;
  const delta = statement.closingBalance - expectedClosingBalance;

  return {
    reconciled: delta === 0,
    openingBalance: statement.openingBalance,
    closingBalance: statement.closingBalance,
    expectedClosingBalance,
    totalCredits,
    totalDebits,
    delta,
  };
}
