import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import {
  clearAiConfig,
  inspectAiConfig,
  loadAiConfig,
  resolveAiConfigPath,
  saveAiConfig,
} from "../core/ai-config.js";
import {
  analyzeCuts,
  computeMonthlySummary,
  computeSpendingTrends,
  extractActiveInstallments,
  forecastCommitments,
  simulateReallocation,
  type ScenarioCutInput,
} from "../core/analytics.js";
import { getCategoryLabel, slugifyCategoryKey } from "../core/categories.js";
import {
  DEFAULT_AI_LIMITS,
  classifyMerchantsWithAiBatched,
  estimateAiCategorization,
  getDefaultAiModel,
  normalizeAiProvider,
  resolveAiClassifyLimits,
  resolveCategoryByRules,
} from "../core/categorize.js";
import {
  addMonths,
  currentMonthKey,
  formatClp,
  normalizeMonth,
  parseChileanDate,
  parseClpAmount,
} from "../core/chilean.js";
import { restrictFilePermissions } from "../core/crypto.js";
import { detectInternalTransfers } from "../core/transfers.js";
import type { AccountKind, CategorySource, Locale } from "../core/types.js";
import {
  DuplicateStatementError,
  TrankiDatabase,
} from "../db/database.js";
import {
  DEFAULT_PDF_STATEMENT_SOURCES,
  DEFAULT_TEXT_STATEMENT_SOURCES,
  PdfIncorrectPasswordError,
  PdfPasswordRequiredError,
  StatementFormatError,
  StatementReconciliationError,
  UnsupportedStatementSourceError,
  normalizeMerchantDescription,
  parseAndReconcile,
  parseAndReconcilePdf,
} from "../parsers/index.js";
import {
  getBoolFlag,
  getIntFlag,
  getMultiStringFlag,
  getStringFlag,
  type ParsedArgs,
} from "./args.js";
import { seedDemoData } from "./demo.js";
import {
  exportMonthlyHtmlReport,
  exportTransactionsCsv,
} from "./export-html.js";
import { t } from "./i18n.js";
import { cmdTxSplit } from "./receipt-commands.js";
import {
  c,
  promptHidden,
  promptLine,
  renderBanner,
  renderBar,
  renderBudgetBar,
  renderSection,
  renderTable,
} from "./ui.js";

export interface CliContext {
  db: TrankiDatabase;
  locale: Locale;
  json: boolean;
}

function resolveTargetMonth(db: TrankiDatabase, raw?: string): string {
  if (raw) return normalizeMonth(raw);
  const distinct = db.getDistinctMonths();
  return distinct[0] ?? currentMonthKey();
}

function fmt(amount: number, locale: Locale): string {
  return formatClp(amount, locale);
}

function fmtSigned(amount: number, locale: Locale): string {
  const s = formatClp(amount, locale);
  if (amount > 0) return c.green(`+${s}`);
  if (amount < 0) return c.red(s);
  return c.dim(s);
}

// ============================================================================
// HELP
// ============================================================================

export function printHelp(locale: Locale): void {
  const isEs = locale === "es";
  console.log(
    renderBanner(
      "TRANKI CLI",
      isEs
        ? "Finanzas personales y del hogar en tu terminal — local, exacto al peso, sin claves bancarias."
        : "Local-first Chilean personal & household finance CLI — exact peso accounting, zero bank passwords.",
    ),
  );
  console.log(`
${c.bold(isEs ? "COMANDOS PRINCIPALES" : "CORE COMMANDS")}
  ${c.cyan("tranki")} [status]               ${isEs ? "Resumen rápido del mes actual/más reciente" : "Quick snapshot dashboard for the latest month"}
  ${c.cyan("tranki init")}                   ${isEs ? "Configurar hogar, idioma (es/en) e ingreso mensual" : "Interactive setup (household name, locale, income)"}
  ${c.cyan("tranki import")} <archivo|dir>   ${isEs ? "Importar PDF Banco Falabella (CC/CMR), texto o CSV" : "Import Banco Falabella PDF (CC/CMR), text, or CSV"}
  ${c.cyan("tranki email setup")}            ${isEs ? "Conectar Gmail vía IMAP (App Password, solo lectura)" : "Connect Gmail via read-only IMAP (App Password)"}
  ${c.cyan("tranki sync")} [opciones]        ${isEs ? "Descargar e importar TODAS las cartolas desde Gmail" : "Fetch & auto-import all PDF statements from Gmail"}
  ${c.cyan("tranki add")}                    ${isEs ? "Registrar gasto o ingreso manual (efectivo u otro banco)" : "Add a manual expense or income transaction"}
  ${c.cyan("tranki tx")} [filtros]           ${isEs ? "Listar, dividir (tx split) o excluir movimientos (tx exclude)" : "List, split (tx split), or exclude one-offs (tx exclude)"}
  ${c.cyan("tranki receipts")} [YYYY-MM|id]  ${isEs ? "Buscar boletas en Gmail (Lider/Falabella/Uber Eats) y dividir" : "Match Gmail receipts (Lider/Falabella/Uber Eats) & split items"}
  ${c.cyan("tranki categorize")}             ${isEs ? "Clasificar comercios, crear categorías [n] o excluir [x]" : "Classify merchants, create categories [n], or exclude one-offs [x]"}
  ${c.cyan("tranki ai")} [setup|status|review|clear] ${isEs ? "Configurar IA (cifrada) y revisar clasificaciones" : "Configure encrypted AI key & review classifications"}
  ${c.cyan("tranki categories")}             ${isEs ? "Listar, crear o eliminar categorías personalizadas" : "List, add, or remove custom categories"}

${c.bold(isEs ? "PRESUPUESTO, ANÁLISIS Y RECORTES" : "BUDGETS, REPORTS & CUTS")}
  ${c.cyan("tranki budget")} [YYYY-MM]       ${isEs ? "Ver avance de presupuesto mensual con barras" : "View monthly budget vs actual progress bars"}
  ${c.cyan("tranki budget curate")} [mes]    ${isEs ? "Curar presupuesto del mes paso a paso (con prom. 3m)" : "Interactive monthly budget curator (with 3-mo avg)"}
  ${c.cyan("tranki budget set")} <cat> <clp> ${isEs ? "Fijar presupuesto (--month YYYY-MM o --default)" : "Set category budget (--month YYYY-MM or --default)"}
  ${c.cyan("tranki budget copy")} <de> <a>   ${isEs ? "Copiar presupuestos de un mes a otro" : "Copy budgets from one month to another"}
  ${c.cyan("tranki report")} [YYYY-MM]       ${isEs ? "Reporte completo (flujo, categorías, comercios, tarjetas)" : "Full monthly report (cashflow, categories, merchants)"}
  ${c.cyan("tranki trends")} [--months 6]    ${isEs ? "Tendencias de gasto multi-mes por categoría" : "Multi-month spending trends per category"}
  ${c.cyan("tranki cuts")} [YYYY-MM]         ${isEs ? "Detector de fugas, excesos, suscripciones y ahorros" : "Actionable cut-finder: overruns, leaks, subs, fees"}

${c.bold(isEs ? "CUOTAS, COMPROMISOS, METAS Y SIMULADOR" : "CUOTAS, COMMITMENTS, GOALS & WHAT-IF")}
  ${c.cyan("tranki cuotas")}                 ${isEs ? "Ver cuotas activas (03/12) y fecha de término" : "Active credit card installments & payoff timeline"}
  ${c.cyan("tranki commitments")}            ${isEs ? "Gestionar gastos fijos y proyectar flujo (forecast)" : "Manage fixed commitments & cashflow forecast"}
  ${c.cyan("tranki goals")}                  ${isEs ? "Metas de ahorro y fecha proyectada de logro" : "Manage savings goals & completion projections"}
  ${c.cyan("tranki whatif")}                 ${isEs ? "Simular recortes (--cut delivery=50% --cancel ...)" : "What-if reallocation simulator (--cut cat=50%)"}

${c.bold(isEs ? "ADMINISTRACIÓN Y UTILIDADES" : "ADMIN & UTILITIES")}
  ${c.cyan("tranki accounts")}               ${isEs ? "Cuentas y titulares de tarjeta (T / A1)" : "Manage accounts & credit card cardholders (T / A1)"}
  ${c.cyan("tranki rules")}                  ${isEs ? "Reglas deterministas de categorización" : "Manage deterministic categorization rules"}
  ${c.cyan("tranki transfers")}              ${isEs ? "Detectar y vincular transferencias internas (pago CMR)" : "Detect & link internal transfers (e.g. CMR payment)"}
  ${c.cyan("tranki export")}                 ${isEs ? "Exportar reporte HTML interactivo o CSV (--format html|csv)" : "Export standalone HTML dashboard or CSV"}
  ${c.cyan("tranki config")}                 ${isEs ? "Ver o cambiar idioma, nombre del hogar o ingreso" : "View or update locale, household name, income"}
  ${c.cyan("tranki demo")}                   ${isEs ? "Cargar 3 meses de datos de ejemplo chilenos" : "Seed 3 months of realistic Chilean demo data"}

${c.bold(isEs ? "OPCIONES GLOBALES" : "GLOBAL FLAGS")}
  --db <ruta>       ${isEs ? "Usar archivo SQLite personalizado (default: ~/.tranki/tranki.db)" : "Custom SQLite DB path (default: ~/.tranki/tranki.db)"}
  --json            ${isEs ? "Salida JSON estructurada (ideal para scripts/jq)" : "Structured JSON output"}
  --es / --en       ${isEs ? "Forzar idioma Español o Inglés" : "Override output locale (Spanish / English)"}
`);
}

// ============================================================================
// INIT & CONFIG
// ============================================================================

export async function cmdInit(ctx: CliContext): Promise<void> {
  const settings = ctx.db.getSettings();
  console.log(renderBanner("Tranki Setup", t(ctx.locale, "tagline")));

  const nameAns = await promptLine(
    `Household / Profile name [${settings.householdName}]: `,
  );
  const localeAns = await promptLine(
    `Preferred language (es / en) [${settings.locale}]: `,
  );
  const incomeAns = await promptLine(
    `Expected monthly net income in CLP [${fmt(settings.expectedMonthlyIncome, ctx.locale)}]: `,
  );
  const ownerAns = await promptLine(
    `Your display name (for cardholder attribution, optional): `,
  );
  const partnerAns = await promptLine(
    `Partner display name (optional, leave blank if solo): `,
  );

  const nextLocale: Locale =
    localeAns.toLowerCase() === "en"
      ? "en"
      : localeAns.toLowerCase() === "es"
        ? "es"
        : settings.locale;

  let nextIncome = settings.expectedMonthlyIncome;
  if (incomeAns.length > 0) {
    nextIncome = Math.abs(parseClpAmount(incomeAns));
  }

  const updated = ctx.db.updateSettings({
    householdName: nameAns || settings.householdName,
    locale: nextLocale,
    expectedMonthlyIncome: nextIncome,
  });

  if (ownerAns && !ctx.db.findMemberByName(ownerAns)) {
    ctx.db.addMember(ownerAns, "owner", nextLocale);
  }
  if (partnerAns && !ctx.db.findMemberByName(partnerAns)) {
    ctx.db.addMember(partnerAns, "member", nextLocale);
  }

  console.log(
    c.green(
      `\n✓ Saved settings in ${ctx.db.path} (Household: ${updated.householdName}, Locale: ${updated.locale}, Income: ${fmt(updated.expectedMonthlyIncome, updated.locale)})`,
    ),
  );
  console.log(
    c.dim(
      `Next steps: run \`tranki import <statement.pdf>\` or try \`tranki demo\` to explore with sample data.`,
    ),
  );
}

export function cmdConfig(ctx: CliContext, args: ParsedArgs): void {
  const key = args.positionals[1];
  const val = args.positionals[2];

  if (!key) {
    const settings = ctx.db.getSettings();
    if (ctx.json) {
      console.log(JSON.stringify({ dbPath: ctx.db.path, ...settings }, null, 2));
      return;
    }
    console.log(renderSection("Configuration"));
    console.log(`  DB Path:          ${c.cyan(ctx.db.path)}`);
    console.log(`  Household Name:   ${settings.householdName}`);
    console.log(`  Locale:           ${settings.locale}`);
    console.log(`  Currency:         ${settings.currency}`);
    console.log(
      `  Expected Income:  ${fmt(settings.expectedMonthlyIncome, ctx.locale)}`,
    );
    console.log(
      `  CC Month Mode:    ${c.cyan(settings.ccMonthMode)} ${c.dim(settings.ccMonthMode === "statement" ? "(credit cards aligned to statement billing month)" : "(calendar transaction date)")}`,
    );
    console.log(
      c.dim(
        `\nUsage: tranki config locale es|en | tranki config income 2500000 | tranki config name "Mi Hogar" | tranki config cc-month statement|calendar`,
      ),
    );
    return;
  }

  if (!val) {
    throw new Error(`Missing value for config key "${key}"`);
  }

  if (key === "locale") {
    if (val !== "es" && val !== "en") {
      throw new Error(`Locale must be "es" or "en"`);
    }
    ctx.db.updateSettings({ locale: val });
    console.log(c.green(`✓ Locale set to ${val}`));
  } else if (key === "name" || key === "household") {
    ctx.db.updateSettings({ householdName: val });
    console.log(c.green(`✓ Household name set to "${val}"`));
  } else if (key === "income") {
    const amt = Math.abs(parseClpAmount(val));
    ctx.db.updateSettings({ expectedMonthlyIncome: amt });
    console.log(
      c.green(`✓ Expected monthly income set to ${fmt(amt, ctx.locale)}`),
    );
  } else if (key === "cc-month" || key === "cc-cycle" || key === "ccMonthMode") {
    const mode = val.toLowerCase();
    if (mode !== "statement" && mode !== "calendar") {
      throw new Error(`cc-month must be "statement" or "calendar"`);
    }
    ctx.db.updateSettings({ ccMonthMode: mode });
    console.log(
      c.green(
        mode === "statement"
          ? `✓ CC month mode set to "statement" (credit card charges now bucket into their statement period_end month, e.g. 30 Oct–29 Nov → 2026-11).`
          : `✓ CC month mode set to "calendar" (credit card charges bucket by transaction calendar date).`,
      ),
    );
  } else {
    throw new Error(
      `Unknown config key "${key}". Supported: locale, name, income, cc-month`,
    );
  }
}

// ============================================================================
// IMPORT STATEMENTS
// ============================================================================

function collectFilesToImport(inputs: string[]): string[] {
  const files: string[] = [];
  for (const raw of inputs) {
    const abs = resolve(raw);
    const st = statSync(abs);
    if (st.isDirectory()) {
      for (const entry of readdirSync(abs)) {
        const full = join(abs, entry);
        const est = statSync(full);
        if (est.isFile()) {
          const ext = extname(entry).toLowerCase();
          if (ext === ".pdf" || ext === ".csv" || ext === ".txt") {
            files.push(full);
          }
        }
      }
    } else if (st.isFile()) {
      files.push(abs);
    }
  }
  return files.sort();
}

