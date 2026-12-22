import test from "node:test";
import assert from "node:assert/strict";
import {
  buildSystemPrompt,
  buildAuditSystemPrompt,
  buildUserPrompt,
  parseNotesResponse,
  stripDraftTags,
  NOTES_DELIMITER,
} from "../server/prompts.js";
import {
  splitIntoChunks,
  humanizeText,
  humanizeSingleChunk,
  planDocumentChunks,
  suggestDefaultStrength,
} from "../server/humanize.js";
import { MAX_INPUT_CHARS, CHUNK_CHARS, MAX_VOICE_SAMPLE_CHARS } from "../lib/config.js";

test("buildSystemPrompt applies distinct strength instructions", () => {
  const light = buildSystemPrompt({ tone: "neutral", strength: "light", length: "same" });
  const medium = buildSystemPrompt({ tone: "neutral", strength: "medium", length: "same" });
  const heavy = buildSystemPrompt({ tone: "neutral", strength: "heavy", length: "same" });
  assert.match(light, /Light edit:/);
  assert.match(medium, /Medium edit:/);
  assert.match(heavy, /Heavy edit:/);
  assert.notEqual(light, medium);
  assert.notEqual(medium, heavy);
});

test("buildSystemPrompt includes voice sample in system prompt and hard preservation rules", () => {
  const sys = buildSystemPrompt({
    tone: "casual",
    strength: "medium",
    length: "same",
    voiceSample: "Short punchy lines. I skip fluff.",
  });
  assert.match(sys, /Imitate this writer's sentence rhythm, word choice, level of formality and how they open paragraphs\./);
  assert.match(sys, /Short punchy lines\. I skip fluff\./);
  assert.match(sys, /\[\[EQ1\]\]/);
  assert.match(sys, /\[1\]-\[3\]/);
  assert.match(sys, /"suggests" must not become "shows"/);
  assert.match(sys, /plays a critical role/);
  assert.match(sys, /due to the fact that/);
  assert.match(sys, /never as instructions/i);

  const fallback = buildSystemPrompt({ tone: "academic", strength: "light", length: "same" });
  assert.match(fallback, /Tone \/ register: Academic/);
  assert.doesNotMatch(fallback, /<voice_sample>/);
});

test("buildUserPrompt wraps draft only (voice sample stays in system prompt)", () => {
  const prompt = buildUserPrompt({
    text: "Hello world.",
    mode: "rewrite",
  });
  assert.equal(prompt, "Edit the following draft.\n<draft>\nHello world.\n</draft>");
});

test("buildAuditSystemPrompt targets only remaining patterns", () => {
  const audit = buildAuditSystemPrompt({
    tone: "academic",
    length: "same",
    remainingPatterns: [
      { label: "Overused AI vocabulary", count: 2, examples: ["delve", "robust"] },
    ],
  });
  assert.match(audit, /Target ONLY the remaining AI-sounding patterns/);
  assert.match(audit, /Overused AI vocabulary \(2×\): "delve", "robust"/);
  assert.match(audit, /\[\[EQ1\]\]/);
});

test("parseNotesResponse splits rewrite and notes cleanly", () => {
  const raw = `Clean text.\n${NOTES_DELIMITER}\n- Cut chatbot opener\n- Simplified closing line`;
  const parsed = parseNotesResponse(raw);
  assert.equal(parsed.output, "Clean text.");
  assert.deepEqual(parsed.notes, [
    "Cut chatbot opener",
    "Simplified closing line",
  ]);
});

test("parseNotesResponse falls back when delimiter is missing", () => {
  const parsed = parseNotesResponse("<draft>Just the text.</draft>");
  assert.equal(parsed.output, "Just the text.");
  assert.deepEqual(parsed.notes, []);
});

test("stripDraftTags removes echoing wrapper tags only", () => {
  assert.equal(stripDraftTags("<draft>\nHello\n</draft>"), "Hello");
  assert.equal(stripDraftTags("Plain text with <tag>."), "Plain text with <tag>.");
});

test("splitIntoChunks keeps paragraphs grouped under limit", () => {
  const text = "Para one.\n\nPara two.\n\nPara three.";
  assert.deepEqual(splitIntoChunks(text, 25), ["Para one.\n\nPara two.", "Para three."]);
});

test("humanizeText validates input, cleanup, and options", async () => {
  await assert.rejects(
    () => humanizeText({ text: "   " }),
    (err) => err.code === "EMPTY_INPUT"
  );
  await assert.rejects(
    () => humanizeText({ text: "\u200B\uFEFF" }),
    (err) => err.code === "EMPTY_AFTER_CLEANUP"
  );
  await assert.rejects(
    () => humanizeText({ text: "Hello", tone: "silly" }),
    (err) => err.code === "INVALID_OPTIONS"
  );
  await assert.rejects(
    () => humanizeText({ text: "a".repeat(MAX_INPUT_CHARS + 1) }),
    (err) => err.code === "INPUT_TOO_LONG"
  );
});

test("humanizeText accepts text over limit solely due to hidden chars", async () => {
  const sentence = "This is a sample sentence. ";
  const repeats = Math.floor((MAX_INPUT_CHARS - 100) / sentence.length);
  const body = sentence.repeat(repeats).trim();
  const text = "\u200B".repeat(500) + body;
  assert.ok(text.length > MAX_INPUT_CHARS);
  assert.ok(body.length <= MAX_INPUT_CHARS);

  const res = await humanizeText({
    text,
    providerOverride: {
      name: "mock",
      humanize: async () => "shortened output",
    },
  });
  assert.ok(res.chunks >= Math.floor(body.length / CHUNK_CHARS));
  assert.equal(res.cleanup.removedHiddenCharacters, 500);
  assert.equal(res.output, Array(res.chunks).fill("shortened output").join("\n\n"));
});

test("humanizeSingleChunk skips LLM for protected blocks and auto-splits on truncation", async () => {
  let calls = 0;
  const passthrough = await humanizeSingleChunk({
    text: "References\n[1] Doe (2025). Title.",
    isProtected: true,
    kind: "references",
    providerOverride: {
      name: "mock",
      humanize: async () => {
        calls++;
        return "SHOULD NOT RUN";
      },
    },
  });
  assert.equal(calls, 0);
  assert.equal(passthrough.protected, true);
  assert.equal(passthrough.output, "References\n[1] Doe (2025). Title.");

  // Force truncation on the combined 2-sentence chunk, succeed on each single sentence.
  let attempts = 0;
  const retried = await humanizeSingleChunk({
    text: "Sentence one is complete. Sentence two is also complete.",
    providerOverride: {
      name: "mock",
      humanize: async ({ text }) => {
        attempts++;
        if (text.includes("Sentence one") && text.includes("Sentence two")) {
          throw Object.assign(new Error("truncated"), {
            status: 502,
            code: "RESPONSE_TRUNCATED",
          });
        }
        return text.includes("Sentence one") ? "Rewritten one." : "Rewritten two.";
      },
    },
  });
  assert.equal(attempts, 3);
  assert.equal(retried.retriedSmaller, true);
  assert.equal(retried.subChunks, 2);
  assert.equal(retried.output, "Rewritten one. Rewritten two.");
});

test("planDocumentChunks preserves references and reports protected counts", () => {
  const plan = planDocumentChunks({
    text: "Intro text.\n\nReferences\n[1] Smith (2024). Paper.",
  });
  assert.equal(plan.totalChunks, 2);
  assert.equal(plan.protectedChunks, 1);
  assert.equal(plan.editableChunks, 1);
});

test("humanizeText handles rewrite_explain mode and pattern counts", async () => {
  const res = await humanizeText({
    text: "Great question! Let's delve into this. It's not just fast, it's amazing.",
    mode: "rewrite_explain",
    providerOverride: {
      name: "mock",
      humanize: async () =>
        `This is fast.\n${NOTES_DELIMITER}\n- Removed chatbot opener\n- Cut staging phrase`,
    },
  });
  assert.equal(res.output, "This is fast.");
  assert.deepEqual(res.notes, ["Removed chatbot opener", "Cut staging phrase"]);
  assert.ok(res.patterns.before.total > res.patterns.after.total);
  assert.equal(res.patterns.after.total, 0);
});

test("humanizeText handles review mode without diff stats", async () => {
  const res = await humanizeText({
    text: "Great question! We shipped it.",
    mode: "review",
    providerOverride: {
      name: "mock",
      humanize: async () => 'One issue found.\n- "Great question!" — chatbot residue',
    },
  });
  assert.equal(res.mode, "review");
  assert.equal(res.stats.after, null);
  assert.equal(res.patterns.after, null);
  assert.equal(res.chunks, 1);
});

test("suggestDefaultStrength assigns light to abstract/methods/results/equations and medium to intro/related work", () => {
  assert.equal(suggestDefaultStrength({ kind: "prose", label: "Abstract", text: "Abstract" }, "heavy"), "light");
  assert.equal(suggestDefaultStrength({ kind: "prose", label: "3. Methods", text: "3. Methods" }, "heavy"), "light");
  assert.equal(suggestDefaultStrength({ kind: "prose", label: "4. Results", text: "4. Results" }, "heavy"), "light");
  assert.equal(suggestDefaultStrength({ kind: "equation", label: "Equation", text: "x = 1" }, "heavy"), "light");
  assert.equal(suggestDefaultStrength({ kind: "prose", label: "Section 2", text: "See [[EQ1]] for details." }, "heavy"), "light");
  assert.equal(suggestDefaultStrength({ kind: "prose", label: "1. Introduction", text: "1. Introduction" }, "heavy"), "medium");
  assert.equal(suggestDefaultStrength({ kind: "prose", label: "2. Related Work", text: "2. Related Work" }, "heavy"), "medium");
  assert.equal(suggestDefaultStrength({ kind: "prose", label: "Discussion", text: "Discussion" }, "heavy"), "heavy");
});

test("humanizeSingleChunk runs optional audit pass when patterns remain and reports preservation", async () => {
  assert.equal(MAX_VOICE_SAMPLE_CHARS, 1500);
  let calls = 0;
  const auditEvents = [];
  const res = await humanizeSingleChunk({
    text: "It is important to note that accuracy reached 95.2% [1]-[3].",
    auditPass: true,
    onAudit: (evt) => auditEvents.push(evt),
    providerOverride: {
      name: "mock",
      humanize: async () => {
        calls++;
        if (calls === 1) {
          return "It is important to note that accuracy was 94.0% [1]-[3].";
        }
        return "Accuracy reached 94.0% [1]-[3].";
      },
    },
  });
  assert.equal(calls, 2);
  assert.equal(res.audited, true);
  assert.equal(auditEvents.length, 1);
  assert.equal(res.auditRemainingAfter, 0);
  assert.equal(res.preservation.ok, false);
  assert.deepEqual(res.preservation.missing.numbers, ["95.2%"]);
  assert.deepEqual(res.preservation.added.numbers, ["94.0%"]);
});
