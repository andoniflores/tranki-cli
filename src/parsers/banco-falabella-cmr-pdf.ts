import { parseChileanDate, parseClpAmount } from "../core/chilean.js";
import type {
  CardholderRole,
  ParsedCardholder,
  ParsedStatement,
  ParsedTransaction,
} from "../core/types.js";
import {
  extractInstallmentInfo,
  normalizeMerchantDescription,
} from "./normalize.js";
import {
  groupItemsIntoRows,
  joinItemsInXRange,
  joinRowItems,
  type PdfRow,
} from "./pdf.js";
import {
  StatementFormatError,
  type StatementInput,
  type StatementSource,
} from "./statement-source.js";

type CmrSection = "none" | "2.1" | "2.2" | "2.3" | "post-detail";

const DATE_RE = /^\d{2}\/\d{2}\/\d{4}$/;
const ANY_DATE_RE = /(?<!\d)\d{2}\/\d{2}\/\d{4}(?!\d)/;
const INSTALLMENT_RE = /^\d{1,2}\/\d{1,2}$/;
const CARDHOLDER_CODE_RE = /^[A-Z]\d*$/;
const CARDHOLDER_LEGEND_RE =
  /^(?:\(\d+\)\s*)?([A-Z]\d*)\s*:\s*(Titular|Adicional)\s*:\s*([^|]+)\|(.+)$/i;

interface VisualToken {
  text: string;
  norm: string;
  x: number;
  endX: number;
}

function normalizeForMatch(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toUpperCase();
}

function coalesceRowTokens(
  items: readonly PdfRow["items"][number][],
): VisualToken[] {
  const sorted = [...items].sort((a, b) => a.x - b.x);
  const tokens: VisualToken[] = [];

  for (const item of sorted) {
    const prev = tokens[tokens.length - 1];
    if (prev) {
      const gap = item.x - prev.endX;
      const isDistinctTitleWord =
        /[a-z\u00e0-\u00ff]$/.test(prev.text) &&
        /^[A-Z\u00c0-\u00df]/.test(item.str);
      if (!isDistinctTitleWord && gap >= -1 && gap <= 1.5) {
        prev.text += item.str;
        prev.norm = normalizeForMatch(prev.text);
        prev.endX = Math.max(prev.endX, item.x + item.width);
        continue;
      }
    }
    if (item.str.trim().length === 0) continue;
    tokens.push({
      text: item.str,
      norm: normalizeForMatch(item.str),
      x: item.x,
      endX: item.x + item.width,
    });
  }

  return tokens;
}

function isStatementMetadataRow(normLine: string): boolean {
  return (
    normLine.includes("FECHA FACTURACION ESTADO DE CUENTA") ||
    normLine.includes("PERIODO FACTURADO") ||
    normLine.includes("PAGAR HASTA") ||
    normLine.includes("MONTO TOTAL FACTURADO A PAGAR") ||
    normLine.includes("MONTO MINIMO A PAGAR") ||
    normLine.includes("MONTO FACTURADO O A PAGAR PERIODO ANTERIOR") ||
    normLine.includes("FECHA VENCIMIENTO") ||
    normLine.includes("FECHA DE VENCIMIENTO") ||
    normLine.includes("FECHA EMISION") ||
    normLine.includes("FECHA DE EMISION")
  );
}

/**
 * Deterministic PDF parser for Banco Falabella Tarjeta CMR statements
 * ("Estado de Cuenta CMR").
 */
export class BancoFalabellaCmrPdfSource implements StatementSource {
  readonly id = "banco-falabella-cmr-pdf" as const;