export async function cmdImport(ctx: CliContext, args: ParsedArgs): Promise<void> {
  const targets = args.positionals.slice(1);
  if (targets.length === 0) {
    throw new Error(
      `Usage: tranki import <file-or-dir...> [--password <pwd>] [--password-file <path>] [--account <name>] [--dry-run]`,
    );
  }

  const files = collectFilesToImport(targets);
  if (files.length === 0) {
    throw new Error("No .pdf, .csv, or .txt files found in the provided paths.");
  }

  const passwords: string[] = [];
  const pwdFlag = getStringFlag(args.flags, "password");
  if (pwdFlag) passwords.push(pwdFlag);
  const pwdFile = getStringFlag(args.flags, "password-file");
  if (pwdFile) {
    const lines = readFileSync(resolve(pwdFile), "utf8")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith("#"));
    passwords.push(...lines);
  }

  const accountFlag = getStringFlag(args.flags, "account");
  const dryRun = getBoolFlag(args.flags, "dry-run");
  const userRules = ctx.db.listRules();

  const results: Array<{
    file: string;
    status: "imported" | "dry-run" | "duplicate" | "error";
    sourceId?: string;
    period?: string;
    transactions?: number;
    autoCategorized?: number;
    reconciled?: boolean;
    error?: string;
  }> = [];

  for (const filePath of files) {
    const filename = basename(filePath);
    const ext = extname(filename).toLowerCase();

    try {
      let verified;

      if (ext === ".pdf") {
        const bytes = new Uint8Array(readFileSync(filePath));
        try {
          verified = await parseAndReconcilePdf(DEFAULT_PDF_STATEMENT_SOURCES, {
            filename,
            bytes,
            passwords,
          });
        } catch (err) {
          if (
            (err instanceof PdfPasswordRequiredError ||
              err instanceof PdfIncorrectPasswordError) &&
            process.stdin.isTTY &&
            !ctx.json
          ) {
            const prompted = await promptHidden(
              `Password for ${filename} (not stored): `,
            );
            if (prompted) {
              passwords.push(prompted);
              verified = await parseAndReconcilePdf(
                DEFAULT_PDF_STATEMENT_SOURCES,
                { filename, bytes, passwords },
              );
            } else {
              throw err;
            }
          } else {
            throw err;
          }
        }
      } else {
        const textContent = readFileSync(filePath, "utf8");
        const input = { filename, textContent };
        const matched = DEFAULT_TEXT_STATEMENT_SOURCES.find((s) =>
          s.canParse(input),
        );
        if (!matched) {
          throw new UnsupportedStatementSourceError(filename);
        }
        verified = parseAndReconcile(matched, input);
      }

      const stmt = verified.statement;
      let autoCategorized = 0;

      if (dryRun) {
        results.push({
          file: filename,
          status: "dry-run",
          sourceId: stmt.sourceId,
          period: `${stmt.periodStart}..${stmt.periodEnd}`,
          transactions: stmt.transactions.length,
          reconciled: verified.reconciliation.reconciled,
        });
        if (!ctx.json) {
          console.log(
            c.cyan(
              `[DRY-RUN] ${filename} → ${stmt.sourceId} (${stmt.periodStart}..${stmt.periodEnd}) · ${stmt.transactions.length} tx · reconciled ✓`,
            ),
          );
        }
        continue;
      }

      const account = accountFlag
        ? (ctx.db.findAccountByIdOrName(accountFlag) ??
          ctx.db.createAccount({
            name: accountFlag,
            bankCode: stmt.sourceId.startsWith("banco-falabella")
              ? "banco-falabella"
              : "other",
            kind: stmt.sourceId.includes("cmr") ? "credit_card" : "checking",
          }))
        : ctx.db.getOrCreateAccountForSource(stmt.sourceId);

      const imported = ctx.db.importParsedStatement({
        accountId: account.id,
        filename,
        statement: stmt,
        reconciled: verified.reconciliation.reconciled,
        resolveCategory: (tx) => {
          const match = resolveCategoryByRules({
            normalizedMerchant: tx.normalizedMerchant,
            rawDescription: tx.rawDescription,
            direction: tx.direction,
            userRules,
          });
          if (match) autoCategorized++;
          return match;
        },
      });

      results.push({
        file: filename,
        status: "imported",
        sourceId: stmt.sourceId,
        period: `${stmt.periodStart}..${stmt.periodEnd}`,
        transactions: imported.importedCount,
        autoCategorized,
        reconciled: verified.reconciliation.reconciled,
      });

      if (!ctx.json) {
        console.log(
          `${c.green("✓")} ${c.bold(filename)} → ${c.cyan(account.name)} (${stmt.periodStart} to ${stmt.periodEnd})`,
        );
        console.log(
          `  ${imported.importedCount} transactions · ${autoCategorized} auto-categorized · Reconciled (${fmt(stmt.openingBalance, ctx.locale)} → ${fmt(stmt.closingBalance, ctx.locale)})`,
        );
        if (imported.discoveredCardholders.length > 0) {
          const chList = imported.discoveredCardholders
            .map((ch) => `${ch.code}="${ch.label}"`)
            .join(", ");
          console.log(
            c.yellow(
              `  New cardholders discovered: ${chList} (rename via \`tranki accounts cardholders\`)`,
            ),
          );
        }
      }
    } catch (err) {
      if (err instanceof DuplicateStatementError) {
        results.push({ file: filename, status: "duplicate", error: err.message });
        if (!ctx.json) {
          console.log(c.yellow(`⊘ ${filename}: already imported (skipped)`));
        }
      } else {
        const msg =
          err instanceof StatementReconciliationError ||
          err instanceof StatementFormatError ||
          err instanceof PdfPasswordRequiredError ||
          err instanceof PdfIncorrectPasswordError ||
          err instanceof Error
            ? err.message
            : String(err);
        results.push({ file: filename, status: "error", error: msg });
        if (!ctx.json) {
          console.error(c.red(`✗ ${filename}: ${msg}`));
        }
      }
    }
  }

  // Auto-detect & link internal transfers across accounts after import
  let transfersLinked = 0;
  if (!dryRun && results.some((r) => r.status === "imported")) {
    const allTxs = ctx.db.listTransactions({ includeTransfers: true });
    const candidates = detectInternalTransfers(allTxs).filter(
      (cand) => cand.confidence === "high",
    );
    for (const cand of candidates) {
      ctx.db.linkInternalTransfer(cand.debitTx.id, cand.creditTx.id);
      transfersLinked++;
    }
    if (!ctx.json && transfersLinked > 0) {
      console.log(
        c.green(
          `\n⇄ Auto-linked ${transfersLinked} internal transfer pair(s) (excluded from expenses to avoid double-counting).`,
        ),
      );
    }
  }

  if (ctx.json) {
    console.log(JSON.stringify({ results, transfersLinked }, null, 2));
  }
}

// ============================================================================
// MANUAL TRANSACTION ENTRY
// ============================================================================

export async function cmdAdd(ctx: CliContext, args: ParsedArgs): Promise<void> {
  let rawAmount = getStringFlag(args.flags, "amount") ?? args.positionals[1];
  let desc = getStringFlag(args.flags, "desc") ?? args.positionals[2];
  let rawDate = getStringFlag(args.flags, "date");
  let catKey = getStringFlag(args.flags, "category");
  const isIncome = getBoolFlag(args.flags, "income");
  const accountFlag = getStringFlag(args.flags, "account");
  const cardholder = getStringFlag(args.flags, "cardholder");

  if (!rawAmount) {
    rawAmount = await promptLine("Amount in CLP (e.g. 15.990 or 25k): ");
  }
  if (!desc) {
    desc = await promptLine("Description / Merchant: ");
  }
  if (!rawDate && !args.positionals[1]) {
    const today = new Date().toISOString().slice(0, 10);
    rawDate = (await promptLine(`Date [${today}]: `)) || today;
  }

  const amount = Math.abs(parseClpAmount(rawAmount));
  const occurredOn = rawDate
    ? parseChileanDate(rawDate)
    : new Date().toISOString().slice(0, 10);
  const direction = isIncome ? "credit" : "debit";
  const normalizedMerchant = normalizeMerchantDescription(desc);

  if (!catKey) {
    if (isIncome) {
      catKey = "income";
    } else {
      const auto = resolveCategoryByRules({
        normalizedMerchant,
        rawDescription: desc,
        direction,
        userRules: ctx.db.listRules(),
      });
      catKey = auto?.categoryKey;
    }
  }

  const account = accountFlag
    ? (ctx.db.findAccountByIdOrName(accountFlag) ??
      ctx.db.createAccount({
        name: accountFlag,
        bankCode: "manual",
        kind: "cash",
      }))
    : (ctx.db.listAccounts()[0] ??
      ctx.db.createAccount({
        name: "Efectivo / Manual",
        bankCode: "manual",
        kind: "cash",
      }));

  const tx = ctx.db.addManualTransaction({
    accountId: account.id,
    occurredOn,
    rawDescription: desc,
    normalizedMerchant,
    direction,
    amount,
    categoryKey: catKey ?? null,
    categorySource: catKey ? "user" : null,
    cardholderCode: cardholder ?? null,
  });

  if (ctx.json) {
    console.log(JSON.stringify(tx, null, 2));
    return;
  }
  console.log(
    c.green(
      `✓ Added ${direction === "credit" ? "income" : "expense"}: ${tx.occurredOn} · ${tx.rawDescription} · ${fmt(tx.amount, ctx.locale)} [${tx.categoryKey ?? "uncategorized"}] (${account.name})`,
    ),
  );
}

// ============================================================================
// TRANSACTIONS LIST
// ============================================================================

function parseCategorySourceFlag(raw: string): CategorySource {
  const normalized = raw.trim().toLowerCase();
  switch (normalized) {
    case "ai":
    case "ai_fallback":
      return "ai_fallback";
    case "user":
    case "manual":
      return "user";
    case "rule":
    case "user_rule":
      return "user_rule";
    case "catalog":
    case "chilean_catalog":
      return "chilean_catalog";
    default:
      throw new Error(
        `Invalid --source "${raw}". Expected one of: ai, user, rule, catalog (or ai_fallback, user_rule, chilean_catalog).`,
      );
  }
}

export async function cmdTx(ctx: CliContext, args: ParsedArgs): Promise<void> {
  const sub = args.positionals[1]?.toLowerCase();

  if (sub === "split") {
    const txId = args.positionals[2];
    if (!txId) {
      throw new Error(
        `Usage: tranki tx split <txId> [cat=amount[:desc] ... | x=amount:reason | cat=rest]`,
      );
    }
    await cmdTxSplit(ctx, txId, args.positionals.slice(3));
    return;
  }

  if (sub === "unsplit") {
    const txId = args.positionals[2];
    if (!txId) throw new Error(`Usage: tranki tx unsplit <txId>`);
    const removed = ctx.db.clearTransactionSplits(txId);
    console.log(
      removed > 0
        ? c.green(`✓ Cleared ${removed} split item(s).`)
        : c.yellow("No splits found for that transaction."),
    );
    return;
  }

  if (sub === "show" || sub === "info") {
    const txId = args.positionals[2];
    if (!txId) throw new Error(`Usage: tranki tx show <txId>`);
    const tx = ctx.db.findTransactionByPrefix(txId);
    if (!tx) throw new Error(`Transaction "${txId}" not found.`);
    const splits = ctx.db.listTransactionSplits(tx.id);
    const receipt = ctx.db.getTransactionReceipt(tx.id);
    if (ctx.json) {
      console.log(JSON.stringify({ transaction: tx, splits, receipt }, null, 2));
      return;
    }
    console.log(renderSection(`Transaction ${tx.id.slice(0, 8)}`));
    console.log(`  Date:        ${tx.occurredOn}`);
    if (tx.budgetMonth || tx.effectiveMonth !== tx.occurredOn.slice(0, 7)) {
      const via = tx.budgetMonth
        ? "manual override"
        : "statement billing cycle";
      console.log(
        `  Budget Month:${" "}${c.cyan(tx.effectiveMonth)} ${c.dim(`(${via})`)}`,
      );
    }
    console.log(`  Account:     ${tx.accountName ?? tx.accountId}`);
    console.log(`  Description: ${tx.rawDescription}`);
    console.log(
      `  Amount:      ${tx.direction === "credit" ? c.green(`+${fmt(tx.amount, ctx.locale)}`) : c.red(`-${fmt(tx.amount, ctx.locale)}`)}`,
    );
    console.log(
      `  Category:    ${tx.categoryKey ?? "uncategorized"}${tx.categorySource ? ` ${c.dim(`(${tx.categorySource})`)}` : ""}`,
    );
    if (tx.excludedFromBudget) {
      console.log(
        `  Excluded:    ${c.magenta(`Yes${tx.excludeReason ? ` (${tx.excludeReason})` : ""}`)}`,
      );
    }
    if (splits.length > 0) {
      console.log(renderSection(`Split Items (${splits.length})`));
      for (const s of splits) {
        const tag = s.excludedFromBudget
          ? c.magenta(`◇ excluded${s.excludeReason ? ` (${s.excludeReason})` : ""}`)
          : c.cyan(s.categoryKey ?? "uncategorized");
        console.log(`  • ${fmt(s.amount, ctx.locale).padStart(10)}  ${tag}  ${s.description}`);
      }
    }
    if (receipt) {
      console.log(renderSection("Matched Email Receipt"));
      console.log(`  Subject:  ${receipt.subject}`);
      console.log(`  From:     ${receipt.sender} (${receipt.emailDate ?? "?"})`);
      if (receipt.merchantDetail) {
        console.log(`  Store:    ${c.cyan(receipt.merchantDetail)}`);
      }
      if (receipt.savedPdfPath) {
        console.log(`  Boleta:   ${c.dim(receipt.savedPdfPath)}`);
      }
    }
    return;
  }

  if (sub === "exclude") {
    const ids = args.positionals.slice(2);
    if (ids.length === 0) {
      throw new Error(
        `Usage: tranki tx exclude <txId...> [--reason "Mudanza / Gasto extraordinario"]`,
      );
    }
    const reason = getStringFlag(args.flags, "reason") ?? null;
    const updated = [];
    for (const id of ids) {
      const tx = ctx.db.setTransactionExcluded(id, true, reason);
      if (!tx) throw new Error(`Transaction "${id}" not found.`);
      updated.push(tx);
    }
    if (ctx.json) {
      console.log(JSON.stringify(updated, null, 2));
      return;
    }
    for (const tx of updated) {
      console.log(
        c.green(
          `✓ Excluded from regular budgets/analytics: ${tx.id.slice(0, 8)} · ${tx.occurredOn} · ${tx.rawDescription} (${fmt(tx.amount, ctx.locale)})${tx.excludeReason ? ` [${tx.excludeReason}]` : ""}`,
        ),
      );
    }
    return;
  }

  if (sub === "include") {
    const ids = args.positionals.slice(2);
    if (ids.length === 0) {
      throw new Error(`Usage: tranki tx include <txId...>`);
    }
    const updated = [];
    for (const id of ids) {
      const tx = ctx.db.setTransactionExcluded(id, false, null);
      if (!tx) throw new Error(`Transaction "${id}" not found.`);
      updated.push(tx);
    }
    if (ctx.json) {
      console.log(JSON.stringify(updated, null, 2));
      return;
    }
    for (const tx of updated) {
      console.log(
        c.green(
          `✓ Included back in regular budgets/analytics: ${tx.id.slice(0, 8)} · ${tx.occurredOn} · ${tx.rawDescription}`,
        ),
      );
    }
    return;
  }

  if (sub === "move" || sub === "retarget") {
    const reset = getBoolFlag(args.flags, "reset");
    const rest = args.positionals.slice(2);
    if (reset) {
      if (rest.length === 0) {
        throw new Error(`Usage: tranki tx move <txId...> --reset`);
      }
      const updated = [];
      for (const id of rest) {
        const tx = ctx.db.setTransactionBudgetMonth(id, null);
        if (!tx) throw new Error(`Transaction "${id}" not found.`);
        updated.push(tx);
      }
      if (ctx.json) {
        console.log(JSON.stringify(updated, null, 2));
        return;
      }
      for (const tx of updated) {
        console.log(
          c.green(
            `✓ Reset budget month for ${tx.id.slice(0, 8)} (${tx.occurredOn} · ${tx.rawDescription}) → ${tx.effectiveMonth}`,
          ),
        );
      }
      return;
    }

    if (rest.length < 2) {
      throw new Error(
        `Usage: tranki tx move <txId...> <YYYY-MM>  (or --reset to revert to bank date)`,
      );
    }
    const targetMonth = normalizeMonth(rest[rest.length - 1]!);
    const ids = rest.slice(0, -1);
    const updated = [];
    for (const id of ids) {
      const tx = ctx.db.setTransactionBudgetMonth(id, targetMonth);
      if (!tx) throw new Error(`Transaction "${id}" not found.`);
      updated.push(tx);
    }
    if (ctx.json) {
      console.log(JSON.stringify(updated, null, 2));
      return;
    }
    for (const tx of updated) {
      console.log(
        c.green(
          `✓ Re-targeted ${tx.id.slice(0, 8)} (${tx.occurredOn} · ${tx.rawDescription}) → budget month ${c.cyan(tx.effectiveMonth)}`,
        ),
      );
    }
    return;
  }

  if (sub === "set") {
    const rest = args.positionals.slice(2);
    if (rest.length < 2) {
      throw new Error(`Usage: tranki tx set <txId...> <category_key>`);
    }
    const categoryKey = rest[rest.length - 1]!.toLowerCase();
    const ids = rest.slice(0, -1);
    if (!ctx.db.getCategoryMap().has(categoryKey)) {
      throw new Error(
        `Unknown category "${categoryKey}". Run \`tranki categories\` to see available keys or \`tranki categories add\` to create one.`,
      );
    }
    for (const id of ids) {
      const tx = ctx.db.findTransactionByPrefix(id);
      if (!tx) throw new Error(`Transaction "${id}" not found.`);
      ctx.db.updateTransactionCategory(tx.id, categoryKey, "user");
      if (!ctx.json) {
        console.log(
          c.green(
            `✓ Categorized ${tx.id.slice(0, 8)} (${tx.rawDescription}) → ${categoryKey}`,
          ),
        );
      }
    }
    return;
  }

  const monthFlag = getStringFlag(args.flags, "month");
  const accountFlag = getStringFlag(args.flags, "account");
  const account = accountFlag
    ? ctx.db.findAccountByIdOrName(accountFlag)
    : undefined;
  const limitStr = getStringFlag(args.flags, "limit");
  const explicitLimit = limitStr ? Number.parseInt(limitStr, 10) : undefined;
  const effectiveLimit =
    explicitLimit !== undefined && Number.isFinite(explicitLimit) && explicitLimit > 0
      ? explicitLimit
      : monthFlag
        ? undefined
        : 50;
  const excludedOnly = getBoolFlag(args.flags, "excluded");
  const incomeOnly =
    getBoolFlag(args.flags, "income") || getBoolFlag(args.flags, "credits");
  const transfersOnly = getBoolFlag(args.flags, "transfers");
  const sourceFlag = getStringFlag(args.flags, "source");
  const categorySource = sourceFlag
    ? parseCategorySourceFlag(sourceFlag)
    : undefined;

  const txs = ctx.db.listTransactions({
    month: monthFlag ? normalizeMonth(monthFlag) : undefined,
    accountId: account?.id,
    categoryKey: getStringFlag(args.flags, "category"),
    categorySource,
    uncategorizedOnly: getBoolFlag(args.flags, "uncategorized"),
    cardholderCode: getStringFlag(args.flags, "cardholder"),
    merchantQuery: getStringFlag(args.flags, "merchant") ?? args.positionals[1],
    direction: incomeOnly ? "credit" : undefined,
    transfersOnly,
    includeTransfers:
      transfersOnly || (!getBoolFlag(args.flags, "no-transfers") && !incomeOnly),
    excludedOnly,
    includeExcluded: true,
    includeSynthetic: false,
    limit: effectiveLimit,
  });

  if (ctx.json) {
    console.log(JSON.stringify(txs, null, 2));
    return;
  }

  if (txs.length === 0) {
    console.log(c.dim(t(ctx.locale, "noData")));
    return;
  }

  const catMap = ctx.db.getCategoryMap();
  const titleTags = [
    incomeOnly ? "credits/inflows" : null,
    categorySource ? `source: ${categorySource}` : null,
  ]
    .filter(Boolean)
    .join(", ");
  const tagSuffix = titleTags ? ` [${titleTags}]` : "";
  console.log(
    renderSection(
      excludedOnly
        ? `Excluded / One-Off Transactions (${txs.length})`
        : `Transactions${tagSuffix} (${txs.length})`,
    ),
  );
  const rows = txs.map((tx) => {
    const amtStr =
      tx.direction === "credit"
        ? c.green(`+${fmt(tx.amount, ctx.locale)}`)
        : c.red(`-${fmt(tx.amount, ctx.locale)}`);
    const catLabel = tx.internalTransferPairId
      ? c.dim("⇄ transfer")
      : (tx.splitCount ?? 0) > 0
        ? c.cyan(`↳ split (${tx.splitCount} items)`)
        : tx.excludedFromBudget
          ? c.magenta(
              `◇ excluded${tx.excludeReason ? ` (${tx.excludeReason})` : ""}`,
            )
          : tx.categoryKey
            ? getCategoryLabel(catMap.get(tx.categoryKey), tx.categoryKey, ctx.locale)
            : c.yellow("uncategorized");
    const cuotaBadge =
      tx.installmentCurrent && tx.installmentTotal
        ? c.cyan(` [${tx.installmentCurrent}/${tx.installmentTotal}]`)
        : "";
    const monthBadge =
      tx.effectiveMonth !== tx.occurredOn.slice(0, 7)
        ? c.cyan(` [→ ${tx.effectiveMonth}]`)
        : "";
    return [
      tx.id.slice(0, 8),
      `${tx.occurredOn}${monthBadge}`,
      `${tx.rawDescription}${cuotaBadge}`,
      catLabel,
      tx.cardholderLabel ?? tx.cardholderCode ?? c.dim("—"),
      amtStr,
    ];
  });

  console.log(
    renderTable(
      [
        { header: "ID" },
        { header: t(ctx.locale, "colDate") },
        { header: t(ctx.locale, "colDescription"), maxWidth: 38 },
        { header: t(ctx.locale, "colCategory"), maxWidth: 26 },
        { header: t(ctx.locale, "colCardholder"), maxWidth: 16 },
        { header: t(ctx.locale, "colAmount"), align: "right" },
      ],
      rows,
    ),
  );

  if (excludedOnly) {
    const totalIn = txs
      .filter((x) => x.direction === "credit")
      .reduce((s, x) => s + x.amount, 0);
    const totalOut = txs
      .filter((x) => x.direction === "debit")
      .reduce((s, x) => s + x.amount, 0);
    console.log(
      `\n  One-off summary: ${c.green(`+${fmt(totalIn, ctx.locale)} in`)} · ${c.red(`-${fmt(totalOut, ctx.locale)} out`)} · Net: ${fmtSigned(totalIn - totalOut, ctx.locale)}`,
    );
  }
}

