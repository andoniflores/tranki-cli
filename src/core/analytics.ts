import type { TrankiDatabase } from "../db/database.js";
import { addMonths, normalizeMonth } from "./chilean.js";
import type {
  Category,
  Commitment,
  SavingsGoal,
  TransactionRecord,
} from "./types.js";

export interface CategoryBudgetRow {
  categoryKey: string;
  labelEn: string;
  labelEs: string;
  isEssential: boolean;
  actual: number;
  budget: number | null;
  budgetSource: "month" | "default" | null;
  remaining: number | null;
  percentOfBudget: number | null;
  percentOfSpend: number;
  prevMonthActual: number;
  momDelta: number;
  momDeltaPct: number | null;
  transactionCount: number;
  status: "ok" | "warn" | "over" | "unbudgeted";
}

export interface MerchantSpendRow {
  merchant: string;
  categoryKey: string | null;
  totalAmount: number;
  transactionCount: number;
  avgTicket: number;
  percentOfSpend: number;
}

export interface CardholderSpendRow {
  key: string;
  label: string;
  totalAmount: number;
  transactionCount: number;
  percentOfSpend: number;
}

export interface IncomeItemRow {
  id: string;
  occurredOn: string;
  budgetMonth: string | null;
  effectiveMonth: string;
  description: string;
  merchant: string;
  categoryKey: string | null;
  accountName: string;
  amount: number;
}

export interface MonthlySummary {
  month: string;
  prevMonth: string;
  totalIncome: number;
  incomeItems: IncomeItemRow[];
  totalExpenses: number;
  netSavings: number;
  savingsRatePct: number;
  essentialExpenses: number;
  discretionaryExpenses: number;
  totalBudgeted: number;
  budgetRemaining: number;
  excludedTransfersCount: number;
  excludedTransfersAmount: number;
  excludedOneOffsCount: number;
  excludedOneOffsIncome: number;
  excludedOneOffsExpenses: number;
  uncategorizedCount: number;
  uncategorizedAmount: number;
  categories: CategoryBudgetRow[];
  topMerchants: MerchantSpendRow[];
  cardholders: CardholderSpendRow[];
  transactionCount: number;
}

export interface MonthlyFilterOptions {
  accountId?: string;
  cardholderCode?: string;
  memberId?: string;
  includeExcluded?: boolean;
}

function isExpenseTx(tx: TransactionRecord): boolean {
  if (tx.isSyntheticAdjustment) return false;
  if (tx.internalTransferPairId || tx.categoryKey === "internal_transfer") {
    return false;
  }
  return tx.direction === "debit";
}

function isIncomeTx(tx: TransactionRecord): boolean {
  if (tx.isSyntheticAdjustment) return false;
  if (tx.internalTransferPairId || tx.categoryKey === "internal_transfer") {
    return false;
  }
  if (tx.direction !== "credit") return false;
  // Credit card refunds reduce expenses unless explicitly marked income
  if (tx.accountKind === "credit_card" && tx.categoryKey !== "income") {
    return false;
  }
  return true;
}

function isCreditCardRefund(tx: TransactionRecord): boolean {
  if (tx.isSyntheticAdjustment) return false;
  if (tx.internalTransferPairId || tx.categoryKey === "internal_transfer") {
    return false;
  }
  return (
    tx.direction === "credit" &&
    tx.accountKind === "credit_card" &&
    tx.categoryKey !== "income"
  );
}

