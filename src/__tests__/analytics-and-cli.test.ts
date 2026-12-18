import { describe, expect, it } from "vitest";
import { seedDemoData } from "../cli/demo.js";
import {
  exportMonthlyHtmlReport,
  exportTransactionsCsv,
} from "../cli/export-html.js";
import {
  analyzeCuts,
  computeMonthlySummary,
  computeSpendingTrends,
  extractActiveInstallments,
  forecastCommitments,
  simulateReallocation,
} from "../core/analytics.js";
import { slugifyCategoryKey } from "../core/categories.js";
import {
  DuplicateStatementError,
  TrankiDatabase,
} from "../db/database.js";

describe("TrankiDatabase, Analytics, Cut-Finder & Reallocation Simulator", () => {
  it("computes accurate monthly summary excluding internal transfers and handles default+override budgets", () => {
    const db = new TrankiDatabase(":memory:");
    try {
      const seed = seedDemoData(db);
      expect(seed.transactionsAdded).toBeGreaterThan(100);
      expect(seed.transfersLinked).toBe(3);

      // Override groceries budget only for 2026-11
      db.setBudget("2026-11", "groceries", 450_000);
      const summary = computeMonthlySummary(db, "2026-11");

      expect(summary.totalIncome).toBe(2_650_000);
      expect(summary.excludedTransfersCount).toBe(2); // 1 debit + 1 credit leg
      expect(summary.excludedTransfersAmount).toBe(785_000);
      expect(summary.netSavings).toBe(summary.totalIncome - summary.totalExpenses);

      const groceries = summary.categories.find((c) => c.categoryKey === "groceries");
      expect(groceries?.budget).toBe(450_000);
      expect(groceries?.budgetSource).toBe("month");
      expect(groceries?.status).toBe("warn"); // 434.900 / 450.000 = 97%

      const delivery = summary.categories.find((c) => c.categoryKey === "delivery");
      expect(delivery?.budget).toBe(70_000);
      expect(delivery?.budgetSource).toBe("default");
      expect(delivery?.status).toBe("over");

      // Copying budgets to next month works
      const copied = db.copyBudgets("2026-11", "2026-12");
      expect(copied).toBeGreaterThanOrEqual(10);
      expect(db.getEffectiveBudgetsForMonth("2026-12").get("groceries")?.amount).toBe(450_000);
    } finally {
      db.close();
    }
  });

  it("identifies overruns, discretionary leaks, recurring subs/fees, and spikes in analyzeCuts", () => {
    const db = new TrankiDatabase(":memory:");
    try {
      seedDemoData(db);
      const cuts = analyzeCuts(db, "2026-11");

      expect(cuts.budgetOverruns.some((o) => o.categoryKey === "delivery")).toBe(true);
      expect(cuts.discretionaryLeaks.some((l) => l.merchant.includes("PEDIDOSYA"))).toBe(true);
      expect(cuts.recurringCharges.some((r) => r.merchant.includes("NETFLIX"))).toBe(true);
      expect(cuts.recurringCharges.some((r) => r.isBankFee)).toBe(true);
      expect(cuts.bankFeesTotal).toBe(4990);
      expect(cuts.spendingSpikes.some((s) => s.categoryKey === "delivery")).toBe(true);
      expect(cuts.potentialMonthlySavings.aggressive).toBeGreaterThan(
        cuts.potentialMonthlySavings.conservative,
      );
      expect(cuts.potentialAnnualSavings.aggressive).toBe(
        cuts.potentialMonthlySavings.aggressive * 12,
      );
    } finally {
      db.close();
    }
  });

  it("tracks multi-month trends, active cuotas, and commitment payoff forecast", () => {
    const db = new TrankiDatabase(":memory:");
    try {
      seedDemoData(db);
      const trends = computeSpendingTrends(db, "2026-11", 3);
      expect(trends.months).toEqual(["2026-09", "2026-10", "2026-11"]);
      const deliveryTrend = trends.categories.find((c) => c.categoryKey === "delivery");
      expect(deliveryTrend?.trend).toBe("up");

      const activePlans = extractActiveInstallments(db, "2026-11");
      const notebook = activePlans.find((p) => p.merchant.includes("FALABELLA"));
      expect(notebook?.currentInstallment).toBe(6);
      expect(notebook?.totalInstallments).toBe(12);
      expect(notebook?.remainingInstallments).toBe(6);
      expect(notebook?.payoffMonth).toBe("2027-05");

      const forecast = forecastCommitments(db, "2026-11", 6);
      expect(forecast.timeline).toHaveLength(6);
      // Decathlon finishes in 2026-11 (3/3), freeing $32.000/mo in 2026-12
      expect(forecast.timeline[0]!.freedCashflowNextMonth).toBe(32_000);
      // Sodimac finishes in 2026-12 (6/6), freeing $41.500/mo in 2027-01
      expect(forecast.timeline[1]!.freedCashflowNextMonth).toBe(41_500);
      expect(forecast.timeline[2]!.activeCuotas).toBe(74_990);
    } finally {
      db.close();
    }
  });

  it("simulates deterministic ReallocationScenarios and accelerates SavingsGoal ETAs", () => {
    const db = new TrankiDatabase(":memory:");
    try {
      seedDemoData(db);
      const sim = simulateReallocation(db, {
        baseMonth: "2026-11",
        categoryCuts: {
          delivery: { mode: "percent", value: 60 },
          dining: { mode: "amount", value: 60_000 },
        },
        cancelledCommitmentNamesOrIds: ["Smart Fit"],
      });

      expect(sim.totalMonthlyCut).toBe(Math.round(153_300 * 0.6) + 60_000 + 27_990);
      expect(sim.projectedMonthlySurplus).toBe(
        sim.baselineMonthlySurplus + sim.totalMonthlyCut,
      );
      const emergency = sim.goalProjections.find((g) =>
        g.goal.name.includes("Emergencia"),
      );
      expect(emergency?.monthsSaved).toBeGreaterThan(0);
      expect(emergency!.projectedMonths!).toBeLessThan(emergency!.baselineMonths!);
    } finally {
      db.close();
    }
  });

  it("prevents duplicate statement imports and generates valid HTML & CSV exports", () => {
    const db = new TrankiDatabase(":memory:");
    try {
      const acc = db.createAccount({
        name: "Cuenta Corriente",
        bankCode: "banco-falabella",
        kind: "checking",
      });
      const stmt = {
        sourceId: "banco-falabella-cc-text" as const,
        periodStart: "2026-11-01",
        periodEnd: "2026-11-30",
        currency: "CLP" as const,
        openingBalance: 100_000,
        closingBalance: 90_000,
        transactions: [
          {
            occurredOn: "2026-11-05",
            rawDescription: "JUMBO",
            normalizedMerchant: "JUMBO",
            direction: "debit" as const,
            amount: 10_000,
            currency: "CLP" as const,
          },
        ],
      };

      db.importParsedStatement({
        accountId: acc.id,
        filename: "cc-nov.txt",
        statement: stmt,
        reconciled: true,
      });

      expect(() =>
        db.importParsedStatement({
          accountId: acc.id,
          filename: "cc-nov.txt",
          statement: stmt,
          reconciled: true,
        }),
      ).toThrow(DuplicateStatementError);

      const html = exportMonthlyHtmlReport(db, "2026-11", "es");
      expect(html).toContain("<!DOCTYPE html>");
      expect(html).toContain("$10.000");

      const csv = exportTransactionsCsv(db.listTransactions());
      expect(csv).toContain("JUMBO");
      expect(csv).toContain("-10000");
    } finally {
      db.close();
    }
  });

  it("supports custom categories and excludes one-off extraordinary events from regular budgets and cuts", () => {
    const db = new TrankiDatabase(":memory:");
    try {
      seedDemoData(db);
      const baseline = computeMonthlySummary(db, "2026-11");

      // Create custom category
      const slug = slugifyCategoryKey("Amoblado Casa Nueva!");
      expect(slug).toBe("amoblado_casa_nueva");
      db.upsertCategory({
        key: slug,
        labelEn: "Amoblado Casa Nueva",
        labelEs: "Amoblado Casa Nueva",
        kind: "expense",
        isEssential: false,
        sortOrder: 180,
      });
      expect(db.getCategoryMap().has(slug)).toBe(true);
      expect(() => db.deleteCategory("income")).toThrow(/Cannot delete/);

      // Add extraordinary moving gift (+3M) and furniture purchase (-2.8M)
      const cc = db.listAccounts()[0]!;
      const giftTx = db.addManualTransaction({
        accountId: cc.id,
        occurredOn: "2026-11-10",
        rawDescription: "TEF REGALO FAMILIAR",
        normalizedMerchant: "TEF REGALO FAMILIAR",
        direction: "credit",
        amount: 3_000_000,
      });
      const furnitureTx = db.addManualTransaction({
        accountId: cc.id,
        occurredOn: "2026-11-12",
        rawDescription: "IKEA AMOBLADO LIVING",
        normalizedMerchant: "IKEA AMOBLADO LIVING",
        direction: "debit",
        amount: 2_800_000,
        categoryKey: slug,
      });

      // Mark both as excluded one-offs
      db.setTransactionExcluded(giftTx.id.slice(0, 8), true, "Mudanza / Regalo familiar");
      db.setTransactionExcluded(furnitureTx.id.slice(0, 8), true, "Mudanza / Amoblado");

      // Regular monthly summary stays completely undistorted
      const after = computeMonthlySummary(db, "2026-11");
      expect(after.totalIncome).toBe(baseline.totalIncome);
      expect(after.totalExpenses).toBe(baseline.totalExpenses);
      expect(after.excludedOneOffsCount).toBe(2);
      expect(after.excludedOneOffsIncome).toBe(3_000_000);
      expect(after.excludedOneOffsExpenses).toBe(2_800_000);

      // Excluded transactions do not show up as uncategorized nagging
      expect(
        db.listTransactions({ uncategorizedOnly: true }).some((x) => x.id === giftTx.id),
      ).toBe(false);

      // Included when explicitly requested via includeExcluded
      const raw = computeMonthlySummary(db, "2026-11", { includeExcluded: true });
      expect(raw.totalIncome).toBe(baseline.totalIncome + 3_000_000);
      expect(raw.totalExpenses).toBe(baseline.totalExpenses + 2_800_000);

      // Re-including restores normal behavior
      db.setTransactionExcluded(furnitureTx.id, false);
      expect(db.listTransactions({ excludedOnly: true })).toHaveLength(1);

      expect(db.deleteCategory(slug)).toBe(true);
    } finally {
      db.close();
    }
  });

  it("finds other uncategorized transactions with the exact same repeating amount and direction", () => {
    const db = new TrankiDatabase(":memory:");
    try {
      const cc = db.createAccount({
        name: "Cuenta Corriente",
        bankCode: "banco-falabella",
        kind: "checking",
      });
      const tx1 = db.addManualTransaction({
        accountId: cc.id,
        occurredOn: "2026-09-05",
        rawDescription: "TEF ESTACIONAMIENTO REF 101",
        normalizedMerchant: "TEF ESTACIONAMIENTO REF 101",
        direction: "debit",
        amount: 65_000,
      });
      const tx2 = db.addManualTransaction({
        accountId: cc.id,
        occurredOn: "2026-10-05",
        rawDescription: "TEF ESTACIONAMIENTO REF 202",
        normalizedMerchant: "TEF ESTACIONAMIENTO REF 202",
        direction: "debit",
        amount: 65_000,
      });
      const tx3 = db.addManualTransaction({
        accountId: cc.id,
        occurredOn: "2026-11-05",
        rawDescription: "TEF ESTACIONAMIENTO REF 303",
        normalizedMerchant: "TEF ESTACIONAMIENTO REF 303",
        direction: "debit",
        amount: 65_000,
      });
      // Credit with same amount should not match debits
      db.addManualTransaction({
        accountId: cc.id,
        occurredOn: "2026-11-06",
        rawDescription: "TEF DEVUELTA",
        normalizedMerchant: "TEF DEVUELTA",
        direction: "credit",
        amount: 65_000,
      });

      // Categorize tx3 -> findUncategorizedByAmount returns tx2 and tx1
      db.updateTransactionCategory(tx3.id, "transport", "user");
      const sameAmt = db.findUncategorizedByAmount(65_000, "debit");
      expect(sameAmt.map((t) => t.id)).toEqual([tx2.id, tx1.id]);
    } finally {
      db.close();
    }
  });
});
