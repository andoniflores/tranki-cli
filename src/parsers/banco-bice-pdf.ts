import { parseChileanDate, parseClpAmount } from "../core/chilean.js";
import type { ParsedStatement, ParsedTransaction } from "../core/types.js";
import { normalizeMerchantDescription } from "./normalize.js";
import { groupItemsIntoRows, joinItemsInXRange } from "./pdf.js";
import { StatementFormatError, type StatementInput, type StatementSource } from "./statement-source.js";

const FILENAME_DATE = /^PDF(\d{4})(\d{2})(\d{2})\d{6,}(?:(?:[ _-]+\d+)|(?:\s*\(\d+\)))?\.pdf$/i;
const ROW_DATE = /^(\d{2}\/\d{2})(?:\s+(\d+))?$/;
const REFERENCE_DATE = /\bel\s+(\d{4}-\d{2}-\d{2}|\d{2}\/\d{2}\/\d{4})\s+a las\b/i;

interface MovementRow {
  date: string;
  reference?: string;
  description: string;
  continuations: string[];
  debit: number;
  credit: number;
  balance?: number;
}

export function isBancoBiceStatementFilename(filename: string): boolean {
  return FILENAME_DATE.test(filename);
}

function monthDay(date: string): string {
  return `${date.slice(3)}-${date.slice(0, 2)}`;
}

function assignDates(rows: MovementRow[], referenceIndex: number, referenceYear: number): string[] {
  let year = referenceYear;
  for (let i = referenceIndex; i > 0; i--) {
    if (monthDay(rows[i - 1]!.date) > monthDay(rows[i]!.date)) year--;
  }
  return rows.map((row, i) => {
    if (i > 0 && monthDay(row.date) < monthDay(rows[i - 1]!.date)) year++;
    return parseChileanDate(`${row.date}/${year}`);
  });
}

export class BancoBiceCheckingPdfSource implements StatementSource {
  readonly id = "banco-bice-cc-pdf";

  canParse(input: StatementInput): boolean {
    const opening = input.pdf?.pages.some((page) => groupItemsIntoRows(page.items).some(({ items }) =>
      ROW_DATE.test(joinItemsInXRange(items, 0, 85)) &&
      /^SALDO INICIAL$/i.test(joinItemsInXRange(items, 85, 300)) &&
      /^-?\d[\d.]*,00$/.test(joinItemsInXRange(items, 460, 530)),
    ));
    return Boolean(opening) && (isBancoBiceStatementFilename(input.filename) || /\bBANCO BICE\b/i.test(input.textContent));
  }

  parse(input: StatementInput): ParsedStatement {
    const fail = (detail: string): never => { throw new StatementFormatError(this.id, input.filename, detail); };
    if (!input.pdf) return fail("Missing PDF layout");
    const rows: MovementRow[] = [];
    for (const page of input.pdf.pages) {
      for (const { items } of groupItemsIntoRows(page.items)) {
        const description = joinItemsInXRange(items, 85, 300);
        const rawDate = joinItemsInXRange(items, 0, 85);
        const date = ROW_DATE.exec(rawDate);
        if (!date) {
          if (!rawDate && description) rows.at(-1)?.continuations.push(description);
          continue;
        }
        if (!description) fail(`Missing movement description on ${date[1]}`);
        const debit = parseClpAmount(joinItemsInXRange(items, 300, 365) || "0");
        const credit = parseClpAmount(joinItemsInXRange(items, 365, 460) || "0");
        const balance = joinItemsInXRange(items, 460, 530);
        rows.push({
          date: date[1]!,
          ...(date[2] ? { reference: date[2] } : {}),
          description,
          continuations: [],
          debit,
          credit,
          ...(balance ? { balance: parseClpAmount(balance) } : {}),
        });
      }
    }

    const first = rows[0];
    const last = rows.at(-1);
    if (!first || !last || !/^SALDO INICIAL$/i.test(first.description) ||
      first.debit || first.credit || first.balance === undefined || last.balance === undefined) {
      return fail("Missing opening or final printed daily balance");
    }
    const openingBalance = first.balance;
    const closingBalance = last.balance;

    // BICE puts the statement header and summary in a page image. The opening
    // row and last posted movement define the dates available in the text layer.
    const filenameDate = FILENAME_DATE.exec(input.filename);
    let dates: string[];
    if (filenameDate) {
      const issuedOn = parseChileanDate(`${filenameDate[3]}/${filenameDate[2]}/${filenameDate[1]}`);
      const year = Number(filenameDate[1]) - Number(monthDay(last.date) > issuedOn.slice(5));
      dates = assignDates(rows, rows.length - 1, year);
    } else {
      const anchor = rows.findIndex((row) => REFERENCE_DATE.test([row.description, ...row.continuations].join(" ")));
      const reference = anchor >= 0 && REFERENCE_DATE.exec([rows[anchor]!.description, ...rows[anchor]!.continuations].join(" "))?.[1];
      if (!reference) return fail("Cannot resolve movement years. Keep the original Banco BICE PDF filename");
      const referenceDate = parseChileanDate(reference);
      const anchorDate = monthDay(rows[anchor]!.date);
      const crossesYear = referenceDate.slice(5, 7) === "12" && anchorDate.startsWith("01");
      dates = assignDates(rows, anchor, Number(referenceDate.slice(0, 4)) + Number(crossesYear));
    }
    const periodStart = dates[0]!;
    const periodEnd = dates.at(-1)!;
    // A monthly statement may cross one year boundary, but not roll through
    // an entire calendar year because a date was read out of sequence.
    if ((Date.parse(periodEnd) - Date.parse(periodStart)) / 86_400_000 > 62) {
      return fail("Movement dates do not form a monthly statement period");
    }

    const transactions: ParsedTransaction[] = [];
    let balance = openingBalance;
    for (const [i, row] of rows.entries()) {
      if (i === 0) continue;
      if (row.debit < 0 || row.credit < 0 || Boolean(row.debit) === Boolean(row.credit)) {
        fail(`Ambiguous debit or credit on ${row.date}`);
      }
      balance += row.credit - row.debit;
      if (row.balance !== undefined && balance !== row.balance) fail(`Printed daily balance does not reconcile on ${row.date}`);
      transactions.push({
        occurredOn: dates[i]!,
        rawDescription: [row.description, ...row.continuations].join(" ").replace(/&amp;/g, "&"),
        normalizedMerchant: normalizeMerchantDescription(row.description.replace(/&amp;/g, "&")),
        direction: row.debit ? "debit" : "credit",
        amount: row.debit || row.credit,
        currency: "CLP",
        ...(row.reference ? { externalReference: row.reference } : {}),
      });
    }
    return { sourceId: this.id, periodStart, periodEnd, currency: "CLP", openingBalance, closingBalance, transactions };
  }
}
