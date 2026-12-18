import { BancoBiceCheckingPdfSource } from "./banco-bice-pdf.js";
import { BancoChileCheckingPdfSource, BancoChileVisaPdfSource } from "./banco-chile-pdf.js";
import { BancoFalabellaCcPdfSource } from "./banco-falabella-cc-pdf.js";
import { BancoFalabellaCuentaCorrienteSource } from "./banco-falabella-cc.js";
import { BancoFalabellaCmrPdfSource } from "./banco-falabella-cmr-pdf.js";
import { GenericCsvStatementSource } from "./csv-generic.js";
import type { StatementSource } from "./statement-source.js";

export * from "./banco-bice-pdf.js";
export * from "./banco-chile-pdf.js";
export * from "./banco-falabella-cc-pdf.js";
export * from "./banco-falabella-cc.js";
export * from "./banco-falabella-cmr-pdf.js";
export * from "./csv-generic.js";
export * from "./normalize.js";
export * from "./pdf.js";
export * from "./statement-source.js";

export const DEFAULT_PDF_STATEMENT_SOURCES: readonly StatementSource[] = [
  new BancoChileCheckingPdfSource(),
  new BancoChileVisaPdfSource(),
  new BancoBiceCheckingPdfSource(),
  new BancoFalabellaCcPdfSource(),
  new BancoFalabellaCmrPdfSource(),
];

export const DEFAULT_TEXT_STATEMENT_SOURCES: readonly StatementSource[] = [
  new BancoFalabellaCuentaCorrienteSource(),
  new GenericCsvStatementSource(),
];
