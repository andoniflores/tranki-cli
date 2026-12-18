import { parseChileanDate, parseClpAmount } from "../core/chilean.js";
import type { ParsedStatement, ParsedTransaction } from "../core/types.js";
import {
  extractInstallmentInfo,
  normalizeMerchantDescription,
} from "./normalize.js";
import {
  groupItemsIntoRows,
  joinItemsInXRange,
  joinRowItems,
  type PdfRow,
  type PdfTextItem,
} from "./pdf.js";
import {
  StatementFormatError,
  type StatementInput,
  type StatementSource,
} from "./statement-source.js";

const DATE_RE = /^\d{2}\/\d{2}\/\d{4}$/;
const DATE_IN_LINE_RE = /\b\d{2}\/\d{2}\/\d{4}\b/;
const PERIOD_RE =
  /FECHA\s+DESDE\s*:\s*(\d{2}\/\d{2}\/\d{4})\s+HASTA\s*:\s*(\d{2}\/\d{2}\/\d{4})/i;
const PAGE_NUMBER_RE = /^PAGINA\s+\d+\s*(?:DE|\/)\s*\d+$/;

const REQUIRED_HEADER_LABELS = [
  "FECHA",
  "OFICINA",
  "DOCUMENTO",
  "DESCRIPCION",
  "CARGO",
  "ABONO",
  "SALDO",
] as const;

function normalizeForMatch(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase();
}

function extractRowTokens(
  items: readonly PdfTextItem[],
): Array<{ x: number; text: string }> {
  const sorted = [...items].sort((a, b) => a.x - b.x);
  const tokens: Array<{ x: number; text: string; endX: number }> = [];

  for (const item of sorted) {
    const prev = tokens[tokens.length - 1];
    const gap = prev ? item.x - prev.endX : Infinity;
    if (prev && gap <= 1.5) {
      prev.text += item.str;
      prev.endX = Math.max(prev.endX, item.x + item.width);
    } else {
      tokens.push({
        x: item.x,
        text: item.str,
        endX: item.x + item.width,
      });
    }
  }

  return tokens.map(({ x, text }) => ({
    x,
    text: normalizeForMatch(text).replace(/\s+/g, " ").trim(),
  }));
}

function findHeaderColumnX(
  tokens: ReadonlyArray<{ x: number; text: string }>,
  label: string,
): number | undefined {
  const wordRe = new RegExp(`\\b${label}\\b`);
  const match = tokens.find((token) => wordRe.test(token.text));
  return match?.x;
}

interface PendingCcRow {
  y: number;
  rawDate: string;
  docNumber: string;
  descriptionParts: Array<{ y: number; text: string }>;
  cargo: number;
  abono: number;
  saldo: number;
}

/**
 * Deterministic PDF parser for Banco Falabella Cuenta Corriente statements
 * ("ECBF_CC_*.pdf" cartolas).
 */
export class BancoFalabellaCcPdfSource implements StatementSource {
  readonly id = "banco-falabella-cc-pdf" as const;

  canParse(input: StatementInput): boolean {
    if (!input.pdf) return false;
    const norm = normalizeForMatch(input.textContent);
    return (
      norm.includes("RESUMEN DE SALDOS") &&
      norm.includes("MOVIMIENTOS") &&
      (norm.includes("CARTOLA N") ||
        norm.includes("NUMERO DE CUENTA") ||
        norm.includes("BANCOFALABELLA"))
    );
  }

