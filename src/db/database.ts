import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ensurePrivateDir, restrictFilePermissions } from "../core/crypto.js";
import { findUnconfiguredCardholders } from "../core/cardholders.js";
import { DEFAULT_CATEGORIES } from "../core/categories.js";
import { normalizeMonth } from "../core/chilean.js";
import type {
  Account,
  AccountCardholder,
  AccountKind,
  AppSettings,
  BudgetEntry,
  CardholderRole,
  CategorizationRule,
  Category,
  CategoryKind,
  CategorySource,
  Commitment,
  CreditCardMonthMode,
  CurrencyCode,
  EmailAttachmentStatus,
  EmailSyncedAttachment,
  Locale,
  Member,
  ParsedStatement,
  ReallocationScenarioRecord,
  ReceiptLineItem,
  SavingsGoal,
  StatementRecord,
  StatementSourceId,
  TransactionDirection,
  TransactionReceiptRecord,
  TransactionRecord,
  TransactionSplit,
} from "../core/types.js";

export function resolveDefaultDbPath(): string {
  const fromEnv = process.env.TRANKI_DB_PATH?.trim();
  if (fromEnv) return fromEnv;
  return join(homedir(), ".tranki", "tranki.db");
}

export interface TransactionFilter {
  month?: string;
  from?: string;
  to?: string;
  accountId?: string;
  categoryKey?: string;
  categorySource?: CategorySource;
  uncategorizedOnly?: boolean;
  cardholderCode?: string;
  memberId?: string;
  merchantQuery?: string;
  direction?: TransactionDirection;
  includeTransfers?: boolean;
  transfersOnly?: boolean;
  includeExcluded?: boolean;
  excludedOnly?: boolean;
  includeSynthetic?: boolean;
  limit?: number;
}

export interface ImportStatementResult {
  statementId: string;
  accountId: string;
  importedCount: number;
  discoveredCardholders: Array<{ code: string; label: string; role: CardholderRole }>;
}

export class DuplicateStatementError extends Error {
  constructor(periodStart: string, periodEnd: string, sourceId: string) {
    super(
      `Statement already imported for source "${sourceId}" period ${periodStart}..${periodEnd}`,
    );
    this.name = "DuplicateStatementError";
  }
}

export class TrankiDatabase {
  readonly db: DatabaseSync;
  readonly path: string;

  constructor(dbPath: string = resolveDefaultDbPath()) {
    this.path = dbPath;
    if (dbPath !== ":memory:") {
      ensurePrivateDir(dirname(dbPath));
    }
    this.db = new DatabaseSync(dbPath);
    if (dbPath !== ":memory:") {
      this.db.exec("PRAGMA journal_mode = WAL;");
      restrictFilePermissions(dbPath);
      restrictFilePermissions(`${dbPath}-wal`);
      restrictFilePermissions(`${dbPath}-shm`);
    }
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.migrate();
    this.seedDefaults();
  }