export function computeMonthlySummary(
  db: TrankiDatabase,
  rawMonth: string,
  filter: MonthlyFilterOptions = {},
): MonthlySummary {
  const month = normalizeMonth(rawMonth);
  const prevMonth = addMonths(month, -1);

  const allTxs = db.listTransactions({
    month,
    accountId: filter.accountId,
    cardholderCode: filter.cardholderCode,
    memberId: filter.memberId,
    includeTransfers: true,
    includeSynthetic: false,
  });

  const prevTxs = db.listTransactions({
    month: prevMonth,
    accountId: filter.accountId,
    cardholderCode: filter.cardholderCode,
    memberId: filter.memberId,
    includeTransfers: false,
    includeExcluded: filter.includeExcluded ?? false,
    includeSynthetic: false,
  });

  const catMap = db.getCategoryMap();
  const effectiveBudgets = db.getEffectiveBudgetsForMonth(month);
  const splitsMap = db.getSplitsMapForTransactions(allTxs.map((t) => t.id));
  const prevSplitsMap = db.getSplitsMapForTransactions(prevTxs.map((t) => t.id));

  let totalIncome = 0;
  let totalExpenses = 0;
  let excludedTransfersCount = 0;
  let excludedTransfersAmount = 0;
  let excludedOneOffsCount = 0;
  let excludedOneOffsIncome = 0;
  let excludedOneOffsExpenses = 0;
  let uncategorizedCount = 0;
  let uncategorizedAmount = 0;

  const spendByCat = new Map<string, { amount: number; count: number }>();
  const spendByMerchant = new Map<
    string,
    { amount: number; count: number; categoryKey: string | null }
  >();
  const spendByCardholder = new Map<
    string,
    { label: string; amount: number; count: number }
  >();
  const incomeItems: IncomeItemRow[] = [];

  for (const tx of allTxs) {
    if (tx.internalTransferPairId || tx.categoryKey === "internal_transfer") {
      excludedTransfersCount++;
      if (tx.direction === "debit") {
        excludedTransfersAmount += tx.amount;
      }
      continue;
    }

    if (tx.excludedFromBudget && !filter.includeExcluded) {
      excludedOneOffsCount++;
      if (tx.direction === "credit") {
        excludedOneOffsIncome += tx.amount;
      } else {
        excludedOneOffsExpenses += tx.amount;
      }
      continue;
    }

    if (isIncomeTx(tx)) {
      totalIncome += tx.amount;
      incomeItems.push({
        id: tx.id,
        occurredOn: tx.occurredOn,
        budgetMonth: tx.budgetMonth,
        effectiveMonth: tx.effectiveMonth,
        description: tx.rawDescription,
        merchant: tx.normalizedMerchant,
        categoryKey: tx.categoryKey,
        accountName: tx.accountName ?? tx.accountId,
        amount: tx.amount,
      });
      continue;
    }

    const sign = isExpenseTx(tx) ? 1 : isCreditCardRefund(tx) ? -1 : 0;
    if (sign === 0) continue;

    const childSplits = splitsMap.get(tx.id);
    const legs =
      childSplits && childSplits.length > 0
        ? childSplits.map((s) => ({
            amount: s.amount,
            categoryKey: s.categoryKey,
            excludedFromBudget: s.excludedFromBudget,
          }))
        : [
            {
              amount: tx.amount,
              categoryKey: tx.categoryKey,
              excludedFromBudget: false,
            },
          ];

    let includedTxSpend = 0;
    let firstIncludedCat: string | null = null;

    for (const leg of legs) {
      if (leg.excludedFromBudget && !filter.includeExcluded) {
        excludedOneOffsCount++;
        if (sign > 0) excludedOneOffsExpenses += leg.amount;
        else excludedOneOffsIncome += leg.amount;
        continue;
      }

      const signedSpend = sign * leg.amount;
      totalExpenses += signedSpend;
      includedTxSpend += signedSpend;
      if (firstIncludedCat === null && leg.categoryKey) {
        firstIncludedCat = leg.categoryKey;
      }

      const catKey = leg.categoryKey ?? "uncategorized";
      if (!leg.categoryKey && signedSpend > 0) {
        uncategorizedCount++;
        uncategorizedAmount += signedSpend;
      }

      const prevCat = spendByCat.get(catKey) ?? { amount: 0, count: 0 };
      spendByCat.set(catKey, {
        amount: prevCat.amount + signedSpend,
        count: prevCat.count + 1,
      });
    }

    if (includedTxSpend !== 0) {
      const mKey = tx.normalizedMerchant;
      const prevM = spendByMerchant.get(mKey) ?? {
        amount: 0,
        count: 0,
        categoryKey: firstIncludedCat ?? tx.categoryKey,
      };
      spendByMerchant.set(mKey, {
        amount: prevM.amount + includedTxSpend,
        count: prevM.count + 1,
        categoryKey: prevM.categoryKey ?? firstIncludedCat ?? tx.categoryKey,
      });

      if (tx.cardholderCode || tx.attributedMemberName) {
        const chKey =
          tx.attributedMemberId ?? `${tx.accountId}:${tx.cardholderCode}`;
        const chLabel =
          tx.attributedMemberName ??
          tx.cardholderLabel ??
          `Card ${tx.cardholderCode}`;
        const prevCh = spendByCardholder.get(chKey) ?? {
          label: chLabel,
          amount: 0,
          count: 0,
        };
        spendByCardholder.set(chKey, {
          label: prevCh.label,
          amount: prevCh.amount + includedTxSpend,
          count: prevCh.count + 1,
        });
      }
    }
  }

  const prevSpendByCat = new Map<string, number>();
  for (const tx of prevTxs) {
    const sign = isExpenseTx(tx) ? 1 : isCreditCardRefund(tx) ? -1 : 0;
    if (sign === 0) continue;
    const childSplits = prevSplitsMap.get(tx.id);
    if (childSplits && childSplits.length > 0) {
      for (const s of childSplits) {
        if (s.excludedFromBudget && !filter.includeExcluded) continue;
        const catKey = s.categoryKey ?? "uncategorized";
        prevSpendByCat.set(
          catKey,
          (prevSpendByCat.get(catKey) ?? 0) + sign * s.amount,
        );
      }
    } else {
      const catKey = tx.categoryKey ?? "uncategorized";
      prevSpendByCat.set(
        catKey,
        (prevSpendByCat.get(catKey) ?? 0) + sign * tx.amount,
      );
    }
  }

  const allCategoryKeys = new Set<string>([
    ...spendByCat.keys(),
    ...effectiveBudgets.keys(),
  ]);

  let essentialExpenses = 0;
  let discretionaryExpenses = 0;
  let totalBudgeted = 0;

  const categories: CategoryBudgetRow[] = [];
  for (const key of allCategoryKeys) {
    const catMeta: Category | undefined = catMap.get(key);
    if (catMeta && (catMeta.kind === "income" || catMeta.kind === "transfer")) {
      continue;
    }

    const stats = spendByCat.get(key) ?? { amount: 0, count: 0 };
    const actual = Math.max(0, stats.amount);
    const budgetEntry = effectiveBudgets.get(key);
    const budget = budgetEntry ? budgetEntry.amount : null;
    if (budget !== null) totalBudgeted += budget;

    const isEssential = catMeta?.isEssential ?? false;
    if (isEssential) essentialExpenses += actual;
    else discretionaryExpenses += actual;

    const remaining = budget !== null ? budget - actual : null;
    const percentOfBudget =
      budget !== null && budget > 0 ? Math.round((actual / budget) * 100) : null;
    const percentOfSpend =
      totalExpenses > 0 ? Math.round((actual / totalExpenses) * 1000) / 10 : 0;

    const prevMonthActual = Math.max(0, prevSpendByCat.get(key) ?? 0);
    const momDelta = actual - prevMonthActual;
    const momDeltaPct =
      prevMonthActual > 0
        ? Math.round((momDelta / prevMonthActual) * 100)
        : null;

    let status: CategoryBudgetRow["status"] = "unbudgeted";
    if (budget !== null) {
      if (actual > budget) status = "over";
      else if (budget > 0 && actual / budget >= 0.8) status = "warn";
      else status = "ok";
    }

    categories.push({
      categoryKey: key,
      labelEn:
        catMeta?.labelEn ?? (key === "uncategorized" ? "Uncategorized" : key),
      labelEs:
        catMeta?.labelEs ?? (key === "uncategorized" ? "Sin categoría" : key),
      isEssential,
      actual,
      budget,
      budgetSource: budgetEntry?.source ?? null,
      remaining,
      percentOfBudget,
      percentOfSpend,
      prevMonthActual,
      momDelta,
      momDeltaPct,
      transactionCount: stats.count,
      status,
    });
  }

  categories.sort((a, b) => b.actual - a.actual || (b.budget ?? 0) - (a.budget ?? 0));

  const topMerchants: MerchantSpendRow[] = [...spendByMerchant.entries()]
    .filter(([, v]) => v.amount > 0)
    .map(([merchant, v]) => ({
      merchant,
      categoryKey: v.categoryKey,
      totalAmount: v.amount,
      transactionCount: v.count,
      avgTicket: Math.round(v.amount / v.count),
      percentOfSpend:
        totalExpenses > 0
          ? Math.round((v.amount / totalExpenses) * 1000) / 10
          : 0,
    }))
    .sort((a, b) => b.totalAmount - a.totalAmount);

  const cardholders: CardholderSpendRow[] = [...spendByCardholder.entries()]
    .filter(([, v]) => v.amount > 0)
    .map(([key, v]) => ({
      key,
      label: v.label,
      totalAmount: v.amount,
      transactionCount: v.count,
      percentOfSpend:
        totalExpenses > 0
          ? Math.round((v.amount / totalExpenses) * 1000) / 10
          : 0,
    }))
    .sort((a, b) => b.totalAmount - a.totalAmount);

  incomeItems.sort(
    (a, b) => b.amount - a.amount || b.occurredOn.localeCompare(a.occurredOn),
  );

  const netSavings = totalIncome - totalExpenses;
  const savingsRatePct =
    totalIncome > 0 ? Math.round((netSavings / totalIncome) * 1000) / 10 : 0;

  return {
    month,
    prevMonth,
    totalIncome,
    incomeItems,
    totalExpenses,
    netSavings,
    savingsRatePct,
    essentialExpenses,
    discretionaryExpenses,
    totalBudgeted,
    budgetRemaining: totalBudgeted - totalExpenses,
    excludedTransfersCount,
    excludedTransfersAmount,
    excludedOneOffsCount,
    excludedOneOffsIncome,
    excludedOneOffsExpenses,
    uncategorizedCount,
    uncategorizedAmount,
    categories,
    topMerchants,
    cardholders,
    transactionCount: allTxs.length,
  };
}