  parse(input: StatementInput): ParsedStatement {
    if (!input.pdf) {
      throw new StatementFormatError(
        this.id,
        input.filename,
        "requires extracted PDF content",
      );
    }

    let periodStart: string | undefined;
    let periodEnd: string | undefined;
    let openingBalance: number | undefined;
    let closingBalance: number | undefined;
    let movementsHeaderCount = 0;

    const allPendingRows: PendingCcRow[] = [];

    for (const page of input.pdf.pages) {
      const rows = groupItemsIntoRows(page.items, 2.5);
      let expectSummaryBalancesNext = false;
      let inMovementsTable = false;

      const pageTxRows: PendingCcRow[] = [];
      const pageOrphanDescriptions: Array<{ y: number; text: string }> = [];

      for (const row of rows) {
        const fullLine = joinRowItems(row.items);
        const normLine = normalizeForMatch(fullLine);

        if (!periodStart || !periodEnd) {
          const periodMatch = PERIOD_RE.exec(normLine);
          if (periodMatch) {
            try {
              periodStart = parseChileanDate(periodMatch[1]!);
              periodEnd = parseChileanDate(periodMatch[2]!);
            } catch (err) {
              const message = err instanceof Error ? err.message : String(err);
              throw new StatementFormatError(
                this.id,
                input.filename,
                `Invalid header period on page ${page.pageNumber}: ${message}`,
              );
            }
            continue;
          }
        }

        if (
          normLine.includes("SALDO INICIAL") &&
          normLine.includes("SALDO FINAL")
        ) {
          expectSummaryBalancesNext = true;
          continue;
        }

        if (expectSummaryBalancesNext) {
          expectSummaryBalancesNext = false;
          const rawOpening = joinItemsInXRange(row.items, 20, 175);
          const rawClosing = joinItemsInXRange(row.items, 175, 330);
          if (rawOpening && rawClosing) {
            try {
              openingBalance = parseClpAmount(rawOpening);
              closingBalance = parseClpAmount(rawClosing);
            } catch (err) {
              const message = err instanceof Error ? err.message : String(err);
              throw new StatementFormatError(
                this.id,
                input.filename,
                `Failed to parse summary balances on page ${page.pageNumber}: ${message}`,
              );
            }
          }
          continue;
        }

        if (
          normLine.includes("FECHA") &&
          normLine.includes("CARGO") &&
          normLine.includes("ABONO") &&
          normLine.includes("SALDO")
        ) {
          this.validateMovementsHeader(
            row,
            normLine,
            page.pageNumber,
            input.filename,
          );
          movementsHeaderCount += 1;
          inMovementsTable = true;
          continue;
        }

        if (
          inMovementsTable &&
          (normLine.startsWith("CONSIDERAMOS APROBADO ESTE ESTADO DE CUENTA") ||
            normLine.startsWith("INFORMESE SOBRE LA GARANTIA ESTATAL") ||
            PAGE_NUMBER_RE.test(normLine))
        ) {
          inMovementsTable = false;
          continue;
        }

        if (!inMovementsTable) {
          continue;
        }

        const parsed = this.parseMovementRow(
          row,
          fullLine,
          page.pageNumber,
          input.filename,
        );
        if (parsed.kind === "tx") {
          pageTxRows.push(parsed.row);
        } else if (parsed.kind === "orphan-description") {
          pageOrphanDescriptions.push({ y: row.y, text: parsed.text });
        }
      }

      for (const orphan of pageOrphanDescriptions) {
        let bestRow: PendingCcRow | undefined;
        let bestDist = Infinity;

        for (const txRow of pageTxRows) {
          const dist = Math.abs(txRow.y - orphan.y);
          if (dist <= 7 && dist < bestDist) {
            bestDist = dist;
            bestRow = txRow;
          }
        }

        if (!bestRow) {
          throw new StatementFormatError(
            this.id,
            input.filename,
            `Unattached description line "${orphan.text}" at y=${orphan.y} on page ${page.pageNumber} (no transaction row within 7pt)`,
          );
        }

        bestRow.descriptionParts.push(orphan);
      }

      allPendingRows.push(...pageTxRows);
    }

    if (
      periodStart === undefined ||
      periodEnd === undefined ||
      openingBalance === undefined ||
      closingBalance === undefined
    ) {
      throw new StatementFormatError(
        this.id,
        input.filename,
        `Missing required Banco Falabella Cuenta Corriente header fields (periodStart=${String(periodStart)}, periodEnd=${String(periodEnd)}, openingBalance=${String(openingBalance)}, closingBalance=${String(closingBalance)})`,
      );
    }

    if (periodStart > periodEnd) {
      throw new StatementFormatError(
        this.id,
        input.filename,
        `Invalid statement period: periodStart (${periodStart}) is after periodEnd (${periodEnd})`,
      );
    }

    if (movementsHeaderCount === 0) {
      throw new StatementFormatError(
        this.id,
        input.filename,
        "Missing MOVIMIENTOS table header (Fecha, Oficina, N° Documento, Descripción, Cargo, Abono, Saldo)",
      );
    }

    const transactions: ParsedTransaction[] = [];
    let runningBalance = openingBalance;

    for (const row of allPendingRows) {
      row.descriptionParts.sort((a, b) => b.y - a.y);
      const rawDescription = row.descriptionParts
        .map((part) => part.text)
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();

      if (!rawDescription) {
        throw new StatementFormatError(
          this.id,
          input.filename,
          `Missing transaction description for ${row.rawDate}`,
        );
      }

      let occurredOn: string;
      try {
        occurredOn = parseChileanDate(row.rawDate);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        throw new StatementFormatError(
          this.id,
          input.filename,
          `Invalid transaction date "${row.rawDate}": ${message}`,
        );
      }

      if (occurredOn < periodStart || occurredOn > periodEnd) {
        throw new StatementFormatError(
          this.id,
          input.filename,
          `Transaction date ${occurredOn} ("${rawDescription}") falls outside statement period [${periodStart}, ${periodEnd}]`,
        );
      }

      const hasCargo = row.cargo > 0;
      const hasAbono = row.abono > 0;
      if (hasCargo === hasAbono) {
        throw new StatementFormatError(
          this.id,
          input.filename,
          hasCargo
            ? `Transaction row has both Cargo (${row.cargo}) and Abono (${row.abono}) on ${row.rawDate}`
            : `Transaction row has neither Cargo nor Abono (both 0) on ${row.rawDate}`,
        );
      }

      const direction = hasAbono ? "credit" : "debit";
      const amount = hasAbono ? row.abono : row.cargo;
      runningBalance =
        direction === "credit"
          ? runningBalance + amount
          : runningBalance - amount;

      if (runningBalance !== row.saldo) {
        throw new StatementFormatError(
          this.id,
          input.filename,
          `Running balance mismatch on ${row.rawDate} ("${rawDescription}"): expected ${runningBalance}, statement shows ${row.saldo}`,
        );
      }

      const installment = extractInstallmentInfo(rawDescription);
      const externalReference =
        row.docNumber && row.docNumber !== "0" ? row.docNumber : undefined;

      transactions.push({
        occurredOn,
        rawDescription,
        normalizedMerchant: normalizeMerchantDescription(rawDescription),
        direction,
        amount,
        currency: "CLP",
        ...(installment ? { installment } : {}),
        ...(externalReference ? { externalReference } : {}),
      });
    }

    return {
      sourceId: this.id,
      periodStart,
      periodEnd,
      currency: "CLP",
      openingBalance,
      closingBalance,
      transactions,
    };
  }

