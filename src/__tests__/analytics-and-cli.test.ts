import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { seedDemoData } from "../cli/demo.js";
import {
  exportMonthlyHtmlReport,
  exportTransactionsCsv,
} from "../cli/export-html.js";
import { runCli } from "../cli/index.js";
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

  it("supports re-targeting budget_month (`tx move`), CC billing-cycle alignment (`cc-month statement`), `tx --income`, and report income breakdown", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tranki-budget-month-"));
    const dbPath = join(dir, "test.db");
    const logs: string[] = [];
    const origLog = console.log;
    console.log = (...args: unknown[]) => logs.push(args.join(" "));

    try {
      const db = new TrankiDatabase(dbPath);
      const cc = db.createAccount({
        name: "Cuenta Corriente",
        bankCode: "banco-falabella",
        kind: "checking",
      });
      const cmr = db.createAccount({
        name: "Tarjeta CMR",
        bankCode: "banco-falabella",
        kind: "credit_card",
      });

      // Late October salary lands on Monday Nov 2; November salary lands Nov 30
      const octSalaryLate = db.addManualTransaction({
        accountId: cc.id,
        occurredOn: "2026-11-02",
        rawDescription: "ABONO SUELDO OCTUBRE",
        normalizedMerchant: "ABONO SUELDO OCTUBRE",
        direction: "credit",
        amount: 2_500_000,
        categoryKey: "income",
      });
      db.addManualTransaction({
        accountId: cc.id,
        occurredOn: "2026-11-30",
        rawDescription: "ABONO SUELDO NOVIEMBRE",
        normalizedMerchant: "ABONO SUELDO NOVIEMBRE",
        direction: "credit",
        amount: 2_600_000,
        categoryKey: "income",
      });

      // Import a CMR statement spanning 2026-10-30..2026-11-29 with a purchase on 2026-10-30
      db.importParsedStatement({
        accountId: cmr.id,
        filename: "Estado de Cuenta CMR_112026.pdf",
        reconciled: true,
        statement: {
          sourceId: "banco-falabella-cmr-pdf",
          periodStart: "2026-10-30",
          periodEnd: "2026-11-29",
          currency: "CLP",
          openingBalance: 0,
          closingBalance: 150_000,
          transactions: [
            {
              occurredOn: "2026-10-30",
              rawDescription: "JUMBO COSTANERA",
              normalizedMerchant: "JUMBO COSTANERA",
              direction: "debit",
              amount: 100_000,
              currency: "CLP",
            },
            {
              occurredOn: "2026-11-12",
              rawDescription: "LIDER EXPRESS",
              normalizedMerchant: "LIDER EXPRESS",
              direction: "debit",
              amount: 50_000,
              currency: "CLP",
            },
          ],
        },
        resolveCategory: () => ({ categoryKey: "groceries", source: "chilean_catalog" }),
      });

      // Initially (calendar mode): Nov has both salaries (5.1M) and only 50k expense; Oct has 0 income and 100k expense
      const novBefore = computeMonthlySummary(db, "2026-11");
      const octBefore = computeMonthlySummary(db, "2026-10");
      expect(novBefore.totalIncome).toBe(5_100_000);
      expect(novBefore.incomeItems).toHaveLength(2);
      expect(novBefore.totalExpenses).toBe(50_000);
      expect(octBefore.totalIncome).toBe(0);
      expect(octBefore.totalExpenses).toBe(100_000);
      db.close();

      // 1) Move the Nov 2 salary to 2026-10 via CLI
      logs.length = 0;
      expect(
        await runCli(["tx", "move", octSalaryLate.id.slice(0, 8), "2026-10", "--db", dbPath]),
      ).toBe(0);
      expect(logs.join("\n")).toContain("2026-10");

      // 2) Enable CC statement cycle alignment (`tranki config cc-month statement`)
      logs.length = 0;
      expect(
        await runCli(["config", "cc-month", "statement", "--db", dbPath]),
      ).toBe(0);

      // Verify October now has the moved 2.5M salary and 0 CMR expenses,
      // while November has ONLY the 2.6M Nov salary AND both CMR charges (150k total)!
      const verifyDb = new TrankiDatabase(dbPath);
      const octAfter = computeMonthlySummary(verifyDb, "2026-10");
      const novAfter = computeMonthlySummary(verifyDb, "2026-11");
      expect(octAfter.totalIncome).toBe(2_500_000);
      expect(octAfter.incomeItems[0]?.occurredOn).toBe("2026-11-02");
      expect(octAfter.incomeItems[0]?.effectiveMonth).toBe("2026-10");
      expect(octAfter.totalExpenses).toBe(0);

      expect(novAfter.totalIncome).toBe(2_600_000);
      expect(novAfter.incomeItems).toHaveLength(1);
      expect(novAfter.totalExpenses).toBe(150_000);
      verifyDb.close();

      // 3) `tranki tx --income --month 2026-10` returns only the moved credit
      logs.length = 0;
      expect(
        await runCli(["tx", "--income", "--month", "2026-10", "--db", dbPath, "--json"]),
      ).toBe(0);
      const octInflows = JSON.parse(logs.join("\n")) as Array<{
        occurredOn: string;
        budgetMonth: string | null;
        effectiveMonth: string;
        amount: number;
      }>;
      expect(octInflows).toHaveLength(1);
      expect(octInflows[0]).toMatchObject({
        occurredOn: "2026-11-02",
        budgetMonth: "2026-10",
        effectiveMonth: "2026-10",
        amount: 2_500_000,
      });

      // 4) `tranki report 2026-11` displays Income Breakdown and CC statement cycle badge
      logs.length = 0;
      expect(
        await runCli(["report", "2026-11", "--db", dbPath, "--en"]),
      ).toBe(0);
      const reportOut = logs.join("\n");
      expect(reportOut).toContain("CC: statement cycle");
      expect(reportOut).toContain("Income Breakdown (1)");
      expect(reportOut).toContain("ABONO SUELDO NOVIEMBRE");

      // 5) `tranki tx move <id> --reset` reverts manual budget_month back to calendar month
      logs.length = 0;
      expect(
        await runCli(["tx", "move", octSalaryLate.id.slice(0, 8), "--reset", "--db", dbPath]),
      ).toBe(0);
      const resetDb = new TrankiDatabase(dbPath);
      expect(resetDb.getTransactionById(octSalaryLate.id)?.budgetMonth).toBeNull();
      expect(resetDb.getTransactionById(octSalaryLate.id)?.effectiveMonth).toBe("2026-11");
      resetDb.close();
    } finally {
      console.log = origLog;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