// ============================================================================
// AI CONFIGURATION (ENCRYPTED AT REST WITH AES-256-GCM)
// ============================================================================

function formatAiKeyStatus(
  status: ReturnType<typeof inspectAiConfig>,
): string {
  if (status.source === "env") {
    return status.envKeyVar
      ? `Configured via env (${status.envKeyVar})`
      : "Configured via env";
  }
  if (status.source === "encrypted_file") {
    return `Encrypted (AES-256-GCM) in ${status.configPath}`;
  }
  return "Not configured";
}

export async function cmdAi(
  ctx: CliContext,
  args: ParsedArgs,
): Promise<void> {
  const sub = (args.positionals[1] ?? "status").toLowerCase();
  const isEs = ctx.locale === "es";

  if (sub === "setup" || sub === "init") {
    const configPath = resolveAiConfigPath();
    const existingStatus = inspectAiConfig(configPath, {});
    const providerFlag = getStringFlag(args.flags, "provider");
    const modelFlag = getStringFlag(args.flags, "model");

    console.log(
      renderBanner(
        isEs ? "Tranki · Configurar IA" : "Tranki · AI Categorization Setup",
        isEs
          ? "Tu API key se guarda cifrada con AES-256-GCM (0600) — nunca en texto plano."
          : "Your API key is encrypted at rest with AES-256-GCM (0600) — never stored in plaintext.",
      ),
    );

    const defaultProvider = providerFlag
      ? normalizeAiProvider(providerFlag)
      : existingStatus.fileExists
        ? existingStatus.provider
        : "google";

    const providerInput = await promptLine(
      `${isEs ? "Proveedor" : "Provider"} (google / openai / anthropic) [${defaultProvider}]: `,
    );
    const provider = normalizeAiProvider(providerInput || defaultProvider);

    const defaultModel =
      modelFlag?.trim() ||
      (existingStatus.fileExists && existingStatus.provider === provider
        ? existingStatus.model
        : getDefaultAiModel(provider));

    const modelInput = await promptLine(
      `${isEs ? "Modelo" : "Model"} [${defaultModel}]: `,
    );
    const model = modelInput || defaultModel;

    const canKeepExistingKey =
      existingStatus.hasEncryptedKeyInFile && existingStatus.provider === provider;
    const keyPrompt = canKeepExistingKey
      ? `${isEs ? `API key para ${provider} (oculta, Enter para mantener la guardada)` : `API key for ${provider} (hidden, Enter to keep saved)`}: `
      : `${isEs ? `API key para ${provider} (oculta)` : `API key for ${provider} (hidden)`}: `;

    const enteredKey = (await promptHidden(keyPrompt)).trim();
    let apiKey = enteredKey;
    if (!apiKey && canKeepExistingKey) {
      const loadedFromFile = loadAiConfig(configPath, {});
      apiKey = loadedFromFile?.apiKey ?? "";
    }
    if (!apiKey) {
      throw new Error(
        isEs
          ? "Se requiere una API key para guardar la configuración de IA."
          : "An API key is required to save AI configuration.",
      );
    }

    saveAiConfig({ provider, model, apiKey }, configPath);

    console.log(
      c.green(
        `\n✓ Saved AI config (${provider}/${model}) to ${configPath} (0600, API key encrypted with AES-256-GCM).`,
      ),
    );
    console.log(
      c.dim(
        isEs
          ? `Siguiente paso: ejecuta \`tranki categorize --ai --dry-run\` para previsualizar comercios y tokens antes de llamar a la API.`
          : `Next step: run \`tranki categorize --ai --dry-run\` to preview merchants and estimated tokens before calling the API.`,
      ),
    );
    return;
  }

  if (sub === "status") {
    const status = inspectAiConfig();
    const keyStatus = formatAiKeyStatus(status);
    const limits = resolveAiClassifyLimits();

    if (ctx.json) {
      console.log(
        JSON.stringify(
          {
            configured: status.configured,
            provider: status.provider,
            model: status.model,
            source: status.source,
            keyStatus,
            configPath: status.configPath,
            fileExists: status.fileExists,
            hasEncryptedKeyInFile: status.hasEncryptedKeyInFile,
            ...(status.envKeyVar ? { envKeyVar: status.envKeyVar } : {}),
            limits,
          },
          null,
          2,
        ),
      );
      return;
    }

    console.log(
      renderSection(
        isEs ? "Estado de Categorización IA" : "AI Categorization Status",
      ),
    );
    console.log(`  Provider:       ${c.cyan(status.provider)}`);
    console.log(`  Model:          ${c.cyan(status.model)}`);
    console.log(
      `  API Key:        ${
        status.configured ? c.green(keyStatus) : c.yellow(keyStatus)
      }`,
    );
    console.log(
      `  Safe Limits:    ${c.dim(`maxMerchants=${limits.maxMerchants}, batchSize=${limits.batchSize}, maxRequests=${limits.maxRequests}, maxOutputTokens=${limits.maxOutputTokens}, delayMs=${limits.delayMs}, timeoutMs=${limits.timeoutMs}`)}`,
    );
    if (!status.configured) {
      console.log(
        c.dim(
          `\n  Run \`tranki ai setup\` to store an encrypted key, or set GEMINI_API_KEY / OPENAI_API_KEY / ANTHROPIC_API_KEY.`,
        ),
      );
    }
    return;
  }

  if (sub === "review" || sub === "list") {
    const monthRaw = getStringFlag(args.flags, "month");
    const month = monthRaw ? normalizeMonth(monthRaw) : undefined;
    const categoryKey = getStringFlag(args.flags, "category");
    const limitFlag = getIntFlag(args.flags, "limit");
    const limit = limitFlag && limitFlag > 0 ? limitFlag : 100;

    const aiTxs = ctx.db.listTransactions({
      ...(month ? { month } : {}),
      ...(categoryKey ? { categoryKey } : {}),
      categorySource: "ai_fallback",
      includeTransfers: false,
      includeSynthetic: false,
    });

    const grouped = new Map<
      string,
      {
        merchant: string;
        categoryKey: string;
        txCount: number;
        totalAmount: number;
        latestDate: string;
      }
    >();
    for (const tx of aiTxs) {
      const cat = tx.categoryKey ?? "other";
      const mapKey = `${tx.normalizedMerchant}\0${cat}`;
      const existing = grouped.get(mapKey);
      if (existing) {
        existing.txCount++;
        existing.totalAmount += tx.amount;
        if (tx.occurredOn > existing.latestDate) {
          existing.latestDate = tx.occurredOn;
        }
      } else {
        grouped.set(mapKey, {
          merchant: tx.normalizedMerchant,
          categoryKey: cat,
          txCount: 1,
          totalAmount: tx.amount,
          latestDate: tx.occurredOn,
        });
      }
    }

    const allMerchants = [...grouped.values()].sort(
      (a, b) => b.totalAmount - a.totalAmount,
    );
    const shown = allMerchants.slice(0, limit);
    const totalAmount = aiTxs.reduce((s, tx) => s + tx.amount, 0);

    if (ctx.json) {
      console.log(
        JSON.stringify(
          {
            month: month ?? null,
            category: categoryKey ?? null,
            totalMerchants: allMerchants.length,
            totalTransactions: aiTxs.length,
            totalAmount,
            merchants: shown,
          },
          null,
          2,
        ),
      );
      return;
    }

    const scope = [
      month ? month : null,
      categoryKey ? `category=${categoryKey}` : null,
    ]
      .filter(Boolean)
      .join(", ");
    console.log(
      renderSection(
        isEs
          ? `Revisión de Clasificaciones IA${scope ? ` (${scope})` : ""}`
          : `AI Classification Review${scope ? ` (${scope})` : ""}`,
      ),
    );

    if (shown.length === 0) {
      console.log(
        c.dim(
          isEs
            ? "No se encontraron transacciones clasificadas por IA con esos filtros."
            : "No AI-classified transactions found matching those filters.",
        ),
      );
      return;
    }

    const catMap = ctx.db.getCategoryMap();
    console.log(
      renderTable(
        [
          { header: isEs ? "Comercio" : "Merchant", maxWidth: 42 },
          { header: isEs ? "Categoría" : "Category", maxWidth: 26 },
          { header: "Txs", align: "right" },
          { header: "Total", align: "right" },
          { header: isEs ? "Última" : "Latest" },
        ],
        shown.map((m) => [
          m.merchant,
          c.cyan(getCategoryLabel(catMap.get(m.categoryKey), m.categoryKey, ctx.locale)),
          String(m.txCount),
          fmt(m.totalAmount, ctx.locale),
          c.dim(m.latestDate),
        ]),
      ),
    );

    const showingNote =
      allMerchants.length > shown.length
        ? ` (showing top ${shown.length} of ${allMerchants.length} — pass --limit ${allMerchants.length} to see all)`
        : "";
    console.log(
      c.dim(
        `\n  Total: ${allMerchants.length} merchant(s) · ${aiTxs.length} tx · ${fmt(totalAmount, ctx.locale)}${showingNote}`,
      ),
    );
    console.log(
      c.dim(
        `  Fix any entry: \`tranki rules add "<MERCHANT>" <category>\` + \`tranki categorize --auto --all\` · or inspect individual txs: \`tranki tx --source ai\``,
      ),
    );
    return;
  }

  if (sub === "clear" || sub === "remove" || sub === "logout") {
    const configPath = resolveAiConfigPath();
    const removed = clearAiConfig(configPath);
    if (ctx.json) {
      console.log(JSON.stringify({ removed, configPath }, null, 2));
      return;
    }
    console.log(
      removed
        ? c.green(`✓ Removed saved AI config (${configPath}).`)
        : c.dim(`No saved AI config found at ${configPath}.`),
    );
    return;
  }

  throw new Error(
    `Unknown ai subcommand "${sub}". Use: setup, status, review, clear`,
  );
}

// ============================================================================
// CATEGORIZATION & RULES
// ============================================================================

