import test from "node:test";
import assert from "node:assert/strict";
import { computeStats, countWords, splitSentences, fleschReadingEase } from "../lib/stats.js";

test("countWords counts basic English words", () => {
  assert.equal(countWords("Hello world, this is a test."), 6);
});

test("countWords handles apostrophes and hyphens", () => {
  assert.equal(countWords("It's a well-known fact."), 4);
});

test("countWords returns 0 for empty input", () => {
  assert.equal(countWords(""), 0);
  assert.equal(countWords("   \n\t  "), 0);
});

test("countWords counts non-English words", () => {
  assert.equal(countWords("Привет мир hello"), 3);
});

test("splitSentences splits on punctuation and newlines", () => {
  const sentences = splitSentences("First sentence. Second one! Third?\nFourth line");
  assert.deepEqual(sentences, [
    "First sentence.",
    "Second one!",
    "Third?",
    "Fourth line",
  ]);
});

test("splitSentences returns empty array for empty input", () => {
  assert.deepEqual(splitSentences(""), []);
});

test("computeStats returns zeros for empty text", () => {
  const stats = computeStats("");
  assert.deepEqual(stats, {
    words: 0,
    sentences: 0,
    avgSentenceLength: 0,
    sentenceLengthVariation: 0,
    fleschReadingEase: null,
  });
});

test("computeStats computes averages and variation", () => {
  // Two sentences: 2 words and 8 words => avg 5, stddev 3
  const stats = computeStats("Short one. This sentence is a bit longer than that.");
  assert.equal(stats.sentences, 2);
  assert.equal(stats.words, 10);
  assert.equal(stats.avgSentenceLength, 5);
  assert.equal(stats.sentenceLengthVariation, 3);
  assert.equal(typeof stats.fleschReadingEase, "number");
});

test("computeStats detects uniform sentence length (low variation)", () => {
  const stats = computeStats("I like cats. I like dogs. I like birds.");
  assert.equal(stats.sentences, 3);
  assert.equal(stats.avgSentenceLength, 3);
  assert.equal(stats.sentenceLengthVariation, 0);
});

test("fleschReadingEase returns higher score for simple text than dense text", () => {
  const simple = "The cat sat on the mat. It was a nice day. The sun was warm.";
  const dense =
    "Notwithstanding the considerable epistemological ramifications, the interdisciplinary conceptualization necessitates comprehensive methodological reconsideration.";
  const simpleScore = fleschReadingEase(simple);
  const denseScore = fleschReadingEase(dense);
  assert.equal(typeof simpleScore, "number");
  assert.equal(typeof denseScore, "number");
  assert.ok(simpleScore > denseScore, `expected ${simpleScore} > ${denseScore}`);
});

test("fleschReadingEase returns null for empty text", () => {
  assert.equal(fleschReadingEase(""), null);
});

test("splitSentences keeps common abbreviations intact", () => {
  const sentences = splitSentences(
    "Dr. Smith arrived at 9 a.m. in the U.S. today. He brought notes, e.g. charts."
  );
  assert.deepEqual(sentences, [
    "Dr. Smith arrived at 9 a.m. in the U.S. today.",
    "He brought notes, e.g. charts.",
  ]);
});

test("fleschReadingEase handles accented Latin and digits cleanly", () => {
  const score = fleschReadingEase("Café owners served 20 naïve guests yesterday.");
  assert.equal(typeof score, "number");
  assert.ok(score > 0 && score < 121);
});

test("countSyllables handles -eed words accurately", async () => {
  const { countSyllables } = await import("../lib/stats.js");
  assert.equal(countSyllables("agreed"), 2);
  assert.equal(countSyllables("walked"), 1);
  assert.equal(countSyllables("wanted"), 2);
});