  private validateMovementsHeader(
    row: PdfRow,
    normLine: string,
    pageNumber: number,
    filename: string,
  ): void {
    const missingLabels = REQUIRED_HEADER_LABELS.filter(
      (label) => !normLine.includes(label),
    );
    if (missingLabels.length > 0) {
      throw new StatementFormatError(
        this.id,
        filename,
        `Movements table header on page ${pageNumber} is missing expected column(s): ${missingLabels.join(", ")}`,
      );
    }

    const tokens = extractRowTokens(row.items);
    const fechaX = findHeaderColumnX(tokens, "FECHA");
    const cargoX = findHeaderColumnX(tokens, "CARGO");
    const abonoX = findHeaderColumnX(tokens, "ABONO");
    const saldoX = findHeaderColumnX(tokens, "SALDO");

    if (fechaX === undefined || fechaX < 0 || fechaX >= 70) {
      throw new StatementFormatError(
        this.id,
        filename,
        `Movements table header column "Fecha" drifted on page ${pageNumber} (x=${String(fechaX)}, expected < 70)`,
      );
    }
    if (cargoX === undefined || cargoX < 370 || cargoX >= 440) {
      throw new StatementFormatError(
        this.id,
        filename,
        `Movements table header column "Cargo" drifted on page ${pageNumber} (x=${String(cargoX)}, expected [370, 440))`,
      );
    }
    if (abonoX === undefined || abonoX < 440 || abonoX >= 515) {
      throw new StatementFormatError(
        this.id,
        filename,
        `Movements table header column "Abono" drifted on page ${pageNumber} (x=${String(abonoX)}, expected [440, 515))`,
      );
    }
    if (saldoX === undefined || saldoX < 515) {
      throw new StatementFormatError(
        this.id,
        filename,
        `Movements table header column "Saldo" drifted on page ${pageNumber} (x=${String(saldoX)}, expected >= 515)`,
      );
    }
  }

  private parseMovementRow(
    row: PdfRow,
    fullLine: string,
    pageNumber: number,
    filename: string,
  ):
    | { kind: "tx"; row: PendingCcRow }
    | { kind: "orphan-description"; text: string }
    | { kind: "ignore" } {
    const rawDate = joinItemsInXRange(row.items, 20, 70);
    const rawDocNumber = joinItemsInXRange(row.items, 150, 220);
    const rawDescription = joinItemsInXRange(row.items, 220, 385);
    const rawCargo = joinItemsInXRange(row.items, 385, 455);
    const rawAbono = joinItemsInXRange(row.items, 455, 525);
    const rawSaldo = joinItemsInXRange(row.items, 525, 620);

    if (DATE_RE.test(rawDate) && rawCargo && rawAbono && rawSaldo) {
      let cargo: number;
      let abono: number;
      let saldo: number;
      try {
        cargo = Math.abs(parseClpAmount(rawCargo));
        abono = Math.abs(parseClpAmount(rawAbono));
        saldo = parseClpAmount(rawSaldo);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        throw new StatementFormatError(
          this.id,
          filename,
          `Failed to parse amounts on movement row (${rawDate}, page ${pageNumber}, y=${row.y}): ${message}`,
        );
      }

      return {
        kind: "tx",
        row: {
          y: row.y,
          rawDate,
          docNumber: rawDocNumber,
          descriptionParts: rawDescription
            ? [{ y: row.y, text: rawDescription }]
            : [],
          cargo,
          abono,
          saldo,
        },
      };
    }

    if (DATE_IN_LINE_RE.test(fullLine)) {
      throw new StatementFormatError(
        this.id,
        filename,
        `Unparseable dated row inside movements table on page ${pageNumber} (y=${row.y}): "${fullLine}"`,
      );
    }

    if (!rawDate && !rawCargo && !rawAbono && !rawSaldo && rawDescription) {
      return { kind: "orphan-description", text: rawDescription };
    }

    return { kind: "ignore" };
  }
}