export async function cmdCategorize(
  ctx: CliContext,
  args: ParsedArgs,
): Promise<void> {
  const autoMode = getBoolFlag(args.flags, "auto");
  const aiMode = getBoolFlag(args.flags, "ai");
  const allMode = getBoolFlag(args.flags, "all");
  const dryRun = getBoolFlag(args.flags, "dry-run");
  const monthRaw = getStringFlag(args.flags, "month");
  const month = monthRaw ? normalizeMonth(monthRaw) : undefined;
  const minAmountRaw = getStringFlag(args.flags, "min-amount");
  const minAmount =
    minAmountRaw !== undefined
      ? Math.abs(parseClpAmount(minAmountRaw))
      : undefined;

  const userRules = ctx.db.listRules();
  const candidates = ctx.db.listTransactions({
    uncategorizedOnly: !allMode,
    includeTransfers: false,
    includeSynthetic: false,
    ...(month ? { month } : {}),
  });

  // Step 1: Apply deterministic rules first (simulated in-memory when --dry-run)
  let rulesApplied = 0;
  const ruleMatchedTxIds = new Set<string>();
  for (const tx of candidates) {
    if (allMode && tx.categorySource === "user") continue;
    const match = resolveCategoryByRules({
      normalizedMerchant: tx.normalizedMerchant,
      rawDescription: tx.rawDescription,
      direction: tx.direction,
      userRules,
    });
    if (match) {
      if (!dryRun) {
        ctx.db.updateTransactionCategory(tx.id, match.categoryKey, match.source);
      }
      ruleMatchedTxIds.add(tx.id);
      rulesApplied++;
    }
  }

  if (rulesApplied > 0 && !ctx.json) {
    console.log(
      dryRun
        ? c.dim(
            `[dry-run] Would auto-categorize ${rulesApplied} transaction(s) via rules/catalog.`,
          )
        : c.green(
            `✓ Auto-categorized ${rulesApplied} transaction(s) via rules/catalog.`,
          ),
    );
  }

  const remainingAll = ctx.db.listTransactions({
    uncategorizedOnly: true,
    includeTransfers: false,
    includeSynthetic: false,
    ...(month ? { month } : {}),
  });
  const remaining = dryRun
    ? remainingAll.filter((tx) => !ruleMatchedTxIds.has(tx.id))
    : remainingAll;

  // Group remaining by normalizedMerchant sorted by total CLP
  const grouped = new Map<
    string,
    { total: number; count: number; sampleDesc: string; direction: "debit" | "credit" }
  >();
  for (const tx of remaining) {
    const cur = grouped.get(tx.normalizedMerchant) ?? {
      total: 0,
      count: 0,
      sampleDesc: tx.rawDescription,
      direction: tx.direction,
    };
    cur.total += tx.amount;
    cur.count++;
    grouped.set(tx.normalizedMerchant, cur);
  }
  const sortedMerchants = [...grouped.entries()]
    .filter(([, info]) => (minAmount !== undefined ? info.total >= minAmount : true))
    .sort((a, b) => b[1].total - a[1].total);

  if (aiMode) {
    const providerOverride = getStringFlag(args.flags, "provider");
    const modelOverride = getStringFlag(args.flags, "model");
    const effectiveEnv: Record<string, string | undefined> = {
      ...process.env,
      ...(providerOverride ? { AI_PROVIDER: providerOverride } : {}),
      ...(modelOverride ? { AI_MODEL: modelOverride } : {}),
    };
    const aiConfigPath = resolveAiConfigPath(effectiveEnv);

    const maxMerchantsFlag =
      getIntFlag(args.flags, "max-merchants") ?? getIntFlag(args.flags, "limit");
    const limits = resolveAiClassifyLimits(
      {
        maxMerchants: maxMerchantsFlag,
        batchSize: getIntFlag(args.flags, "batch-size"),
        maxRequests: getIntFlag(args.flags, "max-requests"),
        maxOutputTokens: getIntFlag(args.flags, "max-tokens"),
        delayMs: getIntFlag(args.flags, "delay"),
        timeoutMs: getIntFlag(args.flags, "timeout"),
      },
      effectiveEnv,
    );

    const allowedKeys = ctx.db
      .listCategories()
      .filter((cat) => cat.kind !== "transfer")
      .map((cat) => cat.key);
    const merchantNames = sortedMerchants.map(([m]) => m);

    if (dryRun) {
      const status = inspectAiConfig(aiConfigPath, effectiveEnv);
      const estimate = estimateAiCategorization(
        merchantNames,
        allowedKeys,
        limits,
      );
      const sampleTop = sortedMerchants
        .slice(0, Math.min(15, estimate.merchantsToSend))
        .map(([merchant, info]) => ({
          merchant,
          txCount: info.count,
          totalClp: info.total,
          sampleDesc: info.sampleDesc,
        }));

      if (ctx.json) {
        console.log(
          JSON.stringify(
            {
              dryRun: true,
              rulesWouldApply: rulesApplied,
              provider: status.provider,
              model: status.model,
              keyStatus: formatAiKeyStatus(status),
              configured: status.configured,
              filters: {
                ...(month ? { month } : {}),
                ...(minAmount !== undefined ? { minAmount } : {}),
              },
              limits,
              estimate,
              sampleMerchants: sampleTop,
            },
            null,
            2,
          ),
        );
        return;
      }

      console.log(renderSection("AI Categorization Dry-Run (No API Calls)"));
      console.log(
        `  Provider / Model:   ${c.cyan(`${status.provider} / ${status.model}`)}`,
      );
      console.log(
        `  API Key:            ${status.configured ? c.green(formatAiKeyStatus(status)) : c.yellow(formatAiKeyStatus(status))}`,
      );
      if (month || minAmount !== undefined) {
        const filterParts: string[] = [];
        if (month) filterParts.push(`month=${month}`);
        if (minAmount !== undefined) {
          filterParts.push(`minAmount>=${fmt(minAmount, ctx.locale)}`);
        }
        console.log(`  Filters:            ${c.dim(filterParts.join(", "))}`);
      }
      console.log(
        `  Unique Merchants:   ${c.bold(String(estimate.totalUniqueMerchants))} uncategorized matching filters`,
      );
      console.log(
        `  Merchants To Send:  ${c.boldCyan(String(estimate.merchantsToSend))}${estimate.merchantsSkipped > 0 ? c.dim(` (${estimate.merchantsSkipped} skipped due to limits)`) : ""}`,
      );
      console.log(
        `  Planned Requests:   ${c.bold(String(estimate.plannedRequests))} request(s) across ${estimate.plannedBatches} batch(es) ${c.dim(`(batchSize=${limits.batchSize}, maxRequests=${limits.maxRequests}, maxOutputTokens=${limits.maxOutputTokens})`)}`,
      );
      console.log(
        `  Estimated Tokens:   ~${c.bold(String(estimate.estimatedInputTokens))} input · ~${c.bold(String(estimate.estimatedOutputTokens))} output`,
      );

      if (sampleTop.length > 0) {
        console.log(renderSection(`Sample Top Merchants to Send (${sampleTop.length})`));
        console.log(
          renderTable(
            [
              { header: "Merchant", maxWidth: 34 },
              { header: "Tx", align: "right" },
              { header: "Total CLP", align: "right" },
              { header: "Sample Description", maxWidth: 36 },
            ],
            sampleTop.map((row) => [
              row.merchant,
              String(row.txCount),
              fmt(row.totalClp, ctx.locale),
              c.dim(row.sampleDesc),
            ]),
          ),
        );
      } else {
        console.log(c.green("\n✓ No uncategorized merchants to send."));
      }
      return;
    }

    if (sortedMerchants.length === 0) {
      if (ctx.json) {
        console.log(
          JSON.stringify(
            {
              rulesApplied,
              requestsMade: 0,
              batchesCompleted: 0,
              merchantsSent: 0,
              merchantsClassified: 0,
              aiCategorized: 0,
              transactionsUpdated: 0,
              remainingMerchants: 0,
              stoppedReason: "completed",
              usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
              aiResult: {},
            },
            null,
            2,
          ),
        );
        return;
      }
      console.log(c.green("✓ No uncategorized merchants match the current filters."));
      return;
    }

    const aiCfg = loadAiConfig(aiConfigPath, effectiveEnv);
    if (!aiCfg) {
      throw new Error(
        "AI categorization is not configured. Run `tranki ai setup` (stores key encrypted with AES-256-GCM) or set AI_API_KEY / GEMINI_API_KEY / OPENAI_API_KEY / ANTHROPIC_API_KEY.",
      );
    }

    let aiTxUpdated = 0;
    const result = await classifyMerchantsWithAiBatched(
      merchantNames,
      allowedKeys,
      aiCfg,
      limits,
      {
        onBatchStart: ({ batchIndex, totalBatches, merchants }) => {
          if (!ctx.json) {
            console.log(
              c.dim(
                `  → Batch ${batchIndex + 1}/${totalBatches}: sending ${merchants.length} merchant(s) to ${aiCfg.provider}/${aiCfg.model}...`,
              ),
            );
          }
        },
        onBatchComplete: (batchResult) => {
          let batchTxUpdated = 0;
          for (const [merchant, catKey] of Object.entries(
            batchResult.classifications,
          )) {
            const updated = ctx.db.updateMerchantCategory(
              merchant,
              catKey,
              "ai_fallback",
              true,
            );
            batchTxUpdated += updated;
          }
          aiTxUpdated += batchTxUpdated;
          if (!ctx.json) {
            const classifiedCount = Object.keys(
              batchResult.classifications,
            ).length;
            console.log(
              c.green(
                `  ✓ Batch ${batchResult.batchIndex + 1}/${batchResult.totalBatches}: saved ${classifiedCount} merchant(s) (${batchTxUpdated} tx) · tokens: ${batchResult.usage.inputTokens} in / ${batchResult.usage.outputTokens} out`,
              ),
            );
          }
        },
      },
    );

    const remainingAfterTxs = ctx.db.listTransactions({
      uncategorizedOnly: true,
      includeTransfers: false,
      includeSynthetic: false,
      ...(month ? { month } : {}),
    });
    const remainingAfterByMerchant = new Map<string, number>();
    for (const tx of remainingAfterTxs) {
      remainingAfterByMerchant.set(
        tx.normalizedMerchant,
        (remainingAfterByMerchant.get(tx.normalizedMerchant) ?? 0) + tx.amount,
      );
    }
    const remainingMerchantsAfter = [...remainingAfterByMerchant.values()].filter(
      (total) => (minAmount !== undefined ? total >= minAmount : true),
    ).length;

    if (ctx.json) {
      console.log(
        JSON.stringify(
          {
            rulesApplied,
            provider: aiCfg.provider,
            model: aiCfg.model,
            source: aiCfg.source,
            limits,
            stoppedReason: result.stoppedReason,
            ...(result.rateLimitMessage
              ? { rateLimitMessage: result.rateLimitMessage }
              : {}),
            requestsMade: result.requestsMade,
            batchesCompleted: result.batchesCompleted,
            merchantsSent: result.merchantsSent,
            merchantsClassified: result.merchantsClassified,
            aiCategorized: aiTxUpdated,
            transactionsUpdated: aiTxUpdated,
            remainingMerchants: remainingMerchantsAfter,
            usage: result.usage,
            aiResult: result.classifications,
          },
          null,
          2,
        ),
      );
      return;
    }

    if (result.stoppedReason === "rate_limited") {
      console.log(
        c.yellow(
          `\n⚠ Stopped immediately on HTTP 429 rate limit (${result.rateLimitMessage ?? "rate limited"}). Partial progress from completed batches was saved.`,
        ),
      );
    }

    console.log(renderSection(`AI Categorization Summary (${aiCfg.provider}/${aiCfg.model})`));
    console.log(
      `  Merchants Classified:   ${c.green(String(result.merchantsClassified))} / ${result.merchantsSent} sent`,
    );
    console.log(
      `  Transactions Updated:   ${c.green(String(aiTxUpdated))}`,
    );
    console.log(
      `  Remaining Merchants:    ${remainingMerchantsAfter > 0 ? c.yellow(String(remainingMerchantsAfter)) : c.green("0")}`,
    );
    console.log(
      `  Requests Made:          ${result.requestsMade} (${result.batchesCompleted} batch(es) completed, status=${result.stoppedReason})`,
    );
    console.log(
      `  Token Usage:            ${result.usage.inputTokens} input · ${result.usage.outputTokens} output · ${result.usage.totalTokens} total`,
    );

    const classifiedEntries = Object.entries(result.classifications)
      .map(([merchant, catKey]) => {
        const info = grouped.get(merchant);
        return {
          merchant,
          catKey,
          count: info?.count ?? 0,
          total: info?.total ?? 0,
        };
      })
      .sort((a, b) => b.total - a.total);

    if (classifiedEntries.length > 0) {
      const catMap = ctx.db.getCategoryMap();
      console.log(
        renderSection(
          ctx.locale === "es"
            ? `Clasificaciones Aplicadas (${classifiedEntries.length})`
            : `Applied AI Classifications (${classifiedEntries.length})`,
        ),
      );
      console.log(
        renderTable(
          [
            { header: ctx.locale === "es" ? "Comercio" : "Merchant", maxWidth: 42 },
            { header: ctx.locale === "es" ? "Categoría" : "Category", maxWidth: 26 },
            { header: "Txs", align: "right" },
            { header: "Total", align: "right" },
          ],
          classifiedEntries.map((e) => [
            e.merchant,
            c.cyan(getCategoryLabel(catMap.get(e.catKey), e.catKey, ctx.locale)),
            String(e.count),
            fmt(e.total, ctx.locale),
          ]),
        ),
      );
    }

    if (remainingMerchantsAfter > 0) {
      console.log(
        c.dim(
          `\n  Tip: Run \`tranki categorize --ai\` again (or increase --max-requests / --limit, default=${DEFAULT_AI_LIMITS.maxRequests} req / ${DEFAULT_AI_LIMITS.maxMerchants} merchants) · Review anytime with \`tranki ai review\`.`,
        ),
      );
    } else if (classifiedEntries.length > 0) {
      console.log(
        c.dim(
          `\n  Review anytime with \`tranki ai review\` or \`tranki tx --source ai\`.`,
        ),
      );
    }
    return;
  }

  if (autoMode || !process.stdin.isTTY) {
    if (ctx.json) {
      console.log(
        JSON.stringify(
          {
            rulesApplied,
            remainingMerchants: sortedMerchants.length,
            remainingTransactions: remaining.length,
          },
          null,
          2,
        ),
      );
      return;
    }
    if (sortedMerchants.length === 0) {
      console.log(c.green("✓ All transactions are categorized!"));
    } else {
      console.log(
        c.yellow(
          `${sortedMerchants.length} uncategorized merchant(s) remaining (${remaining.length} tx). Run \`tranki categorize\` interactively or \`tranki rules add <pattern> <category>\`.`,
        ),
      );
    }
    return;
  }

  if (sortedMerchants.length === 0) {
    console.log(c.green("✓ All transactions are categorized!"));
    return;
  }

  const loadSelectableCategories = () =>
    ctx.db.listCategories().filter((cat) => cat.kind !== "transfer");

  const printCategoryChoices = (
    cats: ReturnType<typeof loadSelectableCategories>,
    highlightKey?: string,
  ) => {
    console.log(
      cats
        .map((cat, idx) => {
          const num = c.cyan(String(idx + 1).padStart(2));
          const label = `${cat.key} (${ctx.locale === "es" ? cat.labelEs : cat.labelEn})`;
          if (highlightKey && cat.key === highlightKey) {
            return `${num}) ${c.boldGreen(label)}  ${c.green("← NEW")}`;
          }
          return `${num}) ${label}`;
        })
        .join("\n"),
    );
  };

  let categories = loadSelectableCategories();
  let categorizedCount = 0;
  let excludedCount = 0;
  let lastUsedCategory:
    | ReturnType<typeof loadSelectableCategories>[number]
    | undefined;

  const createCategoryInline = async (): Promise<
    ReturnType<typeof loadSelectableCategories>[number] | undefined
  > => {
    const isEs = ctx.locale === "es";
    const nameAns = await promptLine(
      isEs
        ? "  Nombre nueva categoría (ej. Amoblado Casa, Mudanza): "
        : "  New category name (e.g. Home Furnishing, Moving): ",
    );
    if (!nameAns) return undefined;
    const suggestedKey = slugifyCategoryKey(nameAns);
    const keyAns = await promptLine(
      `  ${isEs ? "Clave" : "Key"} [${suggestedKey}]: `,
    );
    const key = slugifyCategoryKey(keyAns || suggestedKey);
    if (!key) {
      console.log(c.yellow("  Invalid category key."));
      return undefined;
    }
    const kindAns = await promptLine(
      `  ${isEs ? "Tipo (gasto/ingreso)" : "Kind (expense/income)"} [expense]: `,
    );
    const kind =
      kindAns.toLowerCase().startsWith("i") ? "income" : "expense";
    const essAns =
      kind === "expense"
        ? await promptLine(
            `  ${isEs ? "¿Es gasto esencial? [s/N]: " : "Is this an essential expense? [y/N]: "}`,
          )
        : "y";
    const isEssential =
      essAns.toLowerCase().startsWith("s") ||
      essAns.toLowerCase().startsWith("y");

    ctx.db.upsertCategory({
      key,
      labelEn: nameAns.trim(),
      labelEs: nameAns.trim(),
      kind,
      isEssential,
      sortOrder: 180,
    });
    categories = loadSelectableCategories();
    const created = categories.find((cat) => cat.key === key);
    if (created) {
      const idx = categories.findIndex((cat) => cat.key === key) + 1;
      console.log(
        c.green(
          `\n  ✓ Created #${idx}) "${created.key}" (${created.labelEs}) — updated category list:`,
        ),
      );
      printCategoryChoices(categories, created.key);
      console.log("");
    }
    return created;
  };

  /**
   * When a user assigns a category to a transaction with a repeating CLP amount,
   * surfaces all other remaining uncategorized transactions with the exact same
   * amount & direction so they can batch-categorize recurring payments in 1 step.
   */
  const promptApplyToSameAmount = async (
    amount: number,
    direction: "debit" | "credit",
    categoryKey: string,
  ): Promise<void> => {
    const matches = ctx.db.findUncategorizedByAmount(amount, direction);
    if (matches.length === 0) return;

    const isEs = ctx.locale === "es";
    console.log(
      c.cyan(
        isEs
          ? `\n  ↻ Encontré ${matches.length} otro(s) movimiento(s) sin categoría por el mismo monto exacto (${fmt(amount, ctx.locale)}):`
          : `\n  ↻ Found ${matches.length} other uncategorized transaction(s) with exact same amount (${fmt(amount, ctx.locale)}):`,
      ),
    );
    console.log(
      renderTable(
        [
          { header: "ID" },
          { header: t(ctx.locale, "colDate") },
          { header: t(ctx.locale, "colDescription"), maxWidth: 42 },
          { header: t(ctx.locale, "colAmount"), align: "right" },
        ],
        matches.slice(0, 12).map((m) => [
          m.id.slice(0, 8),
          m.occurredOn,
          m.rawDescription,
          fmt(m.amount, ctx.locale),
        ]),
      ),
    );
    if (matches.length > 12) {
      console.log(c.dim(`  ...and ${matches.length - 12} more.`));
    }

    const ans = (
      await promptLine(
        isEs
          ? `  ¿Aplicar "${categoryKey}" a todos (${matches.length})? [s/N/i(revisar 1x1)]: `
          : `  Apply "${categoryKey}" to all ${matches.length}? [y/N/i(nspect each)]: `,
      )
    )
      .trim()
      .toLowerCase();

    if (ans === "y" || ans === "s" || ans === "yes" || ans === "si") {
      for (const m of matches) {
        ctx.db.updateTransactionCategory(m.id, categoryKey, "user");
        categorizedCount++;
      }
      console.log(
        c.green(
          `  ✓ Categorized ${matches.length} matching transaction(s) as ${categoryKey}`,
        ),
      );
    } else if (ans === "i") {
      let applied = 0;
      for (const m of matches) {
        const eachAns = (
          await promptLine(
            `    ${m.occurredOn} · ${m.rawDescription} (${fmt(m.amount, ctx.locale)}) → ${categoryKey}? [y/N]: `,
          )
        )
          .trim()
          .toLowerCase();
        if (eachAns === "y" || eachAns === "s") {
          ctx.db.updateTransactionCategory(m.id, categoryKey, "user");
          categorizedCount++;
          applied++;
        }
      }
      if (applied > 0) {
        console.log(
          c.green(`  ✓ Categorized ${applied} of ${matches.length} as ${categoryKey}`),
        );
      }
    }
  };

  console.log(
    renderSection(
      `Interactive Categorization (${sortedMerchants.length} merchants, ${remaining.length} transactions)`,
    ),
  );
  printCategoryChoices(categories);
  console.log(
    c.dim(
      ctx.locale === "es"
        ? "\nOpciones: número/clave | [n]ueva categoría | [x] excluir de presupuesto (extraordinario) | [i] revisar 1 por 1 | [.] repetir última | [l]ista | [s]altar | [q]uit\n"
        : "\nActions: number/key | [n]ew category | [x] exclude from budget (one-off) | [i]nspect individually | [.] repeat last | [l]ist | [s]kip | [q]uit\n",
    ),
  );

  for (const [merchant] of sortedMerchants) {
    // Re-check live remaining uncategorized txs for this merchant (may already be handled by a prior same-amount batch or rule!)
    const liveMerchantTxs = ctx.db
      .listTransactions({ uncategorizedOnly: true })
      .filter((tx) => tx.normalizedMerchant === merchant);
    if (liveMerchantTxs.length === 0) continue;

    const liveTotal = liveMerchantTxs.reduce((s, tx) => s + tx.amount, 0);
    const liveDir = liveMerchantTxs[0]!.direction;
    const dirTag = liveDir === "credit" ? c.green("IN") : c.red("OUT");
    console.log(
      `${c.bold(merchant)}  ${dirTag}  ${c.dim(`(${liveMerchantTxs.length} tx · total ${fmt(liveTotal, ctx.locale)})`)}`,
    );

    let doneWithMerchant = false;
    while (!doneWithMerchant) {
      const repeatHint = lastUsedCategory
        ? `, [.]${lastUsedCategory.key}`
        : "";
      const ans = await promptLine(
        `  Action (number/key, [n]ew, [x]exclude, [i]nspect${repeatHint}, [l]ist, [s]kip, [q]uit): `,
      );
      const lower = ans.toLowerCase();
      if (!ans || lower === "s") {
        doneWithMerchant = true;
        continue;
      }
      if (lower === "q") {
        console.log(
          c.green(
            `Done! Categorized ${categorizedCount} tx, excluded ${excludedCount} one-off tx.`,
          ),
        );
        return;
      }
      if (lower === "l") {
        categories = loadSelectableCategories();
        printCategoryChoices(categories);
        continue;
      }

      if (lower === "x" || lower === "exclude") {
        const reason = await promptLine(
          ctx.locale === "es"
            ? "  Motivo / etiqueta opcional (ej. Mudanza, Regalo familiar): "
            : "  Optional reason / tag (e.g. Moving, Family gift): ",
        );
        const updated = ctx.db.setMerchantExcluded(
          merchant,
          true,
          reason || null,
          true,
        );
        excludedCount += updated;
        console.log(
          c.magenta(
            `  ◇ Excluded ${updated} tx from regular budgets/analytics${reason ? ` [${reason}]` : ""}\n`,
          ),
        );
        doneWithMerchant = true;
        continue;
      }

      if (lower === "i" || lower === "inspect") {
        for (const tx of liveMerchantTxs) {
          // Skip if already categorized by an earlier same-amount prompt inside this session
          const fresh = ctx.db.getTransactionById(tx.id);
          if (!fresh || fresh.categoryKey !== null || fresh.excludedFromBudget) {
            continue;
          }

          const sign =
            fresh.direction === "credit"
              ? c.green(`+${fmt(fresh.amount, ctx.locale)}`)
              : c.red(`-${fmt(fresh.amount, ctx.locale)}`);
          console.log(
            `    • ${fresh.id.slice(0, 8)}  ${fresh.occurredOn}  ${fresh.rawDescription}  ${sign}`,
          );

          let doneTx = false;
          while (!doneTx) {
            const txRepeatHint = lastUsedCategory
              ? `, [.]${lastUsedCategory.key}`
              : "";
            const txAns = await promptLine(
              `      (number/key, [n]ew, [x]exclude${txRepeatHint}, [l]ist, [s]kip): `,
            );
            const txLower = txAns.toLowerCase();
            if (!txAns || txLower === "s") {
              doneTx = true;
              continue;
            }
            if (txLower === "l") {
              categories = loadSelectableCategories();
              printCategoryChoices(categories);
              continue;
            }
            if (txLower === "x") {
              const reason = await promptLine("      Reason / tag (optional): ");
              ctx.db.setTransactionExcluded(fresh.id, true, reason || null);
              excludedCount++;
              console.log(c.magenta("      ◇ Excluded from regular budgets"));
              doneTx = true;
              continue;
            }

            let chosenTxCat:
              | ReturnType<typeof loadSelectableCategories>[number]
              | undefined;
            if (txLower === "n" || txLower === "new") {
              chosenTxCat = await createCategoryInline();
              if (!chosenTxCat) continue;
            } else if ((txLower === "." || txLower === "=") && lastUsedCategory) {
              chosenTxCat = lastUsedCategory;
            } else {
              const txNum = Number.parseInt(txAns, 10);
              chosenTxCat =
                Number.isInteger(txNum) && txNum >= 1 && txNum <= categories.length
                  ? categories[txNum - 1]
                  : categories.find((cat) => cat.key === txLower);
            }

            if (chosenTxCat) {
              ctx.db.updateTransactionCategory(fresh.id, chosenTxCat.key, "user");
              categorizedCount++;
              lastUsedCategory = chosenTxCat;
              console.log(c.green(`      ✓ → ${chosenTxCat.key}`));
              await promptApplyToSameAmount(
                fresh.amount,
                fresh.direction,
                chosenTxCat.key,
              );
              doneTx = true;
            } else {
              console.log(
                c.yellow("      Invalid option. Press [l] for list or [n] to create."),
              );
            }
          }
        }
        console.log("");
        doneWithMerchant = true;
        continue;
      }

      let chosen:
        | ReturnType<typeof loadSelectableCategories>[number]
        | undefined;
      if (lower === "n" || lower === "new") {
        chosen = await createCategoryInline();
        if (!chosen) continue;
      } else if ((lower === "." || lower === "=") && lastUsedCategory) {
        chosen = lastUsedCategory;
      } else {
        const num = Number.parseInt(ans, 10);
        chosen =
          Number.isInteger(num) && num >= 1 && num <= categories.length
            ? categories[num - 1]
            : categories.find((cat) => cat.key === lower);
      }

      if (!chosen) {
        console.log(
          c.yellow("  Invalid category. Press [l] to view list or [n] to create one."),
        );
        continue;
      }

      const updated = ctx.db.updateMerchantCategory(merchant, chosen.key, "user", true);
      categorizedCount += updated;
      lastUsedCategory = chosen;

      const ruleAns = await promptLine(
        ctx.locale === "es"
          ? `  Guardar regla → ${chosen.key}? [Enter="${merchant}", escribe un patrón más corto (ej. "COMERCIALIZADORA SAN"), o "n" para omitir]: `
          : `  Save rule → ${chosen.key}? [Enter="${merchant}", type shorter pattern, or "n" to skip]: `,
      );
      let ruleExtraApplied = 0;
      if (ruleAns.toLowerCase() !== "n") {
        const patternToSave = ruleAns.length > 0 ? ruleAns : merchant;
        const savedRule = ctx.db.addRule({
          pattern: patternToSave,
          categoryKey: chosen.key,
        });
        // Immediately apply the new rule to any other remaining uncategorized transactions!
        const stillUncat = ctx.db.listTransactions({ uncategorizedOnly: true });
        for (const otherTx of stillUncat) {
          const m = resolveCategoryByRules({
            normalizedMerchant: otherTx.normalizedMerchant,
            rawDescription: otherTx.rawDescription,
            direction: otherTx.direction,
            userRules: [savedRule],
          });
          if (m) {
            ctx.db.updateTransactionCategory(
              otherTx.id,
              m.categoryKey,
              "user_rule",
            );
            categorizedCount++;
            ruleExtraApplied++;
          }
        }
      }
      console.log(
        c.green(
          `  ✓ Categorized ${updated} tx as ${chosen.key}${ruleExtraApplied > 0 ? ` (+${ruleExtraApplied} more matched by rule!)` : ""}`,
        ),
      );

      // Check for other uncategorized transactions across other descriptions with the exact same repeating amount
      const distinctAmounts = new Map<string, { amount: number; direction: "debit" | "credit" }>();
      for (const tx of liveMerchantTxs) {
        distinctAmounts.set(`${tx.direction}:${tx.amount}`, {
          amount: tx.amount,
          direction: tx.direction,
        });
      }
      for (const { amount, direction } of distinctAmounts.values()) {
        await promptApplyToSameAmount(amount, direction, chosen.key);
      }

      console.log("");
      doneWithMerchant = true;
    }
  }

  console.log(
    c.green(
      `Done! Categorized ${categorizedCount} transaction(s), excluded ${excludedCount} one-off transaction(s).`,
    ),
  );
}

