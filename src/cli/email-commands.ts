import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { basename, resolve } from "node:path";
import { resolveCategoryByRules } from "../core/categorize.js";
import { formatClp, parseChileanDate } from "../core/chilean.js";
import { detectInternalTransfers } from "../core/transfers.js";
import { DuplicateStatementError } from "../db/database.js";
import {
  DEFAULT_GMAIL_HOST,
  DEFAULT_GMAIL_PORT,
  DEFAULT_GMAIL_QUERY,
  ImapStatementClient,
  clearEmailConfig,
  loadEmailConfig,
  normalizeAppPassword,
  readArchivedPdf,
  resolveDefaultStatementsDir,
  resolveEmailConfigPath,
  saveEmailConfig,
  sha256Hex,
  type EmailSyncConfig,
} from "../email/index.js";
import {
  DEFAULT_PDF_STATEMENT_SOURCES,
  PdfIncorrectPasswordError,
  PdfPasswordRequiredError,
  StatementFormatError,
  StatementReconciliationError,
  UnsupportedStatementSourceError,
  parseAndReconcilePdf,
} from "../parsers/index.js";
import {
  getBoolFlag,
  getStringFlag,
  type ParsedArgs,
} from "./args.js";
import type { CliContext } from "./commands.js";
import {
  c,
  promptHidden,
  promptLine,
  renderBanner,
  renderSection,
  renderTable,
} from "./ui.js";

function loadCandidatePasswords(args: ParsedArgs): string[] {
  const passwords: string[] = [];
  const add = (val?: string) => {
    if (val && val.length > 0 && !passwords.includes(val)) {
      passwords.push(val);
    }
  };

  add(getStringFlag(args.flags, "password"));
  add(process.env.TRANKI_PDF_PASSWORD?.trim());

  const pwdFile = getStringFlag(args.flags, "password-file");
  if (pwdFile) {
    const lines = readFileSync(resolve(pwdFile), "utf8")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith("#"));
    for (const line of lines) add(line);
  }
  return passwords;
}

function requireEmailConfig(args: ParsedArgs): EmailSyncConfig {
  const cfg = loadEmailConfig();
  if (!cfg) {
    throw new Error(
      `Email sync is not configured yet. Run \`tranki email setup\` first (or set TRANKI_EMAIL_USER and TRANKI_EMAIL_PASS).`,
    );
  }
  const dirFlag = getStringFlag(args.flags, "dir");
  if (dirFlag) {
    cfg.statementsDir = resolve(dirFlag);
  }
  return cfg;
}

async function ensureEmailPassword(cfg: EmailSyncConfig): Promise<EmailSyncConfig> {
  if (cfg.pass) return cfg;
  if (!process.stdin.isTTY) {
    throw new Error(
      "Email password not found. Save it via `tranki email setup` or set TRANKI_EMAIL_PASS.",
    );
  }
  const raw = await promptHidden(`App Password for ${cfg.user}: `);
  if (!raw) throw new Error("Aborted: no email password provided.");
  return { ...cfg, pass: normalizeAppPassword(raw, cfg.host) };
}

