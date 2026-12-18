import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { ImapFlow, type MessageStructureObject } from "imapflow";
import { formatClp, parseClpAmount } from "../core/chilean.js";
import type { ReceiptLineItem, TransactionRecord } from "../core/types.js";
import { extractPdfDocument } from "../parsers/pdf.js";
import type { EmailSyncConfig } from "./config.js";
import {
  extractPdfPartsFromBodyStructure,
  sanitizeAttachmentFilename,
  sha256Hex,
} from "./imap.js";

export interface BroadMerchantProfile {
  key: string;
  patterns: string[];
  gmailTerms: string[];
  defaultCategory: string;
}

/**
 * Broad multi-category Chilean merchants where bank statement lines hide what was actually bought.
 */
export const BROAD_MERCHANTS: readonly BroadMerchantProfile[] = [
  {
    key: "falabella",
    patterns: ["FALABELLA"],
    gmailTerms: ["falabella", "boleta OR pedido OR compra OR despacho"],
    defaultCategory: "shopping",
  },
  {
    key: "lider",
    patterns: ["LIDER", "WALMART"],
    gmailTerms: ["(lider OR walmart)", "(boleta OR pedido OR compra)"],
    defaultCategory: "groceries",
  },
  {
    key: "jumbo",
    patterns: ["JUMBO", "CENCOSUD"],
    gmailTerms: ["(jumbo OR cencosud)", "(boleta OR pedido OR compra)"],
    defaultCategory: "groceries",
  },
  {
    key: "ubereats",
    patterns: ["UBER EATS", "UBEREATS"],
    gmailTerms: ['("uber eats" OR from:uber.com)', "(pedido OR recibo OR order OR receipt)"],
    defaultCategory: "delivery",
  },
  {
    key: "pedidosya",
    patterns: ["PEDIDOSYA", "PEDIDOS YA"],
    gmailTerms: ["(pedidosya OR from:pedidosya)", "(pedido OR boleta OR resumen)"],
    defaultCategory: "delivery",
  },
  {
    key: "rappi",
    patterns: ["RAPPI"],
    gmailTerms: ["rappi", "(pedido OR recibo OR factura OR boleta)"],
    defaultCategory: "delivery",
  },
  {
    key: "mercadolibre",
    patterns: ["MERCADOLIBRE", "MERCADO LIBRE", "MERCADOPAGO"],
    gmailTerms: ['("mercado libre" OR mercadolibre OR mercadopago)', "(compra OR detalle OR boleta)"],
    defaultCategory: "shopping",
  },
  {
    key: "sodimac",
    patterns: ["SODIMAC", "HOMECENTER"],
    gmailTerms: ["(sodimac OR homecenter)", "(boleta OR pedido OR compra)"],
    defaultCategory: "shopping",
  },
  {
    key: "easy",
    patterns: ["EASY "],
    gmailTerms: ["easy.cl OR from:easy", "(boleta OR pedido OR compra)"],
    defaultCategory: "shopping",
  },
  {
    key: "ikea",
    patterns: ["IKEA"],
    gmailTerms: ["ikea", "(boleta OR pedido OR compra)"],
    defaultCategory: "shopping",
  },
  {
    key: "paris",
    patterns: ["PARIS "],
    gmailTerms: ["paris.cl OR from:paris", "(boleta OR pedido OR compra)"],
    defaultCategory: "shopping",
  },
  {
    key: "ripley",
    patterns: ["RIPLEY"],
    gmailTerms: ["ripley", "(boleta OR pedido OR compra)"],
    defaultCategory: "shopping",
  },
  {
    key: "tottus",
    patterns: ["TOTTUS"],
    gmailTerms: ["tottus", "(boleta OR pedido OR compra)"],
    defaultCategory: "groceries",
  },
  {
    key: "santaisabel",
    patterns: ["SANTA ISABEL"],
    gmailTerms: ['"santa isabel"', "(boleta OR pedido OR compra)"],
    defaultCategory: "groceries",
  },
  {
    key: "unimarc",
    patterns: ["UNIMARC"],
    gmailTerms: ["unimarc", "(boleta OR pedido OR compra)"],
    defaultCategory: "groceries",
  },
  {
    key: "amazon",
    patterns: ["AMAZON"],
    gmailTerms: ["from:amazon", "(order OR pedido OR receipt)"],
    defaultCategory: "shopping",
  },
];