export function cmdCategories(ctx: CliContext, args: ParsedArgs): void {
  const sub = (args.positionals[1] ?? "list").toLowerCase();

  if (sub === "add" || sub === "create") {
    const label = args.positionals[2];
    if (!label) {
      throw new Error(
        `Usage: tranki categories add "<Display Name>" [--key slug] [--essential] [--income]`,
      );
    }
    const key = slugifyCategoryKey(
      getStringFlag(args.flags, "key") ?? label,
    );
    if (!key) throw new Error("Could not derive a valid category key.");
    const kind = getBoolFlag(args.flags, "income") ? "income" : "expense";
    const isEssential = kind === "income" || getBoolFlag(args.flags, "essential");

    ctx.db.upsertCategory({
      key,
      labelEn: label.trim(),
      labelEs: label.trim(),
      kind,
      isEssential,
      sortOrder: 180,
    });
    if (ctx.json) {
      console.log(JSON.stringify(ctx.db.getCategoryMap().get(key), null, 2));
      return;
    }
    console.log(
      c.green(
        `✓ Category saved: ${key} ("${label.trim()}", ${kind}, ${isEssential ? "essential" : "discretionary"})`,
      ),
    );
    return;
  }

  if (sub === "rm" || sub === "delete") {
    const key = args.positionals[2];
    if (!key) throw new Error("Usage: tranki categories rm <category_key>");
    const ok = ctx.db.deleteCategory(key);
    console.log(
      ok ? c.green(`✓ Deleted category "${key}".`) : c.yellow(`Category "${key}" not found.`),
    );
    return;
  }

  const cats = ctx.db.listCategories();
  if (ctx.json) {
    console.log(JSON.stringify(cats, null, 2));
    return;
  }
  console.log(renderSection(`Categories (${cats.length})`));
  console.log(
    renderTable(
      [
        { header: "Key" },
        { header: "Name" },
        { header: "Kind" },
        { header: "Type" },
      ],
      cats.map((cat) => [
        c.cyan(cat.key),
        ctx.locale === "es" ? cat.labelEs : cat.labelEn,
        cat.kind,
        cat.kind === "expense"
          ? cat.isEssential
            ? c.dim("essential")
            : c.yellow("discretionary")
          : c.dim("—"),
      ]),
    ),
  );
  console.log(
    c.dim(
      `\nAdd a custom category anytime: tranki categories add "Amoblado Casa" [--essential] [--income]`,
    ),
  );
}

export function cmdRules(ctx: CliContext, args: ParsedArgs): void {
  const sub = args.positionals[1] ?? "list";

  if (sub === "add") {
    const pattern = args.positionals[2];
    const categoryKey = args.positionals[3];
    if (!pattern || !categoryKey) {
      throw new Error(
        `Usage: tranki rules add "<PATTERN>" <category_key> [--regex] [--priority 50]`,
      );
    }
    if (!ctx.db.getCategoryMap().has(categoryKey)) {
      throw new Error(
        `Unknown category "${categoryKey}". Valid keys: ${ctx.db.listCategories().map((x) => x.key).join(", ")}`,
      );
    }
    const rule = ctx.db.addRule({
      pattern,
      categoryKey,
      matchType: getBoolFlag(args.flags, "regex") ? "regex" : "contains",
      priority: Number.parseInt(getStringFlag(args.flags, "priority") ?? "100", 10) || 100,
    });
    // Retroactively apply to uncategorized transactions
    const uncat = ctx.db.listTransactions({ uncategorizedOnly: true });
    let applied = 0;
    for (const tx of uncat) {
      const m = resolveCategoryByRules({
        normalizedMerchant: tx.normalizedMerchant,
        rawDescription: tx.rawDescription,
        direction: tx.direction,
        userRules: [rule],
      });
      if (m) {
        ctx.db.updateTransactionCategory(tx.id, m.categoryKey, "user_rule");
        applied++;
      }
    }
    console.log(
      c.green(
        `✓ Rule saved: "${rule.pattern}" → ${rule.categoryKey} (${applied} existing uncategorized tx updated)`,
      ),
    );
    return;
  }

  if (sub === "rm" || sub === "delete") {
    const target = args.positionals[2];
    if (!target) throw new Error("Usage: tranki rules rm <id-or-pattern>");
    const ok = ctx.db.deleteRule(target);
    console.log(ok ? c.green("✓ Rule removed.") : c.yellow("Rule not found."));
    return;
  }

  const rules = ctx.db.listRules();
  if (ctx.json) {
    console.log(JSON.stringify(rules, null, 2));
    return;
  }
  console.log(renderSection(`User Categorization Rules (${rules.length})`));
  if (rules.length === 0) {
    console.log(
      c.dim(
        "No custom rules yet (built-in Chilean merchant catalog with 100+ merchants is active automatically).",
      ),
    );
    return;
  }
  console.log(
    renderTable(
      [
        { header: "ID" },
        { header: "Pattern" },
        { header: "Type" },
        { header: "Category" },
        { header: "Priority", align: "right" },
      ],
      rules.map((r) => [
        r.id.slice(0, 8),
        r.pattern,
        r.matchType,
        r.categoryKey,
        String(r.priority),
      ]),
    ),
  );
}

// ============================================================================
// INTERNAL TRANSFERS
// ============================================================================

export function cmdTransfers(ctx: CliContext, args: ParsedArgs): void {
  const sub = args.positionals[1] ?? "list";

  if (sub === "detect") {
    const allTxs = ctx.db.listTransactions({ includeTransfers: true });
    const candidates = detectInternalTransfers(allTxs);
    const apply = !getBoolFlag(args.flags, "dry-run");
    if (apply) {
      for (const cand of candidates) {
        ctx.db.linkInternalTransfer(cand.debitTx.id, cand.creditTx.id);
      }
    }
    if (ctx.json) {
      console.log(JSON.stringify({ detected: candidates.length, applied: apply, candidates }, null, 2));
      return;
    }
    if (candidates.length === 0) {
      console.log(c.dim("No new internal transfer pairs detected."));
      return;
    }
    console.log(
      renderSection(
        `${apply ? "Linked" : "Detected"} ${candidates.length} Internal Transfer Pair(s)`,
      ),
    );
    console.log(
      renderTable(
        [
          { header: "Amount", align: "right" },
          { header: "From (Debit)" },
          { header: "To (Credit)" },
          { header: "Confidence" },
          { header: "Reason" },
        ],
        candidates.map((cand) => [
          fmt(cand.amount, ctx.locale),
          `${cand.debitTx.occurredOn} ${cand.debitTx.accountName ?? ""} (${cand.debitTx.rawDescription.slice(0, 22)})`,
          `${cand.creditTx.occurredOn} ${cand.creditTx.accountName ?? ""} (${cand.creditTx.rawDescription.slice(0, 22)})`,
          cand.confidence === "high" ? c.green("high") : c.yellow("medium"),
          cand.reason,
        ]),
      ),
    );
    return;
  }

  if (sub === "link") {
    const idA = args.positionals[2];
    const idB = args.positionals[3];
    if (!idA || !idB) throw new Error("Usage: tranki transfers link <txId1> <txId2>");
    const all = ctx.db.listTransactions({ includeTransfers: true });
    const txA = all.find((x) => x.id === idA || x.id.startsWith(idA));
    const txB = all.find((x) => x.id === idB || x.id.startsWith(idB));
    if (!txA || !txB) throw new Error("One or both transaction IDs not found.");
    const pairId = ctx.db.linkInternalTransfer(txA.id, txB.id);
    console.log(c.green(`✓ Linked internal transfer pair (${pairId.slice(0, 8)}).`));
    return;
  }

  if (sub === "unlink") {
    const ref = args.positionals[2];
    if (!ref) throw new Error("Usage: tranki transfers unlink <txId-or-pairId>");
    const count = ctx.db.unlinkInternalTransfer(ref);
    console.log(
      count > 0
        ? c.green(`✓ Unlinked ${count} transaction(s).`)
        : c.yellow("No linked internal transfer found for that ID."),
    );
    return;
  }

  const transfers = ctx.db.listTransactions({ transfersOnly: true });
  if (ctx.json) {
    console.log(JSON.stringify(transfers, null, 2));
    return;
  }
  console.log(renderSection(`Linked Internal Transfers (${transfers.length} legs)`));
  if (transfers.length === 0) {
    console.log(c.dim("No linked internal transfers. Run `tranki transfers detect`."));
    return;
  }
  console.log(
    renderTable(
      [
        { header: "Pair" },
        { header: "Date" },
        { header: "Account" },
        { header: "Description", maxWidth: 32 },
        { header: "Dir" },
        { header: "Amount", align: "right" },
      ],
      transfers.map((tx) => [
        (tx.internalTransferPairId ?? "manual").slice(0, 8),
        tx.occurredOn,
        tx.accountName ?? "",
        tx.rawDescription,
        tx.direction,
        fmt(tx.amount, ctx.locale),
      ]),
    ),
  );
}

// ============================================================================
// ACCOUNTS & CARDHOLDERS
// ============================================================================