  canParse(input: StatementInput): boolean {
    if (!input.pdf) return false;
    const norm = normalizeForMatch(input.textContent);
    const hasCmrSignature =
      norm.includes("ESTADO DE CUENTA") &&
      (norm.includes("MONTO TOTAL FACTURADO A PAGAR") ||
        norm.includes("CUPON DE PAGO")) &&
      (norm.includes("BANCOFALABELLA") ||
        norm.includes("FALABELLA") ||
        norm.includes("CMR"));
    const isCheckingCartola =
      norm.includes("RESUMEN DE SALDOS") && norm.includes("CARTOLA N");
    return hasCmrSignature && !isCheckingCartola;
  }

  parse(input: StatementInput): ParsedStatement {
    if (!input.pdf) {
      throw new StatementFormatError(
        this.id,
        input.filename,
        "BancoFalabellaCmrPdfSource requires extracted PDF content",
      );
    }

    let billingDate: string | undefined;
    let periodStart: string | undefined;
    let periodEnd: string | undefined;
    let dueDate: string | undefined;
    let billedTotal: number | undefined;
    let minimumPayment: number | undefined;
    let previousBilled: number | undefined;

    let seenSection21 = false;
    let seenSectionIII = false;

    const transactions: ParsedTransaction[] = [];
    const cardholdersByCode = new Map<string, ParsedCardholder>();
    const legendCodes = new Set<string>();
    const transactionCardholderCodes = new Set<string>();
    let section: CmrSection = "none";

    for (const page of input.pdf.pages) {
      const rows = groupItemsIntoRows(page.items, 2.5);

      for (const row of rows) {
        const fullLine = joinRowItems(row.items);
        const normLine = normalizeForMatch(fullLine);

        if (!billingDate) {
          const billingMatch =
            /FECHA\s+FACTURACION\s+ESTADO\s+DE\s+CUENTA:\s*(\d{2}\/\d{2}\/\d{4})/i.exec(
              normLine,
            );
          if (billingMatch) {
            billingDate = this.parseDateStrict(
              billingMatch[1]!,
              "billingDate",
              input.filename,
            );
          }
        }

        if (!periodStart || !periodEnd) {
          if (normLine.includes("PERIODO FACTURADO")) {
            const dates = fullLine.match(/\d{2}\/\d{2}\/\d{4}/g);
            if (dates && dates.length >= 2) {
              periodStart = this.parseDateStrict(
                dates[0]!,
                "periodStart",
                input.filename,
              );
              periodEnd = this.parseDateStrict(
                dates[1]!,
                "periodEnd",
                input.filename,
              );
            }
          }
        }

        if (!dueDate && normLine.includes("PAGAR HASTA")) {
          const dateMatch = /\d{2}\/\d{2}\/\d{4}/.exec(fullLine);
          if (dateMatch) {
            dueDate = this.parseDateStrict(
              dateMatch[0],
              "dueDate",
              input.filename,
            );
          }
        }

        if (normLine.includes("MONTO TOTAL FACTURADO A PAGAR")) {
          const candidates = this.extractBilledTotalCandidates(
            row,
            input.filename,
          );
          for (const candidate of candidates) {
            if (billedTotal === undefined) {
              billedTotal = candidate;
            } else if (billedTotal !== candidate) {
              throw new StatementFormatError(
                this.id,
                input.filename,
                `Conflicting "Monto Total Facturado a Pagar" values: ${billedTotal} vs ${candidate}`,
              );
            }
          }
        }

        if (
          minimumPayment === undefined &&
          normLine.includes("MONTO MINIMO A PAGAR")
        ) {
          const leftSide = joinItemsInXRange(row.items, 0, 330);
          const amtMatch = /(?:^|[\s:$])(-?\d[\d.]*)\s*$/.exec(leftSide);
          if (amtMatch) {
            minimumPayment = this.parseClpStrict(
              amtMatch[1]!,
              "minimumPayment",
              input.filename,
            );
          }
        }

        if (
          previousBilled === undefined &&
          normLine.includes("MONTO FACTURADO O A PAGAR PERIODO ANTERIOR")
        ) {
          const leftSide = joinItemsInXRange(row.items, 0, 330);
          const amtMatch = /(?:^|[\s:$])(-?\d[\d.]*)\s*$/.exec(leftSide);
          if (amtMatch) {
            previousBilled = this.parseClpStrict(
              amtMatch[1]!,
              "previousBilled",
              input.filename,
            );
          }
        }

        if (isStatementMetadataRow(normLine)) {
          continue;
        }

        const legendMatch = CARDHOLDER_LEGEND_RE.exec(fullLine);
        if (legendMatch) {
          const code = legendMatch[1]!.trim().toUpperCase();
          const role: CardholderRole =
            normalizeForMatch(legendMatch[2]!) === "TITULAR"
              ? "primary"
              : "additional";
          const maskedCardNumber = legendMatch[3]!.trim();
          const statementName = legendMatch[4]!.trim();
          if (maskedCardNumber.length === 0 || statementName.length === 0) {
            throw new StatementFormatError(
              this.id,
              input.filename,
              `Malformed cardholder legend entry for code "${code}"`,
            );
          }
          legendCodes.add(code);
          cardholdersByCode.set(code, {
            code,
            role,
            maskedCardNumber,
            statementName,
          });
          continue;
        }

        if (this.looksLikeBrokenCardholderLegend(normLine, section)) {
          throw new StatementFormatError(
            this.id,
            input.filename,
            "Unrecognized cardholder legend format",
          );
        }

        if (this.validateTableHeaderRowIfPresent(row, input.filename)) {
          continue;
        }

        if (normLine.startsWith("2.1 TOTAL OPERACIONES")) {
          section = "2.1";
          seenSection21 = true;
          continue;
        }
        if (normLine.startsWith("2.2 PRODUCTOS O SERVICIOS")) {
          section = "2.2";
          continue;
        }
        if (normLine.startsWith("2.3 CARGOS, COMISIONES")) {
          section = "2.3";
          continue;
        }
        if (normLine.startsWith("III. INFORMACION DE PAGO")) {
          section = "post-detail";
          seenSectionIII = true;
          continue;
        }

        if (section === "2.1" || section === "2.2" || section === "2.3") {
          const parsedRow = this.parseTransactionRow(
            row,
            section,
            fullLine,
            input.filename,
          );
          if (parsedRow) {
            transactions.push(parsedRow);
            if (parsedRow.cardholderCode) {
              transactionCardholderCodes.add(parsedRow.cardholderCode);
              if (!cardholdersByCode.has(parsedRow.cardholderCode)) {
                cardholdersByCode.set(parsedRow.cardholderCode, {
                  code: parsedRow.cardholderCode,
                  role:
                    parsedRow.cardholderCode === "T" ? "primary" : "additional",
                });
              }
            }
          }
        }
      }
    }

    if (
      periodStart === undefined ||
      periodEnd === undefined ||
      billedTotal === undefined ||
      previousBilled === undefined
    ) {
      throw new StatementFormatError(
        this.id,
        input.filename,
        `Missing required CMR statement fields (periodStart=${String(periodStart)}, periodEnd=${String(periodEnd)}, billedTotal=${String(billedTotal)}, previousBilled=${String(previousBilled)})`,
      );
    }

    if (!seenSection21) {
      throw new StatementFormatError(
        this.id,
        input.filename,
        'Missing required section anchor "2.1 Total Operaciones"',
      );
    }

    if (!seenSectionIII) {
      throw new StatementFormatError(
        this.id,
        input.filename,
        'Missing required section anchor "III. INFORMACIÓN DE PAGO"',
      );
    }

    if (periodStart > periodEnd) {
      throw new StatementFormatError(
        this.id,
        input.filename,
        `Invalid billing period: periodStart (${periodStart}) is after periodEnd (${periodEnd})`,
      );
    }

    for (const tx of transactions) {
      if (tx.occurredOn > periodEnd) {
        throw new StatementFormatError(
          this.id,
          input.filename,
          `Transaction "${tx.rawDescription}" occurred on ${tx.occurredOn}, which is after periodEnd (${periodEnd})`,
        );
      }
    }

    if (legendCodes.size > 0) {
      for (const code of transactionCardholderCodes) {
        if (!legendCodes.has(code)) {
          throw new StatementFormatError(
            this.id,
            input.filename,
            `Transaction references cardholder code "${code}" not declared in cardholder legend [${[...legendCodes].join(", ")}]`,
          );
        }
      }
    }

    const openingBalance = previousBilled === 0 ? 0 : -previousBilled;
    const closingBalance = billedTotal === 0 ? 0 : -billedTotal;

    let totalCredits = 0;
    let totalDebits = 0;
    for (const tx of transactions) {
      if (tx.direction === "credit") {
        totalCredits += tx.amount;
      } else {
        totalDebits += tx.amount;
      }
    }
    const rawExpectedClosing = openingBalance + totalCredits - totalDebits;
    const roundingDelta = closingBalance - rawExpectedClosing;

    if (
      roundingDelta !== 0 &&
      Math.abs(closingBalance) % 10 === 0 &&
      Math.abs(roundingDelta) <= 9
    ) {
      transactions.push({
        occurredOn: billingDate ?? periodEnd,
        rawDescription: "Ajuste de redondeo CMR (Ley 20.956)",
        normalizedMerchant: "AJUSTE DE REDONDEO CMR",
        direction: roundingDelta > 0 ? "credit" : "debit",
        amount: Math.abs(roundingDelta),
        currency: "CLP",
        isSyntheticAdjustment: true,
      });
    }

    const cardholders = [...cardholdersByCode.values()];

    return {
      sourceId: this.id,
      periodStart,
      periodEnd,
      currency: "CLP",
      openingBalance,
      closingBalance,
      transactions,
      ...(cardholders.length > 0 ? { cardholders } : {}),
      ...(billingDate ? { billingDate } : {}),
      ...(dueDate ? { dueDate } : {}),
      ...(minimumPayment !== undefined ? { minimumPayment } : {}),
    };
  }

