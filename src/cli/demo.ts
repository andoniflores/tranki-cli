import { resolveCategoryByRules } from "../core/categorize.js";
import { detectInternalTransfers } from "../core/transfers.js";
import type { TrankiDatabase } from "../db/database.js";
import { normalizeMerchantDescription } from "../parsers/normalize.js";

/**
 * Populates a realistic 3-month Chilean household dataset (2026-09, 2026-10, 2026-11)
 * with Banco Falabella CC + CMR, cardholders T/A1, internal transfer matching,
 * active cuotas, discretionary leaks, budgets, commitments, and savings goals.
 */
export function seedDemoData(db: TrankiDatabase): {
  months: string[];
  transactionsAdded: number;
  transfersLinked: number;
  alreadySeeded?: boolean;
} {
  if (db.listTransactions({ includeTransfers: true }).length > 0) {
    return {
      months: db.getDistinctMonths(),
      transactionsAdded: 0,
      transfersLinked: 0,
      alreadySeeded: true,
    };
  }

  db.updateSettings({
    householdName: "Mi Hogar (Demo)",
    locale: "es",
    currency: "CLP",
    expectedMonthlyIncome: 2_650_000,
  });

  const owner = db.findMemberByName("Titular") ?? db.addMember("Titular", "owner", "es");
  const partner = db.findMemberByName("Pareja") ?? db.addMember("Pareja", "member", "es");

  const cc =
    db.findAccountByIdOrName("Cuenta Corriente Banco Falabella") ??
    db.createAccount({
      name: "Cuenta Corriente Banco Falabella",
      bankCode: "banco-falabella",
      kind: "checking",
      ownerMemberId: owner.id,
    });

  const cmr =
    db.findAccountByIdOrName("Tarjeta CMR Banco Falabella") ??
    db.createAccount({
      name: "Tarjeta CMR Banco Falabella",
      bankCode: "banco-falabella",
      kind: "credit_card",
      ownerMemberId: owner.id,
    });

  db.upsertCardholder({
    accountId: cmr.id,
    code: "T",
    role: "primary",
    label: "Titular (CMR)",
    memberId: owner.id,
    maskedCardNumber: "**** 4821",
  });
  db.upsertCardholder({
    accountId: cmr.id,
    code: "A1",
    role: "additional",
    label: "Pareja (Adicional)",
    memberId: partner.id,
    maskedCardNumber: "**** 9914",
  });

  // Default monthly budgets
  const defaultBudgets: Record<string, number> = {
    housing: 780_000,
    utilities: 140_000,
    groceries: 360_000,
    transport: 150_000,
    health: 80_000,
    delivery: 70_000,
    dining: 90_000,
    subscriptions: 55_000,
    shopping: 120_000,
    entertainment: 60_000,
  };
  for (const [cat, amt] of Object.entries(defaultBudgets)) {
    db.setBudget("default", cat, amt);
  }

  // Fixed commitments
  if (db.listCommitments().length === 0) {
    db.addCommitment({ name: "Arriendo Departamento", categoryKey: "housing", amount: 650_000, dayOfMonth: 5 });
    db.addCommitment({ name: "Gastos Comunes", categoryKey: "housing", amount: 125_000, dayOfMonth: 10 });
    db.addCommitment({ name: "Internet Fibra Entel", categoryKey: "utilities", amount: 34_990, dayOfMonth: 15 });
    db.addCommitment({ name: "Netflix Estándar", categoryKey: "subscriptions", amount: 9_990, dayOfMonth: 8 });
    db.addCommitment({ name: "Spotify Duo", categoryKey: "subscriptions", amount: 6_490, dayOfMonth: 12 });
    db.addCommitment({ name: "Smart Fit Plan Black", categoryKey: "subscriptions", amount: 27_990, dayOfMonth: 1 });
  }

  // Savings goals
  if (db.listSavingsGoals().length === 0) {
    db.addSavingsGoal({
      name: "Fondo de Emergencia (6 meses)",
      targetAmount: 6_000_000,
      currentAmount: 2_100_000,
      targetDate: "2027-08-01",
      priority: 1,
    });
    db.addSavingsGoal({
      name: "Viaje Vacaciones Sur de Chile",
      targetAmount: 1_500_000,
      currentAmount: 420_000,
      targetDate: "2027-02-01",
      priority: 2,
    });
  }

  const userRules = db.listRules();
  const months = ["2026-09", "2026-10", "2026-11"];
  let transactionsAdded = 0;

  const addTx = (
    accountId: string,
    occurredOn: string,
    rawDescription: string,
    direction: "debit" | "credit",
    amount: number,
    opts?: {
      cardholderCode?: string;
      inst?: [number, number];
      forceCategory?: string;
    },
  ) => {
    const normalizedMerchant = normalizeMerchantDescription(rawDescription);
    const resolved = opts?.forceCategory
      ? { categoryKey: opts.forceCategory, source: "user" as const }
      : resolveCategoryByRules({
          normalizedMerchant,
          rawDescription,
          direction,
          userRules,
        });
    db.addManualTransaction({
      accountId,
      occurredOn,
      rawDescription,
      normalizedMerchant,
      direction,
      amount,
      categoryKey: resolved?.categoryKey ?? null,
      categorySource: resolved?.source ?? null,
      cardholderCode: opts?.cardholderCode ?? null,
      installmentCurrent: opts?.inst?.[0] ?? null,
      installmentTotal: opts?.inst?.[1] ?? null,
    });
    transactionsAdded++;
  };

  // Seed 3 months of realistic movements
  months.forEach((m, idx) => {
    const cmrBillPayment = [640_000, 710_000, 785_000][idx]!;

    // Cuenta Corriente: Income + fixed bills + CMR payment
    addTx(cc.id, `${m}-01`, "ABONO SUELDO EMPRESA TECH SPA", "credit", 2_650_000);
    addTx(cc.id, `${m}-05`, "TEF ARRIENDO DEPTO PROVIDENCIA", "debit", 650_000);
    addTx(cc.id, `${m}-10`, "COMUNIDADFELIZ GASTOS COMUNES", "debit", 125_000 + idx * 3_500);
    addTx(cc.id, `${m}-12`, "ENEL DISTRIBUCION CHILE", "debit", 48_500 + idx * 4_200);
    addTx(cc.id, `${m}-14`, "AGUAS ANDINAS S.A.", "debit", 22_800 + idx * 1_100);
    addTx(cc.id, `${m}-15`, "ENTEL HOGAR FIBRA", "debit", 34_990);
    addTx(cc.id, `${m}-16`, "WOM PLAN MOVIL", "debit", 19_990);
    addTx(cc.id, `${m}-18`, "PAGO TARJETA CMR BANCO FALABELLA", "debit", cmrBillPayment);

    // Matching CMR payment credit (will be auto-linked as InternalTransfer!)
    addTx(cmr.id, `${m}-18`, "ABONO PAGO CMR EN LINEA", "credit", cmrBillPayment);

    // Groceries (Jumbo / Lider / Santa Isabel)
    addTx(cmr.id, `${m}-03`, "JUMBO COSTANERA CENTER", "debit", 118_400 + idx * 12_000, { cardholderCode: "T" });
    addTx(cmr.id, `${m}-11`, "LIDER EXPRESS PROVIDENCIA", "debit", 86_200 + idx * 8_000, { cardholderCode: "A1" });
    addTx(cmr.id, `${m}-19`, "JUMBO BILBAO", "debit", 104_500 + idx * 9_500, { cardholderCode: "T" });
    addTx(cmr.id, `${m}-25`, "SANTA ISABEL MANUEL MONTT", "debit", 54_800 + idx * 6_000, { cardholderCode: "A1" });

    // Transport & Fuel
    addTx(cmr.id, `${m}-04`, "COPEC LAS CONDES", "debit", 58_000, { cardholderCode: "T" });
    addTx(cmr.id, `${m}-17`, "COPEC VITACURA", "debit", 54_000 + idx * 3_000, { cardholderCode: "T" });
    addTx(cmr.id, `${m}-09`, "UBER TRIP SANTIAGO", "debit", 12_400, { cardholderCode: "A1" });
    addTx(cmr.id, `${m}-21`, "UBER TRIP SANTIAGO", "debit", 14_800, { cardholderCode: "T" });
    addTx(cmr.id, `${m}-23`, "COSTANERA NORTE TAG", "debit", 24_500, { cardholderCode: "T" });

    // Delivery leaks (growing over the 3 months!)
    const deliveryOrders = idx === 2 ? 7 : 4 + idx;
    for (let d = 0; d < deliveryOrders; d++) {
      const day = String(Math.min(28, 2 + d * 4)).padStart(2, "0");
      addTx(
        cmr.id,
        `${m}-${day}`,
        d % 2 === 0 ? "PEDIDOSYA RESTAURANTES" : "UBER EATS CHILE",
        "debit",
        16_500 + d * 1_800,
        { cardholderCode: d % 2 === 0 ? "T" : "A1" },
      );
    }

    // Coffee & Dining leaks
    addTx(cmr.id, `${m}-06`, "STARBUCKS PROVIDENCIA", "debit", 8_900, { cardholderCode: "A1" });
    addTx(cmr.id, `${m}-13`, "STARBUCKS COSTANERA", "debit", 9_400, { cardholderCode: "A1" });
    addTx(cmr.id, `${m}-20`, "STARBUCKS PROVIDENCIA", "debit", 10_200, { cardholderCode: "T" });
    addTx(cmr.id, `${m}-22`, "SUSHI HOUSE PROVIDENCIA", "debit", 42_000 + idx * 6_000, { cardholderCode: "T" });
    addTx(cmr.id, `${m}-27`, "RESTAURANT LA MAR", "debit", 58_000 + idx * 8_000, { cardholderCode: "A1" });

    // Subscriptions
    addTx(cmr.id, `${m}-01`, "SMART FIT CHILE", "debit", 27_990, { cardholderCode: "T" });
    addTx(cmr.id, `${m}-08`, "NETFLIX.COM", "debit", 9_990, { cardholderCode: "T" });
    addTx(cmr.id, `${m}-12`, "SPOTIFY CHILE", "debit", 6_490, { cardholderCode: "A1" });
    addTx(cmr.id, `${m}-15`, "YOUTUBE PREMIUM", "debit", 5_900, { cardholderCode: "T" });
    addTx(cmr.id, `${m}-19`, "APPLE.COM/BILL ICLOUD", "debit", 2_990, { cardholderCode: "A1" });
    addTx(cmr.id, `${m}-24`, "OPENAI CHATGPT PLUS", "debit", 19_500, { cardholderCode: "T" });

    // Bank fees (catchable!)
    addTx(cmr.id, `${m}-28`, "COMISION MANTENCION CMR", "debit", 4_990, { cardholderCode: "T" });

    // Health
    addTx(cmr.id, `${m}-14`, "CRUZ VERDE FARMACIA", "debit", 29_800 + idx * 4_500, { cardholderCode: "A1" });

    // Active Installments (Cuotas) advancing each month
    addTx(cmr.id, `${m}-05`, "FALABELLA.COM NOTEBOOK", "debit", 74_990, {
      cardholderCode: "T",
      inst: [4 + idx, 12],
    });
    addTx(cmr.id, `${m}-07`, "SODIMAC HOMECENTER MUEBLE", "debit", 41_500, {
      cardholderCode: "A1",
      inst: [3 + idx, 6],
    });
    addTx(cmr.id, `${m}-10`, "DECATHLON BICICLETA", "debit", 32_000, {
      cardholderCode: "T",
      inst: [1 + idx, 3],
    });

    // Extra shopping spike in latest month
    if (idx === 2) {
      addTx(cmr.id, `${m}-16`, "MERCADOLIBRE ELECTRONICA", "debit", 89_900, { cardholderCode: "T" });
      addTx(cmr.id, `${m}-21`, "ZARA PARQUE ARAUCO", "debit", 64_990, { cardholderCode: "A1" });
      // One uncategorized merchant so user can try `tranki categorize`!
      addTx(cmr.id, `${m}-26`, "ALMACEN DON PEPE BARRIO ITALIA", "debit", 23_400, { cardholderCode: "T" });
    }
  });

  // Auto-detect and link all internal transfers
  const allTxs = db.listTransactions({ includeTransfers: true });
  const candidates = detectInternalTransfers(allTxs);
  for (const cand of candidates) {
    db.linkInternalTransfer(cand.debitTx.id, cand.creditTx.id);
  }

  return {
    months,
    transactionsAdded,
    transfersLinked: candidates.length,
  };
}