export function cmdAccounts(ctx: CliContext, args: ParsedArgs): void {
  const sub = args.positionals[1] ?? "list";

  if (sub === "add") {
    const name = args.positionals[2];
    const kind = (args.positionals[3] ?? "checking") as AccountKind;
    if (!name) {
      throw new Error(
        `Usage: tranki accounts add "<Name>" [checking|sight|credit_card|cash] [--bank banco-falabella]`,
      );
    }
    const acc = ctx.db.createAccount({
      name,
      kind,
      bankCode: getStringFlag(args.flags, "bank") ?? "banco-falabella",
    });
    console.log(c.green(`✓ Created account "${acc.name}" (${acc.kind})`));
    return;
  }

  if (sub === "cardholders") {
    const action = args.positionals[2];
    if (action === "set") {
      const code = args.positionals[3];
      const label = args.positionals[4];
      const memberName = getStringFlag(args.flags, "member");
      if (!code || !label) {
        throw new Error(
          `Usage: tranki accounts cardholders set <T|A1> "<Display Name>" [--member <Name>] [--account <Name>]`,
        );
      }
      const accountFlag = getStringFlag(args.flags, "account");
      const acc = accountFlag
        ? ctx.db.findAccountByIdOrName(accountFlag)
        : ctx.db.listAccounts().find((a) => a.kind === "credit_card") ??
          ctx.db.listAccounts()[0];
      if (!acc) throw new Error("No credit card account found.");

      let memberId: string | null = null;
      if (memberName) {
        const m =
          ctx.db.findMemberByName(memberName) ??
          ctx.db.addMember(memberName, "member", ctx.locale);
        memberId = m.id;
      }

      const res = ctx.db.upsertCardholder({
        accountId: acc.id,
        code,
        role: code.toUpperCase() === "T" ? "primary" : "additional",
        label,
        memberId,
      });
      console.log(
        c.green(
          `✓ Cardholder ${res.cardholder.code} → "${res.cardholder.label}" (${res.updatedTransactions} tx updated)`,
        ),
      );
      return;
    }

    const cardholders = ctx.db.listCardholders();
    if (ctx.json) {
      console.log(JSON.stringify(cardholders, null, 2));
      return;
    }
    console.log(renderSection("Credit Card Cardholders"));
    if (cardholders.length === 0) {
      console.log(
        c.dim("No cardholders registered yet. Import a CMR statement to discover T / A1."),
      );
      return;
    }
    const members = new Map(ctx.db.listMembers().map((m) => [m.id, m.displayName]));
    console.log(
      renderTable(
        [
          { header: "Code" },
          { header: "Role" },
          { header: "Label" },
          { header: "Card" },
          { header: "Member" },
        ],
        cardholders.map((ch) => [
          ch.code,
          ch.role,
          ch.label,
          ch.maskedCardNumber ?? "—",
          ch.memberId ? (members.get(ch.memberId) ?? "—") : "—",
        ]),
      ),
    );
    return;
  }

  const accounts = ctx.db.listAccounts();
  const statements = ctx.db.listStatements();
  if (ctx.json) {
    console.log(JSON.stringify({ accounts, statements }, null, 2));
    return;
  }
  console.log(renderSection(`Accounts (${accounts.length})`));
  if (accounts.length === 0) {
    console.log(c.dim("No accounts yet. Import a statement or run `tranki accounts add`."));
    return;
  }
  console.log(
    renderTable(
      [
        { header: "ID" },
        { header: "Name" },
        { header: "Bank" },
        { header: "Kind" },
        { header: "Currency" },
      ],
      accounts.map((a) => [a.id.slice(0, 8), a.name, a.bankCode, a.kind, a.currency]),
    ),
  );

  if (statements.length > 0) {
    console.log(renderSection(`Imported Statements (${statements.length})`));
    console.log(
      renderTable(
        [
          { header: "Period" },
          { header: "Account" },
          { header: "Source" },
          { header: "Tx", align: "right" },
          { header: "Closing", align: "right" },
          { header: "Reconciled" },
        ],
        statements.map((s) => [
          `${s.periodStart}..${s.periodEnd}`,
          s.accountName ?? "",
          s.sourceId,
          String(s.transactionCount ?? 0),
          fmt(s.closingBalance, ctx.locale),
          s.reconciled ? c.green("✓") : c.red("✗"),
        ]),
      ),
    );
  }
}

// ============================================================================
// BUDGETS (STATUS, SET, COPY, RM, INTERACTIVE CURATE)
// ============================================================================

export async function cmdBudget(
  ctx: CliContext,
  args: ParsedArgs,
): Promise<void> {
  const sub = args.positionals[1];

  if (sub === "move" || sub === "retarget") {
    const reset = getBoolFlag(args.flags, "reset");
    const rest = args.positionals.slice(2);
    if (reset) {
      if (rest.length === 0) {
        throw new Error(`Usage: tranki tx move <txId...> --reset`);
      }
      const updated = [];
      for (const id of rest) {
        const tx = ctx.db.setTransactionBudgetMonth(id, null);
        if (!tx) throw new Error(`Transaction "${id}" not found.`);
        updated.push(tx);
      }
      if (ctx.json) {
        console.log(JSON.stringify(updated, null, 2));
        return;
      }
      for (const tx of updated) {
        console.log(
          c.green(
            `✓ Reset budget month for ${tx.id.slice(0, 8)} (${tx.occurredOn} · ${tx.rawDescription}) → ${tx.effectiveMonth}`,
          ),
        );
      }
      return;
    }

    if (rest.length < 2) {
      throw new Error(
        `Usage: tranki tx move <txId...> <YYYY-MM>  (or --reset to revert to bank date)`,
      );
    }
    const targetMonth = normalizeMonth(rest[rest.length - 1]!);
    const ids = rest.slice(0, -1);
    const updated = [];
    for (const id of ids) {
      const tx = ctx.db.setTransactionBudgetMonth(id, targetMonth);
      if (!tx) throw new Error(`Transaction "${id}" not found.`);
      updated.push(tx);
    }
    if (ctx.json) {
      console.log(JSON.stringify(updated, null, 2));
      return;
    }
    for (const tx of updated) {
      console.log(
        c.green(
          `✓ Re-targeted ${tx.id.slice(0, 8)} (${tx.occurredOn} · ${tx.rawDescription}) → budget month ${c.cyan(tx.effectiveMonth)}`,
        ),
      );
    }
    return;
  }

  if (sub === "set") {
    const categoryKey = args.positionals[2];
    const rawAmount = args.positionals[3];
    if (!categoryKey || !rawAmount) {
      throw new Error(
        `Usage: tranki budget set <category_key> <amount_clp> [--month YYYY-MM | --default]`,
      );
    }
    if (!ctx.db.getCategoryMap().has(categoryKey)) {
      throw new Error(
        `Unknown category "${categoryKey}". Valid keys: ${ctx.db
          .listCategories("expense")
          .map((cat) => cat.key)
          .join(", ")}`,
      );
    }
    const isDefault = getBoolFlag(args.flags, "default");
    const monthFlag = getStringFlag(args.flags, "month");
    const targetMonth = isDefault
      ? "default"
      : monthFlag
        ? normalizeMonth(monthFlag)
        : resolveTargetMonth(ctx.db);
    const amount = Math.abs(parseClpAmount(rawAmount));
    const entry = ctx.db.setBudget(targetMonth, categoryKey, amount);
    if (ctx.json) {
      console.log(JSON.stringify(entry, null, 2));
      return;
    }
    console.log(
      c.green(
        `✓ Budget set: ${categoryKey} = ${fmt(amount, ctx.locale)} (${targetMonth === "default" ? "default monthly template" : targetMonth})`,
      ),
    );
    return;
  }

  if (sub === "copy") {
    const from = args.positionals[2];
    const to = args.positionals[3];
    if (!from || !to) {
      throw new Error("Usage: tranki budget copy <from-YYYY-MM|default> <to-YYYY-MM>");
    }
    const fromKey = from === "default" ? "default" : normalizeMonth(from);
    const toKey = to === "default" ? "default" : normalizeMonth(to);
    const count = ctx.db.copyBudgets(fromKey, toKey);
    console.log(c.green(`✓ Copied ${count} budget(s) from ${fromKey} to ${toKey}.`));
    return;
  }

  if (sub === "rm" || sub === "delete") {
    const categoryKey = args.positionals[2];
    if (!categoryKey) {
      throw new Error("Usage: tranki budget rm <category_key> [--month YYYY-MM | --default]");
    }
    const isDefault = getBoolFlag(args.flags, "default");
    const monthFlag = getStringFlag(args.flags, "month");
    const targetMonth = isDefault
      ? "default"
      : monthFlag
        ? normalizeMonth(monthFlag)
        : resolveTargetMonth(ctx.db);
    const ok = ctx.db.deleteBudget(targetMonth, categoryKey);
    console.log(
      ok
        ? c.green(`✓ Removed budget for ${categoryKey} (${targetMonth}).`)
        : c.yellow("No matching budget found."),
    );
    return;
  }

  if (sub === "curate") {
    const month = resolveTargetMonth(
      ctx.db,
      args.positionals[2] ?? getStringFlag(args.flags, "month"),
    );
    const isDefault = getBoolFlag(args.flags, "default");
    const saveKey = isDefault ? "default" : month;
    const prevMonth = addMonths(month, -1);
    const trends = computeSpendingTrends(ctx.db, prevMonth, 3);
    const prevSummary = computeMonthlySummary(ctx.db, prevMonth);
    const currentBudgets = ctx.db.getEffectiveBudgetsForMonth(month);
    const settings = ctx.db.getSettings();
    const expenseCategories = ctx.db.listCategories("expense");

    const referenceIncome =
      settings.expectedMonthlyIncome > 0
        ? settings.expectedMonthlyIncome
        : trends.averageIncome;

    console.log(
      renderBanner(
        `Budget Curator · ${saveKey === "default" ? "Default Template" : month}`,
        `Reference monthly income: ${fmt(referenceIncome, ctx.locale)} · Press Enter to keep current, or type new CLP (e.g. 300k, 120.000, 0 to skip).`,
      ),
    );

    let curatedTotal = 0;
    for (const cat of expenseCategories) {
      const label = ctx.locale === "es" ? cat.labelEs : cat.labelEn;
      const trendRow = trends.categories.find((x) => x.categoryKey === cat.key);
      const prevRow = prevSummary.categories.find((x) => x.categoryKey === cat.key);
      const existing = currentBudgets.get(cat.key)?.amount;

      const avg3 = trendRow?.average ?? 0;
      const lastActual = prevRow?.actual ?? 0;
      if (avg3 === 0 && lastActual === 0 && existing === undefined && cat.key === "other") {
        continue;
      }

      const suggested = existing ?? (avg3 > 0 ? Math.round(avg3 / 5000) * 5000 : 0);
      const hint = c.dim(
        `3m avg: ${fmt(avg3, ctx.locale)} | prev (${prevMonth}): ${fmt(lastActual, ctx.locale)} | current: ${existing !== undefined ? fmt(existing, ctx.locale) : "none"}`,
      );
      console.log(
        `\n${c.bold(label)} (${cat.key}) ${cat.isEssential ? c.dim("[essential]") : c.yellow("[discretionary]")}`,
      );
      console.log(`  ${hint}`);

      const ans = await promptLine(
        `  Target for ${saveKey} [${suggested > 0 ? fmt(suggested, ctx.locale) : "skip"}]: `,
      );
      if (ans.toLowerCase() === "q") break;

      const chosen =
        ans.length === 0 ? suggested : Math.abs(parseClpAmount(ans));
      if (chosen > 0) {
        ctx.db.setBudget(saveKey, cat.key, chosen);
        curatedTotal += chosen;
      }
    }

    const projectedSavings = referenceIncome - curatedTotal;
    console.log(renderSection("Curated Budget Summary"));
    console.log(`  Target Period:      ${c.bold(saveKey)}`);
    console.log(`  Total Budgeted:     ${c.bold(fmt(curatedTotal, ctx.locale))}`);
    if (referenceIncome > 0) {
      console.log(`  Reference Income:   ${fmt(referenceIncome, ctx.locale)}`);
      console.log(
        `  Projected Surplus:  ${fmtSigned(projectedSavings, ctx.locale)} (${Math.round((projectedSavings / referenceIncome) * 100)}%)`,
      );
    }
    return;
  }

  // Default: budget status for month
  const monthArg = sub && sub !== "status" ? sub : args.positionals[2];
  const month = resolveTargetMonth(
    ctx.db,
    monthArg ?? getStringFlag(args.flags, "month"),
  );
  const summary = computeMonthlySummary(ctx.db, month);

  if (ctx.json) {
    console.log(
      JSON.stringify(
        {
          month: summary.month,
          totalBudgeted: summary.totalBudgeted,
          totalExpenses: summary.totalExpenses,
          budgetRemaining: summary.budgetRemaining,
          categories: summary.categories,
        },
        null,
        2,
      ),
    );
    return;
  }

  console.log(
    renderBanner(
      `${t(ctx.locale, "categoryBreakdown")} · ${month}`,
      `${t(ctx.locale, "budgeted")}: ${fmt(summary.totalBudgeted, ctx.locale)} · ${t(ctx.locale, "expenses")}: ${fmt(summary.totalExpenses, ctx.locale)} · ${t(ctx.locale, "remaining")}: ${fmtSigned(summary.budgetRemaining, ctx.locale)}`,
    ),
  );

  if (summary.categories.length === 0) {
    console.log(
      c.dim(
        "No budgets or expenses for this month yet. Run `tranki budget curate` or `tranki budget set groceries 350000`.",
      ),
    );
    return;
  }

  printCategoryTable(summary.categories, ctx.locale);
}

function printCategoryTable(
  categories: ReturnType<typeof computeMonthlySummary>["categories"],
  locale: Locale,
): void {
  const rows = categories.map((cat) => {
    const label = locale === "es" ? cat.labelEs : cat.labelEn;
    const tag = cat.isEssential ? "" : c.dim(" *");
    const budgetStr =
      cat.budget !== null
        ? fmt(cat.budget, locale) + (cat.budgetSource === "default" ? c.dim("·") : "")
        : c.dim("—");
    const bar =
      cat.budget !== null
        ? `${renderBudgetBar(cat.actual, cat.budget, 14)} ${String(cat.percentOfBudget ?? 0).padStart(3)}%`
        : `${renderBar(cat.percentOfSpend / 100, 14, c.cyan)} ${String(cat.percentOfSpend).padStart(4)}%`;

    let diffStr = c.dim("—");
    if (cat.remaining !== null) {
      diffStr =
        cat.remaining >= 0
          ? c.green(`+${fmt(cat.remaining, locale)}`)
          : c.boldRed(fmt(cat.remaining, locale));
    }

    let momStr = c.dim("—");
    if (cat.momDeltaPct !== null) {
      const sign = cat.momDeltaPct > 0 ? "+" : "";
      const raw = `${sign}${cat.momDeltaPct}%`;
      momStr =
        cat.momDeltaPct >= 15
          ? c.red(raw)
          : cat.momDeltaPct <= -10
            ? c.green(raw)
            : c.dim(raw);
    }

    return [
      `${label}${tag}`,
      fmt(cat.actual, locale),
      budgetStr,
      bar,
      diffStr,
      momStr,
    ];
  });

  console.log(
    renderTable(
      [
        { header: t(locale, "colCategory"), maxWidth: 26 },
        { header: t(locale, "colActual"), align: "right" },
        { header: t(locale, "colBudget"), align: "right" },
        { header: t(locale, "colProgress") },
        { header: t(locale, "colDiff"), align: "right" },
        { header: t(locale, "colMom"), align: "right" },
      ],
      rows,
    ),
  );
  console.log(
    c.dim(
      locale === "es"
        ? "  * = categoría discrecional (recortable)   · = presupuesto desde plantilla default"
        : "  * = discretionary category (cuttable)     · = budget inherited from default template",
    ),
  );
}

// ============================================================================
// REPORT & STATUS DASHBOARD
// ============================================================================