  close(): void {
    this.db.close();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS members (
        id TEXT PRIMARY KEY,
        display_name TEXT NOT NULL UNIQUE,
        role TEXT NOT NULL DEFAULT 'member',
        locale TEXT NOT NULL DEFAULT 'es',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS accounts (
        id TEXT PRIMARY KEY,
        owner_member_id TEXT REFERENCES members(id) ON DELETE SET NULL,
        bank_code TEXT NOT NULL,
        kind TEXT NOT NULL,
        name TEXT NOT NULL,
        currency TEXT NOT NULL DEFAULT 'CLP',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS account_cardholders (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        code TEXT NOT NULL,
        role TEXT NOT NULL,
        label TEXT NOT NULL,
        member_id TEXT REFERENCES members(id) ON DELETE SET NULL,
        masked_card_number TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(account_id, code)
      );

      CREATE TABLE IF NOT EXISTS statements (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        source_id TEXT NOT NULL,
        filename TEXT NOT NULL,
        period_start TEXT NOT NULL,
        period_end TEXT NOT NULL,
        billing_date TEXT,
        due_date TEXT,
        opening_balance INTEGER NOT NULL,
        closing_balance INTEGER NOT NULL,
        minimum_payment INTEGER,
        reconciled INTEGER NOT NULL DEFAULT 1,
        imported_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(account_id, source_id, period_start, period_end)
      );

      CREATE TABLE IF NOT EXISTS categories (
        key TEXT PRIMARY KEY,
        label_en TEXT NOT NULL,
        label_es TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'expense',
        is_essential INTEGER NOT NULL DEFAULT 0,
        sort_order INTEGER NOT NULL DEFAULT 100
      );

      CREATE TABLE IF NOT EXISTS transactions (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        statement_id TEXT REFERENCES statements(id) ON DELETE CASCADE,
        occurred_on TEXT NOT NULL,
        budget_month TEXT,
        raw_description TEXT NOT NULL,
        normalized_merchant TEXT NOT NULL,
        direction TEXT NOT NULL,
        amount INTEGER NOT NULL,
        currency TEXT NOT NULL DEFAULT 'CLP',
        category_key TEXT REFERENCES categories(key) ON DELETE SET NULL,
        category_source TEXT,
        internal_transfer_pair_id TEXT,
        installment_current INTEGER,
        installment_total INTEGER,
        cardholder_code TEXT,
        attributed_member_id TEXT REFERENCES members(id) ON DELETE SET NULL,
        location TEXT,
        is_synthetic_adjustment INTEGER NOT NULL DEFAULT 0,
        excluded_from_budget INTEGER NOT NULL DEFAULT 0,
        exclude_reason TEXT,
        external_reference TEXT,
        notes TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_tx_occurred ON transactions(occurred_on);
      CREATE INDEX IF NOT EXISTS idx_tx_category ON transactions(category_key);
      CREATE INDEX IF NOT EXISTS idx_tx_merchant ON transactions(normalized_merchant);
      CREATE INDEX IF NOT EXISTS idx_tx_account_cardholder ON transactions(account_id, cardholder_code);
      CREATE INDEX IF NOT EXISTS idx_tx_transfer_pair ON transactions(internal_transfer_pair_id);

      CREATE TABLE IF NOT EXISTS categorization_rules (
        id TEXT PRIMARY KEY,
        pattern TEXT NOT NULL,
        match_type TEXT NOT NULL DEFAULT 'contains',
        category_key TEXT NOT NULL REFERENCES categories(key) ON DELETE CASCADE,
        priority INTEGER NOT NULL DEFAULT 100,
        source TEXT NOT NULL DEFAULT 'user',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(pattern, match_type, source)
      );

      CREATE TABLE IF NOT EXISTS budgets (
        id TEXT PRIMARY KEY,
        month TEXT NOT NULL,
        category_key TEXT NOT NULL REFERENCES categories(key) ON DELETE CASCADE,
        amount INTEGER NOT NULL,
        UNIQUE(month, category_key)
      );

      CREATE TABLE IF NOT EXISTS commitments (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        category_key TEXT NOT NULL REFERENCES categories(key) ON DELETE RESTRICT,
        amount INTEGER NOT NULL,
        frequency TEXT NOT NULL DEFAULT 'monthly',
        day_of_month INTEGER,
        active INTEGER NOT NULL DEFAULT 1,
        notes TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS savings_goals (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        target_amount INTEGER NOT NULL,
        current_amount INTEGER NOT NULL DEFAULT 0,
        target_date TEXT,
        priority INTEGER NOT NULL DEFAULT 100,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS reallocation_scenarios (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        description TEXT,
        category_cuts_json TEXT NOT NULL DEFAULT '{}',
        cancelled_commitments_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS email_synced_attachments (
        id TEXT PRIMARY KEY,
        email_account TEXT NOT NULL,
        mailbox TEXT NOT NULL,
        uid INTEGER NOT NULL,
        message_id TEXT NOT NULL,
        part_id TEXT NOT NULL,
        subject TEXT NOT NULL DEFAULT '',
        sender TEXT NOT NULL DEFAULT '',
        email_date TEXT,
        filename TEXT NOT NULL,
        saved_path TEXT,
        sha256 TEXT,
        status TEXT NOT NULL,
        statement_id TEXT REFERENCES statements(id) ON DELETE SET NULL,
        error_message TEXT,
        synced_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(email_account, message_id, part_id)
      );

      CREATE INDEX IF NOT EXISTS idx_email_sync_sha ON email_synced_attachments(sha256);
      CREATE INDEX IF NOT EXISTS idx_email_sync_status ON email_synced_attachments(status);

      CREATE TABLE IF NOT EXISTS transaction_splits (
        id TEXT PRIMARY KEY,
        transaction_id TEXT NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
        description TEXT NOT NULL,
        amount INTEGER NOT NULL,
        category_key TEXT REFERENCES categories(key) ON DELETE SET NULL,
        excluded_from_budget INTEGER NOT NULL DEFAULT 0,
        exclude_reason TEXT,
        sort_order INTEGER NOT NULL DEFAULT 0
      );

      CREATE INDEX IF NOT EXISTS idx_tx_splits_tx ON transaction_splits(transaction_id);

      CREATE TABLE IF NOT EXISTS transaction_receipts (
        id TEXT PRIMARY KEY,
        transaction_id TEXT NOT NULL UNIQUE REFERENCES transactions(id) ON DELETE CASCADE,
        email_message_id TEXT,
        subject TEXT NOT NULL DEFAULT '',
        sender TEXT NOT NULL DEFAULT '',
        email_date TEXT,
        merchant_detail TEXT,
        items_json TEXT NOT NULL DEFAULT '[]',
        saved_pdf_path TEXT,
        matched_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);

    // Additive schema upgrades for existing SQLite databases
    this.ensureColumn("transactions", "excluded_from_budget", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("transactions", "exclude_reason", "TEXT");
    this.ensureColumn("transactions", "budget_month", "TEXT");
    this.db.exec("CREATE INDEX IF NOT EXISTS idx_tx_budget_month ON transactions(budget_month);");
  }

  private ensureColumn(table: string, column: string, definition: string): void {
    const cols = this.db
      .prepare(`PRAGMA table_info(${table})`)
      .all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === column)) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  }

  private seedDefaults(): void {
    const insertCat = this.db.prepare(`
      INSERT OR IGNORE INTO categories (key, label_en, label_es, kind, is_essential, sort_order)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    for (const cat of DEFAULT_CATEGORIES) {
      insertCat.run(
        cat.key,
        cat.labelEn,
        cat.labelEs,
        cat.kind,
        cat.isEssential ? 1 : 0,
        cat.sortOrder,
      );
    }

    const insertSetting = this.db.prepare(
      `INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)`,
    );
    insertSetting.run("household_name", "Mi Hogar");
    insertSetting.run("locale", "es");
    insertSetting.run("currency", "CLP");
    insertSetting.run("expected_monthly_income", "0");
    insertSetting.run("cc_month_mode", "calendar");
  }

  private effectiveMonthSql(mode?: CreditCardMonthMode): string {
    const resolved = mode ?? this.getSettings().ccMonthMode;
    if (resolved === "statement") {
      return `COALESCE(t.budget_month, CASE WHEN a.kind = 'credit_card' AND s.period_end IS NOT NULL THEN substr(s.period_end, 1, 7) ELSE substr(t.occurred_on, 1, 7) END)`;
    }
    return `COALESCE(t.budget_month, substr(t.occurred_on, 1, 7))`;
  }

  // --- Settings ---

  getSettings(): AppSettings {
    const rows = this.db
      .prepare(`SELECT key, value FROM settings`)
      .all() as Array<{ key: string; value: string }>;
    const map = new Map(rows.map((r) => [r.key, r.value]));
    return {
      householdName: map.get("household_name") ?? "Mi Hogar",
      locale: (map.get("locale") === "en" ? "en" : "es") as Locale,
      currency: (map.get("currency") === "USD" ? "USD" : "CLP") as CurrencyCode,
      expectedMonthlyIncome: Number.parseInt(
        map.get("expected_monthly_income") ?? "0",
        10,
      ) || 0,
      ccMonthMode:
        map.get("cc_month_mode") === "statement" ? "statement" : "calendar",
    };
  }

  updateSettings(patch: Partial<AppSettings>): AppSettings {
    const stmt = this.db.prepare(
      `INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    );
    if (patch.householdName !== undefined) {
      stmt.run("household_name", patch.householdName.trim());
    }
    if (patch.locale !== undefined) {
      stmt.run("locale", patch.locale);
    }
    if (patch.currency !== undefined) {
      stmt.run("currency", patch.currency);
    }
    if (patch.expectedMonthlyIncome !== undefined) {
      stmt.run(
        "expected_monthly_income",
        String(Math.max(0, Math.round(patch.expectedMonthlyIncome))),
      );
    }
    if (patch.ccMonthMode !== undefined) {
      stmt.run(
        "cc_month_mode",
        patch.ccMonthMode === "statement" ? "statement" : "calendar",
      );
    }
    return this.getSettings();
  }

  // --- Members ---

  listMembers(): Member[] {
    const rows = this.db
      .prepare(
        `SELECT id, display_name, role, locale, created_at FROM members ORDER BY created_at ASC`,
      )
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      displayName: String(r.display_name),
      role: (r.role === "owner" ? "owner" : "member") as "owner" | "member",
      locale: (r.locale === "en" ? "en" : "es") as Locale,
      createdAt: String(r.created_at),
    }));
  }

  addMember(
    displayName: string,
    role: "owner" | "member" = "member",
    locale: Locale = "es",
  ): Member {
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO members (id, display_name, role, locale) VALUES (?, ?, ?, ?)`,
      )
      .run(id, displayName.trim(), role, locale);
    return this.listMembers().find((m) => m.id === id)!;
  }

  findMemberByName(name: string): Member | undefined {
    const row = this.db
      .prepare(
        `SELECT id, display_name, role, locale, created_at FROM members WHERE LOWER(display_name) = LOWER(?)`,
      )
      .get(name.trim()) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return {
      id: String(row.id),
      displayName: String(row.display_name),
      role: (row.role === "owner" ? "owner" : "member") as "owner" | "member",
      locale: (row.locale === "en" ? "en" : "es") as Locale,
      createdAt: String(row.created_at),
    };
  }

  // --- Accounts & Cardholders ---

  listAccounts(): Account[] {
    const rows = this.db
      .prepare(
        `SELECT id, owner_member_id, bank_code, kind, name, currency, created_at FROM accounts ORDER BY created_at ASC`,
      )
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapAccountRow(r));
  }

  findAccountByIdOrName(query: string): Account | undefined {
    const trimmed = query.trim();
    const row = this.db
      .prepare(
        `SELECT id, owner_member_id, bank_code, kind, name, currency, created_at
         FROM accounts
         WHERE id = ? OR LOWER(name) = LOWER(?) OR LOWER(name) LIKE LOWER(?)
         LIMIT 1`,
      )
      .get(trimmed, trimmed, `%${trimmed}%`) as Record<string, unknown> | undefined;
    return row ? this.mapAccountRow(row) : undefined;
  }

  createAccount(input: {
    name: string;
    bankCode?: string;
    kind: AccountKind;
    currency?: CurrencyCode;
    ownerMemberId?: string | null;
  }): Account {
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO accounts (id, owner_member_id, bank_code, kind, name, currency)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.ownerMemberId ?? null,
        input.bankCode ?? "banco-falabella",
        input.kind,
        input.name.trim(),
        input.currency ?? "CLP",
      );
    return this.findAccountByIdOrName(id)!;
  }

  getOrCreateAccountForSource(sourceId: StatementSourceId, name?: string): Account {
    const isCard = sourceId.includes("cmr") || sourceId === "banco-chile-visa-pdf";
    const kind: AccountKind = isCard ? "credit_card" : "checking";
    const bank = [
      { code: "banco-falabella", name: "Banco Falabella", card: "Tarjeta CMR" },
      { code: "banco-chile", name: "Banco de Chile / Edwards", card: "Tarjeta Visa" },
      { code: "banco-bice", name: "Banco BICE" },
    ].find(({ code }) => sourceId.startsWith(`${code}-`));
    const bankCode = bank?.code ?? "other";
    const defaultName = bank
      ? `${isCard && bank.card ? bank.card : "Cuenta Corriente"} ${bank.name}`
      : "Cuenta Principal";

    if (name) {
      return this.findAccountByIdOrName(name) ?? this.createAccount({ name, bankCode, kind, currency: "CLP" });
    }

    const existing = this.db
      .prepare(
        `SELECT id, owner_member_id, bank_code, kind, name, currency, created_at
         FROM accounts WHERE bank_code = ? AND kind = ? ORDER BY created_at ASC LIMIT 1`,
      )
      .get(bankCode, kind) as Record<string, unknown> | undefined;

    if (existing) return this.mapAccountRow(existing);
    return this.createAccount({ name: defaultName, bankCode, kind, currency: "CLP" });
  }

  listCardholders(accountId?: string): AccountCardholder[] {
    const sql = accountId
      ? `SELECT id, account_id, code, role, label, member_id, masked_card_number
         FROM account_cardholders WHERE account_id = ? ORDER BY role DESC, code ASC`
      : `SELECT id, account_id, code, role, label, member_id, masked_card_number
         FROM account_cardholders ORDER BY account_id ASC, role DESC, code ASC`;
    const rows = (
      accountId
        ? this.db.prepare(sql).all(accountId)
        : this.db.prepare(sql).all()
    ) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      accountId: String(r.account_id),
      code: String(r.code),
      role: (r.role === "primary" ? "primary" : "additional") as CardholderRole,
      label: String(r.label),
      memberId: r.member_id ? String(r.member_id) : null,
      maskedCardNumber: r.masked_card_number ? String(r.masked_card_number) : null,
    }));
  }

  upsertCardholder(input: {
    accountId: string;
    code: string;
    role: CardholderRole;
    label: string;
    memberId?: string | null;
    maskedCardNumber?: string | null;
  }): { cardholder: AccountCardholder; updatedTransactions: number } {
    const code = input.code.trim().toUpperCase();
    const existing = this.db
      .prepare(
        `SELECT id FROM account_cardholders WHERE account_id = ? AND code = ?`,
      )
      .get(input.accountId, code) as { id: string } | undefined;

    if (existing) {
      this.db
        .prepare(
          `UPDATE account_cardholders
           SET label = ?, role = ?, member_id = ?, masked_card_number = COALESCE(?, masked_card_number)
           WHERE id = ?`,
        )
        .run(
          input.label.trim(),
          input.role,
          input.memberId ?? null,
          input.maskedCardNumber ?? null,
          existing.id,
        );
    } else {
      this.db
        .prepare(
          `INSERT INTO account_cardholders (id, account_id, code, role, label, member_id, masked_card_number)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          randomUUID(),
          input.accountId,
          code,
          input.role,
          input.label.trim(),
          input.memberId ?? null,
          input.maskedCardNumber ?? null,
        );
    }

