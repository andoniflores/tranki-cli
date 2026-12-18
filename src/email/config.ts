import { chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const DEFAULT_GMAIL_HOST = "imap.gmail.com";
export const DEFAULT_GMAIL_PORT = 993;

const LEGACY_BROAD_GMAIL_QUERY =
  'has:attachment filename:pdf (falabella OR cmr OR cartola OR "estado de cuenta") -in:trash -in:spam';

export const DEFAULT_GMAIL_QUERY =
  'has:attachment filename:pdf (filename:"Estado de Cuenta CMR" OR filename:ECBF_CC OR ((from:bancofalabella OR from:cmrfalabella OR "banco falabella") ("estado de cuenta" OR cartola))) -in:trash -in:spam';

export interface EmailSyncConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  /** Gmail App Password (or IMAP password). Optional if supplied via TRANKI_EMAIL_PASS. */
  pass?: string;
  /** Preferred mailbox path (optional; auto-detects All Mail on Gmail if omitted). */
  mailbox?: string;
  /** Default Gmail raw search query (or substring filter for non-Gmail). */
  query: string;
  /** Local folder where downloaded statement PDFs are archived. */
  statementsDir: string;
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
  let fileCfg: Partial<EmailSyncConfig> = {};
  if (existsSync(configPath)) {
    const raw = readFileSync(configPath, "utf8");
    fileCfg = JSON.parse(raw) as Partial<EmailSyncConfig>;
  }

  const host = env.TRANKI_EMAIL_HOST?.trim() || fileCfg.host || DEFAULT_GMAIL_HOST;
  const portRaw = env.TRANKI_EMAIL_PORT?.trim();
  const port = portRaw ? Number.parseInt(portRaw, 10) : (fileCfg.port ?? DEFAULT_GMAIL_PORT);
  const secure = fileCfg.secure ?? port === 993;
  const user = env.TRANKI_EMAIL_USER?.trim() || fileCfg.user || "";
  const rawPass = env.TRANKI_EMAIL_PASS || fileCfg.pass;
  const pass = rawPass ? normalizeAppPassword(rawPass, host) : undefined;
  const mailbox = env.TRANKI_EMAIL_MAILBOX?.trim() || fileCfg.mailbox;
  const rawQuery = env.TRANKI_EMAIL_QUERY?.trim() || fileCfg.query || DEFAULT_GMAIL_QUERY;
  const query =
    rawQuery === LEGACY_BROAD_GMAIL_QUERY ? DEFAULT_GMAIL_QUERY : rawQuery;
  const statementsDir =
    env.TRANKI_STATEMENTS_DIR?.trim() ||
    fileCfg.statementsDir ||
    resolveDefaultStatementsDir();

  if (!user) return undefined;

  return {
    host,
    port,
    secure,
    user,
    ...(pass ? { pass } : {}),
    ...(mailbox ? { mailbox } : {}),
    query,
    statementsDir,
  };
}

export function saveEmailConfig(
  config: EmailSyncConfig,
  configPath: string = resolveEmailConfigPath(),
): void {
  mkdirSync(dirname(configPath), { recursive: true });
  const normalized: EmailSyncConfig = {
    ...config,
    ...(config.pass
      ? { pass: normalizeAppPassword(config.pass, config.host) }
      : {}),
  };
  writeFileSync(configPath, JSON.stringify(normalized, null, 2) + "\n", {
    encoding: "utf8",
    mode: 0o600,
  });
  try {
    chmodSync(configPath, 0o600);
  } catch {
    // Ignore on filesystems that don't support POSIX chmod
  }
}

export function clearEmailConfig(
  configPath: string = resolveEmailConfigPath(),
): boolean {
  if (!existsSync(configPath)) return false;
  unlinkSync(configPath);
  return true;
}