// --- Multi-Month Trends ---

export interface CategoryTrendRow {
  categoryKey: string;
  labelEn: string;
  labelEs: string;
  monthlyValues: number[];
  average: number;
  latest: number;
  trend: "up" | "down" | "flat";
}

export interface SpendingTrendsReport {
  months: string[];
  monthlyIncome: number[];
  monthlyExpenses: number[];
  monthlyNet: number[];
  averageIncome: number;
  averageExpenses: number;
  averageNet: number;
  categories: CategoryTrendRow[];
}

export function computeSpendingTrends(
  db: TrankiDatabase,
  endMonth: string,
  numMonths = 6,
): SpendingTrendsReport {
  const normEnd = normalizeMonth(endMonth);
  const months: string[] = [];
  for (let i = numMonths - 1; i >= 0; i--) {
    months.push(addMonths(normEnd, -i));
  }

  const summaries = months.map((m) => computeMonthlySummary(db, m));
  const monthlyIncome = summaries.map((s) => s.totalIncome);
  const monthlyExpenses = summaries.map((s) => s.totalExpenses);
  const monthlyNet = summaries.map((s) => s.netSavings);

  const activeMonthsCount =
    summaries.filter((s) => s.totalExpenses > 0 || s.totalIncome > 0).length || 1;
  const averageIncome = Math.round(
    monthlyIncome.reduce((a, b) => a + b, 0) / activeMonthsCount,
  );
  const averageExpenses = Math.round(
    monthlyExpenses.reduce((a, b) => a + b, 0) / activeMonthsCount,
  );
  const averageNet = averageIncome - averageExpenses;

  const catKeys = new Set<string>();
  for (const s of summaries) {
    for (const c of s.categories) {
      if (c.actual > 0) catKeys.add(c.categoryKey);
    }
  }
  const catMap = db.getCategoryMap();

  const categories: CategoryTrendRow[] = [];
  for (const key of catKeys) {
    const meta = catMap.get(key);
    const values = summaries.map(
      (s) => s.categories.find((c) => c.categoryKey === key)?.actual ?? 0,
    );
    const nonZeroMonths = values.filter((v) => v > 0).length || 1;
    const average = Math.round(
      values.reduce((a, b) => a + b, 0) / nonZeroMonths,
    );
    const latest = values[values.length - 1] ?? 0;
    const prev = values.length >= 2 ? (values[values.length - 2] ?? 0) : 0;

    let trend: "up" | "down" | "flat" = "flat";
    if (prev > 0) {
      const ratio = (latest - prev) / prev;
      if (ratio >= 0.1) trend = "up";
      else if (ratio <= -0.1) trend = "down";
    } else if (latest > 0) {
      trend = "up";
    }

    categories.push({
      categoryKey: key,
      labelEn: meta?.labelEn ?? (key === "uncategorized" ? "Uncategorized" : key),
      labelEs: meta?.labelEs ?? (key === "uncategorized" ? "Sin categoría" : key),
      monthlyValues: values,
      average,
      latest,
      trend,
    });
  }

  categories.sort((a, b) => b.average - a.average);

  return {
    months,
    monthlyIncome,
    monthlyExpenses,
    monthlyNet,
    averageIncome,
    averageExpenses,
    averageNet,
    categories,
  };
}

