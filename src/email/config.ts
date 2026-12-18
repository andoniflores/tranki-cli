import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  decryptSecret,
  encryptSecret,
  isEncryptedEnvelope,
  writePrivateFile,
  type EncryptedEnvelope,
} from "../core/crypto.js";

export const DEFAULT_GMAIL_HOST = "imap.gmail.com";
export const DEFAULT_GMAIL_PORT = 993;

const LEGACY_BROAD_GMAIL_QUERY =
  'has:attachment filename:pdf (falabella OR cmr OR cartola OR "estado de cuenta") -in:trash -in:spam';

const FALABELLA_GMAIL_CLAUSE =
  'filename:"Estado de Cuenta CMR" OR filename:ECBF_CC OR ((from:bancofalabella OR from:cmrfalabella OR "banco falabella") ("estado de cuenta" OR cartola))';
const LEGACY_FALABELLA_GMAIL_QUERY =
  `has:attachment filename:pdf (${FALABELLA_GMAIL_CLAUSE}) -in:trash -in:spam`;

export const DEFAULT_GMAIL_QUERY =
  `has:attachment filename:pdf (${FALABELLA_GMAIL_CLAUSE} OR (from:enviodigital@bancoedwards.cl (subject:"Cartola Cuenta Corriente" OR subject:"Estado de Cuenta Tarjeta de Crédito")) OR (from:reply@bice.cl subject:"Tu Cartola de Cuenta Corriente Banco BICE")) -in:trash -in:spam`;

export interface EmailSyncConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  /** Gmail App Password (or IMAP password) in memory only; persisted encrypted as `passEncrypted`. */
  pass?: string;
  /** Preferred mailbox path (optional; auto-detects All Mail on Gmail if omitted). */
  mailbox?: string;
  /** Default Gmail raw search query (or substring filter for non-Gmail). */
  query: string;
  /** Local folder where downloaded statement PDFs are archived (encrypted at rest). */
  statementsDir: string;
}

interface StoredEmailSyncConfig {
  host?: string;
  port?: number;
  secure?: boolean;
  user?: string;
  /** Legacy plaintext field (auto-migrated to `passEncrypted` on load). */
  pass?: string;
  /** AES-256-GCM encrypted password envelope. */
  passEncrypted?: EncryptedEnvelope;
  mailbox?: string;
  query?: string;
  statementsDir?: string;
}

export function resolveEmailConfigPath(): string {
  const fromEnv = process.env.TRANKI_EMAIL_CONFIG_PATH?.trim();
  if (fromEnv) return fromEnv;
  return join(homedir(), ".tranki", "email-config.json");
}

export function resolveDefaultStatementsDir(): string {
  const fromEnv = process.env.TRANKI_STATEMENTS_DIR?.trim();
  if (fromEnv) return fromEnv;
  return join(homedir(), ".tranki", "statements");
}

/**
 * Strips spaces from Gmail App Passwords (Google displays them as "xxxx xxxx xxxx xxxx").
 */
export function normalizeAppPassword(raw: string, host: string): string {
  const trimmed = raw.trim();
  if (host.toLowerCase().includes("gmail.com")) {
    return trimmed.replace(/\s+/g, "");
  }
  return trimmed;
}

export function loadEmailConfig(
  configPath: string = resolveEmailConfigPath(),
  env: Record<string, string | undefined> = process.env,
): EmailSyncConfig | undefined {
  let fileCfg: StoredEmailSyncConfig = {};
  if (existsSync(configPath)) {
    const raw = readFileSync(configPath, "utf8");
    fileCfg = JSON.parse(raw) as StoredEmailSyncConfig;
  }

  const host = env.TRANKI_EMAIL_HOST?.trim() || fileCfg.host || DEFAULT_GMAIL_HOST;
  const portRaw = env.TRANKI_EMAIL_PORT?.trim();
  const port = portRaw ? Number.parseInt(portRaw, 10) : (fileCfg.port ?? DEFAULT_GMAIL_PORT);
  const secure = fileCfg.secure ?? port === 993;
  const user = env.TRANKI_EMAIL_USER?.trim() || fileCfg.user || "";

  let storedPass: string | undefined;
  let needsPlaintextMigration = false;
  if (isEncryptedEnvelope(fileCfg.passEncrypted)) {
    // Only decrypt stored password if env doesn't override it
    if (!env.TRANKI_EMAIL_PASS) {
      storedPass = decryptSecret(fileCfg.passEncrypted, {
        keyDir: dirname(configPath),
        env,
      });
    }
  } else if (typeof fileCfg.pass === "string" && fileCfg.pass.length > 0) {
    storedPass = fileCfg.pass;
    needsPlaintextMigration = true;
  }

  const rawPass = env.TRANKI_EMAIL_PASS || storedPass;
  const pass = rawPass ? normalizeAppPassword(rawPass, host) : undefined;
  const mailbox = env.TRANKI_EMAIL_MAILBOX?.trim() || fileCfg.mailbox;
  const storedQuery = fileCfg.query;
  const query = env.TRANKI_EMAIL_QUERY?.trim() || (
    !storedQuery || storedQuery === LEGACY_BROAD_GMAIL_QUERY || storedQuery === LEGACY_FALABELLA_GMAIL_QUERY
      ? DEFAULT_GMAIL_QUERY
      : storedQuery
  );
  const statementsDir =
    env.TRANKI_STATEMENTS_DIR?.trim() ||
    fileCfg.statementsDir ||
    resolveDefaultStatementsDir();

  if (!user) return undefined;

  const resolved: EmailSyncConfig = {
    host,
    port,
    secure,
    user,
    ...(pass ? { pass } : {}),
    ...(mailbox ? { mailbox } : {}),
    query,
    statementsDir,
  };

  // Transparently migrate legacy plaintext password files to AES-256-GCM at rest
  if (needsPlaintextMigration && storedPass && existsSync(configPath)) {
    try {
      saveEmailConfig(
        {
          ...resolved,
          pass: normalizeAppPassword(storedPass, host),
        },
        configPath,
        env,
      );
    } catch {
      // Do not fail load if migration write is blocked (e.g. read-only mount)
    }
  }

  return resolved;
}

export function saveEmailConfig(
  config: EmailSyncConfig,
  configPath: string = resolveEmailConfigPath(),
  env: Record<string, string | undefined> = process.env,
): void {
  const { pass, ...rest } = config;
  const toStore: StoredEmailSyncConfig = {
    ...rest,
    ...(pass
      ? {
          passEncrypted: encryptSecret(
            normalizeAppPassword(pass, config.host),
            {
              keyDir: dirname(configPath),
              env,
            },
          ),
        }
      : {}),
  };

  writePrivateFile(configPath, JSON.stringify(toStore, null, 2) + "\n");
}

export function clearEmailConfig(
  configPath: string = resolveEmailConfigPath(),
): boolean {
  if (!existsSync(configPath)) return false;
  unlinkSync(configPath);
  return true;
}
