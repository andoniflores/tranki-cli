import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Readable } from "node:stream";
import {
  ImapFlow,
  type MessageStructureObject,
  type SearchObject,
} from "imapflow";
import {
  decryptBytes,
  encryptBytes,
  ensurePrivateDir,
  isEncryptedBlob,
  resolveMasterKeyPath,
  writePrivateFile,
} from "../core/crypto.js";
import { isBancoBiceStatementFilename } from "../parsers/banco-bice-pdf.js";
import type { EmailSyncConfig } from "./config.js";

export interface PdfAttachmentPart {
  partId: string;
  filename: string;
  size: number;
  contentType: string;
}

export interface DiscoveredEmailMessage {
  uid: number;
  mailbox: string;
  messageId: string;
  subject: string;
  sender: string;
  date: string | null; // ISO YYYY-MM-DD
  attachments: PdfAttachmentPart[];
}

export interface DownloadedAttachment {
  message: DiscoveredEmailMessage;
  part: PdfAttachmentPart;
  bytes: Uint8Array;
  sha256: string;
  savedPath: string;
}

export interface EmailSearchOptions {
  query?: string;
  from?: string;
  since?: string; // ISO YYYY-MM-DD
  mailbox?: string;
  limit?: number;
  /** Optional substring/regex filename filter (overrides the default bank statement filter). */
  filenameFilter?: string;
  /** Disable the built-in bank statement filter and consider all PDF attachments. */
  allPdfs?: boolean;
}

const EXCLUDED_PDF_KEYWORDS = [
  "BOLETA",
  "FACTURA",
  "POLIZA",
  "SEGURO",
  "CONTRATO",
  "BENEFICIO",
  "INFORMATIVO",
  "TERMINOS",
  "CONDICIONES",
  "ANEXO",
  "COMPROBANTE",
  "CERTIFICADO",
  "SIMULACION",
  "COTIZACION",
  "PROMOCION",
  "CATALOGO",
];

/**
 * Deterministic pre-download filename filter for Banco Falabella statements:
 * - Cuenta Corriente: e.g. "ECBF_CC_202609_01-000-123456-7.pdf", "Cartola_Cuenta_Corriente.pdf"
 * - Tarjeta CMR: e.g. "Estado de Cuenta CMR_112026_0001234.pdf", "EECC_CMR_202611.pdf"
 * Rejects promotional attachments, boletas, insurance policies, and comprobantes before downloading.
 */
export function isBancoFalabellaStatementFilename(
  filename: string,
  subject = "",
  sender = "",
): boolean {
  const normFile = filename
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase();

  if (!normFile.endsWith(".PDF")) return false;
  if (EXCLUDED_PDF_KEYWORDS.some((kw) => normFile.includes(kw))) {
    return false;
  }

  // Exact known Banco Falabella statement filename patterns
  if (
    normFile.includes("ECBF_CC") ||
    normFile.includes("ESTADO DE CUENTA CMR") ||
    normFile.includes("ESTADOCUENTA") ||
    normFile.includes("EECC")
  ) {
    return true;
  }

  // Fallback: generic "cartola" / "estado de cuenta" / "cmr" PDFs only if email itself is from/about Falabella
  const normContext = `${subject} ${sender}`
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase();
  const isFalabellaContext =
    normContext.includes("FALABELLA") || normContext.includes("CMR");

  if (
    isFalabellaContext &&
    (normFile.includes("CARTOLA") ||
      normFile.includes("ESTADO DE CUENTA") ||
      normFile.includes("CMR") ||
      normFile.includes("CUENTA CORRIENTE"))
  ) {
    return true;
  }

  return false;
}

