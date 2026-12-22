import test from "node:test";
import assert from "node:assert/strict";
import { checkPreservation, extractPreservedTokens } from "../lib/preservation.js";

test("extractPreservedTokens isolates placeholders, citations, and numbers without double-counting", () => {
  const text =
    "Using [[EQ1]] on 1,200 samples achieved 94.2% accuracy (lr = 1.5e-4) [1]-[3] and (Smith et al., 2024).";
  const tokens = extractPreservedTokens(text);
  assert.deepEqual(tokens.placeholders, ["[[EQ1]]"]);
  assert.deepEqual(tokens.citations, ["[1]-[3]", "(Smith et al., 2024)"]);
  assert.deepEqual(tokens.numbers, ["1200", "94.2%", "1.5e-4"]);
});

test("checkPreservation passes when all numbers, citations, and placeholders match", () => {
  const orig =
    "The model reached 92.5% on 1,000 samples in [[EQ1]] [1]-[3].";
  const rev =
    "Across 1000 samples, [[EQ1]] gave 92.5% accuracy [1]-[3].";
  const res = checkPreservation(orig, rev);
  assert.equal(res.ok, true);
  assert.deepEqual(res.issues, []);
});

test("checkPreservation flags missing or changed numbers", () => {
  const orig = "Latency fell from 42.1 ms to 18.3 ms (56.5% faster).";
  const rev = "Latency fell from 42.1 ms to 19.0 ms (55% faster).";
  const res = checkPreservation(orig, rev);
  assert.equal(res.ok, false);
  assert.deepEqual(res.missing.numbers, ["18.3", "56.5%"]);
  assert.deepEqual(res.added.numbers, ["19.0", "55%"]);
  assert.ok(res.issues.some((s) => s.includes("Missing numbers")));
  assert.ok(res.issues.some((s) => s.includes("Added numbers")));
});

test("checkPreservation flags missing, changed, or added citations", () => {
  const orig = "Prior work [1]-[3] and (Lee, 2023) established the baseline.";
  const rev = "Prior work [1]-[4] established the baseline [9].";
  const res = checkPreservation(orig, rev);
  assert.equal(res.ok, false);
  assert.deepEqual(res.missing.citations, ["[1]-[3]", "(Lee, 2023)"]);
  assert.deepEqual(res.added.citations, ["[1]-[4]", "[9]"]);
});

test("checkPreservation flags missing or added placeholders", () => {
  const orig = "Equation [[EQ1]] feeds directly into [[EQ2]].";
  const rev = "Equation [[EQ1]] feeds directly into [[EQ3]].";
  const res = checkPreservation(orig, rev);
  assert.equal(res.ok, false);
  assert.deepEqual(res.missing.placeholders, ["[[EQ2]]"]);
  assert.deepEqual(res.added.placeholders, ["[[EQ3]]"]);
});

test("checkPreservation tracks duplicate counts (multisets)", () => {
  const orig = "Both runs scored 95% and 95% with [2] and [2].";
  const rev = "The run scored 95% with [2].";
  const res = checkPreservation(orig, rev);
  assert.equal(res.ok, false);
  assert.deepEqual(res.missing.numbers, ["95%"]);
  assert.deepEqual(res.missing.citations, ["[2]"]);
});

test("checkPreservation allows clean text with no tokens", () => {
  const res = checkPreservation(
    "This short sentence explains the goal clearly.",
    "The sentence gives a clear explanation of the goal."
  );
  assert.equal(res.ok, true);
});