  private parseDateStrict(
    raw: string,
    context: string,
    filename: string,
  ): string {
    try {
      return parseChileanDate(raw);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new StatementFormatError(
        this.id,
        filename,
        `Invalid ${context}: ${msg}`,
      );
    }
  }

  private parseClpStrict(
    raw: string,
    context: string,
    filename: string,
  ): number {
    try {
      return parseClpAmount(raw);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new StatementFormatError(
        this.id,
        filename,
        `Invalid CLP amount for ${context}: ${msg}`,
      );
    }
  }

  private parseOptionalClpStrict(
    raw: string,
    context: string,
    filename: string,
  ): number | undefined {
    const trimmed = raw.trim();
    if (trimmed.length === 0 || trimmed === "-") return undefined;
    return this.parseClpStrict(trimmed, context, filename);
  }

  private extractBilledTotalCandidates(row: PdfRow, filename: string): number[] {
    const candidates: number[] = [];
    const leftSide = joinItemsInXRange(row.items, 0, 330);
    const rightSide = joinItemsInXRange(
      row.items,
      330,
      Number.POSITIVE_INFINITY,
    );
    const normLeft = normalizeForMatch(leftSide);
    const normRight = normalizeForMatch(rightSide);

    if (normLeft.includes("MONTO TOTAL FACTURADO A PAGAR")) {
      const leftMatch = /(?:^|[\s:$])(-?\d[\d.]*)\s*$/.exec(leftSide);
      if (leftMatch) {
        candidates.push(
          this.parseClpStrict(leftMatch[1]!, "billedTotal", filename),
        );
      } else {
        const rightOnlyAmount = /^\$?\s*(-?\d[\d.]*)$/.exec(rightSide.trim());
        if (rightOnlyAmount) {
          candidates.push(
            this.parseClpStrict(rightOnlyAmount[1]!, "billedTotal", filename),
          );
        }
      }
    }

    if (normRight.includes("MONTO TOTAL FACTURADO A PAGAR")) {
      const rightMatch =
        /MONTO\s+TOTAL\s+FACTURADO\s+A\s+PAGAR(?:\s*\(\d+\))?\s*:?\s*(?:\$\s*)?(-?\d[\d.]*)(?:\s|$)/.exec(
          normRight,
        );
      if (rightMatch) {
        candidates.push(
          this.parseClpStrict(rightMatch[1]!, "billedTotal", filename),
        );
      }
    }

    return candidates;
  }