// --- Cut-Finder Analysis ---

export interface BudgetOverrunFinding {
  categoryKey: string;
  labelEn: string;
  labelEs: string;
  actual: number;
  budget: number;
  overrun: number;
  overrunPct: number;
}

export interface DiscretionaryLeakFinding {
  merchant: string;
  categoryKey: string;
  transactionCount: number;
  monthlyTotal: number;
  avgTicket: number;
  annualizedTotal: number;
}

export interface RecurringChargeFinding {
  merchant: string;
  categoryKey: string | null;
  monthsSeen: number;
  avgMonthlyAmount: number;
  latestAmount: number;
  annualizedTotal: number;
  isBankFee: boolean;
}

export interface SpendingSpikeFinding {
  categoryKey: string;
  labelEn: string;
  labelEs: string;
  currentAmount: number;
  baselineAverage: number;
  spikeAmount: number;
  spikePct: number;
}

export interface CutAnalysisReport {
  month: string;
  totalExpenses: number;
  discretionaryExpenses: number;
  discretionarySharePct: number;
  budgetOverruns: BudgetOverrunFinding[];
  discretionaryLeaks: DiscretionaryLeakFinding[];
  recurringCharges: RecurringChargeFinding[];
  bankFeesTotal: number;
  spendingSpikes: SpendingSpikeFinding[];
  potentialMonthlySavings: {
    conservative: number;
    aggressive: number;
  };
  potentialAnnualSavings: {
    conservative: number;
    aggressive: number;
  };
}