export function cmdReport(
  ctx: CliContext,
  args: ParsedArgs,
  compact = false,
): void {
  const monthArg = args.positionals[1];
  const month = resolveTargetMonth(
    ctx.db,
    monthArg ?? getStringFlag(args.flags, "month"),
  );
  const accountFlag = getStringFlag(args.flags, "account");
  const account = accountFlag
    ? ctx.db.findAccountByIdOrName(accountFlag)
    : undefined;
  const cardholderCode = getStringFlag(args.flags, "cardholder");

  const summary = computeMonthlySummary(ctx.db, month, {
    accountId: account?.id,
    cardholderCode,
    includeExcluded: getBoolFlag(args.flags, "include-excluded"),
  });

  if (ctx.json) {
    console.log(JSON.stringify(summary, null, 2));
    return;
  }

  const settings = ctx.db.getSettings();
  const scopeLabel = [
    settings.householdName,
    month,
    settings.ccMonthMode === "statement" ? "CC: statement cycle" : null,
    account ? account.name : null,
    cardholderCode ? `Card ${cardholderCode}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  console.log(renderBanner(`Tranki · ${scopeLabel}`, t(ctx.locale, "tagline")));

  if (summary.transactionCount === 0 && summary.totalBudgeted === 0) {
    console.log(`\n${c.dim(t(ctx.locale, "noData"))}`);
    console.log(
      c.dim(
        `Import a Banco Falabella statement with \`tranki import <file.pdf>\` or run \`tranki demo\` to preview.`,
      ),
    );
    return;
  }

  // Cashflow KPI block
  const essentialPct =
    summary.totalExpenses > 0
      ? Math.round((summary.essentialExpenses / summary.totalExpenses) * 100)
      : 0;
  const discPct = summary.totalExpenses > 0 ? 100 - essentialPct : 0;

  console.log(renderSection(t(ctx.locale, "cashflow")));
  console.log(
    `  ${t(ctx.locale, "income").padEnd(18)} ${c.boldGreen(fmt(summary.totalIncome, ctx.locale))}`,
  );
  console.log(
    `  ${t(ctx.locale, "expenses").padEnd(18)} ${c.bold(fmt(summary.totalExpenses, ctx.locale))}  ${c.dim(`(${t(ctx.locale, "essential")} ${essentialPct}% / ${t(ctx.locale, "discretionary")} ${discPct}%)`)}`,
  );
  console.log(
    `  ${t(ctx.locale, "netSavings").padEnd(18)} ${fmtSigned(summary.netSavings, ctx.locale)}  ${c.dim(`(${t(ctx.locale, "savingsRate")}: ${summary.savingsRatePct}%)`)}`,
  );
  if (summary.totalBudgeted > 0) {
    console.log(
      `  ${t(ctx.locale, "budgeted").padEnd(18)} ${fmt(summary.totalBudgeted, ctx.locale)}  ${renderBudgetBar(summary.totalExpenses, summary.totalBudgeted, 16)} ${summary.budgetRemaining >= 0 ? c.green(`${fmt(summary.budgetRemaining, ctx.locale)} left`) : c.boldRed(`${fmt(Math.abs(summary.budgetRemaining), ctx.locale)} over`)}`,
    );
  }
  if (summary.excludedTransfersCount > 0) {
    console.log(
      c.dim(
        `  ⇄ ${t(ctx.locale, "transfersExcluded")}: ${fmt(summary.excludedTransfersAmount, ctx.locale)} (${summary.excludedTransfersCount} legs)`,
      ),
    );
  }
  if (summary.excludedOneOffsCount > 0) {
    const parts: string[] = [];
    if (summary.excludedOneOffsIncome > 0) {
      parts.push(`+${fmt(summary.excludedOneOffsIncome, ctx.locale)} in`);
    }
    if (summary.excludedOneOffsExpenses > 0) {
      parts.push(`-${fmt(summary.excludedOneOffsExpenses, ctx.locale)} out`);
    }
    console.log(
      c.magenta(
        `  ◇ ${ctx.locale === "es" ? "Extraordinarios excluidos del presupuesto" : "One-offs excluded from budget"}: ${parts.join(" / ")} (${summary.excludedOneOffsCount} tx · \`tranki tx --excluded\`)`,
      ),
    );
  }
  if (summary.uncategorizedCount > 0) {
    console.log(
      c.yellow(
        `  ⚠ ${summary.uncategorizedCount} tx (${fmt(summary.uncategorizedAmount, ctx.locale)}) — ${t(ctx.locale, "uncategorizedAlert")}`,
      ),
    );
  }

  // Income Breakdown (full report only)
  if (!compact && summary.incomeItems.length > 0) {
    const catMap = ctx.db.getCategoryMap();
    console.log(
      renderSection(
        ctx.locale === "es"
          ? `Desglose de Ingresos (${summary.incomeItems.length})`
          : `Income Breakdown (${summary.incomeItems.length})`,
      ),
    );
    console.log(
      renderTable(
        [
          { header: "ID" },
          { header: t(ctx.locale, "colDate") },
          { header: t(ctx.locale, "colDescription"), maxWidth: 38 },
          { header: t(ctx.locale, "colCategory"), maxWidth: 20 },
          { header: t(ctx.locale, "colAmount"), align: "right" },
        ],
        summary.incomeItems.map((item) => {
          const movedBadge =
            item.effectiveMonth !== item.occurredOn.slice(0, 7)
              ? c.cyan(` [→ ${item.effectiveMonth}]`)
              : "";
          const catLabel = item.categoryKey
            ? getCategoryLabel(catMap.get(item.categoryKey), item.categoryKey, ctx.locale)
            : c.dim("—");
          return [
            item.id.slice(0, 8),
            `${item.occurredOn}${movedBadge}`,
            item.description,
            catLabel,
            c.green(`+${fmt(item.amount, ctx.locale)}`),
          ];
        }),
      ),
    );
  }

  // Categories
  if (summary.categories.length > 0) {
    console.log(renderSection(t(ctx.locale, "categoryBreakdown")));
    printCategoryTable(summary.categories, ctx.locale);
  }

  if (compact) {
    const cuts = analyzeCuts(ctx.db, month);
    if (cuts.potentialMonthlySavings.aggressive > 0) {
      console.log(
        `\n${c.boldYellow("💡 Cut Opportunity:")} ${fmt(cuts.potentialMonthlySavings.conservative, ctx.locale)} – ${fmt(cuts.potentialMonthlySavings.aggressive, ctx.locale)}/mo (${fmt(cuts.potentialAnnualSavings.aggressive, ctx.locale)}/yr). Run ${c.cyan(`tranki cuts ${month}`)} for details.`,
      );
    }
    return;
  }

  // Top Merchants
  if (summary.topMerchants.length > 0) {
    console.log(renderSection(t(ctx.locale, "topMerchants")));
    console.log(
      renderTable(
        [
          { header: t(ctx.locale, "colMerchant"), maxWidth: 32 },
          { header: t(ctx.locale, "colCategory"), maxWidth: 16 },
          { header: t(ctx.locale, "colCount"), align: "right" },
          { header: t(ctx.locale, "colAvg"), align: "right" },
          { header: t(ctx.locale, "colTotal"), align: "right" },
          { header: t(ctx.locale, "colShare"), align: "right" },
        ],
        summary.topMerchants.slice(0, 12).map((m) => [
          m.merchant,
          m.categoryKey ?? c.yellow("uncategorized"),
          String(m.transactionCount),
          fmt(m.avgTicket, ctx.locale),
          c.bold(fmt(m.totalAmount, ctx.locale)),
          `${m.percentOfSpend}%`,
        ]),
      ),
    );
  }

  // Cardholders
  if (summary.cardholders.length > 0) {
    console.log(renderSection(t(ctx.locale, "cardholders")));
    console.log(
      renderTable(
        [
          { header: t(ctx.locale, "colCardholder") },
          { header: t(ctx.locale, "colCount"), align: "right" },
          { header: t(ctx.locale, "colTotal"), align: "right" },
          { header: t(ctx.locale, "colShare"), align: "right" },
          { header: "Bar" },
        ],
        summary.cardholders.map((ch) => [
          ch.label,
          String(ch.transactionCount),
          fmt(ch.totalAmount, ctx.locale),
          `${ch.percentOfSpend}%`,
          renderBar(ch.percentOfSpend / 100, 18, c.magenta),
        ]),
      ),
    );
  }
}

// ============================================================================
// TRENDS
// ============================================================================