export function matchBroadMerchant(
  tx: Pick<TransactionRecord, "normalizedMerchant" | "rawDescription">,
): BroadMerchantProfile | undefined {
  const text = `${tx.normalizedMerchant} ${tx.rawDescription}`.toUpperCase();
  // Avoid matching bank statement payment/commission lines as Falabella retail
  if (
    text.includes("PAGO TARJETA CMR") ||
    text.includes("ABONO PAGO CMR") ||
    text.includes("COMISION MANTENCION")
  ) {
    return undefined;
  }
  return BROAD_MERCHANTS.find((profile) =>
    profile.patterns.some((p) => text.includes(p)),
  );
}

const ITEM_CATEGORY_RULES: ReadonlyArray<{
  categoryKey: string;
  keywords: readonly string[];
}> = [
  {
    categoryKey: "pets",
    keywords: [
      "GATO",
      "PERRO",
      "MASCOTA",
      "ARENA SANITARIA",
      "CHURU",
      "WHISKAS",
      "PEDIGREE",
      "ROYAL CANIN",
      "PURINA",
      "PRO PLAN",
      "FELIX",
      "MASTER DOG",
      "MASTER CAT",
      "DOG CHOW",
      "CAT CHOW",
    ],
  },
  {
    categoryKey: "health",
    keywords: [
      "PARACETAMOL",
      "IBUPROFENO",
      "VITAMINA",
      "FARMACIA",
      "REMEDIO",
      "MEDICAMENTO",
      "TERMOMETRO",
      "SUPLEMENTO",
      "PROTEINA",
      "OMEPRAZOL",
      "LORATADINA",
      "ANTIGRIPAL",
      "CRUZ VERDE",
      "SALCOBRAND",
      "AHUMADA",
    ],
  },
  {
    categoryKey: "personal",
    keywords: [
      "SHAMPOO",
      "ACONDICIONADOR",
      "DESODORANTE",
      "PASTA DENTAL",
      "CEPILLO DENTAL",
      "JABON",
      "CREMA FACIAL",
      "BLOQUEADOR",
      "AFEITAR",
      "MAQUILLAJE",
      "PERFUME",
      "COLONIA",
      "TOALLITAS",
      "PAPEL HIGIENICO",
      "CONFORT",
      "SERVILLETA",
      "TOALLA NOVA",
      "PANALES",
    ],
  },
  {
    categoryKey: "delivery",
    keywords: [
      "PROPINA",
      "COSTO DE ENVIO",
      "ENVIO",
      "DESPACHO",
      "TARIFA DE SERVICIO",
      "TARIFA DE ENTREGA",
      "DELIVERY",
      "SERVICE FEE",
      "DELIVERY FEE",
    ],
  },
  {
    categoryKey: "shopping",
    keywords: [
      "POLERA",
      "PANTALON",
      "JEANS",
      "ZAPATILLA",
      "ZAPATO",
      "CHAQUETA",
      "PARKA",
      "CAMISA",
      "VESTIDO",
      "CALCETIN",
      "ROPA",
      "LAMPARA",
      "SILLA",
      "MESA",
      "MUEBLE",
      "RACK",
      "ESTANTE",
      "TOSTADORA",
      "HERVIDOR",
      "LICUADORA",
      "MICROONDAS",
      "ASPIRADORA",
      "CAFETERA",
      "COLCHON",
      "ALMOHADA",
      "SABANA",
      "PLUMON",
      "TOALLA",
      "CORTINA",
      "ALFOMBRA",
      "OLLA",
      "SARTEN",
      "VASO",
      "PLATO",
      "CUBIERTO",
      "AUDIFONO",
      "CARGADOR",
      "CABLE",
      "MOUSE",
      "TECLADO",
      "MONITOR",
      "NOTEBOOK",
      "TELEVISOR",
      "SMART TV",
      "TALADRO",
      "PINTURA",
      "HERRAMIENTA",
    ],
  },
  {
    categoryKey: "groceries",
    keywords: [
      "LECHE",
      "PAN ",
      "HALLULLA",
      "MARRAQUETA",
      "MOLDE",
      "HUEVO",
      "POLLO",
      "PECHUGA",
      "CARNE",
      "VACUNO",
      "CERDO",
      "SALMON",
      "ATUN",
      "PALTA",
      "TOMATE",
      "LECHUGA",
      "PAPA ",
      "CEBOLLA",
      "ZANAHORIA",
      "MANZANA",
      "PLATANO",
      "NARANJA",
      "LIMON",
      "QUESO",
      "JAMON",
      "YOGURT",
      "YOGUR",
      "MANTEQUILLA",
      "ARROZ",
      "FIDEO",
      "TALLARIN",
      "ACEITE",
      "AZUCAR",
      "HARINA",
      "CAFE ",
      "CEREAL",
      "AVENA",
      "GALLETA",
      "CHOCOLATE",
      "BEBIDA",
      "COCA COLA",
      "AGUA MINERAL",
      "JUGO",
      "CERVEZA",
      "VINO",
      "DETERGENTE",
      "LAVALOZAS",
      "CLORO",
      "SUAVIZANTE",
      "BOLSA BASURA",
    ],
  },
];

