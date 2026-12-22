import test from "node:test";
import assert from "node:assert/strict";
import { cleanupText, cleanText } from "../lib/cleanup.js";

test("removes zero-width and BOM characters", () => {
  const input = "Hello\u200B world\uFEFF!";
  const result = cleanupText(input);
  assert.equal(result.text, "Hello world!");
  assert.equal(result.removedCount, 2);
  assert.equal(result.changed, true);
});

test("removes bidi control characters", () => {
  const input = "safe\u202Etext\u202C";
  const result = cleanupText(input);
  assert.equal(result.text, "safetext");
  assert.equal(result.removedCount, 2);
});

test("normalizes NBSP and unusual spaces but keeps normal spaces", () => {
  const input = "Hello\u00A0\u00A0world\u2003test";
  const result = cleanupText(input);
  assert.equal(result.text, "Hello world test");
});

test("collapses excessive spaces and trims trailing whitespace", () => {
  const input = "Hello    world   \nnext line\t\t  ";
  const result = cleanupText(input);
  assert.equal(result.text, "Hello world\nnext line");
});

test("normalizes CRLF and collapses extra blank lines", () => {
  const input = "line one\r\n\r\n\r\n\r\nline two\rline three";
  const result = cleanupText(input);
  assert.equal(result.text, "line one\n\nline two\nline three");
});

test("preserves emoji and ZWJ sequences", () => {
  const input = "Great job! 👨‍👩‍👧‍👦 🎉";
  const result = cleanupText(input);
  assert.equal(result.text, "Great job! 👨‍👩‍👧‍👦 🎉");
  assert.equal(result.removedCount, 0);
  assert.equal(result.changed, false);
});

test("preserves non-English scripts", () => {
  const input = "Привет мир. こんにちは 世界。 مرحبا بالعالم.";
  const result = cleanupText(input);
  assert.equal(result.text, "Привет мир. こんにちは 世界。 مرحبا بالعالم.");
  assert.equal(result.removedCount, 0);
});

test("preserves accented Latin characters", () => {
  const input = "Café naïve façade — déjà vu.";
  const result = cleanupText(input);
  assert.equal(result.text, "Café naïve façade — déjà vu.");
});

test("handles empty and whitespace-only input", () => {
  assert.deepEqual(cleanupText(""), { text: "", removedCount: 0, changed: false });
  assert.deepEqual(cleanupText("   \n  \t  "), { text: "", removedCount: 0, changed: true });
});

test("cleanText convenience returns cleaned string", () => {
  assert.equal(cleanText("Hi\u200B there"), "Hi there");
});