export function cmdTrends(ctx: CliContext, args: ParsedArgs): void {
  const numMonths =
    Number.parseInt(getStringFlag(args.flags, "months") ?? "6", 10) || 6;
  const endMonth = resolveTargetMonth(
    ctx.db,
    getStringFlag(args.flags, "month") ?? args.positionals[1],
  );
  const report = computeSpendingTrends(ctx.db, endMonth, numMonths);

  if (ctx.json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  console.log(
    renderBanner(
      `${t(ctx.locale, "trendsTitle")} (${report.months[0]} → ${report.months[report.months.length - 1]})`,
      `Avg Income: ${fmt(report.averageIncome, ctx.locale)} · Avg Expenses: ${fmt(report.averageExpenses, ctx.locale)} · Avg Net: ${fmtSigned(report.averageNet, ctx.locale)}`,
    ),
  );

  const cols = [
    { header: t(ctx.locale, "colCategory"), maxWidth: 22 },
    ...report.months.map((m) => ({ header: m.slice(2), align: "right" as const })),
    { header: t(ctx.locale, "colAvg"), align: "right" as const },
    { header: "Trend" },
  ];

  const rows = report.categories.map((cat) => {
    const label = ctx.locale === "es" ? cat.labelEs : cat.labelEn;
    const arrow =
      cat.trend === "up"
        ? c.red("↑ up")
        : cat.trend === "down"
          ? c.green("↓ down")
          : c.dim("→ flat");
    return [
      label,
      ...cat.monthlyValues.map((v) => (v > 0 ? fmt(v, ctx.locale) : c.dim("—"))),
      c.bold(fmt(cat.average, ctx.locale)),
      arrow,
    ];
  });

  rows.push([
    c.bold("TOTAL EXPENSES"),
    ...report.monthlyExpenses.map((v) => c.bold(fmt(v, ctx.locale))),
    c.bold(fmt(report.averageExpenses, ctx.locale)),
    "",
  ]);
  rows.push([
    c.boldGreen("NET SAVINGS"),
    ...report.monthlyNet.map((v) => fmtSigned(v, ctx.locale)),
    fmtSigned(report.averageNet, ctx.locale),
    "",
  ]);

  console.log("\n" + renderTable(cols, rows));
}

// ============================================================================
// CUT-FINDER ("WHERE CAN I MAKE CUTS?")
// ============================================================================

export function cmdCuts(ctx: CliContext, args: ParsedArgs): void {
  const month = resolveTargetMonth(
    ctx.db,
    args.positionals[1] ?? getStringFlag(args.flags, "month"),
  );
  const report = analyzeCuts(ctx.db, month);

  if (ctx.json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  console.log(
    renderBanner(
      `${t(ctx.locale, "cutsTitle")} · ${month}`,
      `${t(ctx.locale, "discretionary")}: ${fmt(report.discretionaryExpenses, ctx.locale)} (${report.discretionarySharePct}% of ${fmt(report.totalExpenses, ctx.locale)})`,
    ),
  );

  // 1. Overruns
  console.log(renderSection(t(ctx.locale, "overrunsSection")));
  if (report.budgetOverruns.length === 0) {
    console.log(c.green("  ✓ No categories over budget this month."));
  } else {
    console.log(
      renderTable(
        [
          { header: t(ctx.locale, "colCategory") },
          { header: t(ctx.locale, "colActual"), align: "right" },
          { header: t(ctx.locale, "colBudget"), align: "right" },
          { header: t(ctx.locale, "overBudget"), align: "right" },
        ],
        report.budgetOverruns.map((o) => [
          ctx.locale === "es" ? o.labelEs : o.labelEn,
          fmt(o.actual, ctx.locale),
          fmt(o.budget, ctx.locale),
          c.boldRed(`+${fmt(o.overrun, ctx.locale)} (+${o.overrunPct}%)`),
        ]),
      ),
    );
  }

  // 2. Discretionary leaks
  console.log(renderSection(t(ctx.locale, "leaksSection")));
  if (report.discretionaryLeaks.length === 0) {
    console.log(c.dim("  No high-frequency discretionary leaks detected."));
  } else {
    console.log(
      renderTable(
        [
          { header: t(ctx.locale, "colMerchant"), maxWidth: 30 },
          { header: t(ctx.locale, "colCategory") },
          { header: t(ctx.locale, "colCount"), align: "right" },
          { header: t(ctx.locale, "colAvg"), align: "right" },
          { header: t(ctx.locale, "colTotal"), align: "right" },
          { header: t(ctx.locale, "colAnnual"), align: "right" },
        ],
        report.discretionaryLeaks.map((l) => [
          l.merchant,
          l.categoryKey,
          String(l.transactionCount),
          fmt(l.avgTicket, ctx.locale),
          c.yellow(fmt(l.monthlyTotal, ctx.locale)),
          c.boldRed(fmt(l.annualizedTotal, ctx.locale)),
        ]),
      ),
    );
  }

  // 3. Subscriptions, recurring & fees
  console.log(renderSection(t(ctx.locale, "recurringSection")));
  if (report.recurringCharges.length === 0) {
    console.log(c.dim("  No recurring discretionary charges or bank fees detected."));
  } else {
    console.log(
      renderTable(
        [
          { header: t(ctx.locale, "colMerchant"), maxWidth: 30 },
          { header: t(ctx.locale, "colCategory") },
          { header: "Months", align: "right" },
          { header: "Avg/mo", align: "right" },
          { header: t(ctx.locale, "colAnnual"), align: "right" },
        ],
        report.recurringCharges.map((r) => [
          r.isBankFee ? c.red(`${r.merchant} [FEE]`) : r.merchant,
          r.categoryKey ?? "—",
          String(r.monthsSeen),
          fmt(r.avgMonthlyAmount, ctx.locale),
          c.yellow(fmt(r.annualizedTotal, ctx.locale)),
        ]),
      ),
    );
  }

  // 4. Spikes
  console.log(renderSection(t(ctx.locale, "spikesSection")));
  if (report.spendingSpikes.length === 0) {
    console.log(c.green("  ✓ No unusual category spikes vs trailing 3-month average."));
  } else {
    console.log(
      renderTable(
        [
          { header: t(ctx.locale, "colCategory") },
          { header: "Current", align: "right" },
          { header: "3m Baseline", align: "right" },
          { header: "Spike", align: "right" },
        ],
        report.spendingSpikes.map((s) => [
          ctx.locale === "es" ? s.labelEs : s.labelEn,
          fmt(s.currentAmount, ctx.locale),
          fmt(s.baselineAverage, ctx.locale),
          c.red(`+${fmt(s.spikeAmount, ctx.locale)} (+${s.spikePct}%)`),
        ]),
      ),
    );
  }

  // 5. Savings potential
  console.log(renderSection(t(ctx.locale, "savingsPotential")));
  console.log(
    `  • ${t(ctx.locale, "conservative")}: ${c.boldGreen(fmt(report.potentialMonthlySavings.conservative, ctx.locale))}/mo  (${fmt(report.potentialAnnualSavings.conservative, ctx.locale)}/yr)`,
  );
  console.log(
    `  • ${t(ctx.locale, "aggressive")}:   ${c.boldGreen(fmt(report.potentialMonthlySavings.aggressive, ctx.locale))}/mo  (${fmt(report.potentialAnnualSavings.aggressive, ctx.locale)}/yr)`,
  );
  console.log(
    c.dim(
      `\n  Test exact cuts on your goals with: tranki whatif --cut delivery=50% --cut dining=30%`,
    ),
  );
}

// ============================================================================
// CUOTAS & COMMITMENTS
// ============================================================================

export function cmdCuotas(ctx: CliContext, args: ParsedArgs): void {
  const monthFlag = getStringFlag(args.flags, "month");
  const allPlans = extractActiveInstallments(
    ctx.db,
    monthFlag ? normalizeMonth(monthFlag) : undefined,
  );
  const active = allPlans.filter((p) => p.remainingInstallments > 0);
  const finished = allPlans.filter((p) => p.remainingInstallments === 0);

  if (ctx.json) {
    console.log(JSON.stringify({ active, finished }, null, 2));
    return;
  }

  const totalMonthly = active.reduce((s, p) => s + p.monthlyAmount, 0);
  const totalRemainingDebt = active.reduce((s, p) => s + p.remainingTotalAmount, 0);

  console.log(
    renderBanner(
      t(ctx.locale, "cuotasTitle"),
      `Active monthly cuotas: ${fmt(totalMonthly, ctx.locale)}/mo · Total remaining balance: ${fmt(totalRemainingDebt, ctx.locale)}`,
    ),
  );

  if (active.length === 0) {
    console.log(c.green("\n✓ No active multi-installment plans remaining!"));
    return;
  }

  console.log(
    "\n" +
      renderTable(
        [
          { header: t(ctx.locale, "colMerchant"), maxWidth: 30 },
          { header: "Cardholder", maxWidth: 16 },
          { header: "Cuota", align: "right" },
          { header: "Monthly", align: "right" },
          { header: "Left", align: "right" },
          { header: "Remaining", align: "right" },
          { header: "Payoff" },
        ],
        active.map((p) => [
          p.merchant,
          p.cardholderLabel ?? "—",
          `${p.currentInstallment}/${p.totalInstallments}`,
          c.bold(fmt(p.monthlyAmount, ctx.locale)),
          `${p.remainingInstallments}m`,
          c.yellow(fmt(p.remainingTotalAmount, ctx.locale)),
          c.cyan(p.payoffMonth),
        ]),
      ),
  );
}

export function cmdCommitments(ctx: CliContext, args: ParsedArgs): void {
  const sub = args.positionals[1] ?? "forecast";

  if (sub === "add") {
    const name = args.positionals[2];
    const rawAmount = args.positionals[3];
    const categoryKey = args.positionals[4] ?? getStringFlag(args.flags, "category") ?? "other";
    if (!name || !rawAmount) {
      throw new Error(
        `Usage: tranki commitments add "<Name>" <amount_clp> [category_key] [--frequency monthly|yearly]`,
      );
    }
    const freq = getStringFlag(args.flags, "frequency") === "yearly" ? "yearly" : "monthly";
    const item = ctx.db.addCommitment({
      name,
      categoryKey,
      amount: Math.abs(parseClpAmount(rawAmount)),
      frequency: freq,
    });
    console.log(
      c.green(`✓ Commitment added: ${item.name} (${fmt(item.amount, ctx.locale)}/${item.frequency})`),
    );
    return;
  }

  if (sub === "toggle") {
    const target = args.positionals[2];
    if (!target) throw new Error("Usage: tranki commitments toggle <id-or-name>");
    const updated = ctx.db.toggleCommitment(target);
    if (!updated) throw new Error(`Commitment "${target}" not found.`);
    console.log(
      c.green(
        `✓ ${updated.name} is now ${updated.active ? "ACTIVE" : "PAUSED"}.`,
      ),
    );
    return;
  }

  if (sub === "rm" || sub === "delete") {
    const target = args.positionals[2];
    if (!target) throw new Error("Usage: tranki commitments rm <id-or-name>");
    const ok = ctx.db.deleteCommitment(target);
    console.log(ok ? c.green("✓ Commitment deleted.") : c.yellow("Not found."));
    return;
  }

  const startMonth = resolveTargetMonth(
    ctx.db,
    getStringFlag(args.flags, "month"),
  );
  const monthsCount =
    Number.parseInt(getStringFlag(args.flags, "months") ?? "6", 10) || 6;
  const forecast = forecastCommitments(ctx.db, startMonth, monthsCount);

  if (ctx.json) {
    console.log(JSON.stringify(forecast, null, 2));
    return;
  }

  console.log(
    renderBanner(
      t(ctx.locale, "commitmentsTitle"),
      `Active fixed commitments: ${fmt(forecast.fixedMonthlyTotal, ctx.locale)}/mo · Active cuotas plans: ${forecast.activePlans.length}`,
    ),
  );

  if (forecast.commitments.length > 0) {
    console.log(renderSection("Recurring Fixed Commitments"));
    console.log(
      renderTable(
        [
          { header: "ID" },
          { header: "Name" },
          { header: "Category" },
          { header: "Freq" },
          { header: "Amount", align: "right" },
        ],
        forecast.commitments.map((cm) => [
          cm.id.slice(0, 8),
          cm.name,
          cm.categoryKey,
          cm.frequency,
          fmt(cm.amount, ctx.locale),
        ]),
      ),
    );
  }

  console.log(renderSection(`Committed Cashflow Forecast (${monthsCount} months)`));
  console.log(
    renderTable(
      [
        { header: "Month" },
        { header: "Fixed", align: "right" },
        { header: "Active Cuotas", align: "right" },
        { header: "Total Committed", align: "right" },
        { header: "Cuotas Finishing (Frees Next Mo)" },
      ],
      forecast.timeline.map((row) => [
        c.bold(row.month),
        fmt(row.fixedCommitments, ctx.locale),
        fmt(row.activeCuotas, ctx.locale),
        c.yellow(fmt(row.totalCommitted, ctx.locale)),
        row.finishingCuotas.length > 0
          ? c.green(
              `+${fmt(row.freedCashflowNextMonth, ctx.locale)}/mo (${row.finishingCuotas.map((q) => q.merchant.slice(0, 18)).join(", ")})`,
            )
          : c.dim("—"),
      ]),
    ),
  );
}

// ============================================================================
// SAVINGS GOALS
// ============================================================================

export function cmdGoals(ctx: CliContext, args: ParsedArgs): void {
  const sub = args.positionals[1] ?? "list";

  if (sub === "add") {
    const name = args.positionals[2];
    const rawTarget = args.positionals[3];
    if (!name || !rawTarget) {
      throw new Error(
        `Usage: tranki goals add "<Name>" <target_clp> [--current <clp>] [--target-date YYYY-MM-DD]`,
      );
    }
    const currentRaw = getStringFlag(args.flags, "current");
    const targetDate = getStringFlag(args.flags, "target-date");
    const goal = ctx.db.addSavingsGoal({
      name,
      targetAmount: Math.abs(parseClpAmount(rawTarget)),
      currentAmount: currentRaw ? Math.abs(parseClpAmount(currentRaw)) : 0,
      targetDate: targetDate ? parseChileanDate(targetDate) : null,
    });
    console.log(
      c.green(
        `✓ Savings goal created: ${goal.name} (${fmt(goal.currentAmount, ctx.locale)} / ${fmt(goal.targetAmount, ctx.locale)})`,
      ),
    );
    return;
  }

  if (sub === "contribute" || sub === "add-amount") {
    const ref = args.positionals[2];
    const rawAmt = args.positionals[3];
    if (!ref || !rawAmt) {
      throw new Error(`Usage: tranki goals contribute <id-or-name> <amount_clp>`);
    }
    const updated = ctx.db.contributeSavingsGoal(ref, parseClpAmount(rawAmt));
    if (!updated) throw new Error(`Savings goal "${ref}" not found.`);
    console.log(
      c.green(
        `✓ ${updated.name}: ${fmt(updated.currentAmount, ctx.locale)} / ${fmt(updated.targetAmount, ctx.locale)}`,
      ),
    );
    return;
  }

  if (sub === "rm" || sub === "delete") {
    const ref = args.positionals[2];
    if (!ref) throw new Error("Usage: tranki goals rm <id-or-name>");
    const ok = ctx.db.deleteSavingsGoal(ref);
    console.log(ok ? c.green("✓ Goal deleted.") : c.yellow("Goal not found."));
    return;
  }

  const goals = ctx.db.listSavingsGoals();
  const latestMonth = resolveTargetMonth(ctx.db);
  const summary = computeMonthlySummary(ctx.db, latestMonth);
  const monthlySurplus = summary.netSavings;

  if (ctx.json) {
    console.log(JSON.stringify({ latestMonth, monthlySurplus, goals }, null, 2));
    return;
  }

  console.log(
    renderBanner(
      t(ctx.locale, "goalsTitle"),
      `Latest month (${latestMonth}) net surplus: ${fmtSigned(monthlySurplus, ctx.locale)}`,
    ),
  );

  if (goals.length === 0) {
    console.log(
      c.dim(`No savings goals yet. Add one with: tranki goals add "Emergency Fund" 5000000`),
    );
    return;
  }

  console.log(
    "\n" +
      renderTable(
        [
          { header: "ID" },
          { header: "Goal" },
          { header: "Progress" },
          { header: "Saved / Target", align: "right" },
          { header: "Remaining", align: "right" },
          { header: "Projected ETA" },
        ],
        goals.map((g) => {
          const pct =
            g.targetAmount > 0
              ? Math.min(100, Math.round((g.currentAmount / g.targetAmount) * 100))
              : 100;
          const remaining = Math.max(0, g.targetAmount - g.currentAmount);
          const eta =
            remaining === 0
              ? c.boldGreen("Completed!")
              : monthlySurplus > 0
                ? `${addMonths(latestMonth, Math.ceil(remaining / monthlySurplus))} (${Math.ceil(remaining / monthlySurplus)}m)`
                : c.red("No surplus");
          return [
            g.id.slice(0, 8),
            c.bold(g.name),
            `${renderBar(pct / 100, 14, c.green)} ${String(pct).padStart(3)}%`,
            `${fmt(g.currentAmount, ctx.locale)} / ${fmt(g.targetAmount, ctx.locale)}`,
            fmt(remaining, ctx.locale),
            eta,
          ];
        }),
      ),
  );
}

// ============================================================================
// WHAT-IF REALLOCATION SCENARIO SIMULATOR
// ============================================================================

function parseCutSpec(spec: string): { categoryKey: string; cut: ScenarioCutInput } {
  const eqIdx = spec.indexOf("=");
  if (eqIdx <= 0) {
    throw new Error(
      `Invalid --cut format "${spec}". Expected category=50% or category=40000 (e.g. delivery=50%).`,
    );
  }
  const categoryKey = spec.slice(0, eqIdx).trim().toLowerCase();
  const rawVal = spec.slice(eqIdx + 1).trim();
  if (rawVal.endsWith("%")) {
    const pct = Number.parseFloat(rawVal.slice(0, -1));
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
      throw new Error(`Invalid cut percentage in "${spec}"`);
    }
    return { categoryKey, cut: { mode: "percent", value: pct } };
  }
  return {
    categoryKey,
    cut: { mode: "amount", value: Math.abs(parseClpAmount(rawVal)) },
  };
}

export async function cmdWhatIf(
  ctx: CliContext,
  args: ParsedArgs,
): Promise<void> {
  if (getBoolFlag(args.flags, "list") || args.positionals[1] === "list") {
    const saved = ctx.db.listScenarios();
    if (ctx.json) {
      console.log(JSON.stringify(saved, null, 2));
      return;
    }
    console.log(renderSection(`Saved Reallocation Scenarios (${saved.length})`));
    if (saved.length === 0) {
      console.log(c.dim("No saved scenarios yet. Use `--save <name>` when running `tranki whatif`."));
      return;
    }
    for (const sc of saved) {
      const cutsStr = Object.entries(sc.categoryCuts)
        .map(([k, v]) => `${k}=${v.mode === "percent" ? `${v.value}%` : fmt(v.value, ctx.locale)}`)
        .join(", ");
      console.log(`  • ${c.bold(sc.name)}  ${c.dim(cutsStr || "(commitments only)")}`);
    }
    return;
  }

  const baseMonth = resolveTargetMonth(
    ctx.db,
    getStringFlag(args.flags, "month") ?? args.positionals[1],
  );

  const categoryCuts: Record<string, ScenarioCutInput> = {};
  const cancelledRefs: string[] = getMultiStringFlag(args.flags, "cancel");

  const loadName = getStringFlag(args.flags, "scenario");
  if (loadName) {
    const found = ctx.db
      .listScenarios()
      .find((s) => s.name.toLowerCase() === loadName.toLowerCase());
    if (!found) throw new Error(`Saved scenario "${loadName}" not found.`);
    Object.assign(categoryCuts, found.categoryCuts);
    cancelledRefs.push(...found.cancelledCommitmentIds);
  }

  for (const spec of getMultiStringFlag(args.flags, "cut")) {
    const parsed = parseCutSpec(spec);
    categoryCuts[parsed.categoryKey] = parsed.cut;
  }

  // Interactive prompt if no cuts/cancels specified and TTY
  if (
    Object.keys(categoryCuts).length === 0 &&
    cancelledRefs.length === 0 &&
    process.stdin.isTTY &&
    !ctx.json
  ) {
    const summary = computeMonthlySummary(ctx.db, baseMonth);
    const discretionary = summary.categories.filter(
      (cat) => !cat.isEssential && cat.actual > 0,
    );
    console.log(
      renderBanner(
        `${t(ctx.locale, "whatifTitle")} · ${baseMonth}`,
        "Enter cuts like `50%` or `30000` (press Enter to leave unchanged).",
      ),
    );
    for (const cat of discretionary) {
      const ans = await promptLine(
        `  Cut ${cat.categoryKey} (current ${fmt(cat.actual, ctx.locale)}): `,
      );
      if (!ans) continue;
      if (ans.endsWith("%")) {
        categoryCuts[cat.categoryKey] = {
          mode: "percent",
          value: Number.parseFloat(ans.slice(0, -1)) || 0,
        };
      } else {
        categoryCuts[cat.categoryKey] = {
          mode: "amount",
          value: Math.abs(parseClpAmount(ans)),
        };
      }
    }
  }

  const result = simulateReallocation(ctx.db, {
    baseMonth,
    categoryCuts,
    cancelledCommitmentNamesOrIds: cancelledRefs,
  });

  const saveName = getStringFlag(args.flags, "save");
  if (saveName) {
    ctx.db.saveScenario({
      name: saveName,
      categoryCuts,
      cancelledCommitmentIds: result.cancelledCommitments.map((x) => x.id),
    });
  }

  if (ctx.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  console.log(
    renderBanner(
      `${t(ctx.locale, "whatifTitle")} · Base ${result.baseMonth}`,
      `Monthly cut: ${fmt(result.totalMonthlyCut, ctx.locale)}/mo · Annual impact: +${fmt(result.annualSavingsGained, ctx.locale)}/yr`,
    ),
  );

  console.log(renderSection("Cashflow Impact"));
  console.log(
    `  Baseline Surplus:   ${fmtSigned(result.baselineMonthlySurplus, ctx.locale)}/mo  ${c.dim(`(Income ${fmt(result.baselineIncome, ctx.locale)} - Expenses ${fmt(result.baselineExpenses, ctx.locale)})`)}`,
  );
  console.log(
    `  Projected Surplus:  ${fmtSigned(result.projectedMonthlySurplus, ctx.locale)}/mo  ${c.green(`(+${fmt(result.totalMonthlyCut, ctx.locale)}/mo)`)}`,
  );
  console.log(
    `  Annual Extra Saved: ${c.boldGreen(`+${fmt(result.annualSavingsGained, ctx.locale)}/yr`)}`,
  );

  if (result.appliedCategoryCuts.length > 0) {
    console.log(renderSection("Applied Category Cuts"));
    console.log(
      renderTable(
        [
          { header: "Category" },
          { header: "Baseline", align: "right" },
          { header: "Cut", align: "right" },
          { header: "New Target", align: "right" },
        ],
        result.appliedCategoryCuts.map((x) => [
          x.categoryKey,
          fmt(x.baselineSpend, ctx.locale),
          c.green(`-${fmt(x.cutAmount, ctx.locale)}`),
          c.bold(fmt(x.projectedSpend, ctx.locale)),
        ]),
      ),
    );
  }

  if (result.cancelledCommitments.length > 0) {
    console.log(renderSection("Cancelled Commitments"));
    for (const cm of result.cancelledCommitments) {
      console.log(`  • ${cm.name}: ${c.green(`+${fmt(cm.monthlySavings, ctx.locale)}/mo`)}`);
    }
  }

  if (result.goalProjections.length > 0) {
    console.log(renderSection("Impact on Savings Goals"));
    console.log(
      renderTable(
        [
          { header: "Goal" },
          { header: "Remaining", align: "right" },
          { header: "Before" },
          { header: "After" },
          { header: "Time Saved" },
        ],
        result.goalProjections.map((gp) => [
          gp.goal.name,
          fmt(gp.remainingAmount, ctx.locale),
          gp.baselineCompletionMonth
            ? `${gp.baselineCompletionMonth} (${gp.baselineMonths}m)`
            : c.red("Never"),
          gp.projectedCompletionMonth
            ? c.boldGreen(`${gp.projectedCompletionMonth} (${gp.projectedMonths}m)`)
            : c.red("Never"),
          gp.monthsSaved && gp.monthsSaved > 0
            ? c.boldCyan(`${gp.monthsSaved} month(s) faster!`)
            : c.dim("—"),
        ]),
      ),
    );
  }

  if (saveName) {
    console.log(c.green(`\n✓ Saved scenario as "${saveName}".`));
  }
}

// ============================================================================
// EXPORT (HTML / CSV / JSON)
// ============================================================================

export function cmdExport(ctx: CliContext, args: ParsedArgs): void {
  const format = (getStringFlag(args.flags, "format") ?? "html").toLowerCase();
  const month = resolveTargetMonth(
    ctx.db,
    getStringFlag(args.flags, "month") ?? args.positionals[1],
  );
  const outFlag = getStringFlag(args.flags, "out");

  let content = "";
  let defaultFilename = "";

  if (format === "html") {
    content = exportMonthlyHtmlReport(ctx.db, month, ctx.locale);
    defaultFilename = `tranki-report-${month}.html`;
  } else if (format === "csv") {
    const txs = ctx.db.listTransactions({
      month: getStringFlag(args.flags, "month") ? month : undefined,
      includeTransfers: true,
      includeSynthetic: false,
    });
    content = exportTransactionsCsv(txs);
    defaultFilename = `tranki-transactions-${month}.csv`;
  } else if (format === "json") {
    const summary = computeMonthlySummary(ctx.db, month);
    const cuts = analyzeCuts(ctx.db, month);
    content = JSON.stringify({ summary, cuts }, null, 2);
    defaultFilename = `tranki-report-${month}.json`;
  } else {
    throw new Error(`Unsupported export format "${format}". Use html, csv, or json.`);
  }

  const outPath = resolve(outFlag ?? defaultFilename);
  writeFileSync(outPath, content, { encoding: "utf8", mode: 0o600 });
  restrictFilePermissions(outPath);
  if (ctx.json) {
    console.log(JSON.stringify({ exported: outPath, format, month }, null, 2));
  } else {
    console.log(c.green(`✓ Exported ${format.toUpperCase()} report to ${outPath}`));
  }
}

// ============================================================================
// DEMO
// ============================================================================

export function cmdDemo(ctx: CliContext): void {
  const res = seedDemoData(ctx.db);
  if (ctx.json) {
    console.log(JSON.stringify({ dbPath: ctx.db.path, ...res }, null, 2));
    return;
  }
  console.log(
    c.green(
      `✓ Seeded demo data in ${ctx.db.path}: ${res.transactionsAdded} transactions across ${res.months.join(", ")}, ${res.transfersLinked} internal CMR payment transfers linked.`,
    ),
  );
  console.log(`
Try these commands right now:
  ${c.cyan("tranki report")}                         Monthly cashflow, budget bars & top merchants
  ${c.cyan("tranki cuts")}                           Find spending leaks, overruns & subscriptions
  ${c.cyan("tranki trends --months 3")}              3-month category trend comparison
  ${c.cyan("tranki cuotas")}                         Active CMR installments & payoff dates
  ${c.cyan("tranki commitments")}                    6-month committed cashflow forecast
  ${c.cyan("tranki whatif --cut delivery=60% --cut dining=40%")}
  ${c.cyan("tranki export --format html")}           Self-contained visual HTML dashboard
`);
}