function formatBytes(size: number): string {
  if (size <= 0) return "—";
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

// ============================================================================
// EMAIL SETUP
// ============================================================================

async function cmdEmailSetup(ctx: CliContext, args: ParsedArgs): Promise<void> {
  const existing = loadEmailConfig();
  const advanced = getBoolFlag(args.flags, "advanced");
  const isEs = ctx.locale === "es";

  console.log(
    renderBanner(
      isEs ? "Tranki · Conectar Gmail" : "Tranki · Connect Gmail",
      isEs
        ? "Solo lectura · Solo necesitas tu correo y una Contraseña de Aplicación de Google."
        : "Read-only · You only need your Gmail address and a Google App Password.",
    ),
  );

  console.log(
    isEs
      ? `
${c.bold("Cómo obtener tu Contraseña de Aplicación (30 segundos):")}
  1. Activa la Verificación en 2 pasos en tu cuenta de Google.
  2. Abre: ${c.cyan("https://myaccount.google.com/apppasswords")}
  3. Crea una contraseña llamada ${c.bold("Tranki")} y pega los 16 caracteres abajo (los espacios se limpian solos).
  ${c.dim("(No necesitas cambiar nada en la configuración de IMAP de Gmail — ya viene activo por defecto.)")}
`
      : `
${c.bold("How to get your Google App Password (30 seconds):")}
  1. Make sure 2-Step Verification is on for your Google Account.
  2. Open: ${c.cyan("https://myaccount.google.com/apppasswords")}
  3. Create a password named ${c.bold("Tranki")} and paste the 16 characters below (spaces are stripped automatically).
  ${c.dim("(You do NOT need to touch Gmail's IMAP settings — IMAP is enabled by default on Gmail.)")}
`,
  );

  let host = existing?.host ?? DEFAULT_GMAIL_HOST;
  let port = existing?.port ?? DEFAULT_GMAIL_PORT;

  if (advanced) {
    const hostInput = await promptLine(`IMAP host [${host}]: `);
    host = hostInput || host;
    const portInput = await promptLine(`IMAP port [${port}]: `);
    port = portInput ? Number.parseInt(portInput, 10) : port;
  }

  const userInput = await promptLine(
    `${isEs ? "Correo Gmail" : "Gmail address"}${existing?.user ? ` [${existing.user}]` : ""}: `,
  );
  const user = userInput || existing?.user || "";
  if (!user) throw new Error("Email address is required.");

  const noSavePass = getBoolFlag(args.flags, "no-save-pass");
  const rawPass = await promptHidden(
    `${isEs ? "Contraseña de Aplicación (16 letras)" : "Google App Password (16 chars)"}${existing?.pass ? (isEs ? " [Enter para mantener]" : " [Enter to keep saved]") : ""}: `,
  );
  const pass = rawPass
    ? normalizeAppPassword(rawPass, host)
    : existing?.pass;
  if (!pass) throw new Error("App Password is required.");

  let query = existing?.query ?? DEFAULT_GMAIL_QUERY;
  let statementsDir = existing?.statementsDir ?? resolveDefaultStatementsDir();

  if (advanced) {
    const queryInput = await promptLine(`Search query [${query}]: `);
    query = queryInput || query;
    const dirInput = await promptLine(`Local PDF archive folder [${statementsDir}]: `);
    statementsDir = dirInput || statementsDir;
  }

  const candidateCfg: EmailSyncConfig = {
    host,
    port: Number.isFinite(port) ? port : DEFAULT_GMAIL_PORT,
    secure: port === 993,
    user,
    pass,
    query,
    statementsDir,
  };

  console.log(
    c.dim(
      isEs
        ? "\nProbando conexión solo-lectura con Gmail..."
        : "\nTesting read-only connection to Gmail...",
    ),
  );
  const client = new ImapStatementClient(candidateCfg);
  try {
    await client.connect();
    const probe = await client.testConnection();
    console.log(
      c.green(
        `✓ Connected to ${probe.host} as ${probe.user} (mailbox: "${probe.detectedMailbox}")`,
      ),
    );
    console.log(
      c.cyan(
        `  Found ${probe.matchingMessages} matching email(s) with PDF statements!`,
      ),
    );
    if (probe.sampleSubjects.length > 0) {
      console.log(c.dim("  Recent matches:"));
      for (const subj of probe.sampleSubjects.slice(0, 3)) {
        console.log(c.dim(`    • ${subj}`));
      }
    }
  } finally {
    await client.close();
  }

  const configToSave: EmailSyncConfig = noSavePass
    ? { ...candidateCfg, pass: undefined }
    : candidateCfg;
  const configPath = resolveEmailConfigPath();
  saveEmailConfig(configToSave, configPath);

  console.log(
    c.green(
      `\n✓ Saved email config to ${configPath} (0600${noSavePass ? ", password omitted — set TRANKI_EMAIL_PASS when syncing" : ", App Password encrypted with AES-256-GCM"}).`,
    ),
  );
  console.log(
    `Run ${c.cyan("tranki sync --dry-run")} to preview all statements, or ${c.cyan("tranki sync")} to grab & import them all!`,
  );
}

// ============================================================================
// EMAIL TEST
// ============================================================================

async function cmdEmailTest(ctx: CliContext, args: ParsedArgs): Promise<void> {
  const cfg = await ensureEmailPassword(requireEmailConfig(args));
  const query = getStringFlag(args.flags, "query");
  const from = getStringFlag(args.flags, "from");
  const sinceRaw = getStringFlag(args.flags, "since");
  const since = sinceRaw ? parseChileanDate(sinceRaw) : undefined;
  const mailbox = getStringFlag(args.flags, "mailbox");

  const client = new ImapStatementClient(cfg);
  try {
    await client.connect();
    const result = await client.testConnection({ query, from, since, mailbox });
    if (ctx.json) {
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    console.log(
      c.green(
        `✓ Connected read-only to ${result.host} (${result.user}) · Mailbox: "${result.detectedMailbox}"`,
      ),
    );
    console.log(`  Matching messages: ${c.bold(String(result.matchingMessages))}`);
    if (result.sampleSubjects.length > 0) {
      console.log("  Latest matching subjects:");
      for (const subj of result.sampleSubjects) {
        console.log(`    • ${subj}`);
      }
    }
  } finally {
    await client.close();
  }
}

// ============================================================================
// EMAIL SYNC (GRAB ALL PDF STATEMENTS & IMPORT)
// ============================================================================

interface ImportPdfOutcome {
  status: "imported" | "duplicate" | "skipped" | "error";
  statementId?: string;
  sourceId?: string;
  period?: string;
  transactions?: number;
  autoCategorized?: number;
  accountName?: string;
  discoveredCardholders?: string[];
  error?: string;
}

async function importSinglePdfBytes(
  ctx: CliContext,
  input: {
    filename: string;
    bytes: Uint8Array;
    passwords: string[];
    accountOverride?: string;
  },
): Promise<ImportPdfOutcome> {
  const userRules = ctx.db.listRules();

  try {
    let verified;
    try {
      verified = await parseAndReconcilePdf(DEFAULT_PDF_STATEMENT_SOURCES, {
        filename: input.filename,
        bytes: input.bytes,
        passwords: input.passwords,
      });
    } catch (err) {
      if (
        (err instanceof PdfPasswordRequiredError ||
          err instanceof PdfIncorrectPasswordError) &&
        process.stdin.isTTY &&
        !ctx.json
      ) {
        const prompted = await promptHidden(
          `  🔒 PDF password for ${input.filename} (reused for this sync only, never stored): `,
        );
        if (prompted) {
          input.passwords.push(prompted);
          verified = await parseAndReconcilePdf(DEFAULT_PDF_STATEMENT_SOURCES, {
            filename: input.filename,
            bytes: input.bytes,
            passwords: input.passwords,
          });
        } else {
          throw err;
        }
      } else {
        throw err;
      }
    }

    const stmt = verified.statement;
    const account = input.accountOverride
      ? (ctx.db.findAccountByIdOrName(input.accountOverride) ??
        ctx.db.createAccount({
          name: input.accountOverride,
          bankCode: stmt.sourceId.startsWith("banco-falabella")
            ? "banco-falabella"
            : "other",
          kind: stmt.sourceId.includes("cmr") ? "credit_card" : "checking",
        }))
      : ctx.db.getOrCreateAccountForSource(stmt.sourceId);

    let autoCategorized = 0;
    const imported = ctx.db.importParsedStatement({
      accountId: account.id,
      filename: input.filename,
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

    return {
      status: "imported",
      statementId: imported.statementId,
      sourceId: stmt.sourceId,
      period: `${stmt.periodStart}..${stmt.periodEnd}`,
      transactions: imported.importedCount,
      autoCategorized,
      accountName: account.name,
      discoveredCardholders: imported.discoveredCardholders.map(
        (ch) => `${ch.code}="${ch.label}"`,
      ),
    };
  } catch (err) {
    if (err instanceof DuplicateStatementError) {
      return { status: "duplicate", error: err.message };
    }
    if (err instanceof UnsupportedStatementSourceError) {
      return { status: "skipped", error: err.message };
    }
    const msg =
      err instanceof StatementReconciliationError ||
      err instanceof StatementFormatError ||
      err instanceof PdfPasswordRequiredError ||
      err instanceof PdfIncorrectPasswordError ||
      err instanceof Error
        ? err.message
        : String(err);
    return { status: "error", error: msg };
  }
}

export async function cmdEmailSync(
  ctx: CliContext,
  args: ParsedArgs,
): Promise<void> {
  const retryLocalOnly = getBoolFlag(args.flags, "retry");
  const dryRun = getBoolFlag(args.flags, "dry-run");
  const downloadOnly = getBoolFlag(args.flags, "download-only");
  const rescan = getBoolFlag(args.flags, "rescan");
  const accountOverride = getStringFlag(args.flags, "account");
  const passwords = loadCandidatePasswords(args);

  // Mode 1: Retry locally archived PDFs that previously failed or were download-only
  if (retryLocalOnly) {
    const pending = [
      ...ctx.db.listSyncedAttachments("downloaded"),
      ...ctx.db.listSyncedAttachments("error"),
    ];
    if (pending.length === 0) {
      console.log(c.green("✓ No pending or errored email attachments to retry."));
      return;
    }
    if (!ctx.json) {
      console.log(
        renderSection(`Retrying ${pending.length} Locally Archived PDF(s)`),
      );
    }

    let importedCount = 0;
    let duplicateCount = 0;
    let skippedCount = 0;
    let errorCount = 0;

    for (const att of pending) {
      if (!att.savedPath || !existsSync(att.savedPath)) {
        errorCount++;
        if (!ctx.json) {
          console.log(c.red(`✗ ${att.filename}: local file missing (${att.savedPath})`));
        }
        continue;
      }
      const bytes = readArchivedPdf(att.savedPath);
      const sha256 = att.sha256 ?? sha256Hex(bytes);
      const outcome = await importSinglePdfBytes(ctx, {
        filename: att.filename || basename(att.savedPath).replace(/\.enc$/i, ""),
        bytes,
        passwords,
        accountOverride,
      });

      ctx.db.upsertSyncedAttachment({
        emailAccount: att.emailAccount,
        mailbox: att.mailbox,
        uid: att.uid,
        messageId: att.messageId,
        partId: att.partId,
        subject: att.subject,
        sender: att.sender,
        emailDate: att.emailDate,
        filename: att.filename,
        savedPath: att.savedPath,
        sha256,
        status: outcome.status,
        statementId: outcome.statementId ?? null,
        errorMessage: outcome.error ?? null,
      });

      if (outcome.status === "imported") {
        importedCount++;
        if (!ctx.json) {
          console.log(
            `${c.green("✓")} ${c.bold(att.filename)} → ${c.cyan(outcome.accountName ?? "")} (${outcome.period}) · ${outcome.transactions} tx`,
          );
        }
      } else if (outcome.status === "duplicate") {
        duplicateCount++;
        if (!ctx.json) console.log(c.yellow(`⊘ ${att.filename}: already imported`));
      } else if (outcome.status === "skipped") {
        skippedCount++;
        if (!ctx.json) console.log(c.dim(`· ${att.filename}: not a supported statement`));
      } else {
        errorCount++;
        if (!ctx.json) console.log(c.red(`✗ ${att.filename}: ${outcome.error}`));
      }
    }

    const transfersLinked = linkHighConfidenceTransfers(ctx);
    if (ctx.json) {
      console.log(
        JSON.stringify(
          { importedCount, duplicateCount, skippedCount, errorCount, transfersLinked },
          null,
          2,
        ),
      );
    } else if (transfersLinked > 0) {
      console.log(
        c.green(`\n⇄ Auto-linked ${transfersLinked} internal transfer pair(s).`),
      );
    }
    return;
  }

  // Mode 2: Live read-only IMAP sync from Gmail
  const cfg = await ensureEmailPassword(requireEmailConfig(args));
  const query = getStringFlag(args.flags, "query");
  const from = getStringFlag(args.flags, "from");
  const sinceRaw = getStringFlag(args.flags, "since");
  const since = sinceRaw ? parseChileanDate(sinceRaw) : undefined;
  const mailbox = getStringFlag(args.flags, "mailbox");
  const limitRaw = getStringFlag(args.flags, "limit");
  const limit = limitRaw ? Number.parseInt(limitRaw, 10) : undefined;
  const filenameFilter = getStringFlag(args.flags, "filename");
  const allPdfs = getBoolFlag(args.flags, "all-pdfs");

  if (!ctx.json) {
    console.log(
      renderBanner(
        `Tranki Email Sync · ${cfg.user}`,
        `Read-only IMAP (${cfg.host}) · Filter: ${allPdfs ? "all PDFs" : filenameFilter ? `filename /${filenameFilter}/` : "Banco Falabella statements only"}${dryRun ? " · [DRY-RUN]" : ""}`,
      ),
    );
    console.log(c.dim("Connecting & searching for Banco Falabella PDF statements..."));
  }

  const client = new ImapStatementClient(cfg);
  let alreadySyncedCount = 0;

  try {
    await client.connect();
    const scan = await client.scanAndFetchAttachments({
      query,
      from,
      since,
      mailbox,
      limit,
      filenameFilter,
      allPdfs,
      shouldDownload: (msg, part) => {
        if (dryRun) return false;
        if (rescan) return true;
        const existing = ctx.db.findSyncedAttachment(
          cfg.user,
          msg.messageId,
          part.partId,
        );
        if (
          existing &&
          (existing.status === "imported" ||
            existing.status === "duplicate" ||
            existing.status === "skipped")
        ) {
          alreadySyncedCount++;
          return false;
        }
        return true;
      },
    });

    if (dryRun) {
      const rows = scan.discovered.flatMap((msg) =>
        msg.attachments.map((part) => {
          const existing = ctx.db.findSyncedAttachment(
            cfg.user,
            msg.messageId,
            part.partId,
          );
          return {
            date: msg.date ?? "—",
            sender: msg.sender,
            subject: msg.subject,
            filename: part.filename,
            size: part.size,
            status: existing?.status ?? "new",
          };
        }),
      );

      if (ctx.json) {
        console.log(
          JSON.stringify(
            {
              mailbox: scan.mailbox,
              matchedMessages: scan.totalMatchedMessages,
              pdfAttachments: rows,
            },
            null,
            2,
          ),
        );
        return;
      }

      console.log(
        renderSection(
          `Found ${rows.length} Banco Falabella statement PDF(s) across ${scan.discovered.length} email(s) in "${scan.mailbox}"${scan.filteredOutPdfCount > 0 ? ` (${scan.filteredOutPdfCount} non-statement PDF(s) filtered out)` : ""}`,
        ),
      );
      if (rows.length === 0) {
        console.log(
          c.dim(
            `No matching PDF statements found. Try widening the search with \`--query "has:attachment filename:pdf"\`.`,
          ),
        );
        return;
      }
      console.log(
        renderTable(
          [
            { header: "Date" },
            { header: "Filename", maxWidth: 34 },
            { header: "Subject", maxWidth: 28 },
            { header: "Size", align: "right" },
            { header: "Status" },
          ],
          rows.map((r) => [
            r.date,
            r.filename,
            r.subject,
            formatBytes(r.size),
            r.status === "new"
              ? c.cyan("new")
              : r.status === "imported"
                ? c.green("imported")
                : r.status === "error"
                  ? c.red("error")
                  : c.dim(r.status),
          ]),
        ),
      );
      return;
    }

    // Process downloaded attachments
    let importedCount = 0;
    let totalTransactions = 0;
    let totalAutoCategorized = 0;
    let duplicateCount = 0;
    let skippedCount = 0;
    let errorCount = 0;
    const summaryItems: Array<Record<string, unknown>> = [];

    if (!ctx.json) {
      console.log(
        `Scanned "${scan.mailbox}": ${scan.discovered.length} statement email(s) · ${scan.downloaded.length} new to process · ${alreadySyncedCount} already synced${scan.filteredOutPdfCount > 0 ? ` · ${scan.filteredOutPdfCount} non-statement PDF(s) ignored before download` : ""}.\n`,
      );
    }

    for (const item of scan.downloaded) {
      // Check content hash deduplication across forwarded/duplicate emails
      const dupHash = !rescan
        ? ctx.db.findSyncedAttachmentBySha256(item.sha256)
        : undefined;
      if (dupHash) {
        ctx.db.upsertSyncedAttachment({
          emailAccount: cfg.user,
          mailbox: item.message.mailbox,
          uid: item.message.uid,
          messageId: item.message.messageId,
          partId: item.part.partId,
          subject: item.message.subject,
          sender: item.message.sender,
          emailDate: item.message.date,
          filename: item.part.filename,
          savedPath: item.savedPath,
          sha256: item.sha256,
          status: "duplicate",
          statementId: dupHash.statementId,
          errorMessage: "Duplicate PDF content (identical SHA-256)",
        });
        duplicateCount++;
        if (!ctx.json) {
          console.log(
            c.yellow(`⊘ ${item.part.filename} (${item.message.date ?? "?"}): identical PDF already synced`),
          );
        }
        continue;
      }

      if (downloadOnly) {
        ctx.db.upsertSyncedAttachment({
          emailAccount: cfg.user,
          mailbox: item.message.mailbox,
          uid: item.message.uid,
          messageId: item.message.messageId,
          partId: item.part.partId,
          subject: item.message.subject,
          sender: item.message.sender,
          emailDate: item.message.date,
          filename: item.part.filename,
          savedPath: item.savedPath,
          sha256: item.sha256,
          status: "downloaded",
        });
        summaryItems.push({
          filename: item.part.filename,
          savedPath: item.savedPath,
          status: "downloaded",
        });
        if (!ctx.json) {
          console.log(c.cyan(`↓ ${item.part.filename} → ${item.savedPath}`));
        }
        continue;
      }

      const outcome = await importSinglePdfBytes(ctx, {
        filename: item.part.filename,
        bytes: item.bytes,
        passwords,
        accountOverride,
      });

      ctx.db.upsertSyncedAttachment({
        emailAccount: cfg.user,
        mailbox: item.message.mailbox,
        uid: item.message.uid,
        messageId: item.message.messageId,
        partId: item.part.partId,
        subject: item.message.subject,
        sender: item.message.sender,
        emailDate: item.message.date,
        filename: item.part.filename,
        savedPath: item.savedPath,
        sha256: item.sha256,
        status: outcome.status,
        statementId: outcome.statementId ?? null,
        errorMessage: outcome.error ?? null,
      });

      summaryItems.push({
        filename: item.part.filename,
        emailDate: item.message.date,
        savedPath: item.savedPath,
        ...outcome,
      });

      if (outcome.status === "imported") {
        importedCount++;
        totalTransactions += outcome.transactions ?? 0;
        totalAutoCategorized += outcome.autoCategorized ?? 0;
        if (!ctx.json) {
          console.log(
            `${c.green("✓")} ${c.bold(item.part.filename)} → ${c.cyan(outcome.accountName ?? "")} (${outcome.period}) · ${outcome.transactions} tx (${outcome.autoCategorized} categorized)`,
          );
          if (outcome.discoveredCardholders && outcome.discoveredCardholders.length > 0) {
            console.log(
              c.yellow(
                `    New cardholders: ${outcome.discoveredCardholders.join(", ")}`,
              ),
            );
          }
        }
      } else if (outcome.status === "duplicate") {
        duplicateCount++;
        if (!ctx.json) {
          console.log(
            c.yellow(`⊘ ${item.part.filename}: statement period already imported`),
          );
        }
      } else if (outcome.status === "skipped") {
        skippedCount++;
        if (!ctx.json) {
          console.log(
            c.dim(`· ${item.part.filename}: skipped (not a Banco Falabella CC/CMR statement)`),
          );
        }
      } else {
        errorCount++;
        if (!ctx.json) {
          console.log(c.red(`✗ ${item.part.filename}: ${outcome.error}`));
        }
      }
    }

    const transfersLinked =
      !downloadOnly && importedCount > 0
        ? linkHighConfidenceTransfers(ctx)
        : 0;

    if (ctx.json) {
      console.log(
        JSON.stringify(
          {
            mailbox: scan.mailbox,
            matchedMessages: scan.totalMatchedMessages,
            alreadySyncedCount,
            downloadedCount: scan.downloaded.length,
            importedCount,
            totalTransactions,
            totalAutoCategorized,
            duplicateCount,
            skippedCount,
            errorCount,
            transfersLinked,
            items: summaryItems,
          },
          null,
          2,
        ),
      );
      return;
    }

    console.log(renderSection("Sync Summary"));
    console.log(`  Statements imported:    ${c.boldGreen(String(importedCount))}`);
    if (totalTransactions > 0) {
      console.log(
        `  Transactions added:     ${c.bold(String(totalTransactions))} (${totalAutoCategorized} auto-categorized)`,
      );
    }
    if (transfersLinked > 0) {
      console.log(
        `  Internal transfers:     ${c.green(`${transfersLinked} pair(s) auto-linked (excluded from expenses)`)}`,
      );
    }
    if (duplicateCount > 0) {
      console.log(`  Duplicates skipped:     ${duplicateCount}`);
    }
    if (skippedCount > 0) {
      console.log(`  Non-statement PDFs:     ${c.dim(String(skippedCount))}`);
    }
    if (errorCount > 0) {
      console.log(
        `  Errors (retryable):     ${c.red(String(errorCount))}  ${c.dim("→ Run `tranki sync --retry` after fixing password")}`,
      );
    }
    console.log(`  Local PDF archive:      ${c.dim(cfg.statementsDir)}`);

    if (importedCount > 0) {
      const uncat = ctx.db.listTransactions({ uncategorizedOnly: true });
      const uncatTotal = uncat.reduce((s, x) => s + x.amount, 0);
      console.log(
        `\nNext: ${c.cyan("tranki report")} · ${c.cyan("tranki cuts")} · ${c.cyan("tranki trends")}${uncat.length > 0 ? ` · ${c.yellow(`tranki categorize`)} (${uncat.length} uncategorized, ${formatClp(uncatTotal, ctx.locale)})` : ""}`,
      );
    }
  } finally {
    await client.close();
  }
}

function linkHighConfidenceTransfers(ctx: CliContext): number {
  const allTxs = ctx.db.listTransactions({ includeTransfers: true });
  const candidates = detectInternalTransfers(allTxs).filter(
    (cand) => cand.confidence === "high",
  );
  for (const cand of candidates) {
    ctx.db.linkInternalTransfer(cand.debitTx.id, cand.creditTx.id);
  }
  return candidates.length;
}

// ============================================================================
// EMAIL STATUS & CLEAR
// ============================================================================

function cmdEmailStatus(ctx: CliContext): void {
  const cfg = loadEmailConfig();
  const synced = ctx.db.listSyncedAttachments();
  const counts = {
    imported: synced.filter((s) => s.status === "imported").length,
    downloaded: synced.filter((s) => s.status === "downloaded").length,
    duplicate: synced.filter((s) => s.status === "duplicate").length,
    skipped: synced.filter((s) => s.status === "skipped").length,
    error: synced.filter((s) => s.status === "error").length,
  };

  if (ctx.json) {
    console.log(
      JSON.stringify(
        {
          configured: Boolean(cfg),
          configPath: resolveEmailConfigPath(),
          host: cfg?.host ?? null,
          user: cfg?.user ?? null,
          hasSavedPassword: Boolean(cfg?.pass),
          query: cfg?.query ?? null,
          statementsDir: cfg?.statementsDir ?? null,
          counts,
          recentErrors: synced
            .filter((s) => s.status === "error")
            .slice(0, 10),
        },
        null,
        2,
      ),
    );
    return;
  }

  console.log(renderSection("Email Sync Status"));
  if (!cfg) {
    console.log(
      c.yellow("Not configured yet. Run `tranki email setup` to connect Gmail IMAP."),
    );
    return;
  }

  console.log(`  Account:        ${c.cyan(cfg.user)} (${cfg.host}:${cfg.port})`);
  console.log(
    `  Auth:           ${cfg.pass ? c.green("App Password configured (AES-256-GCM encrypted)") : c.yellow("TRANKI_EMAIL_PASS env / prompt")}`,
  );
  console.log(`  Query:          ${c.dim(cfg.query)}`);
  console.log(`  Archive Dir:    ${c.dim(cfg.statementsDir)}`);
  console.log(
    `  Synced PDFs:    ${c.green(`${counts.imported} imported`)} · ${counts.duplicate} dup · ${counts.skipped} non-statement · ${counts.downloaded} downloaded · ${counts.error > 0 ? c.red(`${counts.error} error`) : "0 error"}`,
  );

  const errors = synced.filter((s) => s.status === "error");
  if (errors.length > 0) {
    console.log(renderSection("Attachments Needing Retry (`tranki sync --retry`)"));
    console.log(
      renderTable(
        [
          { header: "Date" },
          { header: "Filename", maxWidth: 32 },
          { header: "Error", maxWidth: 48 },
        ],
        errors.slice(0, 15).map((e) => [
          e.emailDate ?? "—",
          e.filename,
          c.red(e.errorMessage ?? "unknown error"),
        ]),
      ),
    );
  }
}

export async function cmdEmail(
  ctx: CliContext,
  args: ParsedArgs,
): Promise<void> {
  const sub = (args.positionals[1] ?? "status").toLowerCase();

  switch (sub) {
    case "setup":
    case "init":
      await cmdEmailSetup(ctx, args);
      break;
    case "test":
      await cmdEmailTest(ctx, args);
      break;
    case "sync":
    case "fetch":
    case "pull":
      await cmdEmailSync(ctx, args);
      break;
    case "status":
      cmdEmailStatus(ctx);
      break;
    case "clean": {
      const skipped = ctx.db.listSyncedAttachments("skipped");
      let deletedFiles = 0;
      for (const att of skipped) {
        if (att.savedPath && existsSync(att.savedPath)) {
          try {
            unlinkSync(att.savedPath);
            deletedFiles++;
          } catch {
            // ignore unlink errors
          }
        }
      }
      console.log(
        c.green(
          `✓ Cleaned ${deletedFiles} non-statement PDF file(s) from local archive (${skipped.length} skipped record(s) tracked so they won't re-download).`,
        ),
      );
      break;
    }
    case "clear":
    case "logout": {
      const removed = clearEmailConfig();
      console.log(
        removed
          ? c.green(`✓ Removed saved email config (${resolveEmailConfigPath()}).`)
          : c.dim("No saved email config found."),
      );
      break;
    }
    default:
      throw new Error(
        `Unknown email subcommand "${sub}". Use: setup, test, sync, status, clean, clear`,
      );
  }
}
