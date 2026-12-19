import { describe, expect, it } from "vitest";
import {
  addMonths,
  detectInternalTransfers,
  formatClp,
  normalizeMonth,
  parseChileanDate,
  parseClpAmount,
  reconcileStatement,
  resolveCategoryByRules,
  type CategorizationRule,
  type TransactionRecord,
} from "../core/index.js";

describe("Chilean CLP & date helpers", () => {
  it("parses CLP integers including formats and CLI shorthands", () => {
    expect(parseClpAmount("$ 12.990")).toBe(12990);
    expect(parseClpAmount("-1.250.000")).toBe(-1250000);
    expect(parseClpAmount("(45.000)")).toBe(-45000);
    expect(parseClpAmount("12.990,00")).toBe(12990);
    expect(parseClpAmount("350k")).toBe(350000);
    expect(parseClpAmount("1.5m")).toBe(1500000);
    expect(parseClpAmount("0")).toBe(0);
    expect(() => parseClpAmount("12.990,50")).toThrow(/fractional/);
  });

  it("parses Chilean and ISO dates strictly", () => {
    expect(parseChileanDate("29/11/2026")).toBe("2026-11-29");
    expect(parseChileanDate("01-02-2026")).toBe("2026-02-01");
    expect(parseChileanDate("2026-11-15")).toBe("2026-11-15");
    expect(() => parseChileanDate("31/02/2026")).toThrow(/Non-existent/);
  });

  it("formats CLP and performs month arithmetic", () => {
    expect(formatClp(1250000, "es")).toBe("$1.250.000");
    expect(formatClp(-45000, "en")).toBe("-$45,000");
    expect(normalizeMonth("2026-9")).toBe("2026-09");
    expect(addMonths("2026-11", 3)).toBe("2027-02");
    expect(addMonths("2026-01", -2)).toBe("2025-11");
  });
});

describe("Statement reconciliation", () => {
  it("verifies opening + credits - debits === closing", () => {
    const ok = reconcileStatement({
      openingBalance: 500_000,
      closingBalance: 930_000,
      transactions: [
        {
          occurredOn: "2026-11-01",
          rawDescription: "SUELDO",
          normalizedMerchant: "SUELDO",
          direction: "credit",
          amount: 500_000,
          currency: "CLP",
        },
        {
          occurredOn: "2026-11-03",
          rawDescription: "JUMBO",
          normalizedMerchant: "JUMBO",
          direction: "debit",
          amount: 70_000,
          currency: "CLP",
        },
      ],
    });
    expect(ok.reconciled).toBe(true);
    expect(ok.delta).toBe(0);

    const bad = reconcileStatement({
      openingBalance: 500_000,
      closingBalance: 929_000,
      transactions: [
        {
          occurredOn: "2026-11-01",
          rawDescription: "SUELDO",
          normalizedMerchant: "SUELDO",
          direction: "credit",
          amount: 500_000,
          currency: "CLP",
        },
        {
          occurredOn: "2026-11-03",
          rawDescription: "JUMBO",
          normalizedMerchant: "JUMBO",
          direction: "debit",
          amount: 70_000,
          currency: "CLP",
        },
      ],
    });
    expect(bad.reconciled).toBe(false);
    expect(bad.delta).toBe(-1000);
  });
});

describe("Rule-first categorization", () => {
  it("prioritizes user rules over Chilean catalog and handles UBER EATS vs UBER", () => {
    const userRules: CategorizationRule[] = [
      {
        id: "r1",
        pattern: "JUMBO COSTANERA",
        matchType: "contains",
        categoryKey: "gifts",
        priority: 10,
        source: "user",
        createdAt: "2026-11-01",
      },
    ];

    expect(
      resolveCategoryByRules({
        normalizedMerchant: "JUMBO COSTANERA",
        rawDescription: "JUMBO COSTANERA",
        direction: "debit",
        userRules,
      }),
    ).toEqual({ categoryKey: "gifts", source: "user_rule" });

    expect(
      resolveCategoryByRules({
        normalizedMerchant: "UBER EATS CHILE",
        rawDescription: "UBER EATS CHILE",
        direction: "debit",
        userRules: [],
      }),
    ).toEqual({ categoryKey: "delivery", source: "chilean_catalog" });

    expect(
      resolveCategoryByRules({
        normalizedMerchant: "UBER TRIP SANTIAGO",
        rawDescription: "UBER TRIP SANTIAGO",
        direction: "debit",
        userRules: [],
      }),
    ).toEqual({ categoryKey: "transport", source: "chilean_catalog" });

    expect(
      resolveCategoryByRules({
        normalizedMerchant: "ABONO SUELDO ACME",
        rawDescription: "ABONO SUELDO ACME",
        direction: "credit",
        userRules: [],
      }),
    ).toEqual({ categoryKey: "income", source: "chilean_catalog" });
  });
});

describe("InternalTransfer detection", () => {
  function mockTx(overrides: Partial<TransactionRecord>): TransactionRecord {
    return {
      id: "tx-1",
      accountId: "acc-cc",
      accountKind: "checking",
      statementId: null,
      occurredOn: "2026-11-18",
      budgetMonth: null,
      effectiveMonth: "2026-11",
      rawDescription: "PAGO TARJETA CMR",
      normalizedMerchant: "PAGO TARJETA CMR",
      direction: "debit",
      amount: 450_000,
      currency: "CLP",
      categoryKey: null,
      categorySource: null,
      internalTransferPairId: null,
      installmentCurrent: null,
      installmentTotal: null,
      cardholderCode: null,
      attributedMemberId: null,
      location: null,
      isSyntheticAdjustment: false,
      excludedFromBudget: false,
      excludeReason: null,
      externalReference: null,
      notes: null,
      createdAt: "2026-11-18",
      ...overrides,
    };
  }

  it("detects checking -> credit_card payment pairs accurately", () => {
    const txs = [
      mockTx({ id: "d1", accountId: "cc", accountKind: "checking", direction: "debit", amount: 520_000, occurredOn: "2026-11-18" }),
      mockTx({ id: "c1", accountId: "cmr", accountKind: "credit_card", direction: "credit", amount: 520_000, occurredOn: "2026-11-19", rawDescription: "ABONO PAGO CMR", normalizedMerchant: "ABONO PAGO CMR" }),
      mockTx({ id: "d2", accountId: "cmr", accountKind: "credit_card", direction: "debit", amount: 45_000, occurredOn: "2026-11-18", rawDescription: "JUMBO", normalizedMerchant: "JUMBO" }),
    ];

    const matches = detectInternalTransfers(txs);
    expect(matches).toHaveLength(1);
    expect(matches[0]!.debitTx.id).toBe("d1");
    expect(matches[0]!.creditTx.id).toBe("c1");
    expect(matches[0]!.confidence).toBe("high");
  });
});
