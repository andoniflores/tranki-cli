import { parseChileanDate, parseClpAmount } from "../core/chilean.js";
import type { ParsedStatement, ParsedTransaction } from "../core/types.js";
import { extractInstallmentInfo, normalizeMerchantDescription } from "./normalize.js";
import { groupItemsIntoRows, joinItemsInXRange, joinRowItems } from "./pdf.js";
import { StatementFormatError, type StatementInput, type StatementSource } from "./statement-source.js";

const FULL_DATE = /\b\d{2}\/\d{2}\/\d{4}\b/g;

function normalize(text: string): string {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase();
}

function statementPeriod(dates: string[], fail: (detail: string) => never) {
  const [from, to] = dates.map(parseChileanDate);
  if (!from || !to || from > to) fail("Missing or invalid statement period");
  return { periodStart: from, periodEnd: to };
}

export class BancoChileCheckingPdfSource implements StatementSource {
  readonly id = "banco-chile-cc-pdf";

  canParse(input: StatementInput): boolean {
    const text = normalize(input.textContent);
    return Boolean(input.pdf) && /BANCO(?:CHILE|EDWARDS)\.CL/.test(text) &&
      text.includes("DETALLE DE TRANSACCION") && text.includes("MONTO DEPOSITOS");
  }

  parse(input: StatementInput): ParsedStatement {
    const fail = (detail: string): never => { throw new StatementFormatError(this.id, input.filename, detail); };
    if (!input.pdf) return fail("Missing PDF layout");
    const header = normalize(input.textContent).split("\n").find((line) => /\bDESDE\s*:.+\bHASTA\s*:/.test(line));
    const period = statementPeriod(header?.match(FULL_DATE) ?? [], fail);
    const transactions: ParsedTransaction[] = [];
    let openingBalance: number | undefined;
    let closingBalance: number | undefined;

    for (const page of input.pdf.pages) {
      let inTable = false;
      for (const { items } of groupItemsIntoRows(page.items)) {
        const line = normalize(joinRowItems(items));
        if (line.includes("DETALLE DE TRANSACCION") && line.includes("MONTO DEPOSITOS")) {
          inTable = true;
          continue;
        }
        if (line.startsWith("RETENCION")) inTable = false;
        if (!inTable) continue;

        const date = joinItemsInXRange(items, 0, 55);
        if (!/^\d{2}\/\d{2}$/.test(date)) continue;
        const description = joinItemsInXRange(items, 55, 220);
        if (/^SALDO (INICIAL|FINAL)$/.test(normalize(description))) {
          const balance = parseClpAmount(joinItemsInXRange(items, 505, Infinity));
          if (normalize(description) === "SALDO INICIAL") openingBalance ??= balance;
          else closingBalance = balance;
          continue;
        }

        const debit = parseClpAmount(joinItemsInXRange(items, 340, 415) || "0");
        const credit = parseClpAmount(joinItemsInXRange(items, 415, 505) || "0");
        if (!description || debit < 0 || credit < 0 || Boolean(debit) === Boolean(credit)) {
          fail(`Ambiguous debit or credit on ${date}`);
        }
        const startYear = period.periodStart.slice(0, 4);
        const endYear = period.periodEnd.slice(0, 4);
        const year = startYear !== endYear && date.slice(3) > period.periodEnd.slice(5, 7) ? startYear : endYear;
        const occurredOn = parseChileanDate(`${date}/${year}`);
        if (occurredOn < period.periodStart || occurredOn > period.periodEnd) fail(`Movement outside statement period on ${date}`);
        const reference = joinItemsInXRange(items, 290, 340);
        transactions.push({
          occurredOn,
          rawDescription: description,
          normalizedMerchant: normalizeMerchantDescription(description),
          direction: debit ? "debit" : "credit",
          amount: debit || credit,
          currency: "CLP",
          ...(reference ? { externalReference: reference } : {}),
        });
      }
    }
    if (openingBalance === undefined || closingBalance === undefined) return fail("Missing opening or closing balance");
    return { sourceId: this.id, ...period, currency: "CLP", openingBalance, closingBalance, transactions };
  }
}

export class BancoChileVisaPdfSource implements StatementSource {
  readonly id = "banco-chile-visa-pdf";

