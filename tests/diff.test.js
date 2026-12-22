import test from "node:test";
import assert from "node:assert/strict";
import { diffWords } from "../public/diff.js";

test("handles identical and empty inputs", () => {
  assert.deepEqual(diffWords("", ""), []);
  assert.deepEqual(diffWords("hello world", "hello world"), [
    { type: "equal", value: "hello world" },
  ]);
});

test("computes word-level additions and deletions", () => {
  const parts = diffWords("The quick brown fox", "The fast brown dog");
  const added = parts.filter((p) => p.type === "add").map((p) => p.value);
  const deleted = parts.filter((p) => p.type === "del").map((p) => p.value);
  assert.deepEqual(deleted, ["quick", "fox"]);
  assert.deepEqual(added, ["fast", "dog"]);
});

test("reconstructs both original and rewritten text exactly", () => {
  const original = "Hello, world! This is a test.\n\nSecond paragraph.";
  const rewritten = "Hi, world! This is a short test.\n\nSecond paragraph stays.";
  const parts = diffWords(original, rewritten);
  const rebuiltOriginal = parts
    .filter((p) => p.type !== "add")
    .map((p) => p.value)
    .join("");
  const rebuiltRewritten = parts
    .filter((p) => p.type !== "del")
    .map((p) => p.value)
    .join("");
  assert.equal(rebuiltOriginal, original);
  assert.equal(rebuiltRewritten, rewritten);
});

test("falls back to paragraph-level diff when maxCells is exceeded", () => {
  const a = "First paragraph stays identical.\n\nSecond old word here.";
  const b = "First paragraph stays identical.\n\nSecond new word here.";
  const parts = diffWords(a, b, { maxCells: 1 });
  assert.ok(parts.some((p) => p.type === "equal" && p.value.includes("First paragraph")));
  assert.ok(parts.some((p) => p.type === "del" && p.value.includes("old")));
  assert.ok(parts.some((p) => p.type === "add" && p.value.includes("new")));
});
