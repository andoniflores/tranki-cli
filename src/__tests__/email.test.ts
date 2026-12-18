import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MessageStructureObject } from "imapflow";
import { describe, expect, it } from "vitest";
import {
  decryptBytes,
  decryptSecret,
  encryptBytes,
  encryptSecret,
  isEncryptedBlob,
} from "../core/crypto.js";
import { TrankiDatabase } from "../db/database.js";
import {
  DEFAULT_GMAIL_HOST,
  DEFAULT_GMAIL_PORT,
  DEFAULT_GMAIL_QUERY,
  buildImapSearchQuery,
  clearEmailConfig,
  decodeMimeWord,
  extractPdfPartsFromBodyStructure,
  isBancoFalabellaStatementFilename,
  loadEmailConfig,
  matchesAttachmentFilter,
  normalizeAppPassword,
  readArchivedPdf,
  sanitizeAttachmentFilename,
  saveEmailConfig,
  savePdfToArchive,
  sha256Hex,
} from "../email/index.js";

describe("Email config & App Password helpers", () => {
  it("strips spaces from Gmail App Passwords and preserves non-Gmail passwords", () => {
    expect(normalizeAppPassword("abcd efgh ijkl mnop", "imap.gmail.com")).toBe(
      "abcdefghijklmnop",
    );
    expect(normalizeAppPassword("my pass 123", "imap.fastmail.com")).toBe(
      "my pass 123",
    );
  });

  it("encrypts saved password at rest with AES-256-GCM (0600), supports env override, and clears safely", () => {
    const dir = mkdtempSync(join(tmpdir(), "tranki-email-test-"));
    const cfgPath = join(dir, "email-config.json");
    try {
      saveEmailConfig(
        {
          host: DEFAULT_GMAIL_HOST,
          port: DEFAULT_GMAIL_PORT,
          secure: true,
          user: "demo@example.com",
          pass: "aaaa bbbb cccc dddd",
          query: DEFAULT_GMAIL_QUERY,
          statementsDir: join(dir, "statements"),
        },
        cfgPath,
        {},
      );

      const mode = statSync(cfgPath).mode & 0o777;
      expect(mode).toBe(0o600);

      // Plaintext password must NEVER appear on disk
      const rawDisk = readFileSync(cfgPath, "utf8");
      expect(rawDisk).not.toContain("aaaabbbbccccdddd");
      expect(rawDisk).not.toContain("aaaa bbbb");
      const parsedDisk = JSON.parse(rawDisk) as Record<string, unknown>;
      expect(parsedDisk.pass).toBeUndefined();
      expect(parsedDisk.passEncrypted).toMatchObject({
        v: 1,
        alg: "aes-256-gcm",
        kdf: "keyfile",
      });

      const keyMode = statSync(join(dir, ".master.key")).mode & 0o777;
      expect(keyMode).toBe(0o600);

      const loaded = loadEmailConfig(cfgPath, {});
      expect(loaded?.user).toBe("demo@example.com");
      expect(loaded?.pass).toBe("aaaabbbbccccdddd");

      const overridden = loadEmailConfig(cfgPath, {
        TRANKI_EMAIL_PASS: "zzzz yyyy xxxx wwww",
      });
      expect(overridden?.pass).toBe("zzzzyyyyxxxxwwww");

      expect(clearEmailConfig(cfgPath)).toBe(true);
      expect(loadEmailConfig(cfgPath, {})).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("auto-migrates legacy plaintext email-config.json to AES-256-GCM on load", () => {
    const dir = mkdtempSync(join(tmpdir(), "tranki-email-legacy-"));
    const cfgPath = join(dir, "email-config.json");
    try {
      writeFileSync(
        cfgPath,
        JSON.stringify({
          host: DEFAULT_GMAIL_HOST,
          port: DEFAULT_GMAIL_PORT,
          secure: true,
          user: "demo@example.com",
          pass: "legacysecret1234",
          query: DEFAULT_GMAIL_QUERY,
          statementsDir: join(dir, "statements"),
        }),
        "utf8",
      );

      const loaded = loadEmailConfig(cfgPath, {});
      expect(loaded?.pass).toBe("legacysecret1234");

      const migratedDisk = readFileSync(cfgPath, "utf8");
      expect(migratedDisk).not.toContain("legacysecret1234");
      expect(JSON.parse(migratedDisk).passEncrypted).toBeDefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("supports TRANKI_MASTER_PASSWORD (scrypt) encryption and rejects tampering/wrong passphrases", () => {
    const env = { TRANKI_MASTER_PASSWORD: "correct-horse-battery-staple" };
    const envWrong = { TRANKI_MASTER_PASSWORD: "wrong-passphrase" };

    const envelope = encryptSecret("top-secret-app-pass", { env });
    expect(envelope.kdf).toBe("scrypt");
    expect(decryptSecret(envelope, { env })).toBe("top-secret-app-pass");
    expect(() => decryptSecret(envelope, { env: {} })).toThrow(/TRANKI_MASTER_PASSWORD/);
    expect(() => decryptSecret(envelope, { env: envWrong })).toThrow();

    // Tampered ciphertext must fail authentication tag verification
    const tampered = { ...envelope, ct: Buffer.from("tampered").toString("base64") };
    expect(() => decryptSecret(tampered, { env })).toThrow();

    // Binary blob round-trip + tamper check
    const plainBytes = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55]);
    const encBlob = encryptBytes(plainBytes, { env });
    expect(isEncryptedBlob(encBlob)).toBe(true);
    expect(decryptBytes(encBlob, { env })).toEqual(plainBytes);
    encBlob[encBlob.length - 1] = (encBlob[encBlob.length - 1] ?? 0) ^ 0xff;
    expect(() => decryptBytes(encBlob, { env })).toThrow();
  });

  it.each([
    'has:attachment filename:pdf (falabella OR cmr OR cartola OR "estado de cuenta") -in:trash -in:spam',
    'has:attachment filename:pdf (filename:"Estado de Cuenta CMR" OR filename:ECBF_CC OR ((from:bancofalabella OR from:cmrfalabella OR "banco falabella") ("estado de cuenta" OR cartola))) -in:trash -in:spam',
  ])("updates the previous default to the supported-bank query", (query) => {
    const dir = mkdtempSync(join(tmpdir(), "tranki-email-mig-"));
    const cfgPath = join(dir, "email-config.json");
    try {
      saveEmailConfig(
        {
          host: DEFAULT_GMAIL_HOST,
          port: DEFAULT_GMAIL_PORT,
          secure: true,
          user: "demo@example.com",
          pass: "aaaabbbbccccdddd",
          query,
          statementsDir: join(dir, "statements"),
        },
        cfgPath,
      );
      const loaded = loadEmailConfig(cfgPath, {});
      expect(loaded?.query).toBe(DEFAULT_GMAIL_QUERY);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("MIME PDF extraction & Gmail IMAP query builder", () => {
  it("decodes RFC 2047 filenames and sanitizes path traversal", () => {
    expect(decodeMimeWord("=?UTF-8?Q?Estado_de_Cuenta_CMR_Octubre.pdf?=")).toBe(
      "Estado de Cuenta CMR Octubre.pdf",
    );
    expect(sanitizeAttachmentFilename("../../etc/passwd")).toBe(".._.._etc_passwd.pdf");
    expect(sanitizeAttachmentFilename("ECBF_CC_202611.pdf")).toBe("ECBF_CC_202611.pdf");
  });

  it("extracts nested PDF attachments (both application/pdf and octet-stream .pdf)", () => {
    const tree: MessageStructureObject = {
      type: "multipart/mixed",
      childNodes: [
        {
          part: "1",
          type: "multipart/alternative",
          childNodes: [
            { part: "1.1", type: "text/plain", size: 500 },
            { part: "1.2", type: "text/html", size: 2200 },
          ],
        },
        {
          part: "2",
          type: "application/pdf",
          size: 84_210,
          disposition: "attachment",
          dispositionParameters: {
            filename: "Estado de Cuenta CMR_112026.pdf",
          },
        },
        {
          part: "3",
          type: "application/octet-stream",
          size: 51_000,
          parameters: { name: "ECBF_CC_202611.PDF" },
        },
        {
          part: "4",
          type: "image/png",
          size: 12_000,
          parameters: { name: "logo.png" },
        },
      ],
    };

    const parts = extractPdfPartsFromBodyStructure(tree);
    expect(parts).toHaveLength(2);
    expect(parts[0]).toMatchObject({
      partId: "2",
      filename: "Estado de Cuenta CMR_112026.pdf",
      size: 84_210,
    });
    expect(parts[1]).toMatchObject({
      partId: "3",
      filename: "ECBF_CC_202611.PDF",
      size: 51_000,
    });
  });

  it("builds Gmail X-GM-RAW queries and standard IMAP fallback queries", () => {
    const gm = buildImapSearchQuery(true, DEFAULT_GMAIL_QUERY, {
      from: "bancofalabella.cl",
      since: "2026-01-01",
    });
    expect(gm.gmraw).toContain("has:attachment filename:pdf");
    expect(gm.gmraw).toContain("from:bancofalabella.cl");
    expect(gm.gmraw).toContain("after:2026/01/01");

    const imap = buildImapSearchQuery(false, DEFAULT_GMAIL_QUERY, {
      from: "bancofalabella.cl",
      since: "2026-01-01",
    });
    expect(imap.gmraw).toBeUndefined();
    expect(imap.from).toBe("bancofalabella.cl");
    expect(imap.since).toBeInstanceOf(Date);
  });

  it("filters PDF attachments to Banco Falabella statements before download", () => {
    // True positives: Banco Falabella CMR + Cuenta Corriente statements
    expect(
      isBancoFalabellaStatementFilename("Estado de Cuenta CMR_112026_0001234.pdf"),
    ).toBe(true);
    expect(
      isBancoFalabellaStatementFilename("ECBF_CC_202609_01-000-123456-7.pdf"),
    ).toBe(true);
    expect(
      isBancoFalabellaStatementFilename(
        "Cartola_Noviembre.pdf",
        "Tu Cartola Cuenta Corriente",
        "notificaciones@bancofalabella.cl",
      ),
    ).toBe(true);

    // True negatives: promos, boletas, insurance, other banks/utilities
    expect(
      isBancoFalabellaStatementFilename(
        "Boleta_Electronica_12345.pdf",
        "Compra Falabella.com",
        "falabella@falabella.cl",
      ),
    ).toBe(false);
    expect(
      isBancoFalabellaStatementFilename(
        "Poliza_Seguro_Desgravamen_CMR.pdf",
        "Seguro CMR",
        "seguros@falabella.cl",
      ),
    ).toBe(false);
    expect(
      isBancoFalabellaStatementFilename(
        "Informativo_Beneficios_CMR.pdf",
        "Estado de Cuenta CMR",
        "contacto@bancofalabella.cl",
      ),
    ).toBe(false);
    expect(
      isBancoFalabellaStatementFilename(
        "Cartola_AFP_Habitat_2026.pdf",
        "Tu Cartola Cuatrimestral",
        "contacto@afphabitat.cl",
      ),
    ).toBe(false);
    expect(
      isBancoFalabellaStatementFilename(
        "Estado_de_Cuenta_Enel.pdf",
        "Boleta Enel",
        "enel@enel.cl",
      ),
    ).toBe(false);

    // Custom --filename and --all-pdfs overrides
    const promoPart = {
      partId: "2",
      filename: "Custom_Statement_2026.pdf",
      size: 1000,
      contentType: "application/pdf",
    };
    expect(
      matchesAttachmentFilter(promoPart, { subject: "", sender: "" }),
    ).toBe(false);
    expect(
      matchesAttachmentFilter(promoPart, { subject: "", sender: "" }, { filenameFilter: "Custom_Statement" }),
    ).toBe(true);
    expect(
      matchesAttachmentFilter(promoPart, { subject: "", sender: "" }, { allPdfs: true }),
    ).toBe(true);
  });

  it("accepts Banco Edwards checking and Visa attachments from the statement sender", () => {
    const message = {
      sender: "enviodigital@bancoedwards.cl",
      subject: "Cartola Cuenta Corriente / Estado de Cuenta Tarjeta de Crédito",
    };
    const pdf = { partId: "2", size: 1000, contentType: "application/pdf" };
    expect(matchesAttachmentFilter({ ...pdf, filename: "CartolaCuentaCorrienteNacionalMensual.pdf" }, message)).toBe(true);
    expect(matchesAttachmentFilter({ ...pdf, filename: "EECCTarjetaVisa (1).pdf" }, message)).toBe(true);
    expect(matchesAttachmentFilter({ ...pdf, filename: "Seguro.pdf" }, message)).toBe(false);
    expect(matchesAttachmentFilter({ ...pdf, filename: "EECCTarjetaVisa.pdf" }, { ...message, subject: "Promociones" })).toBe(false);
    expect(matchesAttachmentFilter({ ...pdf, filename: "EECCTarjetaVisa.pdf" }, { ...message, sender: "other@example.com" })).toBe(false);
  });

  it("requires the Banco BICE sender and account statement subject for timestamp-named PDFs", () => {
    const pdf = { partId: "2", filename: "PDF202601031234567890_1.pdf", size: 1000, contentType: "application/pdf" };
    const message = { sender: "reply@bice.cl", subject: "Tu Cartola de Cuenta Corriente Banco BICE" };
    expect(matchesAttachmentFilter(pdf, message)).toBe(true);
    expect(matchesAttachmentFilter(pdf, { ...message, sender: "reply@bice.cl.example.com" })).toBe(false);
    expect(matchesAttachmentFilter(pdf, { ...message, subject: "Promociones BICE" })).toBe(false);
  });

  it("encrypts archived PDFs at rest without overwriting colliding filenames and decrypts transparently", () => {
    const dir = mkdtempSync(join(tmpdir(), "tranki-archive-test-"));
    try {
      const b1 = new Uint8Array([37, 80, 68, 70, 1, 2, 3, 4]);
      const b2 = new Uint8Array([37, 80, 68, 70, 5, 6, 7, 8]);
      const p1 = savePdfToArchive(dir, "cartola.pdf", "2026-11-30", b1, sha256Hex(b1), {});
      const p2 = savePdfToArchive(dir, "cartola.pdf", "2026-11-30", b2, sha256Hex(b2), {});
      expect(p1).not.toBe(p2);
      expect(p1.endsWith(".pdf.enc")).toBe(true);
      expect(p2.endsWith(".pdf.enc")).toBe(true);
      expect(statSync(p1).mode & 0o777).toBe(0o600);

      // Raw bytes on disk are encrypted (not plaintext PDF bytes)
      const raw1 = new Uint8Array(readFileSync(p1));
      expect(isEncryptedBlob(raw1)).toBe(true);
      expect(raw1).not.toEqual(b1);

      // Transparent decryption restores exact original PDF bytes
      expect(readArchivedPdf(p1, {})).toEqual(b1);
      expect(readArchivedPdf(p2, {})).toEqual(b2);

      // Backwards compatibility: legacy unencrypted PDFs still read cleanly
      const legacyPath = join(dir, "legacy.pdf");
      writeFileSync(legacyPath, b1);
      expect(readArchivedPdf(legacyPath, {})).toEqual(b1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("SQLite email_synced_attachments idempotency", () => {
  it("tracks synced PDFs by message/part and deduplicates by SHA-256", () => {
    const db = new TrankiDatabase(":memory:");
    try {
      const saved = db.upsertSyncedAttachment({
        emailAccount: "demo@example.com",
        mailbox: "[Gmail]/All Mail",
        uid: 42,
        messageId: "<msg-1@bancofalabella.cl>",
        partId: "2",
        subject: "Estado de Cuenta CMR Noviembre",
        sender: "contacto@bancofalabella.cl",
        emailDate: "2026-11-30",
        filename: "Estado de Cuenta CMR_112026.pdf",
        savedPath: "/tmp/2026-11-30_Estado de Cuenta CMR_112026.pdf",
        sha256: "abc123def456",
        status: "imported",
      });

      expect(saved.status).toBe("imported");
      expect(
        db.findSyncedAttachment("demo@example.com", "<msg-1@bancofalabella.cl>", "2")
          ?.filename,
      ).toBe("Estado de Cuenta CMR_112026.pdf");
      expect(db.findSyncedAttachmentBySha256("abc123def456")?.id).toBe(saved.id);
      expect(db.listSyncedAttachments("imported")).toHaveLength(1);
      expect(db.listSyncedAttachments("error")).toHaveLength(0);
    } finally {
      db.close();
    }
  });
});
