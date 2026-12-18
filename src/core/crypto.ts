import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
  scryptSync,
} from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const SECRET_CONTEXT = "tranki:secret:v1";
const BLOB_CONTEXT = "tranki:blob:v1";
const BLOB_MAGIC = Buffer.from("TRKENC1\0", "ascii"); // 8 bytes
const KDF_KEYFILE = 0x01;
const KDF_SCRYPT = 0x02;
const SALT_LEN = 16;
const IV_LEN = 12;
const TAG_LEN = 16;
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 } as const;

export type EncryptionKdf = "keyfile" | "scrypt";

export interface EncryptedEnvelope {
  v: 1;
  alg: "aes-256-gcm";
  kdf: EncryptionKdf;
  salt: string;
  iv: string;
  tag: string;
  ct: string;
}

export interface CryptoOptions {
  /** Directory used to locate/create `.master.key` when not using a passphrase. */
  keyDir?: string;
  /** Explicit path to the `.master.key` file. */
  keyFilePath?: string;
  /** Optional passphrase override (defaults to `env.TRANKI_MASTER_PASSWORD`). */
  passphrase?: string;
  /** Environment map (defaults to `process.env`). */
  env?: Record<string, string | undefined>;
}

const SHARED_SYSTEM_DIRS = new Set([
  "/",
  "/tmp",
  "/var/tmp",
  resolve(tmpdir()),
  resolve(homedir()),
]);

/**
 * Creates a directory with owner-only permissions (`0700`), without altering
 * permissions on shared system directories like `/tmp` or `$HOME`.
 */
export function ensurePrivateDir(dirPath: string): void {
  const abs = resolve(dirPath);
  const existed = existsSync(abs);
  mkdirSync(abs, { recursive: true, mode: 0o700 });
  if (SHARED_SYSTEM_DIRS.has(abs)) return;
  if (!existed || abs.includes(".tranki")) {
    try {
      chmodSync(abs, 0o700);
    } catch {
      // Ignore on filesystems that don't support POSIX chmod
    }
  }
}

/**
 * Restricts an existing file to owner-only read/write (`0600`).
 */
export function restrictFilePermissions(filePath: string): void {
  if (!existsSync(filePath)) return;
  try {
    chmodSync(filePath, 0o600);
  } catch {
    // Ignore on filesystems that don't support POSIX chmod
  }
}

/**
 * Writes a file with owner-only read/write permissions (`0600`) inside a `0700` parent dir.
 */
export function writePrivateFile(
  filePath: string,
  data: string | Uint8Array,
): void {
  ensurePrivateDir(dirname(filePath));
  if (typeof data === "string") {
    writeFileSync(filePath, data, { encoding: "utf8", mode: 0o600 });
  } else {
    writeFileSync(filePath, data, { mode: 0o600 });
  }
  restrictFilePermissions(filePath);
}

export function resolveMasterKeyPath(options: CryptoOptions = {}): string {
  if (options.keyFilePath) return options.keyFilePath;
  const env = options.env ?? process.env;
  const fromEnv = env.TRANKI_KEY_PATH?.trim();
  if (fromEnv) return fromEnv;
  const baseDir = options.keyDir ?? join(homedir(), ".tranki");
  return join(baseDir, ".master.key");
}

function getOrCreateMasterKey(keyPath: string): Buffer {
  if (existsSync(keyPath)) {
    const raw = readFileSync(keyPath, "utf8").trim();
    const key = Buffer.from(raw, "hex");
    if (key.length !== 32) {
      throw new Error(`Invalid master key length in ${keyPath}.`);
    }
    restrictFilePermissions(keyPath);
    return key;
  }
  const key = randomBytes(32);
  writePrivateFile(keyPath, key.toString("hex") + "\n");
  return key;
}

function loadExistingMasterKey(keyPath: string): Buffer {
  if (!existsSync(keyPath)) {
    throw new Error(
      `Master encryption key not found at ${keyPath}. Cannot decrypt stored secret.`,
    );
  }
  const raw = readFileSync(keyPath, "utf8").trim();
  const key = Buffer.from(raw, "hex");
  if (key.length !== 32) {
    throw new Error(`Invalid master key length in ${keyPath}.`);
  }
  return key;
}

function resolvePassphrase(options: CryptoOptions): string | undefined {
  if (options.passphrase !== undefined) {
    return options.passphrase.length > 0 ? options.passphrase : undefined;
  }
  const env = options.env ?? process.env;
  const fromEnv = env.TRANKI_MASTER_PASSWORD;
  return fromEnv && fromEnv.length > 0 ? fromEnv : undefined;
}

function deriveKeyForEncrypt(
  salt: Buffer,
  context: string,
  options: CryptoOptions,
): { key: Buffer; kdf: EncryptionKdf } {
  const passphrase = resolvePassphrase(options);
  if (passphrase) {
    const key = scryptSync(passphrase, salt, 32, SCRYPT_PARAMS);
    return { key, kdf: "scrypt" };
  }
  const keyPath = resolveMasterKeyPath(options);
  const masterKey = getOrCreateMasterKey(keyPath);
  const derived = Buffer.from(hkdfSync("sha256", masterKey, salt, context, 32));
  return { key: derived, kdf: "keyfile" };
}