export function matchesAttachmentFilter(
  part: PdfAttachmentPart,
  msg: Pick<DiscoveredEmailMessage, "subject" | "sender">,
  options: Pick<EmailSearchOptions, "filenameFilter" | "allPdfs"> = {},
): boolean {
  if (options.allPdfs) return true;
  if (options.filenameFilter) {
    try {
      return new RegExp(options.filenameFilter, "i").test(part.filename);
    } catch {
      return part.filename
        .toLowerCase()
        .includes(options.filenameFilter.toLowerCase());
    }
  }
  const filename = part.filename.toLowerCase();
  const sender = msg.sender.trim().toLowerCase();
  const subject = msg.subject.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const isEdwardsFilename = /^(cartolacuentacorrientenacionalmensual|eecctarjetavisa)(?:[ _-]+\d+|\s*\(\d+\))?\.pdf$/.test(filename);
  if (isEdwardsFilename || sender === "enviodigital@bancoedwards.cl") {
    return isEdwardsFilename && sender === "enviodigital@bancoedwards.cl" &&
      /cartola cuenta corriente|estado de cuenta tarjeta de credito/.test(subject);
  }
  if (sender === "reply@bice.cl") {
    return subject.includes("tu cartola de cuenta corriente banco bice") && isBancoBiceStatementFilename(filename);
  }
  return isBancoFalabellaStatementFilename(part.filename, msg.subject, msg.sender);
}

/**
 * Decodes RFC 2047 MIME encoded-words (e.g. =?UTF-8?Q?Estado_de_Cuenta?=)
 * so bank statement filenames with accents stay clean and readable.
 */
export function decodeMimeWord(raw: string): string {
  return raw.replace(
    /=\?([^?]+)\?([BQ])\?([^?]+)\?=/gi,
    (_full, charset: string, encoding: string, text: string) => {
      try {
        const enc = encoding.toUpperCase();
        let buf: Buffer;
        if (enc === "B") {
          buf = Buffer.from(text, "base64");
        } else {
          const qp = text
            .replace(/_/g, " ")
            .replace(/=([0-9A-Fa-f]{2})/g, (_m, hex: string) =>
              String.fromCharCode(Number.parseInt(hex, 16)),
            );
          buf = Buffer.from(qp, "latin1");
        }
        const cs = charset.toLowerCase();
        if (cs === "iso-8859-1" || cs === "latin1" || cs === "windows-1252") {
          return buf.toString("latin1");
        }
        return buf.toString("utf8");
      } catch {
        return text;
      }
    },
  );
}

/**
 * Sanitizes an attachment filename for safe local disk storage.
 */
export function sanitizeAttachmentFilename(raw: string): string {
  const decoded = decodeMimeWord(raw)
    .replace(/[/\\?%*:|"<>]/g, "_")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!decoded || decoded === "." || decoded === "..") {
    return "statement.pdf";
  }
  return decoded.toLowerCase().endsWith(".pdf") ? decoded : `${decoded}.pdf`;
}

/**
 * Recursively extracts all PDF attachment parts from an IMAP BODYSTRUCTURE tree.
 */
export function extractPdfPartsFromBodyStructure(
  structure: MessageStructureObject | undefined,
): PdfAttachmentPart[] {
  if (!structure) return [];
  const results: PdfAttachmentPart[] = [];

  const visit = (node: MessageStructureObject) => {
    if (node.childNodes && node.childNodes.length > 0) {
      for (const child of node.childNodes) {
        visit(child);
      }
      return;
    }

    const type = (node.type ?? "").toLowerCase();
    const rawFilename =
      node.dispositionParameters?.filename ??
      node.parameters?.name ??
      "";
    const decodedName = rawFilename ? decodeMimeWord(rawFilename).trim() : "";
    const isPdfByMime = type === "application/pdf";
    const isPdfByExt = decodedName.toLowerCase().endsWith(".pdf");

    if (isPdfByMime || isPdfByExt) {
      const partId = node.part ?? "1";
      results.push({
        partId,
        filename: sanitizeAttachmentFilename(decodedName || `attachment-${partId}.pdf`),
        size: node.size ?? 0,
        contentType: type || "application/pdf",
      });
    }
  };

  visit(structure);
  return results;
}

/**
 * Builds the IMAP SearchObject (using Gmail's fast X-GM-RAW when connected to Gmail,
 * or standard IMAP SEARCH criteria for other providers).
 */
export function buildImapSearchQuery(
  isGmail: boolean,
  baseQuery: string,
  options: EmailSearchOptions = {},
): SearchObject {
  const queryText = (options.query ?? baseQuery).trim();

  if (isGmail) {
    const parts: string[] = [];
    if (queryText) parts.push(queryText);
    if (options.from) parts.push(`from:${options.from.trim()}`);
    if (options.since) {
      // Gmail raw `after:` expects YYYY/MM/DD
      parts.push(`after:${options.since.replace(/-/g, "/")}`);
    }
    return { gmraw: parts.join(" ") };
  }

  // Standard IMAP fallback (iCloud, Fastmail, Outlook, etc.)
  const criteria: SearchObject = {};
  if (options.since) {
    criteria.since = new Date(`${options.since}T00:00:00Z`);
  }
  if (options.from) {
    criteria.from = options.from.trim();
  }
  if (!options.since && !options.from) {
    criteria.all = true;
  }
  return criteria;
}

async function streamToUint8Array(stream: Readable): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
  }
  return new Uint8Array(Buffer.concat(chunks));
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function resolveArchiveKeyDir(statementsDir: string): string {
  return basename(statementsDir).toLowerCase() === "statements"
    ? dirname(statementsDir)
    : statementsDir;
}

