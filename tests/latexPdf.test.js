import test from "node:test";
import assert from "node:assert/strict";
import {
  escapeLatex,
  buildLatexSource,
  sanitizePdfFilename,
  checkLatexAvailable,
  renderPdfViaLatex,
} from "../server/latexPdf.js";
import { extractPdfText } from "../server/pdf.js";

test("escapeLatex escapes specials and maps Unicode math symbols", () => {
  const out = escapeLatex("50% of A & B: y ∈ Y, α ≤ β, $10_0 #1");
  assert.match(out, /50\\%/);
  assert.match(out, /\\&/);
  assert.match(out, /\$\\in\$/);
  assert.match(out, /\$\\alpha\$/);
  assert.match(out, /\$\\leq\$/);
  assert.match(out, /\$\\beta\$/);
  assert.match(out, /\\\$10\\_0/);
  assert.match(out, /\\#1/);
});

test("sanitizePdfFilename always produces a safe -humanized.pdf name", () => {
  assert.equal(sanitizePdfFilename("paper.pdf"), "paper-humanized.pdf");
  assert.equal(sanitizePdfFilename("../weird name!.tex"), "weird-name-humanized.pdf");
  assert.equal(sanitizePdfFilename(""), "document-humanized.pdf");
});

test("buildLatexSource formats headings, equations, tables, and references", () => {
  const doc = [
    "# Introduction",
    "We study distributed inference with y ∈ Y = {0, 1}.",
    "",
    "$$",
    "L(x) = \\sum_{i=1}^{n} x_i",
    "$$",
    "",
    "Table 1: Results",
    "| Model | Score |",
    "| --- | --- |",
    "| Base | 91% |",
    "",
    "References",
    "[1] Smith, J. (2024). Paper Title.",
  ].join("\n");

  const tex = buildLatexSource(doc);
  assert.match(tex, /\\section\*\{Introduction\}/);
  assert.match(tex, /\$\\in\$/);
  assert.match(tex, /\\\[\nL\(x\) = \\sum_\{i=1\}\^\{n\} x_i\n\\\]/);
  assert.match(tex, /\\toprule/);
  assert.match(tex, /\\hangindent=1\.5em/);
});

test("renderPdfViaLatex compiles a real PDF buffer and returns only PDF bytes", async (t) => {
  const avail = await checkLatexAvailable();
  if (!avail.available) {
    t.skip("xelatex not installed");
    return;
  }

  const doc = [
    "1. Introduction",
    "This rewritten paper uses y ∈ Y = {0, 1, ..., C − 1}. It evaluates α ≤ β across 50% of runs.",
    "",
    "$$",
    "L(x) = \\frac{1}{n} \\sum_{i=1}^{n} (y_i - \\hat{y}_i)^2",
    "$$",
    "",
    "Table 1: Benchmark results",
    "| Model | Latency | Accuracy |",
    "| --- | --- | --- |",
    "| Base | 42 ms | 91% |",
    "| Proposed | 18 ms | 90% |",
    "",
    "References",
    "[1] Smith, J. (2024). Fast Inference. Journal of Systems.",
  ].join("\n");

  const result = await renderPdfViaLatex(doc, { filename: "paper.pdf" });
  assert.equal(result.filename, "paper-humanized.pdf");
  assert.ok(Buffer.isBuffer(result.buffer));
  assert.ok(result.buffer.subarray(0, 5).toString("latin1") === "%PDF-");

  // Confirm round-trip readability using our own PDF extractor.
  const extracted = await extractPdfText(result.buffer);
  assert.match(extracted.text, /Introduction/);
  assert.match(extracted.text, /Proposed/);
  assert.match(extracted.text, /Smith/);
});
