import { reconcileStatement } from "../core/reconcile.js";
import type {
  ParsedStatement,
  ReconciliationResult,
  StatementSourceId,
} from "../core/types.js";
import {
  extractPdfDocument,
  type ExtractPdfOptions,
  type PdfDocumentContent,
} from "./pdf.js";

export interface StatementInput {
  filename: string;
  textContent: string;
  pdf?: PdfDocumentContent;
}

export interface PdfStatementBufferInput extends ExtractPdfOptions {
  filename: string;
  bytes: Uint8Array;
}

export interface VerifiedStatementParse {
  statement: ParsedStatement;
  reconciliation: ReconciliationResult;
}

export class StatementReconciliationError extends Error {
  readonly reconciliation: ReconciliationResult;

  constructor(sourceId: StatementSourceId, reconciliation: ReconciliationResult) {
    super(
      `Statement "${sourceId}" failed reconciliation: expected ${reconciliation.expectedClosingBalance}, got ${reconciliation.closingBalance} (delta ${reconciliation.delta})`,
    );
    this.name = "StatementReconciliationError";
    this.reconciliation = reconciliation;
  }
}

export class StatementFormatError extends Error {
  readonly sourceId: StatementSourceId;
  readonly filename: string;

  constructor(sourceId: StatementSourceId, filename: string, detail: string) {
    super(
      `Statement "${sourceId}" format integrity error in "${filename}": ${detail}`,
    );
    this.name = "StatementFormatError";
    this.sourceId = sourceId;
    this.filename = filename;
  }
}

export class UnsupportedStatementSourceError extends Error {
  constructor(filename: string) {
    super(`No registered StatementSource can parse "${filename}"`);
    this.name = "UnsupportedStatementSourceError";
  }
}

export interface StatementSource {
  readonly id: StatementSourceId;
  canParse(input: StatementInput): boolean;
  parse(input: StatementInput): ParsedStatement;
}

export async function createPdfStatementInput(
  input: PdfStatementBufferInput,
): Promise<StatementInput> {
  const pdf = await extractPdfDocument(input.bytes, {
    ...(input.password !== undefined ? { password: input.password } : {}),
    ...(input.passwords !== undefined ? { passwords: input.passwords } : {}),
  });
  return {
    filename: input.filename,
    textContent: pdf.fullText,
    pdf,
  };
}

export function parseAndReconcile(
  source: StatementSource,
  input: StatementInput,
): VerifiedStatementParse {
  const statement = source.parse(input);
  const reconciliation = reconcileStatement(statement);
  if (!reconciliation.reconciled) {
    throw new StatementReconciliationError(source.id, reconciliation);
  }
  return { statement, reconciliation };
}

export async function parseAndReconcilePdf(
  sources: readonly StatementSource[],
  input: PdfStatementBufferInput,
): Promise<VerifiedStatementParse> {
  const statementInput = await createPdfStatementInput(input);
  const matched = sources.find((source) => source.canParse(statementInput));
  if (!matched) {
    throw new UnsupportedStatementSourceError(input.filename);
  }
  return parseAndReconcile(matched, statementInput);
}