/**
 * Encrypts and saves downloaded PDF bytes into `statementsDir` with `0600` permissions,
 * safely without overwriting different files.
 */
export function savePdfToArchive(
  statementsDir: string,
  filename: string,
  emailDate: string | null,
  bytes: Uint8Array,
  sha256: string,
  env: Record<string, string | undefined> = process.env,
): string {
  ensurePrivateDir(statementsDir);
  const safeName = sanitizeAttachmentFilename(filename);
  const datePrefix = emailDate ? `${emailDate}_` : "";
  const encrypted = encryptBytes(bytes, {
    keyDir: resolveArchiveKeyDir(statementsDir),
    env,
  });
  const candidate = join(statementsDir, `${datePrefix}${safeName}.enc`);

  if (!existsSync(candidate)) {
    writePrivateFile(candidate, encrypted);
    return candidate;
  }

  // If file already exists with exact same name, suffix with short hash to avoid clobbering
  const stem = safeName.replace(/\.pdf$/i, "");
  const uniquePath = join(
    statementsDir,
    `${datePrefix}${stem}_${sha256.slice(0, 8)}.pdf.enc`,
  );
  if (!existsSync(uniquePath)) {
    writePrivateFile(uniquePath, encrypted);
  }
  return uniquePath;
}

/**
 * Reads an archived statement PDF, transparently decrypting AES-256-GCM `.enc` files
 * while remaining backwards-compatible with legacy unencrypted `.pdf` archives.
 */
export function readArchivedPdf(
  filePath: string,
  env: Record<string, string | undefined> = process.env,
): Uint8Array {
  const raw = new Uint8Array(readFileSync(filePath));
  if (!isEncryptedBlob(raw)) {
    return raw;
  }

  const parentDir = dirname(filePath);
  const candidateKeyDirs = [resolveArchiveKeyDir(parentDir), parentDir];
  for (const keyDir of candidateKeyDirs) {
    const keyPath = resolveMasterKeyPath({ keyDir, env });
    if (env.TRANKI_MASTER_PASSWORD || existsSync(keyPath)) {
      return decryptBytes(raw, { keyDir, env });
    }
  }
  return decryptBytes(raw, { keyDir: resolveArchiveKeyDir(parentDir), env });
}

export interface EmailConnectionTestResult {
  host: string;
  user: string;
  isGmail: boolean;
  detectedMailbox: string;
  matchingMessages: number;
  sampleSubjects: string[];
}

export class ImapStatementClient {
  private readonly config: EmailSyncConfig;
  private client: ImapFlow | null = null;
  private isGmailServer = false;

  constructor(config: EmailSyncConfig) {
    this.config = config;
  }