  canParse(input: StatementInput): boolean {
    const text = normalize(input.textContent);
    return Boolean(input.pdf) && text.includes("ESTADO DE CUENTA NACIONAL DE TARJETA DE CREDITO") &&
      text.includes("DOLARES-PREMIO") && text.includes("TOTAL PAT A LA CUENTA");
  }

  parse(input: StatementInput): ParsedStatement {
    const fail = (detail: string): never => { throw new StatementFormatError(this.id, input.filename, detail); };
    if (!input.pdf) return fail("Missing PDF layout");
    const header = normalize(input.textContent).split("\n");
    const datesFor = (label: string) => header.find((line) => line.startsWith(label))?.match(FULL_DATE) ?? [];
    const period = statementPeriod(datesFor("PERIODO FACTURADO"), fail);
    const [billing] = datesFor("FECHA ESTADO DE CUENTA");
    const [due] = datesFor("PAGAR HASTA");
    const transactions: ParsedTransaction[] = [];
    let previousBilled: number | undefined;
    let billed: number | undefined;
    let minimumPayment: number | undefined;
    let nationalSection = false;

    for (const page of input.pdf.pages) {
      let inTable = false;
      for (const { items } of groupItemsIntoRows(page.items)) {
        const line = normalize(joinRowItems(items));
        if (line.startsWith("ESTADO DE CUENTA NACIONAL DE TARJETA")) nationalSection = true;
        if (line.startsWith("ESTADO DE CUENTA INTERNACIONAL DE TARJETA")) nationalSection = false;
        if (!nationalSection) continue;
        if (line.startsWith("MONTO FACTURADO A PAGAR (PERIODO ANTERIOR)")) {
          previousBilled = parseClpAmount(joinItemsInXRange(items, 277, 360));
        }
        if (line.startsWith("MONTO TOTAL FACTURADO A PAGAR (") && line.includes("A + B")) {
          billed = parseClpAmount(joinItemsInXRange(items, 265, 360));
        }
        if (normalize(joinItemsInXRange(items, 45, 240)).trim() === "MONTO MINIMO A PAGAR" && items.some(({ x }) => x > 265 && x < 360)) {
          minimumPayment = parseClpAmount(joinItemsInXRange(items, 265, 360));
        }
        if (line.includes("DESCRIPCION OPERACION O COBRO") && line.includes("CARGOS DEL MES")) {
          inTable = true;
          continue;
        }
        // The installment disclosure repeats purchases already included in the billed rows.
        if (line.includes("INFORMACION COMPRAS EN CUOTAS") || /^III\./.test(line) || line.includes("COMPROBANTE DE PAGO")) inTable = false;
        if (!inTable) continue;

        const date = joinItemsInXRange(items, 95, 140);
        if (!/^\d{2}\/\d{2}\/\d{2,4}$/.test(date)) continue;
        const raw = joinItemsInXRange(items, 140, 379);
        const reference = /^\d{6,}\b/.exec(raw)?.[0];
        const description = reference ? raw.slice(reference.length).trim() : raw;
        if (!description) fail(`Missing movement description on ${date}`);
        const charged = parseClpAmount(joinItemsInXRange(items, 530, Infinity));
        if (charged === 0) continue;
        const occurredOn = parseChileanDate(date.length === 8 ? `${date.slice(0, 6)}20${date.slice(6)}` : date);
        if (occurredOn > period.periodEnd) fail(`Movement after statement closing date on ${date}`);
        const installment = extractInstallmentInfo(joinItemsInXRange(items, 500, 530));
        const location = joinItemsInXRange(items, 0, 95);
        transactions.push({
          occurredOn,
          rawDescription: description,
          normalizedMerchant: normalizeMerchantDescription(description),
          direction: charged < 0 ? "credit" : "debit",
          amount: Math.abs(charged),
          currency: "CLP",
          ...(installment && installment.totalInstallments > 1 ? { installment } : {}),
          ...(reference ? { externalReference: reference } : {}),
          ...(location ? { location } : {}),
        });
      }
    }
    if (previousBilled === undefined || billed === undefined) return fail("Missing previous or current billed balance");
    return {
      sourceId: this.id,
      ...period,
      currency: "CLP",
      openingBalance: -previousBilled,
      closingBalance: -billed,
      transactions,
      ...(billing ? { billingDate: parseChileanDate(billing) } : {}),
      ...(due ? { dueDate: parseChileanDate(due) } : {}),
      ...(minimumPayment !== undefined ? { minimumPayment } : {}),
    };
  }
}