  private looksLikeBrokenCardholderLegend(
    normLine: string,
    section: CmrSection,
  ): boolean {
    if (normLine.includes("NOMBRE DEL TITULAR")) {
      return false;
    }
    if (normLine.includes("|") && /\b(?:TITULAR|ADICIONAL)\b/.test(normLine)) {
      return true;
    }
    if (
      /^(?:\(\d+\)\s*)?[A-Z]\d*\s*:\s*(?:TITULAR|ADICIONAL)\s*:/.test(normLine)
    ) {
      return true;
    }
    if (
      section === "post-detail" &&
      /\b(?:TITULAR|ADICIONAL)\s*:/.test(normLine)
    ) {
      return true;
    }
    return false;
  }

  private validateTableHeaderRowIfPresent(
    row: PdfRow,
    filename: string,
  ): boolean {
    const tokens = coalesceRowTokens(row.items);
    const lugarToken = tokens.find((token) => token.norm.startsWith("LUGAR"));
    const fechaToken = tokens.find((token) => token.norm.startsWith("FECHA"));
    const descToken = tokens.find((token) =>
      token.norm.startsWith("DESCRIPCION"),
    );
    const valorCuotaToken = tokens.find((token, idx) => {
      if (token.norm.startsWith("VALOR CUOTA")) return true;
      if (token.norm === "VALOR") {
        const next = tokens[idx + 1];
        return (
          next !== undefined &&
          next.norm.startsWith("CUOTA") &&
          next.x - token.x < 60
        );
      }
      return false;
    });

    if (!fechaToken || !descToken || (!lugarToken && !valorCuotaToken)) {
      return false;
    }

    if (lugarToken && (lugarToken.x < 15 || lugarToken.x >= 98)) {
      throw new StatementFormatError(
        this.id,
        filename,
        `CMR table header "Lugar" shifted out of expected x-range [15, 98): found x=${lugarToken.x}`,
      );
    }

    if (fechaToken.x < 85 || fechaToken.x >= 155) {
      throw new StatementFormatError(
        this.id,
        filename,
        `CMR table header "Fecha" shifted out of expected x-range [85, 155): found x=${fechaToken.x}`,
      );
    }

    if (descToken.x < 140 || descToken.x >= 305) {
      throw new StatementFormatError(
        this.id,
        filename,
        `CMR table header "Descripción" shifted out of expected x-range [140, 305): found x=${descToken.x}`,
      );
    }

    if (
      valorCuotaToken &&
      (valorCuotaToken.x < 500 || valorCuotaToken.x >= 600)
    ) {
      throw new StatementFormatError(
        this.id,
        filename,
        `CMR table header "Valor Cuota" shifted out of expected x-range [500, 600): found x=${valorCuotaToken.x}`,
      );
    }

    return true;
  }

