import { describe, expect, it } from "vitest";
import {
  BancoFalabellaCcPdfSource,
  BancoFalabellaCmrPdfSource,
  BancoFalabellaCuentaCorrienteSource,
  GenericCsvStatementSource,
  extractPdfDocument,
  parseAndReconcile,
  type PdfDocumentContent,
  type PdfTextItem,
  type StatementInput,
} from "../parsers/index.js";

function item(
  x: number,
  y: number,
  str: string,
  width = str.length * 5,
): PdfTextItem {
  return { x, y, str, width, height: 8 };
}

function buildPdfDoc(pagesItems: PdfTextItem[][]): PdfDocumentContent {
  const pages = pagesItems.map((items, idx) => ({
    pageNumber: idx + 1,
    width: 612,
    height: 792,
    items,
  }));
  const fullText = pages
    .map((p) => p.items.map((i) => i.str).join(" "))
    .join("\n\n");
  return { numPages: pages.length, pages, fullText };
}

function makeInput(filename: string, pdf: PdfDocumentContent): StatementInput {
  return { filename, textContent: pdf.fullText, pdf };
}

function buildSyntheticPdfBytes(
  lines: Array<{ x: number; y: number; text: string }>,
): Uint8Array {
  const stream = [
    "BT /F1 10 Tf",
    ...lines.map((l) => `1 0 0 1 ${l.x} ${l.y} Tm (${l.text}) Tj`),
    "ET",
  ].join("\n");

  const objs = [
    "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n",
    "2 0 obj<</Type/Pages/Count 1/Kids[3 0 R]>>endobj\n",
    "3 0 obj<</Type/Page/MediaBox[0 0 612 792]/Parent 2 0 R/Resources<</Font<</F1 4 0 R>>>>/Contents 5 0 R>>endobj\n",
    "4 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\n",
    `5 0 obj<</Length ${stream.length}>>stream\n${stream}\nendstream\nendobj\n`,
  ];

  let body = "%PDF-1.4\n";
  const offsets = [0];
  for (const obj of objs) {
    offsets.push(body.length);
    body += obj;
  }
  const xrefPos = body.length;
  body += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i++) {
    body += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  body += `trailer<</Size ${objs.length + 1}/Root 1 0 R>>\nstartxref\n${xrefPos}\n%%EOF`;
  return Uint8Array.from(body, (ch) => ch.charCodeAt(0));
}

describe("BancoFalabellaCmrPdfSource", () => {
  const source = new BancoFalabellaCmrPdfSource();

  it("parses CMR PDF with cardholders, cuotas, and Ley 20.956 rounding reconciliation", () => {
    const page1: PdfTextItem[] = [
      item(86.5, 753.3, "ESTADO DE CUENTA"),
      item(32.6, 666.1, "Fecha Facturación Estado de Cuenta: 29/11/2026"),
      item(89.9, 632.2, "· Pagar hasta"),
      item(240.1, 632.2, "15/12/2026"),
      item(381.8, 632.2, "CUPON DE PAGO"),
      item(89.9, 622.3, "· Monto total facturado a pagar"),
      item(246.8, 622.3, "41.910"), // 50.000 - 10.000 + 1.916 = 41.916 -> rounded to 41.910 (-6 CLP)
      item(89.9, 612.4, "· Monto mínimo a pagar"),
      item(274.6, 612.4, "5.000"),
      item(303.2, 553.3, "Paga tu Estado de Cuenta en bancofalabella.cl"),
      item(304.2, 421.5, "Período Facturado"),
      item(429.3, 421.5, "30/10/2026"),
      item(502.9, 421.5, "29/11/2026"),
      item(32.1, 312.9, "Monto facturado o a pagar período anterior"),
      item(250.5, 312.9, "100.000"),
      item(32.1, 232.2, "2.1 Total Operaciones"),
      item(34.8, 204.7, "Santiago"),
      item(105, 204.7, "11/11/2026"),
      item(154, 204.7, "Jumbo Costanera"),
      item(314.4, 204.7, "T"),
      item(363.7, 204.7, "50.000"),
      item(447.1, 204.7, "01/01"),
      item(534.7, 204.7, "50.000"),
      item(34.8, 194.8, "S/I"),
      item(105, 194.8, "15/11/2026"),
      item(154, 194.8, "Devolu Tienda"),
      item(312.1, 194.8, "A1"),
      item(361.2, 194.8, "-10.000"),
      item(447.1, 194.8, "01/01"),
      item(532.2, 194.8, "-10.000"),
      item(34.8, 184.9, "Las Condes"),
      item(105, 184.9, "28/11/2026"),
      item(154, 184.9, "Decathlon Chile"),
      item(312.1, 184.9, "A1"),
      item(363.7, 184.9, "23.000"),
      item(447.1, 184.9, "01/12"),
      item(539.3, 184.9, "1.916"),
      item(32.1, 160, "2.2 Productos o Servicios Voluntariamente Contratados"),
      item(105, 145, "05/11/2026"),
      item(154, 145, "Pago CMR En Linea"),
      item(360, 145, "-100.000"),
      item(32.1, 110, "III. INFORMACIÓN DE PAGO"),
      item(32.1, 90, "(1) T : Titular : **** 1111 | TITULAR DEMO"),
      item(32.1, 78, "(2) A1 : Adicional : **** 2222 | PAREJA DEMO"),
    ];

    const input = makeInput("cmr-nov.pdf", buildPdfDoc([page1]));
    expect(source.canParse(input)).toBe(true);

    const { statement, reconciliation } = parseAndReconcile(source, input);
    expect(reconciliation.reconciled).toBe(true);
    expect(statement.periodStart).toBe("2026-10-30");
    expect(statement.periodEnd).toBe("2026-11-29");
    expect(statement.cardholders).toHaveLength(2);
    expect(statement.transactions.find((t) => t.installment)?.installment).toEqual({
      currentInstallment: 1,
      totalInstallments: 12,
    });
    expect(statement.transactions.some((t) => t.isSyntheticAdjustment && t.amount === 6)).toBe(true);
  });
});

