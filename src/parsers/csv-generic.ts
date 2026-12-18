import { parseChileanDate, parseClpAmount } from "../core/chilean.js";
import type { ParsedStatement, ParsedTransaction } from "../core/types.js";
import {
  extractInstallmentInfo,
  normalizeMerchantDescription,
} from "./normalize.js";
import {
  StatementFormatError,
  type StatementInput,
  type StatementSource,
} from "./statement-source.js";

function splitCsvLine(line: string, delimiter: string): string[] {
  const result: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      result.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  result.push(cur.trim());
  return result;
}

function normHeader(h: string): string {
  return h
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

/**
 * Generic CSV statement source supporting common Chilean bank / spreadsheet exports.
 * Supported headers (English or Spanish, comma or semicolon delimited):
 * - Date: fecha, date, occurred_on
 * - Description: descripcion, description, comercio, merchant, detalle
 * - Amount (signed) OR separate Cargo/Abono (Debit/Credit) columns
 * - Optional: cuotas/installment, titular/cardholder
 */
export class GenericCsvStatementSource implements StatementSource {
  readonly id = "generic-csv" as const;

  canParse(input: StatementInput): boolean {
    if (input.pdf) return false;
    return input.filename.toLowerCase().endsWith(".csv");
  }

  parse(input: StatementInput): ParsedStatement {
    const lines = input.textContent
      .replace(/^\uFEFF/, "")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);

    if (lines.length < 2) {
      throw new StatementFormatError(
        this.id,
        input.filename,
        "CSV file must include a header row and at least one transaction row",
      );
    }

    const headerLine = lines[0]!;
    const delimiter =
      headerLine.split(";").length > headerLine.split(",").length ? ";" : ",";
    const headers = splitCsvLine(headerLine, delimiter).map(normHeader);

    const findCol = (aliases: string[]): number =>
      headers.findIndex((h) => aliases.includes(h));

    const dateIdx = findCol(["fecha", "date", "occurredon", "fechatransaccion"]);
    const descIdx = findCol([
      "descripcion",
      "description",
      "comercio",
      "merchant",
      "detalle",
      "glosa",
    ]);
    const amountIdx = findCol(["monto", "amount", "valor", "importe"]);
    const cargoIdx = findCol(["cargo", "debit", "debito", "egreso"]);
    const abonoIdx = findCol(["abono", "credit", "credito", "ingreso"]);
    const cardholderIdx = findCol(["titular", "cardholder", "tarjeta", "usuario"]);
    const installmentIdx = findCol(["cuotas", "cuota", "installment", "installments"]);

    if (dateIdx < 0 || descIdx < 0) {
      throw new StatementFormatError(
        this.id,
        input.filename,
        `CSV missing required date/description columns. Found headers: ${headers.join(", ")}`,
      );
    }
    if (amountIdx < 0 && cargoIdx < 0 && abonoIdx < 0) {
      throw new StatementFormatError(
        this.id,
        input.filename,
        `CSV missing amount column (monto/amount or cargo/abono). Found headers: ${headers.join(", ")}`,
      );
    }

    const transactions: ParsedTransaction[] = [];
    let minDate: string | undefined;
    let maxDate: string | undefined;
    let netDelta = 0;

    for (let i = 1; i < lines.length; i++) {
      const cols = splitCsvLine(lines[i]!, delimiter);
      const rawDate = cols[dateIdx] ?? "";
      const rawDesc = cols[descIdx] ?? "";
      if (!rawDate || !rawDesc) continue;

      const occurredOn = parseChileanDate(rawDate);
      if (!minDate || occurredOn < minDate) minDate = occurredOn;
      if (!maxDate || occurredOn > maxDate) maxDate = occurredOn;

      let direction: "debit" | "credit";
      let amount: number;

      if (cargoIdx >= 0 || abonoIdx >= 0) {
        const cargoRaw = cargoIdx >= 0 ? (cols[cargoIdx] ?? "").trim() : "";
        const abonoRaw = abonoIdx >= 0 ? (cols[abonoIdx] ?? "").trim() : "";
        const cargo = cargoRaw && cargoRaw !== "-" ? Math.abs(parseClpAmount(cargoRaw)) : 0;
        const abono = abonoRaw && abonoRaw !== "-" ? Math.abs(parseClpAmount(abonoRaw)) : 0;
        if (abono > 0 && cargo === 0) {
          direction = "credit";
          amount = abono;
        } else if (cargo > 0) {
          direction = "debit";
          amount = cargo;
        } else {
          continue;
        }
      } else {
        const signed = parseClpAmount(cols[amountIdx] ?? "0");
        if (signed === 0) continue;
        direction = signed > 0 ? "credit" : "debit";
        amount = Math.abs(signed);
      }

      netDelta += direction === "credit" ? amount : -amount;

      const installmentRaw =
        installmentIdx >= 0 ? (cols[installmentIdx] ?? "") : rawDesc;
      const installment = extractInstallmentInfo(installmentRaw);
      const cardholderCode =
        cardholderIdx >= 0 && cols[cardholderIdx]
          ? cols[cardholderIdx]!.trim().toUpperCase()
          : undefined;

      transactions.push({
        occurredOn,
        rawDescription: rawDesc,
        normalizedMerchant: normalizeMerchantDescription(rawDesc),
        direction,
        amount,
        currency: "CLP",
        ...(installment && installment.totalInstallments > 1
          ? { installment }
          : {}),
        ...(cardholderCode ? { cardholderCode } : {}),
      });
    }

    if (!minDate || !maxDate || transactions.length === 0) {
      throw new StatementFormatError(
        this.id,
        input.filename,
        "CSV contained no valid transaction rows",
      );
    }

    return {
      sourceId: this.id,
      periodStart: minDate,
      periodEnd: maxDate,
      currency: "CLP",
      openingBalance: 0,
      closingBalance: netDelta,
      transactions,
    };
  }
}