export function analyzeCuts(
  db: TrankiDatabase,
  rawMonth: string,
): CutAnalysisReport {
  const month = normalizeMonth(rawMonth);
  const summary = computeMonthlySummary(db, month);
  const catMap = db.getCategoryMap();

  // 1. Budget overruns
  const budgetOverruns: BudgetOverrunFinding[] = summary.categories
    .filter((c) => c.budget !== null && c.actual > c.budget)
    .map((c) => ({
      categoryKey: c.categoryKey,
      labelEn: c.labelEn,
      labelEs: c.labelEs,
      actual: c.actual,
      budget: c.budget!,
      overrun: c.actual - c.budget!,
      overrunPct:
        c.budget! > 0 ? Math.round(((c.actual - c.budget!) / c.budget!) * 100) : 100,
    }))
    .sort((a, b) => b.overrun - a.overrun);

  // 2. Discretionary "leak" merchants (frequent non-essential purchases >= 2x/mo or > $25.000)
  const discretionaryLeaks: DiscretionaryLeakFinding[] = summary.topMerchants
    .filter((m) => {
      const cat = m.categoryKey ? catMap.get(m.categoryKey) : undefined;
      const isDiscretionary = cat ? !cat.isEssential : true;
      return (
        isDiscretionary &&
        m.categoryKey !== "fees" &&
        m.categoryKey !== "subscriptions" &&
        (m.transactionCount >= 2 || m.totalAmount >= 30_000)
      );
    })
    .map((m) => ({
      merchant: m.merchant,
      categoryKey: m.categoryKey ?? "uncategorized",
      transactionCount: m.transactionCount,
      monthlyTotal: m.totalAmount,
      avgTicket: m.avgTicket,
      annualizedTotal: m.totalAmount * 12,
    }))
    .sort((a, b) => b.monthlyTotal - a.monthlyTotal)
    .slice(0, 10);

  // 3. Recurring charges & subscriptions (look back 3 months including target month)
  const windowMonths = [addMonths(month, -2), addMonths(month, -1), month];
  const merchantMonthTotals = new Map<
    string,
    {
      categoryKey: string | null;
      byMonth: Map<string, number>;
    }
  >();

  for (const wm of windowMonths) {
    const txs = db.listTransactions({
      month: wm,
      includeTransfers: false,
      includeExcluded: false,
      includeSynthetic: false,
    });
    for (const tx of txs) {
      if (!isExpenseTx(tx)) continue;
      // Exclude installment purchases (tracked separately in cuotas)
      if (tx.installmentTotal && tx.installmentTotal > 1) continue;
      const entry = merchantMonthTotals.get(tx.normalizedMerchant) ?? {
        categoryKey: tx.categoryKey,
        byMonth: new Map<string, number>(),
      };
      entry.categoryKey = entry.categoryKey ?? tx.categoryKey;
      entry.byMonth.set(wm, (entry.byMonth.get(wm) ?? 0) + tx.amount);
      merchantMonthTotals.set(tx.normalizedMerchant, entry);
    }
  }

  const recurringCharges: RecurringChargeFinding[] = [];
  for (const [merchant, data] of merchantMonthTotals.entries()) {
    const cat = data.categoryKey ? catMap.get(data.categoryKey) : undefined;
    const isSubOrFee =
      data.categoryKey === "subscriptions" || data.categoryKey === "fees";
    const monthsSeen = data.byMonth.size;

    const values = [...data.byMonth.values()];
    const avg = Math.round(values.reduce((a, b) => a + b, 0) / values.length);
    const min = Math.min(...values);
    const max = Math.max(...values);
    const consistent = max > 0 && (max - min) / max <= 0.2;
    const latestAmount = data.byMonth.get(month) ?? values[values.length - 1] ?? 0;

    if (
      isSubOrFee ||
      (monthsSeen >= 2 && consistent && (!cat || !cat.isEssential))
    ) {
      recurringCharges.push({
        merchant,
        categoryKey: data.categoryKey,
        monthsSeen,
        avgMonthlyAmount: avg,
        latestAmount,
        annualizedTotal: avg * 12,
        isBankFee: data.categoryKey === "fees",
      });
    }
  }
  recurringCharges.sort((a, b) => b.avgMonthlyAmount - a.avgMonthlyAmount);

  const bankFeesTotal =
    summary.categories.find((c) => c.categoryKey === "fees")?.actual ?? 0;

  // 4. Spending spikes vs trailing 3-month baseline (excluding current month)
  const baselineMonths = [
    addMonths(month, -3),
    addMonths(month, -2),
    addMonths(month, -1),
  ];
  const baselineSummaries = baselineMonths
    .map((m) => computeMonthlySummary(db, m))
    .filter((s) => s.totalExpenses > 0);

  const spendingSpikes: SpendingSpikeFinding[] = [];
  if (baselineSummaries.length > 0) {
    for (const cat of summary.categories) {
      const priorValues = baselineSummaries
        .map((s) => s.categories.find((c) => c.categoryKey === cat.categoryKey)?.actual ?? 0)
        .filter((v) => v > 0);
      if (priorValues.length === 0) continue;
      const baselineAvg = Math.round(
        priorValues.reduce((a, b) => a + b, 0) / priorValues.length,
      );
      const spikeAmount = cat.actual - baselineAvg;
      const spikePct =
        baselineAvg > 0 ? Math.round((spikeAmount / baselineAvg) * 100) : 0;
      if (spikePct >= 20 && spikeAmount >= 15_000) {
        spendingSpikes.push({
          categoryKey: cat.categoryKey,
          labelEn: cat.labelEn,
          labelEs: cat.labelEs,
          currentAmount: cat.actual,
          baselineAverage: baselineAvg,
          spikeAmount,
          spikePct,
        });
      }
    }
  }
  spendingSpikes.sort((a, b) => b.spikeAmount - a.spikeAmount);

  // 5. Actionable savings estimate (conservative vs aggressive)
  const leaksTotal = discretionaryLeaks.reduce((acc, l) => acc + l.monthlyTotal, 0);
  const subsTotal = recurringCharges
    .filter((r) => r.categoryKey === "subscriptions")
    .reduce((acc, r) => acc + r.avgMonthlyAmount, 0);

  const conservative = Math.round(
    leaksTotal * 0.25 + subsTotal * 0.2 + bankFeesTotal,
  );
  const aggressive = Math.round(
    leaksTotal * 0.5 + subsTotal * 0.5 + bankFeesTotal,
  );

  const discretionarySharePct =
    summary.totalExpenses > 0
      ? Math.round((summary.discretionaryExpenses / summary.totalExpenses) * 1000) /
        10
      : 0;

  return {
    month,
    totalExpenses: summary.totalExpenses,
    discretionaryExpenses: summary.discretionaryExpenses,
    discretionarySharePct,
    budgetOverruns,
    discretionaryLeaks,
    recurringCharges,
    bankFeesTotal,
    spendingSpikes,
    potentialMonthlySavings: { conservative, aggressive },
    potentialAnnualSavings: {
      conservative: conservative * 12,
      aggressive: aggressive * 12,
    },
  };
}

