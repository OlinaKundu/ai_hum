import test from "node:test";
import assert from "node:assert/strict";
import { extractPdfText, parsePageRange, MAX_PDF_BYTES } from "../server/pdf.js";

/**
 * Build a minimal valid PDF containing one or more plain-text pages.
 */
function buildTestPdf(pageTexts) {
  const objects = [];
  const addObj = (body) => {
    objects.push(body);
    return objects.length; // 1-based object number
  };

  const escapePdfStr = (s) =>
    s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");

  const fontObj = addObj("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const pagesObjPlaceholder = addObj("");
  const pageObjNums = [];

  for (const text of pageTexts) {
    const stream = `BT /F1 12 Tf 72 720 Td (${escapePdfStr(text)}) Tj ET`;
    const contentObj = addObj(
      `<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`
    );
    const pageObj = addObj(
      `<< /Type /Page /Parent ${pagesObjPlaceholder} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontObj} 0 R >> >> /Contents ${contentObj} 0 R >>`
    );
    pageObjNums.push(pageObj);
  }

  objects[pagesObjPlaceholder - 1] =
    `<< /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(" ")}] /Count ${pageObjNums.length} >>`;

  const catalogObj = addObj(
    `<< /Type /Catalog /Pages ${pagesObjPlaceholder} 0 R >>`
  );

  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(Buffer.byteLength(pdf, "latin1"));
    pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }

  const xrefStart = Buffer.byteLength(pdf, "latin1");
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += "0000000000 65535 f \n";
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogObj} 0 R >>\n`;
  pdf += `startxref\n${xrefStart}\n%%EOF\n`;

  return Buffer.from(pdf, "latin1");
}

test("parsePageRange parses ranges, singles, and deduplicates", () => {
  assert.equal(parsePageRange(""), null);
  assert.deepEqual(parsePageRange("1-3, 5, 2", 10), [1, 2, 3, 5]);
  assert.deepEqual(parsePageRange("2-10", 3), [2, 3]);
});

test("parsePageRange rejects invalid syntax or out-of-range selections", () => {
  assert.throws(() => parsePageRange("3-1", 5), (e) => e.code === "INVALID_PAGE_RANGE");
  assert.throws(() => parsePageRange("abc", 5), (e) => e.code === "INVALID_PAGE_RANGE");
  assert.throws(() => parsePageRange("9-12", 3), (e) => e.code === "INVALID_PAGE_RANGE");
});

test("extractPdfText extracts text from a multi-page PDF", async () => {
  const buf = buildTestPdf([
    "First page hello world.",
    "Second page testing PDF input.",
  ]);
  const res = await extractPdfText(buf);
  assert.equal(res.totalPages, 2);
  assert.equal(res.extractedPages, 2);
  assert.match(res.text, /First page hello world\./);
  assert.match(res.text, /Second page testing PDF input\./);
  assert.equal(res.exceedsLimit, false);
});

test("extractPdfText respects page selection", async () => {
  const buf = buildTestPdf(["Alpha page.", "Beta page.", "Gamma page."]);
  const res = await extractPdfText(buf, { pages: "1, 3" });
  assert.equal(res.totalPages, 3);
  assert.equal(res.extractedPages, 2);
  assert.match(res.text, /Alpha page\./);
  assert.doesNotMatch(res.text, /Beta page\./);
  assert.match(res.text, /Gamma page\./);
});

test("extractPdfText rejects empty, non-PDF, oversized, and blank PDFs", async () => {
  await assert.rejects(
    () => extractPdfText(Buffer.alloc(0)),
    (e) => e.code === "EMPTY_PDF"
  );
  await assert.rejects(
    () => extractPdfText(Buffer.from("not a pdf file")),
    (e) => e.code === "INVALID_PDF"
  );
  await assert.rejects(
    () => extractPdfText(Buffer.alloc(MAX_PDF_BYTES + 1)),
    (e) => e.code === "PDF_TOO_LARGE"
  );
  const emptyTextPdf = buildTestPdf(["   "]);
  await assert.rejects(
    () => extractPdfText(emptyTextPdf),
    (e) => e.code === "PDF_NO_TEXT"
  );
});
