import { describe, expect, it } from "vitest";
import { parseInlineSplitSpecs } from "../cli/receipt-commands.js";
import { computeMonthlySummary } from "../core/analytics.js";
import { TrankiDatabase } from "../db/database.js";
import {
  htmlToPlainLines,
  matchBroadMerchant,
  parseReceiptContent,
  suggestItemCategory,
} from "../email/receipts.js";

describe("Broad merchant matching & Chilean item-level receipt parser", () => {
  it("matches broad multi-category merchants and ignores CMR bank payments", () => {
    expect(
      matchBroadMerchant({
        normalizedMerchant: "LIDER EXPRESS PROVIDENCIA",
        rawDescription: "LIDER EXPRESS PROVIDENCIA",
      })?.key,
    ).toBe("lider");

    expect(
      matchBroadMerchant({
        normalizedMerchant: "FALABELLA.COM CHILE",
        rawDescription: "FALABELLA.COM CHILE",
      })?.key,
    ).toBe("falabella");

    expect(
      matchBroadMerchant({
        normalizedMerchant: "UBER EATS CHILE",
        rawDescription: "UBER EATS CHILE",
      })?.key,
    ).toBe("ubereats");

    expect(
      matchBroadMerchant({
        normalizedMerchant: "PAGO TARJETA CMR BANCO FALABELLA",
        rawDescription: "PAGO TARJETA CMR BANCO FALABELLA",
      }),
    ).toBeUndefined();
  });

  it("parses an Uber Eats HTML receipt, extracts restaurant name, and reconciles delivery/tip difference", () => {
    const html = `
      <html><body>
        <h1>Tu pedido de Sushi Nikkei Providencia</h1>
        <table>
          <tr><td>2 x Gyozas de Pollo</td><td>$ 9.980</td></tr>
          <tr><td>1 x Roll Acevichado</td><td>$ 11.990</td></tr>
          <tr><td>Subtotal</td><td>$ 21.970</td></tr>
          <tr><td>Total a pagar</td><td>$ 25.970</td></tr>
        </table>
      </body></html>
    `;
    const lines = htmlToPlainLines(html);
    const parsed = parseReceiptContent({
      subject: "Tu recibo de Uber Eats",
      lines,
      expectedTotal: 25_970,
      fallbackCategory: "delivery",
    });

    expect(parsed.merchantDetail).toBe("Sushi Nikkei Providencia");
    expect(parsed.reconciledToTransaction).toBe(true);
    expect(parsed.extractedSum).toBe(25_970);
    expect(parsed.items).toHaveLength(3); // 2 food items + $4.000 delivery/tip difference
    expect(parsed.items[2]!.amount).toBe(4_000);
  });

  it("parses a multi-category Lider boleta and suggests fine-grained categories per item", () => {
    const lines = [
      "BOLETA ELECTRONICA N 987654",
      "R.U.T. 76.123.456-7",
      "LECHE ENTERA COLUN 1L   2   1.190   2.380",
      "ARENA SANITARIA GATO 4KG   $ 12.990",
      "SHAMPOO PANTENE 400ML   $ 5.990",
      "TOSTADORA ELECTRICA OSTER   $ 29.990",
      "SUBTOTAL   $ 51.350",
      "IVA 19%   $ 8.199",
      "TOTAL A PAGAR   $ 51.350",
    ];

    const parsed = parseReceiptContent({
      subject: "Tu boleta electrónica Lider",
      lines,
      expectedTotal: 51_350,
      fallbackCategory: "groceries",
    });

    expect(parsed.reconciledToTransaction).toBe(true);
    expect(parsed.items).toHaveLength(4);
    expect(parsed.items.map((i) => i.suggestedCategoryKey)).toEqual([
      "groceries",
      "pets",
      "personal",
      "shopping",
    ]);
    expect(suggestItemCategory("PARACETAMOL 500MG", "other")).toBe("health");
  });
});

describe("Transaction splits & analytics integration", () => {
  it("parses inline split specs including =rest and x= excluded items", () => {
    const valid = new Set(["groceries", "pets", "personal", "shopping"]);
    const specs = parseInlineSplitSpecs(
      ["groceries=80k:Comida", "x=45k:Tostadora mudanza", "pets=rest:Arena gato"],
      145_000,
      valid,
    );
    expect(specs).toHaveLength(3);
    expect(specs[0]).toMatchObject({ amount: 80_000, categoryKey: "groceries", excludedFromBudget: false });
    expect(specs[1]).toMatchObject({ amount: 45_000, categoryKey: null, excludedFromBudget: true, excludeReason: "Tostadora mudanza" });
    expect(specs[2]).toMatchObject({ amount: 20_000, categoryKey: "pets", excludedFromBudget: false });
  });

  it("enforces exact CLP sum invariant and expands splits accurately in computeMonthlySummary", () => {
    const db = new TrankiDatabase(":memory:");
    try {
      const acc = db.createAccount({
        name: "Tarjeta CMR",
        bankCode: "banco-falabella",
        kind: "credit_card",
      });
      const tx = db.addManualTransaction({
        accountId: acc.id,
        occurredOn: "2026-11-14",
        rawDescription: "LIDER EXPRESS PROVIDENCIA",
        normalizedMerchant: "LIDER EXPRESS PROVIDENCIA",
        direction: "debit",
        amount: 145_000,
        categoryKey: "groceries",
      });

      // Must reject mismatching sum
      expect(() =>
        db.setTransactionSplits(tx.id, [
          { description: "Comida", amount: 100_000, categoryKey: "groceries" },
        ]),
      ).toThrow(/must equal parent transaction amount/);

      // Apply exact 3-way split (including 1 excluded one-off item!)
      db.setTransactionSplits(tx.id, [
        { description: "Comida semanal", amount: 80_000, categoryKey: "groceries" },
        { description: "Arena y comida gato", amount: 20_000, categoryKey: "pets" },
        {
          description: "Tostadora casa nueva",
          amount: 45_000,
          categoryKey: null,
          excludedFromBudget: true,
          excludeReason: "Mudanza",
        },
      ]);

      const summary = computeMonthlySummary(db, "2026-11");
      expect(summary.totalExpenses).toBe(100_000); // $80k + $20k (excludes $45k one-off)
      expect(summary.excludedOneOffsCount).toBe(1);
      expect(summary.excludedOneOffsExpenses).toBe(45_000);
      expect(
        summary.categories.find((c) => c.categoryKey === "groceries")?.actual,
      ).toBe(80_000);
      expect(
        summary.categories.find((c) => c.categoryKey === "pets")?.actual,
      ).toBe(20_000);

      // With includeExcluded: true, full $145.000 is visible
      const rawSummary = computeMonthlySummary(db, "2026-11", {
        includeExcluded: true,
      });
      expect(rawSummary.totalExpenses).toBe(145_000);

      // Unsplit restores single parent category
      expect(db.clearTransactionSplits(tx.id)).toBe(3);
      const restored = computeMonthlySummary(db, "2026-11");
      expect(restored.totalExpenses).toBe(145_000);
      expect(
        restored.categories.find((c) => c.categoryKey === "groceries")?.actual,
      ).toBe(145_000);
    } finally {
      db.close();
    }
  });
});