export function suggestItemCategory(
  description: string,
  fallbackCategory = "other",
): string {
  const norm = description
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase();
  for (const rule of ITEM_CATEGORY_RULES) {
    if (rule.keywords.some((kw) => norm.includes(kw))) {
      return rule.categoryKey;
    }
  }
  return fallbackCategory;
}

/**
 * Converts HTML email content into clean line-oriented plain text for deterministic receipt parsing.
 */
export function htmlToPlainLines(html: string): string[] {
  const cleaned = html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<(?:br|\/p|\/div|\/tr|\/li|\/h[1-6])\b[^>]*>/gi, "\n")
    .replace(/<\/t[dh]\b[^>]*>/gi, "   ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_m, dec: string) =>
      String.fromCharCode(Number.parseInt(dec, 10)),
    );

  return cleaned
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter((line) => line.length > 0);
}

const SUMMARY_LINE_RE =
  /\b(SUBTOTAL|TOTAL\s*A?\s*PAGAR|TOTAL\s*BOLETA|TOTAL\s*GENERAL|TOTAL\s*COMPRA|TOTAL\s*VENTA|TOTAL\s*NETO|MONTO\s*NETO|MONTO\s*TOTAL|MONTO\s*EXENTO|IVA\s*\d*%?|IMPUESTO|VUELTO|CAMBIO|PAGO\s*CON|TARJETA|CMR|DEBITO|CREDITO|EFECTIVO|DESCUENTO\s*TOTAL|AHORRO\s*TOTAL|TOTAL\s*DESCUENTO|TOTAL:|GRAN\s*TOTAL|AMOUNT\s*PAID)\b/i;

const NOISE_LINE_RE =
  /\b(R\.?U\.?T\.?|FOLIO|TIMBRE|RESOLUCION|SII|SUCURSAL|CAJA\s*N|BOLETA\s*ELECTRONICA|FECHA\s*EMISION|HORA|TELEFONO|WWW\.|HTTP|CODIGO\s*BARRA|CANTIDAD\s+DESCRIPCION|DETALLE\s+DE\s+LA\s+COMPRA)\b/i;

/**
 * Extracts sub-merchant / restaurant / seller name from delivery & marketplace receipts.
 */