  private parseTransactionRow(
    row: PdfRow,
    section: Exclude<CmrSection, "none" | "post-detail">,
    fullLine: string,
    filename: string,
  ): ParsedTransaction | undefined {
    const rawDate = joinItemsInXRange(row.items, 98, 148);
    if (!DATE_RE.test(rawDate)) {
      if (ANY_DATE_RE.test(fullLine)) {
        throw new StatementFormatError(
          this.id,
          filename,
          `Found date outside expected Fecha column [98, 148) in section ${section}: "${fullLine}"`,
        );
      }
      return undefined;
    }

    const occurredOn = this.parseDateStrict(
      rawDate,
      `transaction date in section ${section}`,
      filename,
    );

    const rawLocation = joinItemsInXRange(row.items, 25, 98);
    const rawDescription = joinItemsInXRange(row.items, 148, 300);
    const rawCardholder = joinItemsInXRange(row.items, 300, 338);
    const rawOperationAmount = joinItemsInXRange(row.items, 338, 395);
    const rawInstallments = joinItemsInXRange(row.items, 444, 478);
    const rawMonthlyCharge = joinItemsInXRange(row.items, 518, 620);

    if (!rawDescription) {
      throw new StatementFormatError(
        this.id,
        filename,
        `Missing description on transaction row dated ${rawDate} in section ${section}: "${fullLine}"`,
      );
    }

    const monthlyCharge = this.parseOptionalClpStrict(
      rawMonthlyCharge,
      `Valor Cuota Mensual on ${rawDate} ("${rawDescription}")`,
      filename,
    );

    const signedAmount =
      section === "2.1"
        ? monthlyCharge
        : (monthlyCharge ??
          this.parseOptionalClpStrict(
            rawOperationAmount,
            `Monto Operación on ${rawDate} ("${rawDescription}")`,
            filename,
          ));

    if (signedAmount === undefined) {
      throw new StatementFormatError(
        this.id,
        filename,
        `Missing amount in expected column on transaction row dated ${rawDate} ("${rawDescription}") in section ${section}`,
      );
    }

    const trimmedInstallments = rawInstallments.trim();
    if (
      section === "2.1" &&
      trimmedInstallments.length > 0 &&
      trimmedInstallments !== "-"
    ) {
      if (!INSTALLMENT_RE.test(trimmedInstallments)) {
        throw new StatementFormatError(
          this.id,
          filename,
          `Malformed Número Cuotas "${trimmedInstallments}" on transaction row dated ${rawDate} ("${rawDescription}")`,
        );
      }
      const [curStr, totStr] = trimmedInstallments.split("/");
      const cur = Number.parseInt(curStr!, 10);
      const tot = Number.parseInt(totStr!, 10);
      if (cur < 1 || tot < cur) {
        throw new StatementFormatError(
          this.id,
          filename,
          `Invalid Número Cuotas "${trimmedInstallments}" on transaction row dated ${rawDate} ("${rawDescription}")`,
        );
      }
    }

    const parsedInstallment = extractInstallmentInfo(trimmedInstallments);
    const installment =
      parsedInstallment && parsedInstallment.totalInstallments > 1
        ? parsedInstallment
        : undefined;

    const trimmedCardholder = rawCardholder.trim().toUpperCase();
    let cardholderCode: string | undefined;
    if (
      trimmedCardholder.length > 0 &&
      trimmedCardholder !== "-" &&
      trimmedCardholder !== "S/I"
    ) {
      if (!CARDHOLDER_CODE_RE.test(trimmedCardholder)) {
        throw new StatementFormatError(
          this.id,
          filename,
          `Malformed cardholder code "${rawCardholder}" on transaction row dated ${rawDate} ("${rawDescription}")`,
        );
      }
      cardholderCode = trimmedCardholder;
    }

    const location =
      rawLocation && rawLocation.toUpperCase() !== "S/I"
        ? rawLocation
        : undefined;

    return {
      occurredOn,
      rawDescription,
      normalizedMerchant: normalizeMerchantDescription(rawDescription),
      direction: signedAmount < 0 ? "credit" : "debit",
      amount: Math.abs(signedAmount),
      currency: "CLP",
      ...(installment ? { installment } : {}),
      ...(cardholderCode ? { cardholderCode } : {}),
      ...(location ? { location } : {}),
    };
  }
}
