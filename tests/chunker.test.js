import test from "node:test";
import assert from "node:assert/strict";
import {
  reflowPdfParagraphs,
  planChunks,
  splitChunkInHalf,
  splitIntoSentences,
} from "../lib/chunker.js";
import { MAX_INPUT_CHARS, CHUNK_CHARS, GROQ_TPM_LIMIT } from "../lib/config.js";

test("shared config defines MAX_INPUT_CHARS=100000, CHUNK_CHARS=6000, GROQ_TPM_LIMIT=8000", () => {
  assert.equal(MAX_INPUT_CHARS, 100000);
  assert.equal(CHUNK_CHARS, 6000);
  assert.equal(GROQ_TPM_LIMIT, 8000);
});

test("reflowPdfParagraphs rejoins hard-wrapped prose and de-hyphenates words", () => {
  const raw = [
    "1. Introduction",
    "Modern natural language pro-",
    "cessing systems rely heavily on",
    "large training corpora.",
    "",
    "Next paragraph starts here",
    "and continues onto another line.",
  ].join("\n");

  const reflowed = reflowPdfParagraphs(raw);
  assert.equal(
    reflowed,
    [
      "1. Introduction",
      "Modern natural language processing systems rely heavily on large training corpora.",
      "",
      "Next paragraph starts here and continues onto another line.",
    ].join("\n")
  );
});

test("planChunks splits on headings and paragraphs and never mid-sentence", () => {
  const s1 = "First sentence in the introduction section ends cleanly.";
  const s2 = "Second sentence also ends cleanly here.";
  const s3 = "Third sentence starts a brand new section about methods.";
  const text = `# Intro\n\n${s1} ${s2}\n\n# Methods\n\n${s3}`;
  const chunks = planChunks(text, 85);
  assert.ok(chunks.length >= 2);
  for (const c of chunks) {
    assert.ok(!c.text.endsWith(" "));
    // Every chunk should end on sentence punctuation or be a heading/protected block.
    assert.match(c.text, /[.!?]$/);
  }
});

test("planChunks isolates long single-paragraph text on sentence boundaries only", () => {
  const sentences = [
    "Dr. Smith tested the new model on Monday morning in the U.S. lab.",
    "The latency dropped significantly across every single benchmark run.",
    "Memory consumption stayed flat during the entire three-hour soak test.",
  ];
  const para = sentences.join(" ");
  const chunks = planChunks(para, 100);
  assert.equal(chunks.length, 3);
  assert.equal(chunks[0].text, sentences[0]);
  assert.equal(chunks[1].text, sentences[1]);
  assert.equal(chunks[2].text, sentences[2]);
});

test("planChunks marks references, equations, and tables as protected", () => {
  const doc = [
    "# Introduction",
    "This paper presents a simple model for latency prediction.",
    "",
    "$$",
    "L(x) = \\frac{1}{n} \\sum_{i=1}^{n} (y_i - \\hat{y}_i)^2",
    "$$",
    "",
    "Table 1: Benchmark results",
    "| Model | Latency | Accuracy |",
    "| --- | --- | --- |",
    "| Base | 42 ms | 91% |",
    "| Fast | 18 ms | 90% |",
    "",
    "# Discussion",
    "The fast model cuts latency in half with minimal accuracy loss.",
    "",
    "References",
    "[1] Smith, J. (2024). Fast Inference. Journal of Systems.",
    "[2] Doe, A. (2025). Latency Bounds. Proceedings of SysConf.",
  ].join("\n");

  const chunks = planChunks(doc, 8000);
  const kinds = chunks.map((c) => `${c.kind}:${c.protected}`);
  assert.ok(kinds.includes("equation:true"), `got ${kinds}`);
  assert.ok(kinds.includes("table:true"), `got ${kinds}`);
  assert.ok(kinds.includes("references:true"), `got ${kinds}`);
  assert.ok(chunks.some((c) => c.kind === "prose" && !c.protected && c.text.includes("Introduction")));
  assert.ok(chunks.some((c) => c.kind === "prose" && !c.protected && c.text.includes("Discussion")));
});

test("planChunks detects standalone numbered equations and space-aligned tables", () => {
  const doc = [
    "Consider the core relation below.",
    "",
    "E = m * c^2   (1)",
    "",
    "Model    Time     Score",
    "Alpha    12 ms    88.2",
    "Beta     9 ms     89.5",
    "",
    "These measurements confirm our hypothesis.",
  ].join("\n");

  const chunks = planChunks(doc, 8000);
  assert.ok(chunks.some((c) => c.kind === "equation" && c.protected && c.text.includes("E = m * c^2")));
  assert.ok(chunks.some((c) => c.kind === "table" && c.protected && c.text.includes("Alpha")));
});

test("splitIntoSentences shields abbreviations like Dr. and e.g.", () => {
  const s = splitIntoSentences("Dr. Lee ran tests, e.g. cold starts. Everything passed!");
  assert.deepEqual(s, [
    "Dr. Lee ran tests, e.g. cold starts.",
    "Everything passed!",
  ]);
});

test("does not split prose lines that contain inline math into Equation blocks", () => {
  const doc = [
    "IV. THE PROPOSED FRAMEWORK",
    "Each input sample maps to a class label",
    "y ∈ Y = {0, 1, ..., C − 1}. The network is partitioned at",
    "layer k to support distributed inference across edge nodes.",
  ].join("\n");

  const chunks = planChunks(doc, 8000);
  assert.equal(chunks.length, 1);
  assert.equal(chunks[0].protected, false);
  assert.equal(chunks[0].kind, "prose");
  assert.match(chunks[0].text, /y ∈ Y = \{0, 1, \.\.\., C − 1\}\. The network is partitioned at layer k/);
});

test("splitChunkInHalf prefers headings, then paragraphs, then sentences, and never mid-sentence", () => {
  const withHeadings = "Intro paragraph.\n\n# Section Two\n\nBody text here.\n\nMore body text.";
  const h = splitChunkInHalf(withHeadings);
  assert.ok(h);
  assert.match(h[1], /^# Section Two/);

  const twoSentences = "First complete sentence. Second complete sentence.";
  const s = splitChunkInHalf(twoSentences);
  assert.deepEqual(s, ["First complete sentence.", "Second complete sentence."]);

  assert.equal(splitChunkInHalf("Only one single sentence without a break."), null);
});