  async connect(): Promise<void> {
    if (!this.config.pass) {
      throw new Error(
        "No email password configured. Run `tranki email setup` or set TRANKI_EMAIL_PASS.",
      );
    }

    this.client = new ImapFlow({
      host: this.config.host,
      port: this.config.port,
      secure: this.config.secure,
      auth: {
        user: this.config.user,
        pass: this.config.pass,
      },
      logger: false,
    });

    try {
      await this.client.connect();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (
        this.config.host.toLowerCase().includes("gmail.com") &&
        /auth|credentials|invalid|application-specific|log in/i.test(msg)
      ) {
        throw new Error(
          `Gmail authentication failed (${msg}).\n` +
            `Tip: Gmail IMAP requires a 16-character Google App Password (NOT your regular Gmail password).\n` +
            `  1. Enable 2-Step Verification on your Google Account.\n` +
            `  2. Generate an App Password at: https://myaccount.google.com/apppasswords\n` +
            `  3. Re-run \`tranki email setup\`.`,
        );
      }
      throw err;
    }

    this.isGmailServer =
      this.config.host.toLowerCase().includes("gmail.com") ||
      this.client.capabilities.has("X-GM-EXT-1");
  }

  async close(): Promise<void> {
    if (this.client) {
      try {
        await this.client.logout();
      } catch {
        this.client.close();
      }
      this.client = null;
    }
  }

  get isGmail(): boolean {
    return this.isGmailServer;
  }

  /**
   * Auto-detects the best mailbox to search:
   * - Respects explicit override if given
   * - On Gmail, finds the `\All` special-use folder (`[Gmail]/All Mail`, `[Gmail]/Todos`, etc.)
   *   so archived historical statements are ALWAYS found!
   * - Falls back to `INBOX`.
   */
  async resolveMailbox(override?: string): Promise<string> {
    const requested = override?.trim() || this.config.mailbox?.trim();
    if (requested) return requested;

    const client = this.requireClient();
    if (this.isGmailServer) {
      const mailboxes = await client.list();
      const allMail = mailboxes.find((mb) => mb.specialUse === "\\All");
      if (allMail) return allMail.path;
    }
    return "INBOX";
  }

  async testConnection(
    options: EmailSearchOptions = {},
  ): Promise<EmailConnectionTestResult> {
    const client = this.requireClient();
    const mailbox = await this.resolveMailbox(options.mailbox);
    const lock = await client.getMailboxLock(mailbox, { readOnly: true });
    try {
      const searchObj = buildImapSearchQuery(
        this.isGmailServer,
        this.config.query,
        options,
      );
      const uidsResult = await client.search(searchObj, { uid: true });
      const uids = Array.isArray(uidsResult) ? uidsResult : [];
      const sampleUids = uids.slice(-5).reverse();
      const sampleSubjects: string[] = [];

      if (sampleUids.length > 0) {
        for await (const msg of client.fetch(
          sampleUids,
          { envelope: true },
          { uid: true },
        )) {
          if (msg.envelope?.subject) {
            sampleSubjects.push(msg.envelope.subject);
          }
        }
      }

      return {
        host: this.config.host,
        user: this.config.user,
        isGmail: this.isGmailServer,
        detectedMailbox: mailbox,
        matchingMessages: uids.length,
        sampleSubjects,
      };
    } finally {
      lock.release();
    }
  }