export function extractSubMerchantDetail(
  subject: string,
  lines: readonly string[],
): string | null {
  const combined = [subject, ...lines.slice(0, 30)];
  const patterns = [
    /tu\s+pedido\s+(?:de|en)\s+([A-Za-z0-9ÁÉÍÓÚÑáéíóúñ&.'\-\s]{2,45})/i,
    /pedido\s+(?:a|de|en)\s+([A-Za-z0-9ÁÉÍÓÚÑáéíóúñ&.'\-\s]{2,45})/i,
    /thanks\s+for\s+ordering\s+from\s+([A-Za-z0-9ÁÉÍÓÚÑáéíóúñ&.'\-\s]{2,45})/i,
    /your\s+order\s+(?:with|from)\s+([A-Za-z0-9ÁÉÍÓÚÑáéíóúñ&.'\-\s]{2,45})/i,
    /vendido\s+por\s*:?\s*([A-Za-z0-9ÁÉÍÓÚÑáéíóúñ&.'\-\s]{2,45})/i,
  ];
  for (const line of combined) {
    for (const re of patterns) {
      const m = re.exec(line);
      if (m?.[1]) {
        const val = m[1]
          .replace(/\s*(?:fue|ha sido|está|esta|con|el|la|por)\b.*$/i, "")
          .trim();
        if (val.length >= 2) return val;
      }
    }
  }
  return null;
}

export interface ParsedReceiptResult {
  merchantDetail: string | null;
  items: ReceiptLineItem[];
  extractedSum: number;
  reconciledToTransaction: boolean;
}

/**
 * Deterministically parses itemized products & CLP amounts from Chilean boletas / order emails
 * and reconciles the item list against `expectedTotal` (never hallucinating arithmetic).
 */
export function parseReceiptContent(input: {
  subject: string;
  lines: readonly string[];
  expectedTotal: number;
  fallbackCategory: string;
}): ParsedReceiptResult {
  const merchantDetail = extractSubMerchantDetail(input.subject, input.lines);
  const rawItems: ReceiptLineItem[] = [];

  for (const line of input.lines) {
    if (line.length < 4 || line.length > 180) continue;
    if (SUMMARY_LINE_RE.test(line) || NOISE_LINE_RE.test(line)) continue;

    // Pattern 1: "2 x Pollo Teriyaki $ 18.990" or "1x Leche Colun 1L $1.290"
    const qtyPrefix =
      /^(\d{1,3})\s*[xX×]\s+(.+?)\s+\$?\s*(\d{1,3}(?:\.\d{3})+|\d{3,7})(?:\s*CLP)?$/.exec(
        line,
      );
    if (qtyPrefix) {
      const qty = Number.parseInt(qtyPrefix[1]!, 10);
      const desc = qtyPrefix[2]!.replace(/\s+\$?\s*\d{1,3}(?:\.\d{3})*\s*$/, "").trim();
      const amount = parseClpAmount(qtyPrefix[3]!);
      if (desc.length >= 2 && amount > 0 && amount <= input.expectedTotal) {
        rawItems.push({
          description: desc,
          quantity: qty,
          amount,
          suggestedCategoryKey: suggestItemCategory(desc, input.fallbackCategory),
        });
        continue;
      }
    }

    // Pattern 2: "PRODUCTO DESCRIPCION   $ 12.990" or "LECHE ENTERA 1L   2   1.190   2.380"
    const trailingAmt =
      /^([A-Za-zÁÉÍÓÚÑáéíóúñ][A-Za-z0-9ÁÉÍÓÚÑáéíóúñ.,/%()\- ]{2,80}?)\s+(?:\$\s*)?(\d{1,3}(?:\.\d{3})+)(?:\s*CLP)?$/.exec(
        line,
      );
    if (trailingAmt) {
      let desc = trailingAmt[1]!.trim();
      const amount = parseClpAmount(trailingAmt[2]!);
      // Strip trailing "qty unitPrice" columns if present (e.g. "LECHE 1L 2 1.190")
      const colsMatch = /^(.+?)\s+(\d{1,3})\s+\$?\s*(\d{1,3}(?:\.\d{3})*)$/.exec(desc);
      let quantity = 1;
      if (colsMatch) {
        desc = colsMatch[1]!.trim();
        quantity = Number.parseInt(colsMatch[2]!, 10);
      }
      if (
        desc.length >= 3 &&
        !/^total$/i.test(desc) &&
        amount >= 100 &&
        amount <= input.expectedTotal
      ) {
        rawItems.push({
          description: desc,
          quantity,
          amount,
          suggestedCategoryKey: suggestItemCategory(desc, input.fallbackCategory),
        });
      }
    }
  }

  // Deduplicate exact repeated total-echo rows if sum wildly exceeds expectedTotal
  let items = rawItems;
  let sum = items.reduce((acc, it) => acc + it.amount, 0);

  if (items.length > 0 && sum > input.expectedTotal * 1.35) {
    // Likely captured both unit prices and subtotals or noisy HTML duplicates;
    // try keeping only items that fit up to expectedTotal cleanly
    const pruned: ReceiptLineItem[] = [];
    let running = 0;
    for (const it of items) {
      if (running + it.amount <= input.expectedTotal) {
        pruned.push(it);
        running += it.amount;
      }
    }
    if (pruned.length > 0 && running >= input.expectedTotal * 0.5) {
      items = pruned;
      sum = running;
    } else {
      // Better to return empty itemized list + merchantDetail than noisy wrong items
      items = [];
      sum = 0;
    }
  }

  // Reconcile minor difference (delivery fee, tip, bag, discount) deterministically
  const reconciled = items.length > 0 && sum === input.expectedTotal;
  if (items.length > 0 && sum < input.expectedTotal) {
    const diff = input.expectedTotal - sum;
    items.push({
      description: "Envío / Propina / Otros (diferencia)",
      quantity: 1,
      amount: diff,
      suggestedCategoryKey:
        input.fallbackCategory === "delivery" ? "delivery" : input.fallbackCategory,
    });
    sum = input.expectedTotal;
  } else if (items.length > 0 && sum > input.expectedTotal) {
    // Small checkout discount / coupon: reduce proportionally or trim last item so sum === expectedTotal
    const discount = sum - input.expectedTotal;
    const largestIdx = items.reduce(
      (bestIdx, it, idx) => (it.amount > items[bestIdx]!.amount ? idx : bestIdx),
      0,
    );
    if (items[largestIdx]!.amount > discount) {
      items[largestIdx] = {
        ...items[largestIdx]!,
        description: `${items[largestIdx]!.description} (con desc.)`,
        amount: items[largestIdx]!.amount - discount,
      };
      sum = input.expectedTotal;
    }
  }

  return {
    merchantDetail,
    items,
    extractedSum: sum,
    reconciledToTransaction: reconciled || (items.length > 0 && sum === input.expectedTotal),
  };
}

function addDaysIso(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function findTextBodyPart(
  structure: MessageStructureObject | undefined,
  preferred: "text/html" | "text/plain",
): string | undefined {
  if (!structure) return undefined;
  let found: string | undefined;
  const visit = (node: MessageStructureObject) => {
    if (found) return;
    if (node.childNodes && node.childNodes.length > 0) {
      for (const child of node.childNodes) visit(child);
      return;
    }
    if ((node.type ?? "").toLowerCase() === preferred) {
      found = node.part ?? "1";
    }
  };
  visit(structure);
  return found;
}

async function streamToBuffer(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
  }
  return Buffer.concat(chunks);
}

export interface FoundReceiptMatch {
  transaction: TransactionRecord;
  emailMessageId: string;
  subject: string;
  sender: string;
  emailDate: string | null;
  merchantDetail: string | null;
  items: ReceiptLineItem[];
  savedPdfPath: string | null;
  confidence: "high" | "medium";
  matchedByAmount: boolean;
}

/**
 * Searches the user's connected Gmail read-only to find matching electronic receipts / boletas
 * for broad multi-category transactions (Falabella, Lider, Jumbo, Uber Eats, PedidosYa, etc.).
 */
export class ImapReceiptFinder {
  private readonly config: EmailSyncConfig;
  private client: ImapFlow | null = null;
  private mailbox = "INBOX";
  private isGmail = false;

  constructor(config: EmailSyncConfig) {
    this.config = config;
  }

  async connect(): Promise<void> {
    if (!this.config.pass) {
      throw new Error("No email password configured. Run `tranki email setup`.");
    }
    this.client = new ImapFlow({
      host: this.config.host,
      port: this.config.port,
      secure: this.config.secure,
      auth: { user: this.config.user, pass: this.config.pass },
      logger: false,
    });
    await this.client.connect();
    this.isGmail =
      this.config.host.toLowerCase().includes("gmail.com") ||
      this.client.capabilities.has("X-GM-EXT-1");
    if (this.config.mailbox) {
      this.mailbox = this.config.mailbox;
    } else if (this.isGmail) {
      const boxes = await this.client.list();
      const all = boxes.find((b) => b.specialUse === "\\All");
      this.mailbox = all?.path ?? "INBOX";
    }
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

  async findReceiptForTransaction(
    tx: TransactionRecord,
    pdfPasswords: readonly string[] = [],
  ): Promise<FoundReceiptMatch | undefined> {
    if (!this.client) throw new Error("Receipt finder not connected.");
    const profile = matchBroadMerchant(tx);
    const merchantKeyword = profile
      ? profile.gmailTerms[0]!
      : `"${tx.normalizedMerchant.split(" ").slice(0, 2).join(" ")}"`;
    const fallbackCategory = profile?.defaultCategory ?? tx.categoryKey ?? "other";

    const afterDate = addDaysIso(tx.occurredOn, -3).replace(/-/g, "/");
    const beforeDate = addDaysIso(tx.occurredOn, 5).replace(/-/g, "/");
    const clpDotted = formatClp(tx.amount, "es").replace(/^\$/, ""); // e.g. "45.990"
    const clpPlain = String(tx.amount); // e.g. "45990"

    const lock = await this.client.getMailboxLock(this.mailbox, { readOnly: true });
    try {
      let uids: number[] = [];
      let matchedByAmount = false;

      if (this.isGmail) {
        // Attempt 1: exact amount + merchant + date window
        const exactQuery = `${merchantKeyword} ("${clpDotted}" OR "${clpPlain}") after:${afterDate} before:${beforeDate} -in:trash -in:spam -filename:ECBF_CC -"Estado de Cuenta CMR"`;
        const res1 = await this.client.search({ gmraw: exactQuery }, { uid: true });
        if (Array.isArray(res1) && res1.length > 0) {
          uids = res1.slice(-5);
          matchedByAmount = true;
        } else {
          // Attempt 2: tighter date window + merchant + receipt keywords (handles post-delivery tips)
          const tightAfter = addDaysIso(tx.occurredOn, -1).replace(/-/g, "/");
          const tightBefore = addDaysIso(tx.occurredOn, 3).replace(/-/g, "/");
          const receiptTerms = profile?.gmailTerms[1] ?? "(boleta OR pedido OR compra OR recibo OR factura)";
          const broadQuery = `${merchantKeyword} ${receiptTerms} after:${tightAfter} before:${tightBefore} -in:trash -in:spam -filename:ECBF_CC -"Estado de Cuenta CMR"`;
          const res2 = await this.client.search({ gmraw: broadQuery }, { uid: true });
          if (Array.isArray(res2) && res2.length > 0) {
            uids = res2.slice(-5);
          }
        }
      } else {
        const res = await this.client.search(
          {
            since: new Date(`${addDaysIso(tx.occurredOn, -2)}T00:00:00Z`),
            before: new Date(`${addDaysIso(tx.occurredOn, 4)}T00:00:00Z`),
          },
          { uid: true },
        );
        uids = Array.isArray(res) ? res.slice(-10) : [];
      }

      if (uids.length === 0) return undefined;

      let best: { score: number; match: FoundReceiptMatch } | undefined;

      for await (const msg of this.client.fetch(
        uids,
        { uid: true, envelope: true, bodyStructure: true, internalDate: true },
        { uid: true },
      )) {
        const subject = msg.envelope?.subject ?? "";
        const sender = msg.envelope?.from?.[0]?.address ?? "";
        const messageId =
          msg.envelope?.messageId?.trim() || `imap-uid:${this.mailbox}:${msg.uid}`;
        const rawDate = msg.envelope?.date ?? msg.internalDate;
        const dObj = rawDate instanceof Date ? rawDate : rawDate ? new Date(rawDate) : null;
        const emailDate =
          dObj && !Number.isNaN(dObj.getTime()) ? dObj.toISOString().slice(0, 10) : null;

        const lines: string[] = [];
        let savedPdfPath: string | null = null;

        // 1. Extract text from attached boleta PDF if present
        const pdfParts = extractPdfPartsFromBodyStructure(msg.bodyStructure);
        for (const part of pdfParts.slice(0, 2)) {
          try {
            const dl = await this.client.download(String(msg.uid), part.partId, {
              uid: true,
            });
            if (!dl?.content) continue;
            const buf = await streamToBuffer(dl.content);
            const bytes = new Uint8Array(buf);
            const doc = await extractPdfDocument(bytes, { passwords: pdfPasswords });
            lines.push(
              ...doc.fullText
                .split(/\r?\n/)
                .map((l) => l.trim())
                .filter((l) => l.length > 0),
            );
            const receiptsDir = join(this.config.statementsDir, "receipts");
            mkdirSync(receiptsDir, { recursive: true });
            const outName = `${emailDate ?? tx.occurredOn}_${sha256Hex(bytes).slice(0, 6)}_${sanitizeAttachmentFilename(part.filename)}`;
            savedPdfPath = join(receiptsDir, outName);
            writeFileSync(savedPdfPath, bytes);
          } catch {
            // Fall back to email HTML/text body if PDF fails
          }
        }

        // 2. Also extract HTML or plain text email body
        const htmlPart = findTextBodyPart(msg.bodyStructure, "text/html");
        const plainPart = findTextBodyPart(msg.bodyStructure, "text/plain");
        const bodyPart = htmlPart ?? plainPart;
        if (bodyPart) {
          try {
            const dl = await this.client.download(String(msg.uid), bodyPart, {
              uid: true,
            });
            if (dl?.content) {
              const rawStr = (await streamToBuffer(dl.content)).toString("utf8");
              lines.push(
                ...(htmlPart
                  ? htmlToPlainLines(rawStr)
                  : rawStr.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)),
              );
            }
          } catch {
            // ignore body read error
          }
        }

        const fullBlob = `${subject}\n${lines.join("\n")}`;
        const hasExactAmount =
          fullBlob.includes(clpDotted) || fullBlob.includes(clpPlain);

        const parsed = parseReceiptContent({
          subject,
          lines,
          expectedTotal: tx.amount,
          fallbackCategory,
        });

        let score = 0;
        if (hasExactAmount) score += 50;
        if (parsed.reconciledToTransaction) score += 30;
        if (parsed.items.length > 0) score += 15;
        if (parsed.merchantDetail) score += 10;
        if (/boleta|pedido|compra|recibo|factura|order|receipt/i.test(subject)) {
          score += 15;
        }
        if (emailDate === tx.occurredOn) score += 10;

        if (!best || score > best.score) {
          best = {
            score,
            match: {
              transaction: tx,
              emailMessageId: messageId,
              subject,
              sender,
              emailDate,
              merchantDetail: parsed.merchantDetail,
              items: parsed.items,
              savedPdfPath,
              confidence: hasExactAmount || parsed.reconciledToTransaction ? "high" : "medium",
              matchedByAmount: hasExactAmount || matchedByAmount,
            },
          };
        }
      }

      return best && best.score >= 25 ? best.match : undefined;
    } finally {
      lock.release();
    }
  }
}
