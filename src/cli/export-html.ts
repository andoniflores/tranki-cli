import {
  analyzeCuts,
  computeMonthlySummary,
  extractActiveInstallments,
} from "../core/analytics.js";
import { formatClp } from "../core/chilean.js";
import type { Locale, TransactionRecord } from "../core/types.js";
import type { TrankiDatabase } from "../db/database.js";

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function escapeCsvCell(s: string): string {
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function exportTransactionsCsv(transactions: readonly TransactionRecord[]): string {
  const header = [
    "date",
    "account",
    "direction",
    "amount_clp",
    "category",
    "merchant",
    "raw_description",
    "cardholder",
    "installment",
    "internal_transfer",
  ].join(",");

  const rows = transactions.map((tx) =>
    [
      tx.occurredOn,
      escapeCsvCell(tx.accountName ?? tx.accountId),
      tx.direction,
      String(tx.direction === "debit" ? -tx.amount : tx.amount),
      escapeCsvCell(tx.categoryKey ?? ""),
      escapeCsvCell(tx.normalizedMerchant),
      escapeCsvCell(tx.rawDescription),
      escapeCsvCell(tx.cardholderLabel ?? tx.cardholderCode ?? ""),
      tx.installmentCurrent && tx.installmentTotal
        ? `${tx.installmentCurrent}/${tx.installmentTotal}`
        : "",
      tx.internalTransferPairId ? "yes" : "no",
    ].join(","),
  );

  return [header, ...rows].join("\n") + "\n";
}

/**
 * Generates a self-contained single-file HTML report (zero external CDN or server required)
 * for visual inspection of monthly spending, budgets, cuts, and active cuotas.
 */
export function exportMonthlyHtmlReport(
  db: TrankiDatabase,
  month: string,
  locale: Locale,
): string {
  const settings = db.getSettings();
  const summary = computeMonthlySummary(db, month);
  const cuts = analyzeCuts(db, month);
  const cuotas = extractActiveInstallments(db, month).filter(
    (c) => c.remainingInstallments > 0,
  );
  const isEs = locale === "es";
  const fmt = (n: number) => formatClp(n, locale);

  const maxCatActual = Math.max(1, ...summary.categories.map((c) => c.actual));

  const categoryRowsHtml = summary.categories
    .map((cat) => {
      const label = isEs ? cat.labelEs : cat.labelEn;
      const barPct = Math.round((cat.actual / maxCatActual) * 100);
      const budgetPct =
        cat.budget && cat.budget > 0
          ? Math.min(100, Math.round((cat.actual / cat.budget) * 100))
          : 0;
      const statusClass =
        cat.status === "over"
          ? "bad"
          : cat.status === "warn"
            ? "warn"
            : cat.status === "ok"
              ? "good"
              : "muted";

      return `<tr>
        <td><strong>${escapeHtml(label)}</strong> <span class="tag">${cat.isEssential ? (isEs ? "Esencial" : "Essential") : isEs ? "Discrecional" : "Discretionary"}</span></td>
        <td class="num">${escapeHtml(fmt(cat.actual))}</td>
        <td class="num">${cat.budget !== null ? escapeHtml(fmt(cat.budget)) : "—"}</td>
        <td style="width:180px">
          <div class="bar-bg"><div class="bar-fill ${statusClass}" style="width:${cat.budget !== null ? budgetPct : barPct}%"></div></div>
        </td>
        <td class="num ${statusClass}">${cat.remaining !== null ? escapeHtml(fmt(cat.remaining)) : `${cat.percentOfSpend}%`}</td>
      </tr>`;
    })
    .join("\n");

  const merchantRowsHtml = summary.topMerchants
    .slice(0, 12)
    .map(
      (m) => `<tr>
        <td>${escapeHtml(m.merchant)}</td>
        <td><span class="tag">${escapeHtml(m.categoryKey ?? "—")}</span></td>
        <td class="num">${m.transactionCount}</td>
        <td class="num">${escapeHtml(fmt(m.avgTicket))}</td>
        <td class="num"><strong>${escapeHtml(fmt(m.totalAmount))}</strong></td>
      </tr>`,
    )
    .join("\n");

  const leaksHtml =
    cuts.discretionaryLeaks.length === 0
      ? `<p class="muted">${isEs ? "Sin fugas discrecionales detectadas." : "No discretionary leaks detected."}</p>`
      : `<table><thead><tr><th>${isEs ? "Comercio" : "Merchant"}</th><th class="num">${isEs ? "Veces" : "Count"}</th><th class="num">${isEs ? "Mes" : "Monthly"}</th><th class="num">${isEs ? "Anualizado" : "Annualized"}</th></tr></thead><tbody>` +
        cuts.discretionaryLeaks
          .slice(0, 8)
          .map(
            (l) => `<tr>
              <td>${escapeHtml(l.merchant)}</td>
              <td class="num">${l.transactionCount}</td>
              <td class="num">${escapeHtml(fmt(l.monthlyTotal))}</td>
              <td class="num warn">${escapeHtml(fmt(l.annualizedTotal))}</td>
            </tr>`,
          )
          .join("\n") +
        `</tbody></table>`;

  const cuotasHtml =
    cuotas.length === 0
      ? `<p class="muted">${isEs ? "Sin cuotas activas registradas." : "No active installment plans."}</p>`
      : `<table><thead><tr><th>${isEs ? "Comercio" : "Merchant"}</th><th>${isEs ? "Cuota" : "Progress"}</th><th class="num">${isEs ? "Valor Cuota" : "Monthly"}</th><th class="num">${isEs ? "Saldo Pendiente" : "Remaining"}</th><th>${isEs ? "Termina" : "Payoff"}</th></tr></thead><tbody>` +
        cuotas
          .map(
            (q) => `<tr>
              <td>${escapeHtml(q.merchant)}</td>
              <td>${q.currentInstallment}/${q.totalInstallments}</td>
              <td class="num">${escapeHtml(fmt(q.monthlyAmount))}</td>
              <td class="num">${escapeHtml(fmt(q.remainingTotalAmount))}</td>
              <td>${escapeHtml(q.payoffMonth)}</td>
            </tr>`,
          )
          .join("\n") +
        `</tbody></table>`;

  return `<!DOCTYPE html>
<html lang="${locale}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Tranki — ${escapeHtml(settings.householdName)} (${escapeHtml(month)})</title>
  <style>
    :root { --bg:#0f172a; --card:#1e293b; --border:#334155; --text:#f1f5f9; --muted:#94a3b8; --good:#22c55e; --warn:#f59e0b; --bad:#ef4444; --accent:#38bdf8; }
    * { box-sizing: border-box; }
    body { margin:0; font-family: system-ui, -apple-system, sans-serif; background:var(--bg); color:var(--text); padding:24px; line-height:1.45; }
    .wrap { max-width:1100px; margin:0 auto; }
    header { display:flex; justify-content:space-between; align-items:baseline; border-bottom:1px solid var(--border); padding-bottom:16px; margin-bottom:24px; }
    h1 { margin:0; font-size:1.6rem; color:var(--accent); }
    h2 { font-size:1.1rem; margin:0 0 12px 0; color:var(--accent); }
    .kpis { display:grid; grid-template-columns:repeat(auto-fit, minmax(200px, 1fr)); gap:14px; margin-bottom:24px; }
    .card { background:var(--card); border:1px solid var(--border); border-radius:12px; padding:16px; margin-bottom:18px; }
    .kpi-label { font-size:0.8rem; text-transform:uppercase; color:var(--muted); letter-spacing:0.04em; }
    .kpi-val { font-size:1.5rem; font-weight:700; margin-top:4px; }
    .grid-2 { display:grid; grid-template-columns:repeat(auto-fit, minmax(460px, 1fr)); gap:18px; }
    table { width:100%; border-collapse:collapse; font-size:0.9rem; }
    th, td { padding:8px 6px; border-bottom:1px solid var(--border); text-align:left; }
    th { color:var(--muted); font-weight:600; font-size:0.8rem; text-transform:uppercase; }
    .num { text-align:right; font-variant-numeric: tabular-nums; }
    .bar-bg { background:#0f172a; border-radius:999px; height:10px; overflow:hidden; }
    .bar-fill { height:100%; border-radius:999px; background:var(--accent); }
    .bar-fill.good { background:var(--good); }
    .bar-fill.warn { background:var(--warn); }
    .bar-fill.bad { background:var(--bad); }
    .good { color:var(--good); }
    .warn { color:var(--warn); }
    .bad { color:var(--bad); }
    .muted { color:var(--muted); }
    .tag { display:inline-block; padding:2px 7px; border-radius:999px; font-size:0.72rem; background:#0f172a; color:var(--muted); border:1px solid var(--border); }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div>
        <h1>Tranki · ${escapeHtml(settings.householdName)}</h1>
        <div class="muted">${isEs ? "Reporte financiero mensual" : "Monthly financial report"} · ${escapeHtml(month)}</div>
      </div>
      <div class="muted">${isEs ? "Generado localmente por tranki-cli" : "Generated locally by tranki-cli"}</div>
    </header>

    <div class="kpis">
      <div class="card">
        <div class="kpi-label">${isEs ? "Ingresos" : "Income"}</div>
        <div class="kpi-val good">${escapeHtml(fmt(summary.totalIncome))}</div>
      </div>
      <div class="card">
        <div class="kpi-label">${isEs ? "Gastos" : "Expenses"}</div>
        <div class="kpi-val">${escapeHtml(fmt(summary.totalExpenses))}</div>
        <div class="muted">${isEs ? "Discrecionales" : "Discretionary"}: ${escapeHtml(fmt(summary.discretionaryExpenses))} (${cuts.discretionarySharePct}%)</div>
      </div>
      <div class="card">
        <div class="kpi-label">${isEs ? "Ahorro Neto" : "Net Savings"}</div>
        <div class="kpi-val ${summary.netSavings >= 0 ? "good" : "bad"}">${escapeHtml(fmt(summary.netSavings))}</div>
        <div class="muted">${isEs ? "Tasa de ahorro" : "Savings rate"}: ${summary.savingsRatePct}%</div>
      </div>
      <div class="card">
        <div class="kpi-label">${isEs ? "Potencial de Recorte / Mes" : "Monthly Cut Potential"}</div>
        <div class="kpi-val warn">${escapeHtml(fmt(cuts.potentialMonthlySavings.conservative))} – ${escapeHtml(fmt(cuts.potentialMonthlySavings.aggressive))}</div>
        <div class="muted">${isEs ? "Anual" : "Annual"}: ${escapeHtml(fmt(cuts.potentialAnnualSavings.aggressive))}</div>
      </div>
    </div>

    <div class="card">
      <h2>${isEs ? "Gastos y Presupuesto por Categoría" : "Spending & Budget by Category"}</h2>
      <table>
        <thead>
          <tr>
            <th>${isEs ? "Categoría" : "Category"}</th>
            <th class="num">${isEs ? "Real" : "Actual"}</th>
            <th class="num">${isEs ? "Presupuesto" : "Budget"}</th>
            <th>${isEs ? "Progreso" : "Progress"}</th>
            <th class="num">${isEs ? "Saldo / %" : "Left / %"}</th>
          </tr>
        </thead>
        <tbody>${categoryRowsHtml}</tbody>
      </table>
    </div>

    <div class="grid-2">
      <div class="card">
        <h2>${isEs ? "Principales Comercios" : "Top Merchants"}</h2>
        <table>
          <thead><tr><th>${isEs ? "Comercio" : "Merchant"}</th><th>${isEs ? "Cat." : "Cat."}</th><th class="num">Tx</th><th class="num">${isEs ? "Prom." : "Avg"}</th><th class="num">Total</th></tr></thead>
          <tbody>${merchantRowsHtml}</tbody>
        </table>
      </div>
      <div class="card">
        <h2>${isEs ? "Fugas Discrecionales Detectadas" : "Detected Discretionary Leaks"}</h2>
        ${leaksHtml}
      </div>
    </div>

    <div class="card">
      <h2>${isEs ? "Cuotas Activas de Tarjeta de Crédito" : "Active Credit Card Installments (Cuotas)"}</h2>
      ${cuotasHtml}
    </div>
  </div>
</body>
</html>
`;
}