  /**
   * Searches the mailbox read-only and discovers all messages containing PDF attachments,
   * then optionally streams ONLY the PDF parts to download.
   */
  async scanAndFetchAttachments(
    options: EmailSearchOptions & {
      shouldDownload?: (
        msg: DiscoveredEmailMessage,
        part: PdfAttachmentPart,
      ) => boolean;
      onMessageDiscovered?: (msg: DiscoveredEmailMessage) => void;
    } = {},
  ): Promise<{
    mailbox: string;
    totalMatchedMessages: number;
    filteredOutPdfCount: number;
    discovered: DiscoveredEmailMessage[];
    downloaded: DownloadedAttachment[];
  }> {
    const client = this.requireClient();
    const mailbox = await this.resolveMailbox(options.mailbox);
    const lock = await client.getMailboxLock(mailbox, { readOnly: true });

    try {
      const searchObj = buildImapSearchQuery(
        this.isGmailServer,
        this.config.query,
        options,
      );
      const uidsResult = await client.search(searchObj, { uid: true });
      let uids = Array.isArray(uidsResult) ? [...uidsResult] : [];
      const totalMatchedMessages = uids.length;

      // Sort oldest -> newest so chronological statements import cleanly, applying optional limit to newest N
      uids.sort((a, b) => a - b);
      if (options.limit && options.limit > 0 && uids.length > options.limit) {
        uids = uids.slice(-options.limit);
      }

      const discovered: DiscoveredEmailMessage[] = [];
      const downloaded: DownloadedAttachment[] = [];
      let filteredOutPdfCount = 0;

      if (uids.length === 0) {
        return {
          mailbox,
          totalMatchedMessages: 0,
          filteredOutPdfCount: 0,
          discovered,
          downloaded,
        };
      }

      // Fetch metadata + BODYSTRUCTURE in batches to stay fast and memory-light
      const BATCH_SIZE = 50;
      for (let i = 0; i < uids.length; i += BATCH_SIZE) {
        const batch = uids.slice(i, i + BATCH_SIZE);
        for await (const msg of client.fetch(
          batch,
          { uid: true, envelope: true, bodyStructure: true, internalDate: true },
          { uid: true },
        )) {
          const rawPdfParts = extractPdfPartsFromBodyStructure(msg.bodyStructure);
          if (rawPdfParts.length === 0) continue;

          const fromAddr = msg.envelope?.from?.[0];
          const sender = fromAddr?.address ?? fromAddr?.name ?? "";
          const subject = msg.envelope?.subject ?? "(no subject)";

          const pdfParts = rawPdfParts.filter((part) =>
            matchesAttachmentFilter(part, { subject, sender }, options),
          );
          filteredOutPdfCount += rawPdfParts.length - pdfParts.length;
          if (pdfParts.length === 0) continue;

          const rawDate = msg.envelope?.date ?? msg.internalDate;
          const dateObj =
            rawDate instanceof Date
              ? rawDate
              : rawDate
                ? new Date(rawDate)
                : null;
          const isoDate =
            dateObj && !Number.isNaN(dateObj.getTime())
              ? dateObj.toISOString().slice(0, 10)
              : null;
          const messageId =
            msg.envelope?.messageId?.trim() ||
            `imap-uid:${mailbox}:${msg.uid}`;

          const entry: DiscoveredEmailMessage = {
            uid: msg.uid,
            mailbox,
            messageId,
            subject,
            sender,
            date: isoDate,
            attachments: pdfParts,
          };

          discovered.push(entry);
          options.onMessageDiscovered?.(entry);
        }
      }

      // Download only PDF parts requested by caller
      for (const msg of discovered) {
        for (const part of msg.attachments) {
          if (options.shouldDownload && !options.shouldDownload(msg, part)) {
            continue;
          }
          const dl = await client.download(String(msg.uid), part.partId, {
            uid: true,
          });
          if (!dl?.content) continue;
          const bytes = await streamToUint8Array(dl.content);
          const sha256 = sha256Hex(bytes);
          const savedPath = savePdfToArchive(
            this.config.statementsDir,
            part.filename,
            msg.date,
            bytes,
            sha256,
          );
          downloaded.push({
            message: msg,
            part,
            bytes,
            sha256,
            savedPath,
          });
        }
      }

      return {
        mailbox,
        totalMatchedMessages,
        filteredOutPdfCount,
        discovered,
        downloaded,
      };
    } finally {
      lock.release();
    }
  }

  private requireClient(): ImapFlow {
    if (!this.client) {
      throw new Error("IMAP client is not connected.");
    }
    return this.client;
  }
}