function deriveKeyForDecrypt(
  kdf: EncryptionKdf,
  salt: Buffer,
  context: string,
  options: CryptoOptions,
): Buffer {
  if (kdf === "scrypt") {
    const passphrase = resolvePassphrase(options);
    if (!passphrase) {
      throw new Error(
        "Encrypted data requires TRANKI_MASTER_PASSWORD to decrypt.",
      );
    }
    return scryptSync(passphrase, salt, 32, SCRYPT_PARAMS);
  }
  const keyPath = resolveMasterKeyPath(options);
  const masterKey = loadExistingMasterKey(keyPath);
  return Buffer.from(hkdfSync("sha256", masterKey, salt, context, 32));
}

export function isEncryptedEnvelope(value: unknown): value is EncryptedEnvelope {
  if (!value || typeof value !== "object") return false;
  const obj = value as Record<string, unknown>;
  return (
    obj.v === 1 &&
    obj.alg === "aes-256-gcm" &&
    (obj.kdf === "keyfile" || obj.kdf === "scrypt") &&
    typeof obj.salt === "string" &&
    typeof obj.iv === "string" &&
    typeof obj.tag === "string" &&
    typeof obj.ct === "string"
  );
}

/**
 * Encrypts a UTF-8 secret string using AES-256-GCM authenticated encryption.
 */
export function encryptSecret(
  plaintext: string,
  options: CryptoOptions = {},
): EncryptedEnvelope {
  const salt = randomBytes(SALT_LEN);
  const iv = randomBytes(IV_LEN);
  const { key, kdf } = deriveKeyForEncrypt(salt, SECRET_CONTEXT, options);
  const saltB64 = salt.toString("base64");
  const aad = Buffer.from(`${SECRET_CONTEXT}:${kdf}:${saltB64}`, "utf8");

  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(aad);
  const ct = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();

  return {
    v: 1,
    alg: "aes-256-gcm",
    kdf,
    salt: saltB64,
    iv: iv.toString("base64"),
    tag: tag.toString("base64"),
    ct: ct.toString("base64"),
  };
}

/**
 * Decrypts an AES-256-GCM secret envelope and verifies its authentication tag.
 */
export function decryptSecret(
  envelope: EncryptedEnvelope,
  options: CryptoOptions = {},
): string {
  const salt = Buffer.from(envelope.salt, "base64");
  const iv = Buffer.from(envelope.iv, "base64");
  const tag = Buffer.from(envelope.tag, "base64");
  const ct = Buffer.from(envelope.ct, "base64");
  const key = deriveKeyForDecrypt(envelope.kdf, salt, SECRET_CONTEXT, options);
  const aad = Buffer.from(
    `${SECRET_CONTEXT}:${envelope.kdf}:${envelope.salt}`,
    "utf8",
  );

  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAAD(aad);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(ct), decipher.final()]);
  return plain.toString("utf8");
}

/**
 * Checks whether a byte buffer starts with Tranki's AES-256-GCM binary header.
 */
export function isEncryptedBlob(bytes: Uint8Array): boolean {
  if (bytes.length < BLOB_MAGIC.length + 1 + SALT_LEN + IV_LEN + TAG_LEN) {
    return false;
  }
  for (let i = 0; i < BLOB_MAGIC.length; i++) {
    if (bytes[i] !== BLOB_MAGIC[i]) return false;
  }
  return true;
}

/**
 * Encrypts binary bytes (e.g. archived PDF statements) with AES-256-GCM.
 * Format: `TRKENC1\0` (8B) || kdf (1B) || salt (16B) || iv (12B) || tag (16B) || ciphertext
 */
export function encryptBytes(
  plaintext: Uint8Array,
  options: CryptoOptions = {},
): Uint8Array {
  const salt = randomBytes(SALT_LEN);
  const iv = randomBytes(IV_LEN);
  const { key, kdf } = deriveKeyForEncrypt(salt, BLOB_CONTEXT, options);
  const kdfByte = Buffer.from([kdf === "scrypt" ? KDF_SCRYPT : KDF_KEYFILE]);
  const header = Buffer.concat([BLOB_MAGIC, kdfByte, salt, iv]);

  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(header);
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();

  return new Uint8Array(Buffer.concat([header, tag, ct]));
}

/**
 * Decrypts binary bytes produced by `encryptBytes` and verifies integrity.
 */
export function decryptBytes(
  encrypted: Uint8Array,
  options: CryptoOptions = {},
): Uint8Array {
  if (!isEncryptedBlob(encrypted)) {
    throw new Error("Input is not a valid Tranki encrypted blob.");
  }
  const buf = Buffer.from(
    encrypted.buffer,
    encrypted.byteOffset,
    encrypted.byteLength,
  );
  const headerLen = BLOB_MAGIC.length + 1 + SALT_LEN + IV_LEN;
  const header = buf.subarray(0, headerLen);
  const kdfByte = buf[BLOB_MAGIC.length];
  const kdf: EncryptionKdf =
    kdfByte === KDF_SCRYPT
      ? "scrypt"
      : kdfByte === KDF_KEYFILE
        ? "keyfile"
        : (() => {
            throw new Error(`Unsupported encryption KDF flag: ${kdfByte}`);
          })();

  const saltStart = BLOB_MAGIC.length + 1;
  const ivStart = saltStart + SALT_LEN;
  const tagStart = ivStart + IV_LEN;
  const ctStart = tagStart + TAG_LEN;

  const salt = buf.subarray(saltStart, ivStart);
  const iv = buf.subarray(ivStart, tagStart);
  const tag = buf.subarray(tagStart, ctStart);
  const ct = buf.subarray(ctStart);

  const key = deriveKeyForDecrypt(kdf, salt, BLOB_CONTEXT, options);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAAD(header);
  decipher.setAuthTag(tag);

  return new Uint8Array(Buffer.concat([decipher.update(ct), decipher.final()]));
}