// --- Active Installments (Cuotas) & Commitments Forecast ---

export interface ActiveInstallmentPlan {
  key: string;
  merchant: string;
  rawDescription: string;
  accountName: string;
  categoryKey: string | null;
  cardholderLabel: string | null;
  monthlyAmount: number;
  currentInstallment: number;
  totalInstallments: number;
  remainingInstallments: number;
  remainingTotalAmount: number;
  lastSeenMonth: string;
  payoffMonth: string;
}

export interface MonthlyCommitmentForecastRow {
  month: string;
  fixedCommitments: number;
  activeCuotas: number;
  totalCommitted: number;
  finishingCuotas: ActiveInstallmentPlan[];
  freedCashflowNextMonth: number;
}

export function extractActiveInstallments(
  db: TrankiDatabase,
  asOfMonth?: string,
): ActiveInstallmentPlan[] {
  const allTxs = db.listTransactions({
    includeTransfers: false,
    includeSynthetic: false,
  });

  const installmentTxs = allTxs.filter(
    (tx) =>
      tx.direction === "debit" &&
      tx.installmentCurrent !== null &&
      tx.installmentTotal !== null &&
      tx.installmentTotal > 1,
  );

  // Group by account + merchant + totalInstallments + monthlyAmount to find latest billed cuota
  const planMap = new Map<string, TransactionRecord>();
  for (const tx of installmentTxs) {
    const txMonth = tx.effectiveMonth || tx.occurredOn.slice(0, 7);
    if (asOfMonth && txMonth > asOfMonth) continue;

    const key = `${tx.accountId}|${tx.normalizedMerchant}|${tx.installmentTotal}|${tx.amount}`;
    const existing = planMap.get(key);
    if (
      !existing ||
      (tx.installmentCurrent! > existing.installmentCurrent!) ||
      (tx.installmentCurrent === existing.installmentCurrent &&
        tx.occurredOn > existing.occurredOn)
    ) {
      planMap.set(key, tx);
    }
  }

  const plans: ActiveInstallmentPlan[] = [];
  for (const [key, tx] of planMap.entries()) {
    const lastSeenMonth = tx.effectiveMonth || tx.occurredOn.slice(0, 7);
    const current = tx.installmentCurrent!;
    const total = tx.installmentTotal!;
    const remaining = Math.max(0, total - current);
    const payoffMonth = addMonths(lastSeenMonth, remaining);

    plans.push({
      key,
      merchant: tx.normalizedMerchant,
      rawDescription: tx.rawDescription,
      accountName: tx.accountName ?? "Credit Card",
      categoryKey: tx.categoryKey,
      cardholderLabel: tx.cardholderLabel ?? tx.cardholderCode ?? null,
      monthlyAmount: tx.amount,
      currentInstallment: current,
      totalInstallments: total,
      remainingInstallments: remaining,
      remainingTotalAmount: remaining * tx.amount,
      lastSeenMonth,
      payoffMonth,
    });
  }

  return plans.sort(
    (a, b) =>
      b.remainingTotalAmount - a.remainingTotalAmount ||
      b.monthlyAmount - a.monthlyAmount,
  );
}

