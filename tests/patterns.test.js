import test from "node:test";
import assert from "node:assert/strict";
import { scanPatterns } from "../lib/patterns.js";

test("returns empty scan for empty or whitespace input", () => {
  assert.deepEqual(scanPatterns(""), {
    total: 0,
    strong: 0,
    weak: 0,
    byPattern: [],
    matches: [],
  });
});

test("detects staging and chatbot residue patterns", () => {
  const text =
    "Great question! To be clear, it's not just a faster build tool. It's a workflow upgrade. Overall, let that sink in.";
  const scan = scanPatterns(text);
  const ids = new Set(scan.byPattern.map((p) => p.id));
  assert.ok(ids.has("chatbot_residue"));
  assert.ok(ids.has("arguing_with_no_one"));
  assert.ok(ids.has("not_x_but_y"));
  assert.ok(ids.has("one_line_closer"));
  assert.ok(scan.strong >= 4);
});

test("detects inflation, shallow -ing tails, and sales language", () => {
  const text =
    "Nestled in the heart of downtown, the hotel marks a pivotal moment, underscoring strong demand. Let's delve into the vibrant tapestry.";
  const scan = scanPatterns(text);
  const ids = new Set(scan.byPattern.map((p) => p.id));
  assert.ok(ids.has("sales_language"));
  assert.ok(ids.has("inflated_significance"));
  assert.ok(ids.has("shallow_ing_tail"));
  assert.ok(ids.has("stock_ai_words"));
});

test("ignores patterns inside direct double quotes and code", () => {
  const text =
    'She said "Great question! Let that sink in." and wrote `delve into tapestry`.';
  const scan = scanPatterns(text);
  assert.equal(scan.total, 0);
});

test("flags clustered clause dashes but ignores numeric ranges", () => {
  const rangesOnly = "The room is 20–25 °C. Pages 12–18 cover scores like 7–2.";
  assert.equal(scanPatterns(rangesOnly).total, 0);

  const dashHeavy =
    "The rollout — delayed twice — starts Monday — assuming QA signs off.";
  const scan = scanPatterns(dashHeavy);
  assert.ok(scan.byPattern.some((p) => p.id === "dash_overuse"));
});

test("flags repeated sentence openings (3+ consecutive)", () => {
  const text = "We checked the logs. We checked the config. We restarted the worker.";
  const scan = scanPatterns(text);
  assert.ok(scan.byPattern.some((p) => p.id === "repeated_openings"));
});

test("leaves clean human prose alone", () => {
  const text = "You can now pause your membership for up to three months.";
  const scan = scanPatterns(text);
  assert.equal(scan.total, 0);
});
