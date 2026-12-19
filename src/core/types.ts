export type Locale = "es" | "en";

export type CurrencyCode = "CLP" | "USD";

export type AccountKind = "checking" | "sight" | "credit_card" | "cash";

export type TransactionDirection = "debit" | "credit";

export type CardholderRole = "primary" | "additional";

export type CategoryKind = "expense" | "income" | "transfer";

export type CategorySource = "user" | "user_rule" | "chilean_catalog" | "ai_fallback";

export type CreditCardMonthMode = "calendar" | "statement";

export type StatementSourceId =
  | "banco-falabella-cc-text"
  | "banco-falabella-cmr-text"
  | "banco-falabella-cc-pdf"
  | "banco-falabella-cmr-pdf"
  | "banco-chile-cc-pdf"
  | "banco-chile-visa-pdf"
  | "banco-bice-cc-pdf"
  | "generic-csv"
  | "manual";

export interface Member {
  id: string;
  displayName: string;
  role: "owner" | "member";
  locale: Locale;
  createdAt: string;
}

export interface Account {
  id: string;
  ownerMemberId: string | null;
  bankCode: string;
  kind: AccountKind;
  name: string;
  currency: CurrencyCode;
  createdAt: string;
}

export interface InstallmentInfo {
  currentInstallment: number;
  totalInstallments: number;
}

export interface ParsedCardholder {
  /** Statement code printed on transaction rows (e.g. "T", "A1", "A2"). */
  code: string;
  role: CardholderRole;
  statementName?: string;
  maskedCardNumber?: string;
}

export interface AccountCardholder {
  id: string;
  accountId: string;
  code: string;
  role: CardholderRole;
  label: string;
  memberId: string | null;
  maskedCardNumber: string | null;
}

export interface ParsedTransaction {
  occurredOn: string; // ISO YYYY-MM-DD
  rawDescription: string;
  normalizedMerchant: string;
  direction: TransactionDirection;
  /** Positive integer in minor units (CLP = 1 peso). */
  amount: number;
  currency: CurrencyCode;
  installment?: InstallmentInfo;
  cardholderCode?: string;
  location?: string;
  isSyntheticAdjustment?: boolean;
  externalReference?: string;
}

export interface ParsedStatement {
  sourceId: StatementSourceId;
  periodStart: string;
  periodEnd: string;
  currency: CurrencyCode;
  /** Signed integer in minor units. */
  openingBalance: number;
  /** Signed integer in minor units. */
  closingBalance: number;
  transactions: ParsedTransaction[];
  cardholders?: ParsedCardholder[];
  billingDate?: string;
  dueDate?: string;
  minimumPayment?: number;
}

export interface ReconciliationResult {
  reconciled: boolean;
  openingBalance: number;
  closingBalance: number;
  expectedClosingBalance: number;
  totalCredits: number;
  totalDebits: number;
  delta: number;
}

export interface StatementRecord {
  id: string;
  accountId: string;
  accountName?: string;
  sourceId: StatementSourceId;
  filename: string;
  periodStart: string;
  periodEnd: string;
  billingDate: string | null;
  dueDate: string | null;
  openingBalance: number;
  closingBalance: number;
  minimumPayment: number | null;
  reconciled: boolean;
  transactionCount?: number;
  importedAt: string;
}

export interface TransactionRecord {
  id: string;
  accountId: string;
  accountName?: string;
  accountKind?: AccountKind;
  statementId: string | null;
  statementPeriodEnd?: string | null;
  occurredOn: string;
  /** Optional manual budget month override (`YYYY-MM`); keeps bank `occurredOn` intact. */
  budgetMonth: string | null;
  /** Effective budget month (`YYYY-MM`) after applying manual override and `ccMonthMode`. */
  effectiveMonth: string;
  rawDescription: string;
  normalizedMerchant: string;
  direction: TransactionDirection;
  amount: number;
  currency: CurrencyCode;
  categoryKey: string | null;
  categorySource: CategorySource | null;
  internalTransferPairId: string | null;
  installmentCurrent: number | null;
  installmentTotal: number | null;
  cardholderCode: string | null;
  cardholderLabel?: string | null;
  attributedMemberId: string | null;
  attributedMemberName?: string | null;
  location: string | null;
  isSyntheticAdjustment: boolean;
  excludedFromBudget: boolean;
  excludeReason: string | null;
  externalReference: string | null;
  notes: string | null;
  splitCount?: number;
  createdAt: string;
}

export interface TransactionSplit {
  id: string;
  transactionId: string;
  description: string;
  /** Positive integer in minor units (CLP = 1 peso). Sum across splits === parent tx amount. */
  amount: number;
  categoryKey: string | null;
  excludedFromBudget: boolean;
  excludeReason: string | null;
  sortOrder: number;
}

export interface ReceiptLineItem {
  description: string;
  quantity: number;
  amount: number;
  suggestedCategoryKey?: string | null;
}

export interface TransactionReceiptRecord {
  id: string;
  transactionId: string;
  emailMessageId: string | null;
  subject: string;
  sender: string;
  emailDate: string | null;
  merchantDetail: string | null;
  items: ReceiptLineItem[];
  savedPdfPath: string | null;
  matchedAt: string;
}

export interface Category {
  key: string;
  labelEn: string;
  labelEs: string;
  kind: CategoryKind;
  isEssential: boolean;
  sortOrder: number;
}

export interface CategorizationRule {
  id: string;
  pattern: string;
  matchType: "contains" | "regex";
  categoryKey: string;
  priority: number;
  source: "user" | "catalog";
  createdAt: string;
}

export interface BudgetEntry {
  id: string;
  /** Either 'default' (monthly template) or 'YYYY-MM' (month-specific override). */
  month: string;
  categoryKey: string;
  amount: number;
}

export interface Commitment {
  id: string;
  name: string;
  categoryKey: string;
  amount: number;
  frequency: "monthly" | "yearly";
  dayOfMonth: number | null;
  active: boolean;
  notes: string | null;
  createdAt: string;
}

export interface SavingsGoal {
  id: string;
  name: string;
  targetAmount: number;
  currentAmount: number;
  targetDate: string | null;
  priority: number;
  createdAt: string;
}

export interface ReallocationScenarioRecord {
  id: string;
  name: string;
  description: string | null;
  /** Map of categoryKey -> { mode: "percent" | "amount"; value: number } */
  categoryCuts: Record<string, { mode: "percent" | "amount"; value: number }>;
  cancelledCommitmentIds: string[];
  createdAt: string;
}

export interface AppSettings {
  householdName: string;
  locale: Locale;
  currency: CurrencyCode;
  expectedMonthlyIncome: number;
  /** Whether credit card transactions are bucketed by `calendar` date or `statement` period_end month. */
  ccMonthMode: CreditCardMonthMode;
}

export type EmailAttachmentStatus =
  | "downloaded"
  | "imported"
  | "duplicate"
  | "skipped"
  | "error";

export interface EmailSyncedAttachment {
  id: string;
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
  statementId: string | null;
  errorMessage: string | null;
  syncedAt: string;
}