export function forecastCommitments(
  db: TrankiDatabase,
  startMonth: string,
  monthsCount = 6,
): {
  fixedMonthlyTotal: number;
  activePlans: ActiveInstallmentPlan[];
  commitments: Commitment[];
  timeline: MonthlyCommitmentForecastRow[];
} {
  const start = normalizeMonth(startMonth);
  const commitments = db.listCommitments(true);
  const fixedMonthlyTotal = commitments.reduce((sum, c) => {
    return sum + (c.frequency === "yearly" ? Math.round(c.amount / 12) : c.amount);
  }, 0);

  const activePlans = extractActiveInstallments(db).filter(
    (p) => p.payoffMonth >= start,
  );

  const timeline: MonthlyCommitmentForecastRow[] = [];
  for (let i = 0; i < monthsCount; i++) {
    const m = addMonths(start, i);
    const activeInMonth = activePlans.filter(
      (p) => m >= p.lastSeenMonth && m <= p.payoffMonth,
    );
    const finishingInMonth = activeInMonth.filter((p) => p.payoffMonth === m);
    const activeCuotas = activeInMonth.reduce((sum, p) => sum + p.monthlyAmount, 0);
    const freedCashflowNextMonth = finishingInMonth.reduce(
      (sum, p) => sum + p.monthlyAmount,
      0,
    );

    timeline.push({
      month: m,
      fixedCommitments: fixedMonthlyTotal,
      activeCuotas,
      totalCommitted: fixedMonthlyTotal + activeCuotas,
      finishingCuotas: finishingInMonth,
      freedCashflowNextMonth,
    });
  }

  return {
    fixedMonthlyTotal,
    activePlans,
    commitments,
    timeline,
  };
}

// --- Deterministic ReallocationScenario ("What-If") Simulator ---

export interface ScenarioCutInput {
  mode: "percent" | "amount";
  value: number;
}

export interface GoalProjectionComparison {
  goal: SavingsGoal;
  remainingAmount: number;
  baselineMonths: number | null;
  baselineCompletionMonth: string | null;
  projectedMonths: number | null;
  projectedCompletionMonth: string | null;
  monthsSaved: number | null;
}

export interface ReallocationSimulationResult {
  baseMonth: string;
  baselineIncome: number;
  baselineExpenses: number;
  baselineMonthlySurplus: number;
  totalMonthlyCut: number;
  projectedExpenses: number;
  projectedMonthlySurplus: number;
  annualSavingsGained: number;
  appliedCategoryCuts: Array<{
    categoryKey: string;
    baselineSpend: number;
    cutAmount: number;
    projectedSpend: number;
  }>;
  cancelledCommitments: Array<{
    id: string;
    name: string;
    monthlySavings: number;
  }>;
  goalProjections: GoalProjectionComparison[];
}