    const res = this.db
      .prepare(
        `UPDATE transactions SET attributed_member_id = ? WHERE account_id = ? AND UPPER(cardholder_code) = ?`,
      )
      .run(input.memberId ?? null, input.accountId, code);

    const updated = this.listCardholders(input.accountId).find(
      (c) => c.code === code,
    )!;
    return {
      cardholder: updated,
      updatedTransactions: Number(res.changes ?? 0),
    };
  }

  // --- Statements ---

  listStatements(accountId?: string): StatementRecord[] {
    const sql = accountId
      ? `SELECT s.*, a.name AS account_name,
                (SELECT COUNT(*) FROM transactions t WHERE t.statement_id = s.id) AS tx_count
         FROM statements s
         JOIN accounts a ON a.id = s.account_id
         WHERE s.account_id = ?
         ORDER BY s.period_end DESC, s.imported_at DESC`
      : `SELECT s.*, a.name AS account_name,
                (SELECT COUNT(*) FROM transactions t WHERE t.statement_id = s.id) AS tx_count
         FROM statements s
         JOIN accounts a ON a.id = s.account_id
         ORDER BY s.period_end DESC, s.imported_at DESC`;
    const rows = (
      accountId
        ? this.db.prepare(sql).all(accountId)
        : this.db.prepare(sql).all()
    ) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      accountId: String(r.account_id),
      accountName: String(r.account_name),
      sourceId: String(r.source_id) as StatementSourceId,
      filename: String(r.filename),
      periodStart: String(r.period_start),
      periodEnd: String(r.period_end),
      billingDate: r.billing_date ? String(r.billing_date) : null,
      dueDate: r.due_date ? String(r.due_date) : null,
      openingBalance: Number(r.opening_balance),
      closingBalance: Number(r.closing_balance),
      minimumPayment:
        r.minimum_payment !== null && r.minimum_payment !== undefined
          ? Number(r.minimum_payment)
          : null,
      reconciled: Number(r.reconciled) === 1,
      transactionCount: Number(r.tx_count ?? 0),
      importedAt: String(r.imported_at),
    }));
  }

  importParsedStatement(input: {
    accountId: string;
    filename: string;
    statement: ParsedStatement;
    reconciled: boolean;
    resolveCategory?: (tx: ParsedStatement["transactions"][number]) => {
      categoryKey: string;
      source: CategorySource;
    } | undefined;
  }): ImportStatementResult {
    const existing = this.db
      .prepare(
        `SELECT id FROM statements
         WHERE account_id = ? AND source_id = ? AND period_start = ? AND period_end = ?`,
      )
      .get(
        input.accountId,
        input.statement.sourceId,
        input.statement.periodStart,
        input.statement.periodEnd,
      );
    if (existing) {
      throw new DuplicateStatementError(
        input.statement.periodStart,
        input.statement.periodEnd,
        input.statement.sourceId,
      );
    }

    const statementId = randomUUID();
    const discoveredCardholders: Array<{
      code: string;
      label: string;
      role: CardholderRole;
    }> = [];

    this.db.exec("BEGIN");
    try {
      this.db
        .prepare(
          `INSERT INTO statements (
            id, account_id, source_id, filename, period_start, period_end,
            billing_date, due_date, opening_balance, closing_balance, minimum_payment, reconciled
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          statementId,
          input.accountId,
          input.statement.sourceId,
          input.filename,
          input.statement.periodStart,
          input.statement.periodEnd,
          input.statement.billingDate ?? null,
          input.statement.dueDate ?? null,
          input.statement.openingBalance,
          input.statement.closingBalance,
          input.statement.minimumPayment ?? null,
          input.reconciled ? 1 : 0,
        );

      // Register any newly discovered cardholders automatically
      if (input.statement.cardholders && input.statement.cardholders.length > 0) {
        const existingCardholders = this.listCardholders(input.accountId);
        const drafts = findUnconfiguredCardholders(
          existingCardholders,
          input.statement.cardholders,
        );
        const insertCh = this.db.prepare(
          `INSERT OR IGNORE INTO account_cardholders (id, account_id, code, role, label, member_id, masked_card_number)
           VALUES (?, ?, ?, ?, ?, NULL, ?)`,
        );
        for (const draft of drafts) {
          insertCh.run(
            randomUUID(),
            input.accountId,
            draft.code,
            draft.role,
            draft.suggestedLabel,
            draft.maskedCardNumber,
          );
          discoveredCardholders.push({
            code: draft.code,
            label: draft.suggestedLabel,
            role: draft.role,
          });
        }
      }

      const cardholderMemberMap = new Map(
        this.listCardholders(input.accountId).map((c) => [c.code, c.memberId]),
      );

      const insertTx = this.db.prepare(`
        INSERT INTO transactions (
          id, account_id, statement_id, occurred_on, raw_description, normalized_merchant,
          direction, amount, currency, category_key, category_source,
          installment_current, installment_total, cardholder_code, attributed_member_id,
          location, is_synthetic_adjustment, external_reference
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      for (const tx of input.statement.transactions) {
        const resolved = input.resolveCategory ? input.resolveCategory(tx) : undefined;
        const code = tx.cardholderCode?.trim().toUpperCase() ?? null;
        const attributedMemberId = code ? (cardholderMemberMap.get(code) ?? null) : null;

        insertTx.run(
          randomUUID(),
          input.accountId,
          statementId,
          tx.occurredOn,
          tx.rawDescription,
          tx.normalizedMerchant,
          tx.direction,
          tx.amount,
          tx.currency,
          resolved?.categoryKey ?? null,
          resolved?.source ?? null,
          tx.installment?.currentInstallment ?? null,
          tx.installment?.totalInstallments ?? null,
          code,
          attributedMemberId,
          tx.location ?? null,
          tx.isSyntheticAdjustment ? 1 : 0,
          tx.externalReference ?? null,
        );
      }

      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }

    return {
      statementId,
      accountId: input.accountId,
      importedCount: input.statement.transactions.length,
      discoveredCardholders,
    };
  }

  deleteStatement(statementId: string): boolean {
    const res = this.db
      .prepare(`DELETE FROM statements WHERE id = ?`)
      .run(statementId);
    return Number(res.changes ?? 0) > 0;
  }

  // --- Transactions ---

  addManualTransaction(input: {
    accountId: string;
    occurredOn: string;
    rawDescription: string;
    normalizedMerchant: string;
    direction: TransactionDirection;
    amount: number;
    currency?: CurrencyCode;
    categoryKey?: string | null;
    categorySource?: CategorySource | null;
    installmentCurrent?: number | null;
    installmentTotal?: number | null;
    cardholderCode?: string | null;
    notes?: string | null;
  }): TransactionRecord {
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO transactions (
          id, account_id, statement_id, occurred_on, raw_description, normalized_merchant,
          direction, amount, currency, category_key, category_source,
          installment_current, installment_total, cardholder_code, notes
        ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.accountId,
        input.occurredOn,
        input.rawDescription.trim(),
        input.normalizedMerchant.trim(),
        input.direction,
        input.amount,
        input.currency ?? "CLP",
        input.categoryKey ?? null,
        input.categorySource ?? (input.categoryKey ? "user" : null),
        input.installmentCurrent ?? null,
        input.installmentTotal ?? null,
        input.cardholderCode ? input.cardholderCode.trim().toUpperCase() : null,
        input.notes ?? null,
      );
    return this.getTransactionById(id)!;
  }

  getTransactionById(id: string): TransactionRecord | undefined {
    const effMonth = this.effectiveMonthSql();
    const row = this.db
      .prepare(
        `SELECT t.*, a.name AS account_name, a.kind AS account_kind,
                s.period_end AS statement_period_end,
                ${effMonth} AS effective_month,
                ac.label AS cardholder_label, m.display_name AS member_name
         FROM transactions t
         JOIN accounts a ON a.id = t.account_id
         LEFT JOIN statements s ON s.id = t.statement_id
         LEFT JOIN account_cardholders ac ON ac.account_id = t.account_id AND ac.code = t.cardholder_code
         LEFT JOIN members m ON m.id = t.attributed_member_id
         WHERE t.id = ?`,
      )
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapTxRow(row) : undefined;
  }

  listTransactions(filter: TransactionFilter = {}): TransactionRecord[] {
    const effMonth = this.effectiveMonthSql();
    const where: string[] = [];
    const params: Array<string | number> = [];

    if (filter.month) {
      where.push(`${effMonth} = ?`);
      params.push(normalizeMonth(filter.month));
    }
    if (filter.from) {
      where.push("t.occurred_on >= ?");
      params.push(filter.from);
    }
    if (filter.to) {
      where.push("t.occurred_on <= ?");
      params.push(filter.to);
    }
    if (filter.accountId) {
      where.push("t.account_id = ?");
      params.push(filter.accountId);
    }
    if (filter.categoryKey) {
      where.push("t.category_key = ?");
      params.push(filter.categoryKey);
    }
    if (filter.categorySource) {
      where.push("t.category_source = ?");
      params.push(filter.categorySource);
    }
    if (filter.uncategorizedOnly) {
      where.push(
        "t.category_key IS NULL AND t.internal_transfer_pair_id IS NULL AND t.is_synthetic_adjustment = 0 AND t.excluded_from_budget = 0",
      );
    }
    if (filter.cardholderCode) {
      where.push("UPPER(t.cardholder_code) = UPPER(?)");
      params.push(filter.cardholderCode);
    }
    if (filter.memberId) {
      where.push("t.attributed_member_id = ?");
      params.push(filter.memberId);
    }
    if (filter.merchantQuery) {
      where.push("(UPPER(t.normalized_merchant) LIKE UPPER(?) OR UPPER(t.raw_description) LIKE UPPER(?))");
      params.push(`%${filter.merchantQuery}%`, `%${filter.merchantQuery}%`);
    }
    if (filter.direction) {
      where.push("t.direction = ?");
      params.push(filter.direction);
    }
    if (filter.transfersOnly) {
      where.push("(t.internal_transfer_pair_id IS NOT NULL OR t.category_key = 'internal_transfer')");
    } else if (filter.includeTransfers === false) {
      where.push("t.internal_transfer_pair_id IS NULL AND COALESCE(t.category_key, '') != 'internal_transfer'");
    }
    if (filter.excludedOnly) {
      where.push("t.excluded_from_budget = 1");
    } else if (filter.includeExcluded === false) {
      where.push("t.excluded_from_budget = 0");
    }
    if (filter.includeSynthetic === false) {
      where.push("t.is_synthetic_adjustment = 0");
    }

    const whereClause = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
    const limitClause = filter.limit && filter.limit > 0 ? `LIMIT ${Math.floor(filter.limit)}` : "";

    const sql = `
      SELECT t.*, a.name AS account_name, a.kind AS account_kind,
             s.period_end AS statement_period_end,
             ${effMonth} AS effective_month,
             ac.label AS cardholder_label, m.display_name AS member_name,
             (SELECT COUNT(*) FROM transaction_splits ts WHERE ts.transaction_id = t.id) AS split_count
      FROM transactions t
      JOIN accounts a ON a.id = t.account_id
      LEFT JOIN statements s ON s.id = t.statement_id
      LEFT JOIN account_cardholders ac ON ac.account_id = t.account_id AND ac.code = t.cardholder_code
      LEFT JOIN members m ON m.id = t.attributed_member_id
      ${whereClause}
      ORDER BY t.occurred_on DESC, t.amount DESC, t.id ASC
      ${limitClause}
    `;

    const rows = this.db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapTxRow(r));
  }

  getDistinctMonths(): string[] {
    const effMonth = this.effectiveMonthSql();
    const rows = this.db
      .prepare(
        `SELECT DISTINCT ${effMonth} AS month
         FROM transactions t
         JOIN accounts a ON a.id = t.account_id
         LEFT JOIN statements s ON s.id = t.statement_id
         WHERE t.is_synthetic_adjustment = 0
         ORDER BY month DESC`,
      )
      .all() as Array<{ month: string }>;
    return rows.map((r) => r.month);
  }

  findTransactionByPrefix(idOrPrefix: string): TransactionRecord | undefined {
    const trimmed = idOrPrefix.trim();
    const effMonth = this.effectiveMonthSql();
    const row = this.db
      .prepare(
        `SELECT t.*, a.name AS account_name, a.kind AS account_kind,
                s.period_end AS statement_period_end,
                ${effMonth} AS effective_month,
                ac.label AS cardholder_label, m.display_name AS member_name
         FROM transactions t
         JOIN accounts a ON a.id = t.account_id
         LEFT JOIN statements s ON s.id = t.statement_id
         LEFT JOIN account_cardholders ac ON ac.account_id = t.account_id AND ac.code = t.cardholder_code
         LEFT JOIN members m ON m.id = t.attributed_member_id
         WHERE t.id = ? OR t.id LIKE ?
         LIMIT 1`,
      )
      .get(trimmed, `${trimmed}%`) as Record<string, unknown> | undefined;
    return row ? this.mapTxRow(row) : undefined;
  }

  setTransactionBudgetMonth(
    txIdOrPrefix: string,
    budgetMonth: string | null,
  ): TransactionRecord | undefined {
    const tx = this.findTransactionByPrefix(txIdOrPrefix);
    if (!tx) return undefined;
    const normalized = budgetMonth !== null ? normalizeMonth(budgetMonth) : null;
    this.db
      .prepare(`UPDATE transactions SET budget_month = ? WHERE id = ?`)
      .run(normalized, tx.id);
    return this.getTransactionById(tx.id);
  }

  setTransactionExcluded(
    txIdOrPrefix: string,
    excluded: boolean,
    reason?: string | null,
  ): TransactionRecord | undefined {
    const tx = this.findTransactionByPrefix(txIdOrPrefix);
    if (!tx) return undefined;
    this.db
      .prepare(
        `UPDATE transactions
         SET excluded_from_budget = ?, exclude_reason = ?
         WHERE id = ?`,
      )
      .run(excluded ? 1 : 0, excluded ? (reason?.trim() || null) : null, tx.id);
    return this.getTransactionById(tx.id);
  }

  setMerchantExcluded(
    normalizedMerchant: string,
    excluded: boolean,
    reason?: string | null,
    onlyUncategorized = true,
  ): number {
    const sql = onlyUncategorized
      ? `UPDATE transactions
         SET excluded_from_budget = ?, exclude_reason = ?
         WHERE normalized_merchant = ? AND category_key IS NULL AND internal_transfer_pair_id IS NULL AND is_synthetic_adjustment = 0`
      : `UPDATE transactions
         SET excluded_from_budget = ?, exclude_reason = ?
         WHERE normalized_merchant = ? AND internal_transfer_pair_id IS NULL AND is_synthetic_adjustment = 0`;
    const res = this.db
      .prepare(sql)
      .run(excluded ? 1 : 0, excluded ? (reason?.trim() || null) : null, normalizedMerchant);
    return Number(res.changes ?? 0);
  }

  updateTransactionCategory(
    txId: string,
    categoryKey: string | null,
    source: CategorySource | null = "user",
  ): boolean {
    const res = this.db
      .prepare(
        `UPDATE transactions SET category_key = ?, category_source = ? WHERE id = ?`,
      )
      .run(categoryKey, categoryKey ? source : null, txId);
    return Number(res.changes ?? 0) > 0;
  }

  updateMerchantCategory(
    normalizedMerchant: string,
    categoryKey: string,
    source: CategorySource = "user",
    onlyUncategorized = true,
  ): number {
    const sql = onlyUncategorized
      ? `UPDATE transactions SET category_key = ?, category_source = ?
         WHERE normalized_merchant = ? AND category_key IS NULL AND internal_transfer_pair_id IS NULL AND is_synthetic_adjustment = 0 AND excluded_from_budget = 0`
      : `UPDATE transactions SET category_key = ?, category_source = ?
         WHERE normalized_merchant = ? AND internal_transfer_pair_id IS NULL AND is_synthetic_adjustment = 0`;
    const res = this.db.prepare(sql).run(categoryKey, source, normalizedMerchant);
    return Number(res.changes ?? 0);
  }

  findUncategorizedByAmount(
    amount: number,
    direction: TransactionDirection,
  ): TransactionRecord[] {
    const effMonth = this.effectiveMonthSql();
    const rows = this.db
      .prepare(
        `SELECT t.*, a.name AS account_name, a.kind AS account_kind,
                s.period_end AS statement_period_end,
                ${effMonth} AS effective_month,
                ac.label AS cardholder_label, m.display_name AS member_name,
                (SELECT COUNT(*) FROM transaction_splits ts WHERE ts.transaction_id = t.id) AS split_count
         FROM transactions t
         JOIN accounts a ON a.id = t.account_id
         LEFT JOIN statements s ON s.id = t.statement_id
         LEFT JOIN account_cardholders ac ON ac.account_id = t.account_id AND ac.code = t.cardholder_code
         LEFT JOIN members m ON m.id = t.attributed_member_id
         WHERE t.amount = ?
           AND t.direction = ?
           AND t.category_key IS NULL
           AND t.internal_transfer_pair_id IS NULL
           AND t.is_synthetic_adjustment = 0
           AND t.excluded_from_budget = 0
         ORDER BY t.occurred_on DESC, t.id ASC`,
      )
      .all(amount, direction) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapTxRow(r));
  }

  linkInternalTransfer(txIdA: string, txIdB: string): string {
    const pairId = randomUUID();
    this.db.exec("BEGIN");
    try {
      const stmt = this.db.prepare(
        `UPDATE transactions
         SET internal_transfer_pair_id = ?, category_key = 'internal_transfer', category_source = 'user'
         WHERE id = ?`,
      );
      stmt.run(pairId, txIdA);
      stmt.run(pairId, txIdB);
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
    return pairId;
  }

  unlinkInternalTransfer(txIdOrPairId: string): number {
    const row = this.db
      .prepare(
        `SELECT internal_transfer_pair_id FROM transactions WHERE id = ? OR internal_transfer_pair_id = ? LIMIT 1`,
      )
      .get(txIdOrPairId, txIdOrPairId) as { internal_transfer_pair_id: string | null } | undefined;
    if (!row?.internal_transfer_pair_id) return 0;
    const res = this.db
      .prepare(
        `UPDATE transactions
         SET internal_transfer_pair_id = NULL,
             category_key = CASE WHEN category_key = 'internal_transfer' THEN NULL ELSE category_key END,
             category_source = CASE WHEN category_key = 'internal_transfer' THEN NULL ELSE category_source END
         WHERE internal_transfer_pair_id = ?`,
      )
      .run(row.internal_transfer_pair_id);
    return Number(res.changes ?? 0);
  }

  // --- Categories & Rules ---

  listCategories(kind?: CategoryKind): Category[] {
    const sql = kind
      ? `SELECT * FROM categories WHERE kind = ? ORDER BY sort_order ASC, key ASC`
      : `SELECT * FROM categories ORDER BY sort_order ASC, key ASC`;
    const rows = (
      kind ? this.db.prepare(sql).all(kind) : this.db.prepare(sql).all()
    ) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      key: String(r.key),
      labelEn: String(r.label_en),
      labelEs: String(r.label_es),
      kind: String(r.kind) as CategoryKind,
      isEssential: Number(r.is_essential) === 1,
      sortOrder: Number(r.sort_order),
    }));
  }

  getCategoryMap(): Map<string, Category> {
    return new Map(this.listCategories().map((c) => [c.key, c]));
  }

  upsertCategory(cat: Category): void {
    this.db
      .prepare(
        `INSERT INTO categories (key, label_en, label_es, kind, is_essential, sort_order)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           label_en = excluded.label_en,
           label_es = excluded.label_es,
           kind = excluded.kind,
           is_essential = excluded.is_essential,
           sort_order = excluded.sort_order`,
      )
      .run(
        cat.key.trim().toLowerCase(),
        cat.labelEn.trim(),
        cat.labelEs.trim(),
        cat.kind,
        cat.isEssential ? 1 : 0,
        cat.sortOrder,
      );
  }

  deleteCategory(key: string): boolean {
    const norm = key.trim().toLowerCase();
    if (norm === "income" || norm === "internal_transfer" || norm === "other") {
      throw new Error(`Cannot delete built-in system category "${norm}".`);
    }
    const res = this.db.prepare(`DELETE FROM categories WHERE key = ?`).run(norm);
    return Number(res.changes ?? 0) > 0;
  }

  listRules(): CategorizationRule[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM categorization_rules ORDER BY priority ASC, created_at ASC`,
      )
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      pattern: String(r.pattern),
      matchType: (r.match_type === "regex" ? "regex" : "contains") as
        | "contains"
        | "regex",
      categoryKey: String(r.category_key),
      priority: Number(r.priority),
      source: (r.source === "catalog" ? "catalog" : "user") as "user" | "catalog",
      createdAt: String(r.created_at),
    }));
  }

  addRule(input: {
    pattern: string;
    categoryKey: string;
    matchType?: "contains" | "regex";
    priority?: number;
    source?: "user" | "catalog";
  }): CategorizationRule {
    const pattern = input.pattern.trim().toUpperCase();
    const matchType = input.matchType ?? "contains";
    const source = input.source ?? "user";
    const priority = input.priority ?? 100;
    const id = randomUUID();

    this.db
      .prepare(
        `INSERT INTO categorization_rules (id, pattern, match_type, category_key, priority, source)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(pattern, match_type, source) DO UPDATE SET
           category_key = excluded.category_key,
           priority = excluded.priority`,
      )
      .run(id, pattern, matchType, input.categoryKey, priority, source);

    return this.listRules().find(
      (r) => r.pattern === pattern && r.matchType === matchType && r.source === source,
    )!;
  }

  deleteRule(idOrPattern: string): boolean {
    const res = this.db
      .prepare(
        `DELETE FROM categorization_rules WHERE id = ? OR UPPER(pattern) = UPPER(?)`,
      )
      .run(idOrPattern, idOrPattern);
    return Number(res.changes ?? 0) > 0;
  }

  // --- Budgets ---

  setBudget(month: string, categoryKey: string, amount: number): BudgetEntry {
    if (!Number.isInteger(amount) || amount < 0) {
      throw new Error(`Budget amount must be a non-negative integer CLP amount`);
    }
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO budgets (id, month, category_key, amount)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(month, category_key) DO UPDATE SET amount = excluded.amount`,
      )
      .run(id, month, categoryKey, amount);

    const row = this.db
      .prepare(`SELECT * FROM budgets WHERE month = ? AND category_key = ?`)
      .get(month, categoryKey) as Record<string, unknown>;
    return {
      id: String(row.id),
      month: String(row.month),
      categoryKey: String(row.category_key),
      amount: Number(row.amount),
    };
  }

  deleteBudget(month: string, categoryKey: string): boolean {
    const res = this.db
      .prepare(`DELETE FROM budgets WHERE month = ? AND category_key = ?`)
      .run(month, categoryKey);
    return Number(res.changes ?? 0) > 0;
  }

  listBudgets(month?: string): BudgetEntry[] {
    const sql = month
      ? `SELECT * FROM budgets WHERE month = ? ORDER BY category_key ASC`
      : `SELECT * FROM budgets ORDER BY month DESC, category_key ASC`;
    const rows = (
      month ? this.db.prepare(sql).all(month) : this.db.prepare(sql).all()
    ) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      month: String(r.month),
      categoryKey: String(r.category_key),
      amount: Number(r.amount),
    }));
  }

  /**
   * Returns effective monthly budgets for `month` (YYYY-MM),
   * combining 'default' template entries with month-specific overrides.
   */
  getEffectiveBudgetsForMonth(month: string): Map<string, { amount: number; source: "month" | "default" }> {
    const map = new Map<string, { amount: number; source: "month" | "default" }>();
    for (const entry of this.listBudgets("default")) {
      map.set(entry.categoryKey, { amount: entry.amount, source: "default" });
    }
    for (const entry of this.listBudgets(month)) {
      map.set(entry.categoryKey, { amount: entry.amount, source: "month" });
    }
    return map;
  }

  copyBudgets(fromMonth: string, toMonth: string): number {
    const sourceBudgets =
      fromMonth === "default"
        ? this.listBudgets("default")
        : [...this.getEffectiveBudgetsForMonth(fromMonth).entries()].map(
            ([categoryKey, v]) => ({ categoryKey, amount: v.amount }),
          );
    for (const b of sourceBudgets) {
      this.setBudget(toMonth, b.categoryKey, b.amount);
    }
    return sourceBudgets.length;
  }

  // --- Commitments ---

  listCommitments(activeOnly = false): Commitment[] {
    const sql = activeOnly
      ? `SELECT * FROM commitments WHERE active = 1 ORDER BY amount DESC, name ASC`
      : `SELECT * FROM commitments ORDER BY active DESC, amount DESC, name ASC`;
    const rows = this.db.prepare(sql).all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      categoryKey: String(r.category_key),
      amount: Number(r.amount),
      frequency: (r.frequency === "yearly" ? "yearly" : "monthly") as
        | "monthly"
        | "yearly",
      dayOfMonth: r.day_of_month !== null ? Number(r.day_of_month) : null,
      active: Number(r.active) === 1,
      notes: r.notes ? String(r.notes) : null,
      createdAt: String(r.created_at),
    }));
  }

  addCommitment(input: {
    name: string;
    categoryKey: string;
    amount: number;
    frequency?: "monthly" | "yearly";
    dayOfMonth?: number | null;
    notes?: string | null;
  }): Commitment {
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO commitments (id, name, category_key, amount, frequency, day_of_month, active, notes)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?)`,
      )
      .run(
        id,
        input.name.trim(),
        input.categoryKey,
        input.amount,
        input.frequency ?? "monthly",
        input.dayOfMonth ?? null,
        input.notes ?? null,
      );
    return this.listCommitments().find((c) => c.id === id)!;
  }

  toggleCommitment(idOrName: string): Commitment | undefined {
    const c = this.listCommitments().find(
      (item) =>
        item.id === idOrName ||
        item.id.startsWith(idOrName) ||
        item.name.toLowerCase() === idOrName.toLowerCase(),
    );
    if (!c) return undefined;
    this.db
      .prepare(`UPDATE commitments SET active = ? WHERE id = ?`)
      .run(c.active ? 0 : 1, c.id);
    return this.listCommitments().find((item) => item.id === c.id);
  }

  deleteCommitment(idOrName: string): boolean {
    const c = this.listCommitments().find(
      (item) =>
        item.id === idOrName ||
        item.id.startsWith(idOrName) ||
        item.name.toLowerCase() === idOrName.toLowerCase(),
    );
    if (!c) return false;
    const res = this.db.prepare(`DELETE FROM commitments WHERE id = ?`).run(c.id);
    return Number(res.changes ?? 0) > 0;
  }

  // --- Savings Goals ---

  listSavingsGoals(): SavingsGoal[] {
    const rows = this.db
      .prepare(`SELECT * FROM savings_goals ORDER BY priority ASC, created_at ASC`)
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      targetAmount: Number(r.target_amount),
      currentAmount: Number(r.current_amount),
      targetDate: r.target_date ? String(r.target_date) : null,
      priority: Number(r.priority),
      createdAt: String(r.created_at),
    }));
  }

  addSavingsGoal(input: {
    name: string;
    targetAmount: number;
    currentAmount?: number;
    targetDate?: string | null;
    priority?: number;
  }): SavingsGoal {
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO savings_goals (id, name, target_amount, current_amount, target_date, priority)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.name.trim(),
        input.targetAmount,
        input.currentAmount ?? 0,
        input.targetDate ?? null,
        input.priority ?? 100,
      );
    return this.listSavingsGoals().find((g) => g.id === id)!;
  }

  contributeSavingsGoal(idOrName: string, deltaAmount: number): SavingsGoal | undefined {
    const g = this.listSavingsGoals().find(
      (item) =>
        item.id === idOrName ||
        item.id.startsWith(idOrName) ||
        item.name.toLowerCase() === idOrName.toLowerCase(),
    );
    if (!g) return undefined;
    const next = Math.max(0, g.currentAmount + deltaAmount);
    this.db
      .prepare(`UPDATE savings_goals SET current_amount = ? WHERE id = ?`)
      .run(next, g.id);
    return this.listSavingsGoals().find((item) => item.id === g.id);
  }

  deleteSavingsGoal(idOrName: string): boolean {
    const g = this.listSavingsGoals().find(
      (item) =>
        item.id === idOrName ||
        item.id.startsWith(idOrName) ||
        item.name.toLowerCase() === idOrName.toLowerCase(),
    );
    if (!g) return false;
    const res = this.db.prepare(`DELETE FROM savings_goals WHERE id = ?`).run(g.id);
    return Number(res.changes ?? 0) > 0;
  }

  // --- Reallocation Scenarios ---

  listScenarios(): ReallocationScenarioRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM reallocation_scenarios ORDER BY created_at DESC`)
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      description: r.description ? String(r.description) : null,
      categoryCuts: JSON.parse(String(r.category_cuts_json || "{}")) as Record<
        string,
        { mode: "percent" | "amount"; value: number }
      >,
      cancelledCommitmentIds: JSON.parse(
        String(r.cancelled_commitments_json || "[]"),
      ) as string[],
      createdAt: String(r.created_at),
    }));
  }

  saveScenario(input: {
    name: string;
    description?: string | null;
    categoryCuts: Record<string, { mode: "percent" | "amount"; value: number }>;
    cancelledCommitmentIds: string[];
  }): ReallocationScenarioRecord {
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO reallocation_scenarios (id, name, description, category_cuts_json, cancelled_commitments_json)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(name) DO UPDATE SET
           description = excluded.description,
           category_cuts_json = excluded.category_cuts_json,
           cancelled_commitments_json = excluded.cancelled_commitments_json`,
      )
      .run(
        id,
        input.name.trim(),
        input.description ?? null,
        JSON.stringify(input.categoryCuts),
        JSON.stringify(input.cancelledCommitmentIds),
      );
    return this.listScenarios().find((s) => s.name === input.name.trim())!;
  }

  deleteScenario(idOrName: string): boolean {
    const res = this.db
      .prepare(
        `DELETE FROM reallocation_scenarios WHERE id = ? OR LOWER(name) = LOWER(?)`,
      )
      .run(idOrName, idOrName);
    return Number(res.changes ?? 0) > 0;
  }

  // --- Email Synced Attachments ---

  findSyncedAttachment(
    emailAccount: string,
    messageId: string,
    partId: string,
  ): EmailSyncedAttachment | undefined {
    const row = this.db
      .prepare(
        `SELECT * FROM email_synced_attachments
         WHERE email_account = ? AND message_id = ? AND part_id = ?`,
      )
      .get(emailAccount, messageId, partId) as Record<string, unknown> | undefined;
    return row ? this.mapEmailAttachmentRow(row) : undefined;
  }

  findSyncedAttachmentBySha256(sha256: string): EmailSyncedAttachment | undefined {
    const row = this.db
      .prepare(
        `SELECT * FROM email_synced_attachments
         WHERE sha256 = ? AND status IN ('imported', 'duplicate')
         LIMIT 1`,
      )
      .get(sha256) as Record<string, unknown> | undefined;
    return row ? this.mapEmailAttachmentRow(row) : undefined;
  }

  upsertSyncedAttachment(input: {
    emailAccount: string;
    mailbox: string;
    uid: number;
    messageId: string;
    partId: string;
    subject: string;
    sender: string;
    emailDate: string | null;
    filename: string;
    savedPath: string | null;
    sha256: string | null;
    status: EmailAttachmentStatus;
    statementId?: string | null;
    errorMessage?: string | null;
  }): EmailSyncedAttachment {
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO email_synced_attachments (
          id, email_account, mailbox, uid, message_id, part_id,
          subject, sender, email_date, filename, saved_path, sha256,
          status, statement_id, error_message, synced_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
        ON CONFLICT(email_account, message_id, part_id) DO UPDATE SET
          mailbox = excluded.mailbox,
          uid = excluded.uid,
          subject = excluded.subject,
          sender = excluded.sender,
          email_date = excluded.email_date,
          filename = excluded.filename,
          saved_path = COALESCE(excluded.saved_path, email_synced_attachments.saved_path),
          sha256 = COALESCE(excluded.sha256, email_synced_attachments.sha256),
          status = excluded.status,
          statement_id = COALESCE(excluded.statement_id, email_synced_attachments.statement_id),
          error_message = excluded.error_message,
          synced_at = datetime('now')`,
      )
      .run(
        id,
        input.emailAccount,
        input.mailbox,
        input.uid,
        input.messageId,
        input.partId,
        input.subject,
        input.sender,
        input.emailDate,
        input.filename,
        input.savedPath,
        input.sha256,
        input.status,
        input.statementId ?? null,
        input.errorMessage ?? null,
      );
    return this.findSyncedAttachment(
      input.emailAccount,
      input.messageId,
      input.partId,
    )!;
  }

  listSyncedAttachments(status?: EmailAttachmentStatus): EmailSyncedAttachment[] {
    const sql = status
      ? `SELECT * FROM email_synced_attachments WHERE status = ? ORDER BY email_date DESC, synced_at DESC`
      : `SELECT * FROM email_synced_attachments ORDER BY email_date DESC, synced_at DESC`;
    const rows = (
      status ? this.db.prepare(sql).all(status) : this.db.prepare(sql).all()
    ) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapEmailAttachmentRow(r));
  }

  // --- Transaction Splits & Receipts ---

  listTransactionSplits(transactionId: string): TransactionSplit[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM transaction_splits WHERE transaction_id = ? ORDER BY sort_order ASC, id ASC`,
      )
      .all(transactionId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapSplitRow(r));
  }

  getSplitsMapForTransactions(
    transactionIds: readonly string[],
  ): Map<string, TransactionSplit[]> {
    const map = new Map<string, TransactionSplit[]>();
    if (transactionIds.length === 0) return map;
    const placeholders = transactionIds.map(() => "?").join(", ");
    const rows = this.db
      .prepare(
        `SELECT * FROM transaction_splits
         WHERE transaction_id IN (${placeholders})
         ORDER BY sort_order ASC, id ASC`,
      )
      .all(...transactionIds) as Array<Record<string, unknown>>;
    for (const r of rows) {
      const split = this.mapSplitRow(r);
      const list = map.get(split.transactionId) ?? [];
      list.push(split);
      map.set(split.transactionId, list);
    }
    return map;
  }

  /**
   * Atomically replaces splits for a Transaction, enforcing exact CLP reconciliation:
   * sum(splits.amount) === parentTransaction.amount.
   */
  setTransactionSplits(
    txIdOrPrefix: string,
    splits: ReadonlyArray<{
      description: string;
      amount: number;
      categoryKey: string | null;
      excludedFromBudget?: boolean;
      excludeReason?: string | null;
    }>,
  ): TransactionSplit[] {
    const tx = this.findTransactionByPrefix(txIdOrPrefix);
    if (!tx) throw new Error(`Transaction "${txIdOrPrefix}" not found.`);
    if (splits.length === 0) {
      throw new Error("At least one split item is required (use unsplit to clear).");
    }

    let sum = 0;
    for (const s of splits) {
      if (!Number.isInteger(s.amount) || s.amount <= 0) {
        throw new Error(
          `Split amount must be a positive integer CLP value, received ${s.amount}`,
        );
      }
      sum += s.amount;
    }

    if (sum !== tx.amount) {
      throw new Error(
        `Split total (${sum}) must equal parent transaction amount (${tx.amount}), delta=${tx.amount - sum}`,
      );
    }

    this.db.exec("BEGIN");
    try {
      this.db
        .prepare(`DELETE FROM transaction_splits WHERE transaction_id = ?`)
        .run(tx.id);
      const ins = this.db.prepare(
        `INSERT INTO transaction_splits (
          id, transaction_id, description, amount, category_key, excluded_from_budget, exclude_reason, sort_order
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      splits.forEach((s, idx) => {
        ins.run(
          randomUUID(),
          tx.id,
          s.description.trim() || tx.rawDescription,
          s.amount,
          s.categoryKey,
          s.excludedFromBudget ? 1 : 0,
          s.excludedFromBudget ? (s.excludeReason?.trim() || null) : null,
          idx,
        );
      });
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }

    return this.listTransactionSplits(tx.id);
  }

  clearTransactionSplits(txIdOrPrefix: string): number {
    const tx = this.findTransactionByPrefix(txIdOrPrefix);
    if (!tx) return 0;
    const res = this.db
      .prepare(`DELETE FROM transaction_splits WHERE transaction_id = ?`)
      .run(tx.id);
    return Number(res.changes ?? 0);
  }

  saveTransactionReceipt(input: {
    transactionId: string;
    emailMessageId?: string | null;
    subject: string;
    sender: string;
    emailDate?: string | null;
    merchantDetail?: string | null;
    items: ReceiptLineItem[];
    savedPdfPath?: string | null;
  }): TransactionReceiptRecord {
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO transaction_receipts (
          id, transaction_id, email_message_id, subject, sender, email_date, merchant_detail, items_json, saved_pdf_path, matched_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
        ON CONFLICT(transaction_id) DO UPDATE SET
          email_message_id = excluded.email_message_id,
          subject = excluded.subject,
          sender = excluded.sender,
          email_date = excluded.email_date,
          merchant_detail = excluded.merchant_detail,
          items_json = excluded.items_json,
          saved_pdf_path = COALESCE(excluded.saved_pdf_path, transaction_receipts.saved_pdf_path),
          matched_at = datetime('now')`,
      )
      .run(
        id,
        input.transactionId,
        input.emailMessageId ?? null,
        input.subject,
        input.sender,
        input.emailDate ?? null,
        input.merchantDetail ?? null,
        JSON.stringify(input.items),
        input.savedPdfPath ?? null,
      );
    return this.getTransactionReceipt(input.transactionId)!;
  }

  getTransactionReceipt(transactionId: string): TransactionReceiptRecord | undefined {
    const row = this.db
      .prepare(`SELECT * FROM transaction_receipts WHERE transaction_id = ?`)
      .get(transactionId) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return {
      id: String(row.id),
      transactionId: String(row.transaction_id),
      emailMessageId: row.email_message_id ? String(row.email_message_id) : null,
      subject: String(row.subject ?? ""),
      sender: String(row.sender ?? ""),
      emailDate: row.email_date ? String(row.email_date) : null,
      merchantDetail: row.merchant_detail ? String(row.merchant_detail) : null,
      items: JSON.parse(String(row.items_json || "[]")) as ReceiptLineItem[],
      savedPdfPath: row.saved_pdf_path ? String(row.saved_pdf_path) : null,
      matchedAt: String(row.matched_at),
    };
  }

  // --- Row Mappers ---

  private mapSplitRow(r: Record<string, unknown>): TransactionSplit {
    return {
      id: String(r.id),
      transactionId: String(r.transaction_id),
      description: String(r.description),
      amount: Number(r.amount),
      categoryKey: r.category_key ? String(r.category_key) : null,
      excludedFromBudget: Number(r.excluded_from_budget ?? 0) === 1,
      excludeReason: r.exclude_reason ? String(r.exclude_reason) : null,
      sortOrder: Number(r.sort_order ?? 0),
    };
  }

  private mapEmailAttachmentRow(r: Record<string, unknown>): EmailSyncedAttachment {
    return {
      id: String(r.id),
      emailAccount: String(r.email_account),
      mailbox: String(r.mailbox),
      uid: Number(r.uid),
      messageId: String(r.message_id),
      partId: String(r.part_id),
      subject: String(r.subject ?? ""),
      sender: String(r.sender ?? ""),
      emailDate: r.email_date ? String(r.email_date) : null,
      filename: String(r.filename),
      savedPath: r.saved_path ? String(r.saved_path) : null,
      sha256: r.sha256 ? String(r.sha256) : null,
      status: String(r.status) as EmailAttachmentStatus,
      statementId: r.statement_id ? String(r.statement_id) : null,
      errorMessage: r.error_message ? String(r.error_message) : null,
      syncedAt: String(r.synced_at),
    };
  }

  private mapAccountRow(r: Record<string, unknown>): Account {
    return {
      id: String(r.id),
      ownerMemberId: r.owner_member_id ? String(r.owner_member_id) : null,
      bankCode: String(r.bank_code),
      kind: String(r.kind) as AccountKind,
      name: String(r.name),
      currency: String(r.currency) as CurrencyCode,
      createdAt: String(r.created_at),
    };
  }

  private mapTxRow(r: Record<string, unknown>): TransactionRecord {
    return {
      id: String(r.id),
      accountId: String(r.account_id),
      accountName: r.account_name ? String(r.account_name) : undefined,
      accountKind: r.account_kind ? (String(r.account_kind) as AccountKind) : undefined,
      statementId: r.statement_id ? String(r.statement_id) : null,
      statementPeriodEnd: r.statement_period_end
        ? String(r.statement_period_end)
        : null,
      occurredOn: String(r.occurred_on),
      budgetMonth: r.budget_month ? String(r.budget_month) : null,
      effectiveMonth: r.effective_month
        ? String(r.effective_month)
        : r.budget_month
          ? String(r.budget_month)
          : String(r.occurred_on).slice(0, 7),
      rawDescription: String(r.raw_description),
      normalizedMerchant: String(r.normalized_merchant),
      direction: String(r.direction) as TransactionDirection,
      amount: Number(r.amount),
      currency: String(r.currency) as CurrencyCode,
      categoryKey: r.category_key ? String(r.category_key) : null,
      categorySource: r.category_source
        ? (String(r.category_source) as CategorySource)
        : null,
      internalTransferPairId: r.internal_transfer_pair_id
        ? String(r.internal_transfer_pair_id)
        : null,
      installmentCurrent:
        r.installment_current !== null && r.installment_current !== undefined
          ? Number(r.installment_current)
          : null,
      installmentTotal:
        r.installment_total !== null && r.installment_total !== undefined
          ? Number(r.installment_total)
          : null,
      cardholderCode: r.cardholder_code ? String(r.cardholder_code) : null,
      cardholderLabel: r.cardholder_label ? String(r.cardholder_label) : null,
      attributedMemberId: r.attributed_member_id
        ? String(r.attributed_member_id)
        : null,
      attributedMemberName: r.member_name ? String(r.member_name) : null,
      location: r.location ? String(r.location) : null,
      isSyntheticAdjustment: Number(r.is_synthetic_adjustment) === 1,
      excludedFromBudget: Number(r.excluded_from_budget ?? 0) === 1,
      excludeReason: r.exclude_reason ? String(r.exclude_reason) : null,
      externalReference: r.external_reference ? String(r.external_reference) : null,
      notes: r.notes ? String(r.notes) : null,
      splitCount:
        r.split_count !== undefined && r.split_count !== null
          ? Number(r.split_count)
          : undefined,
      createdAt: String(r.created_at),
    };
  }
}
