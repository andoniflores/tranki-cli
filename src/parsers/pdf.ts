import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";

export interface PdfTextItem {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fontName?: string;
}

export interface PdfRow {
  y: number;
  items: PdfTextItem[];
}

export interface PdfPageContent {
  pageNumber: number;
  width: number;
  height: number;
  items: PdfTextItem[];
}

export interface PdfDocumentContent {
  numPages: number;
  pages: PdfPageContent[];
  fullText: string;
}

export interface ExtractPdfOptions {
  password?: string;
  passwords?: readonly string[];
}

export class PdfPasswordRequiredError extends Error {
  constructor(message = "PDF is password-protected and requires a password") {
    super(message);
    this.name = "PdfPasswordRequiredError";
  }
}

export class PdfIncorrectPasswordError extends Error {
  constructor(message = "Provided PDF password did not unlock the document") {
    super(message);
    this.name = "PdfIncorrectPasswordError";
  }
}

function roundCoord(value: number): number {
  return Math.round(value * 10) / 10;
}

function isTextItem(
  item: unknown,
): item is {
  str: string;
  transform: number[];
  width?: number;
  height?: number;
  fontName?: string;
} {
  return (
    typeof item === "object" &&
    item !== null &&
    "str" in item &&
    "transform" in item &&
    typeof (item as { str: unknown }).str === "string" &&
    Array.isArray((item as { transform: unknown }).transform)
  );
}

/**
 * Extracts raw positioned text items from a PDF buffer using pdfjs-dist.
 * Supports unencrypted and password-protected PDFs.
 */
export async function extractPdfDocument(
  bytes: Uint8Array,
  options: ExtractPdfOptions = {},
): Promise<PdfDocumentContent> {
  const candidates: string[] = [];
  if (options.password !== undefined && options.password.length > 0) {
    candidates.push(options.password);
  }
  if (options.passwords) {
    for (const candidate of options.passwords) {
      if (candidate.length > 0 && !candidates.includes(candidate)) {
        candidates.push(candidate);
      }
    }
  }

  const attempts: Array<string | undefined> = [undefined, ...candidates];
  let openedTask: ReturnType<typeof pdfjs.getDocument> | undefined;
  let doc: Awaited<ReturnType<typeof pdfjs.getDocument>["promise"]> | undefined;
  let lastPasswordErrorCode: number | undefined;

  for (const password of attempts) {
    const dataCopy = new Uint8Array(bytes);
    const task = pdfjs.getDocument({
      data: dataCopy,
      ...(password !== undefined ? { password } : {}),
      verbosity: 0,
    });

    try {
      doc = await task.promise;
      openedTask = task;
      break;
    } catch (err: unknown) {
      await task.destroy().catch(() => {});
      if (
        typeof err === "object" &&
        err !== null &&
        "name" in err &&
        (err as { name: unknown }).name === "PasswordException"
      ) {
        lastPasswordErrorCode =
          "code" in err && typeof (err as { code: unknown }).code === "number"
            ? (err as { code: number }).code
            : pdfjs.PasswordResponses.NEED_PASSWORD;
        continue;
      }
      throw err;
    }
  }

  if (!doc || !openedTask) {
    if (
      candidates.length === 0 ||
      lastPasswordErrorCode === pdfjs.PasswordResponses.NEED_PASSWORD
    ) {
      throw new PdfPasswordRequiredError();
    }
    throw new PdfIncorrectPasswordError();
  }

  try {
    const pages: PdfPageContent[] = [];
    const pageTexts: string[] = [];

    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber++) {
      const page = await doc.getPage(pageNumber);
      const viewport = page.getViewport({ scale: 1 });
      const textContent = await page.getTextContent();

      const items: PdfTextItem[] = [];
      for (const rawItem of textContent.items) {
        if (!isTextItem(rawItem)) continue;
        if (rawItem.str.trim().length === 0) continue;

        const x = rawItem.transform[4] ?? 0;
        const y = rawItem.transform[5] ?? 0;
        items.push({
          str: rawItem.str,
          x: roundCoord(x),
          y: roundCoord(y),
          width: roundCoord(rawItem.width ?? 0),
          height: roundCoord(rawItem.height ?? 0),
          ...(rawItem.fontName ? { fontName: rawItem.fontName } : {}),
        });
      }

      const rows = groupItemsIntoRows(items);
      pageTexts.push(rows.map((row) => joinRowItems(row.items)).join("\n"));

      pages.push({
        pageNumber,
        width: roundCoord(viewport.width),
        height: roundCoord(viewport.height),
        items,
      });
    }

    return {
      numPages: doc.numPages,
      pages,
      fullText: pageTexts.join("\n\n"),
    };
  } finally {
    await openedTask.destroy().catch(() => {});
  }
}

export function groupItemsIntoRows(
  items: readonly PdfTextItem[],
  yTolerance = 2.5,
): PdfRow[] {
  const sorted = [...items].sort((a, b) => {
    if (Math.abs(a.y - b.y) > yTolerance) {
      return b.y - a.y;
    }
    return a.x - b.x;
  });

  const rows: PdfRow[] = [];
  for (const item of sorted) {
    const lastRow = rows[rows.length - 1];
    if (lastRow && Math.abs(lastRow.y - item.y) <= yTolerance) {
      lastRow.items.push(item);
    } else {
      rows.push({ y: item.y, items: [item] });
    }
  }

  for (const row of rows) {
    row.items.sort((a, b) => a.x - b.x);
  }

  return rows;
}

export function joinRowItems(items: readonly PdfTextItem[]): string {
  const sorted = [...items].sort((a, b) => a.x - b.x);
  let out = "";
  let prev: PdfTextItem | undefined;

  for (const item of sorted) {
    if (prev) {
      const gap = item.x - (prev.x + prev.width);
      const needsSpace =
        gap > 1.5 && !out.endsWith(" ") && !item.str.startsWith(" ");
      if (needsSpace) {
        out += " ";
      }
    }
    out += item.str;
    prev = item;
  }

  return out.replace(/\s+/g, " ").trim();
}

export function joinItemsInXRange(
  items: readonly PdfTextItem[],
  minX: number,
  maxX: number,
): string {
  const filtered = items.filter((item) => item.x >= minX && item.x < maxX);
  return joinRowItems(filtered);
}