export function simulateReallocation(
  db: TrankiDatabase,
  input: {
    baseMonth: string;
    categoryCuts: Record<string, ScenarioCutInput>;
    cancelledCommitmentNamesOrIds?: string[];
  },
): ReallocationSimulationResult {
  const baseMonth = normalizeMonth(input.baseMonth);
  const summary = computeMonthlySummary(db, baseMonth);
  const settings = db.getSettings();

  // If income wasn't recorded in that month's statements, fall back to configured expectedMonthlyIncome
  const baselineIncome =
    summary.totalIncome > 0
      ? summary.totalIncome
      : settings.expectedMonthlyIncome;
  const baselineExpenses = summary.totalExpenses;
  const baselineMonthlySurplus = baselineIncome - baselineExpenses;

  const appliedCategoryCuts: ReallocationSimulationResult["appliedCategoryCuts"] =
    [];
  let totalMonthlyCut = 0;

  for (const [categoryKey, cut] of Object.entries(input.categoryCuts)) {
    const catRow = summary.categories.find((c) => c.categoryKey === categoryKey);
    const baselineSpend = catRow?.actual ?? catRow?.budget ?? 0;
    let cutAmount =
      cut.mode === "percent"
        ? Math.round((baselineSpend * Math.min(100, Math.max(0, cut.value))) / 100)
        : Math.max(0, Math.round(cut.value));
    if (baselineSpend > 0) {
      cutAmount = Math.min(cutAmount, baselineSpend);
    }

    totalMonthlyCut += cutAmount;
    appliedCategoryCuts.push({
      categoryKey,
      baselineSpend,
      cutAmount,
      projectedSpend: Math.max(0, baselineSpend - cutAmount),
    });
  }

  const allCommitments = db.listCommitments(true);
  const cancelledCommitments: ReallocationSimulationResult["cancelledCommitments"] =
    [];
  for (const ref of input.cancelledCommitmentNamesOrIds ?? []) {
    const match = allCommitments.find(
      (c) =>
        c.id === ref ||
        c.id.startsWith(ref) ||
        c.name.toLowerCase().includes(ref.toLowerCase()),
    );
    if (!match) continue;
    const monthlySavings =
      match.frequency === "yearly" ? Math.round(match.amount / 12) : match.amount;
    totalMonthlyCut += monthlySavings;
    cancelledCommitments.push({
      id: match.id,
      name: match.name,
      monthlySavings,
    });
  }

  const projectedExpenses = Math.max(0, baselineExpenses - totalMonthlyCut);
  const projectedMonthlySurplus = baselineIncome - projectedExpenses;
  const annualSavingsGained = totalMonthlyCut * 12;

  const goals = db.listSavingsGoals();
  const goalProjections: GoalProjectionComparison[] = goals.map((goal) => {
    const remainingAmount = Math.max(0, goal.targetAmount - goal.currentAmount);
    if (remainingAmount === 0) {
      return {
        goal,
        remainingAmount: 0,
        baselineMonths: 0,
        baselineCompletionMonth: baseMonth,
        projectedMonths: 0,
        projectedCompletionMonth: baseMonth,
        monthsSaved: 0,
      };
    }

    const baselineMonths =
      baselineMonthlySurplus > 0
        ? Math.ceil(remainingAmount / baselineMonthlySurplus)
        : null;
    const projectedMonths =
      projectedMonthlySurplus > 0
        ? Math.ceil(remainingAmount / projectedMonthlySurplus)
        : null;

    return {
      goal,
      remainingAmount,
      baselineMonths,
      baselineCompletionMonth:
        baselineMonths !== null ? addMonths(baseMonth, baselineMonths) : null,
      projectedMonths,
      projectedCompletionMonth:
        projectedMonths !== null ? addMonths(baseMonth, projectedMonths) : null,
      monthsSaved:
        baselineMonths !== null && projectedMonths !== null
          ? baselineMonths - projectedMonths
          : null,
    };
  });

  return {
    baseMonth,
    baselineIncome,
    baselineExpenses,
    baselineMonthlySurplus,
    totalMonthlyCut,
    projectedExpenses,
    projectedMonthlySurplus,
    annualSavingsGained,
    appliedCategoryCuts,
    cancelledCommitments,
    goalProjections,
  };
}