describe("BancoFalabellaCcPdfSource", () => {
  const source = new BancoFalabellaCcPdfSource();

  it("parses CC PDF with wrapped descriptions and running balance check", () => {
    const page1: PdfTextItem[] = [
      item(30, 740, "BANCOFALABELLA CARTOLA N 12"),
      item(30, 720, "FECHA DESDE : 01/11/2026 HASTA : 30/11/2026"),
      item(30, 680, "RESUMEN DE SALDOS"),
      item(30, 660, "SALDO INICIAL"),
      item(200, 660, "SALDO FINAL"),
      item(30, 645, "500.000"),
      item(200, 645, "930.000"),
      item(30, 600, "MOVIMIENTOS"),
      item(30, 580, "Fecha"),
      item(90, 580, "Oficina"),
      item(160, 580, "Documento"),
      item(230, 580, "Descripcion"),
      item(390, 580, "Cargo"),
      item(460, 580, "Abono"),
      item(535, 580, "Saldo"),
      // Credit row
      item(30, 550, "01/11/2026"),
      item(160, 550, "101"),
      item(230, 550, "ABONO SUELDO"),
      item(395, 550, "0"),
      item(465, 550, "500.000"),
      item(535, 550, "1.000.000"),
      // Debit row with wrapped description line
      item(30, 520, "03/11/2026"),
      item(160, 520, "102"),
      item(230, 524, "TRANSFERENCIA A"),
      item(230, 516, "JUMBO BILBAO"),
      item(395, 520, "70.000"),
      item(465, 520, "0"),
      item(535, 520, "930.000"),
    ];

    const input = makeInput("ECBF_CC_202611.pdf", buildPdfDoc([page1]));
    expect(source.canParse(input)).toBe(true);
    const { statement, reconciliation } = parseAndReconcile(source, input);
    expect(reconciliation.reconciled).toBe(true);
    expect(statement.transactions).toHaveLength(2);
    expect(statement.transactions[1]!.rawDescription).toBe(
      "TRANSFERENCIA A JUMBO BILBAO",
    );
  });
});

describe("Text, CSV & raw pdfjs extraction", () => {
  it("parses text CC format and generic Chilean CSV", () => {
    const textSource = new BancoFalabellaCuentaCorrienteSource();
    const textRes = parseAndReconcile(textSource, {
      filename: "cc.txt",
      textContent: [
        "BANCO FALABELLA - CUENTA CORRIENTE",
        "PERIODO: 01/11/2026 - 30/11/2026",
        "SALDO ANTERIOR: 100.000",
        "SALDO FINAL: 180.000",
        "01/11/2026 | ABONO SUELDO | +100.000",
        "05/11/2026 | JUMBO | -20.000",
      ].join("\n"),
    });
    expect(textRes.reconciliation.reconciled).toBe(true);

    const csvSource = new GenericCsvStatementSource();
    const csvRes = parseAndReconcile(csvSource, {
      filename: "banco.csv",
      textContent: [
        "Fecha;Descripcion;Cargo;Abono;Cuotas",
        "01/11/2026;ABONO SUELDO;;1.200.000;",
        "04/11/2026;PEDIDOSYA;18.500;;",
        "10/11/2026;SODIMAC;45.000;;02/06",
      ].join("\n"),
    });
    expect(csvRes.reconciliation.reconciled).toBe(true);
    expect(csvRes.statement.transactions).toHaveLength(3);
    expect(csvRes.statement.transactions[2]!.installment).toEqual({
      currentInstallment: 2,
      totalInstallments: 6,
    });
  });

  it("extracts text from a real PDF binary via pdfjs-dist", async () => {
    const bytes = buildSyntheticPdfBytes([
      { x: 50, y: 700, text: "BANCO FALABELLA TEST PDF" },
    ]);
    const doc = await extractPdfDocument(bytes);
    expect(doc.numPages).toBe(1);
    expect(doc.fullText).toContain("BANCO FALABELLA TEST PDF");
  });
});
