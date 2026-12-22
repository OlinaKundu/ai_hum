import { cleanupText } from "../lib/cleanup.js";
import { computeStats } from "../lib/stats.js";
import { scanPatterns } from "../lib/patterns.js";
import { checkPreservation } from "../lib/preservation.js";
import {
  MAX_INPUT_CHARS as DEFAULT_MAX_INPUT_CHARS,
  CHUNK_CHARS as DEFAULT_CHUNK_CHARS,
  GROQ_TPM_LIMIT as DEFAULT_GROQ_TPM_LIMIT,
  MAX_VOICE_SAMPLE_CHARS,
} from "../lib/config.js";
import {
  planChunks,
  splitIntoChunks,
  splitChunkInHalf,
  reflowPdfParagraphs,
} from "../lib/chunker.js";
import { getProvider } from "./providers/index.js";
import {
  TONES,
  STRENGTHS,
  LENGTHS,
  MODES,
  buildSystemPrompt,
  buildAuditSystemPrompt,
  buildUserPrompt,
  stripDraftTags,
  parseNotesResponse,
} from "./prompts.js";

const MAX_TRUNCATION_SPLIT_DEPTH = 4;

function parsePositiveIntEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (Number.isInteger(n) && n > 0) return n;
  return fallback;
}

export function getLimits() {
  const maxInputChars = parsePositiveIntEnv(
    "MAX_INPUT_CHARS",
    DEFAULT_MAX_INPUT_CHARS
  );
  const chunkChars = Math.min(
    parsePositiveIntEnv("CHUNK_CHARS", DEFAULT_CHUNK_CHARS),
    maxInputChars
  );
  const groqTpmLimit = parsePositiveIntEnv(
    "GROQ_TPM_LIMIT",
    DEFAULT_GROQ_TPM_LIMIT
  );
  return {
    maxInputChars,
    maxRawInputChars: maxInputChars * 2,
    chunkChars,
    groqTpmLimit,
    maxVoiceSampleChars: MAX_VOICE_SAMPLE_CHARS,
  };
}

export const MAX_INPUT_CHARS = DEFAULT_MAX_INPUT_CHARS;
export const CHUNK_CHARS = DEFAULT_CHUNK_CHARS;
export const GROQ_TPM_LIMIT = DEFAULT_GROQ_TPM_LIMIT;

function validateOptions({ tone, strength, length, mode }) {
  const errors = [];
  if (!TONES.includes(tone)) errors.push(`tone must be one of: ${TONES.join(", ")}`);
  if (!STRENGTHS.includes(strength))
    errors.push(`strength must be one of: ${STRENGTHS.join(", ")}`);
  if (!LENGTHS.includes(length))
    errors.push(`length must be one of: ${LENGTHS.join(", ")}`);
  if (!MODES.includes(mode))
    errors.push(`mode must be one of: ${MODES.join(", ")}`);
  return errors;
}

export function summarizePatterns(text) {
  const scan = scanPatterns(text);
  return {
    total: scan.total,
    strong: scan.strong,
    weak: scan.weak,
    byPattern: scan.byPattern,
  };
}

function validateAndCleanInput({ text, tone, strength, length, mode, voiceSample }) {
  if (typeof text !== "string" || !text.trim()) {
    throw Object.assign(new Error("Please enter some text to humanize."), {
      status: 400,
      code: "EMPTY_INPUT",
    });
  }

  const optionErrors = validateOptions({ tone, strength, length, mode });
  if (optionErrors.length) {
    throw Object.assign(new Error(optionErrors.join(" ")), {
      status: 400,
      code: "INVALID_OPTIONS",
    });
  }

  const { maxInputChars, maxRawInputChars, chunkChars, maxVoiceSampleChars } =
    getLimits();

  if (text.length > maxRawInputChars) {
    throw Object.assign(
      new Error(
        `Text is too long (${text.length.toLocaleString()} characters). The limit is ${maxInputChars.toLocaleString()} characters.`
      ),
      { status: 400, code: "INPUT_TOO_LONG" }
    );
  }

  const cleaned = cleanupText(text, { preserveAlignment: true });
  if (!cleaned.text.trim()) {
    throw Object.assign(
      new Error(
        "The text is empty after cleanup (it may have contained only hidden characters)."
      ),
      { status: 400, code: "EMPTY_AFTER_CLEANUP" }
    );
  }

  // Rejoin hard-wrapped PDF lines while preserving headings, lists, equations,
  // tables, and reference entries before checking length and splitting.
  const reflowedText = reflowPdfParagraphs(cleaned.text);

  if (reflowedText.length > maxInputChars) {
    throw Object.assign(
      new Error(
        `Text is too long (${reflowedText.length.toLocaleString()} characters after cleanup). The limit is ${maxInputChars.toLocaleString()} characters.`
      ),
      { status: 400, code: "INPUT_TOO_LONG" }
    );
  }

  let cleanedVoiceSample = "";
  if (typeof voiceSample === "string" && voiceSample.trim()) {
    const vs = cleanupText(voiceSample);
    if (vs.text.length > maxVoiceSampleChars) {
      throw Object.assign(
        new Error(
          `Voice sample is too long (${vs.text.length.toLocaleString()} characters). Keep it under ${maxVoiceSampleChars.toLocaleString()} characters.`
        ),
        { status: 400, code: "VOICE_SAMPLE_TOO_LONG" }
      );
    }
    cleanedVoiceSample = vs.text;
  }

  return {
    cleaned,
    reflowedText,
    cleanedVoiceSample,
    limits: { maxInputChars, chunkChars, maxVoiceSampleChars },
  };
}

/**
 * Pick default per-section strength based on academic section type.
 * - Abstract, methods, results, equations -> light
 * - Introduction, related work -> medium
 * - Everything else -> global strength fallback
 */
export function suggestDefaultStrength(chunk, globalStrength = "medium") {
  if (!chunk) return globalStrength;
  if (chunk.kind === "equation" || /\[\[EQ\d+\]\]/i.test(chunk.text || "")) {
    return "light";
  }
  const headingProbe = `${chunk.label || ""}\n${(chunk.text || "").split("\n")[0] || ""}`.toLowerCase();
  if (
    /\b(?:abstract|method(?:s|ology)?|materials\s+and\s+methods|experimental\s+setup|result(?:s)?|findings)\b/.test(
      headingProbe
    )
  ) {
    return "light";
  }
  if (/\b(?:introduction|intro|related\s+work|literature\s+review|background)\b/.test(headingProbe)) {
    return "medium";
  }
  return globalStrength;
}

/**
 * Clean, reflow, and split input text into ordered chunks (isolating protected
 * references, equations, and tables). Used by POST /api/plan-chunks and the
 * frontend chunk-by-chunk workflow.
 */
export function planDocumentChunks({
  text,
  tone = "neutral",
  strength = "medium",
  length = "same",
  mode = "rewrite",
  voiceSample = "",
}) {
  const { cleaned, reflowedText, cleanedVoiceSample, limits } =
    validateAndCleanInput({ text, tone, strength, length, mode, voiceSample });

  const rawChunks =
    mode === "review"
      ? [
          {
            index: 0,
            text: reflowedText,
            protected: false,
            kind: "prose",
            label: "Full document",
          },
        ]
      : planChunks(reflowedText, limits.chunkChars, { reflow: false });

  const chunks = rawChunks.map((chunk) => ({
    ...chunk,
    defaultStrength: suggestDefaultStrength(chunk, strength),
  }));

  return {
    input: reflowedText,
    chunks,
    totalChunks: chunks.length,
    editableChunks: chunks.filter((c) => !c.protected).length,
    protectedChunks: chunks.filter((c) => c.protected).length,
    cleanup: {
      removedHiddenCharacters: cleaned.removedCount,
      changed: cleaned.changed || reflowedText !== cleaned.text,
    },
    settings: {
      tone,
      strength,
      length,
      mode,
      usedVoiceSample: Boolean(cleanedVoiceSample),
    },
    limits,
    stats: { before: computeStats(reflowedText) },
    patterns: { before: summarizePatterns(reflowedText) },
  };
}

/**
 * Call the provider for a single chunk. If the model stops due to its token
 * limit (RESPONSE_TRUNCATED), automatically split the chunk in half along a
 * heading, paragraph, or sentence boundary (never mid-sentence) and retry.
 */
async function callChunkWithTruncationRetry({
  provider,
  system,
  text,
  voiceSample,
  mode,
  length = "same",
  signal,
  createChunkSignal,
  onWait,
  depth = 0,
}) {
  const chunkCtx = createChunkSignal
    ? createChunkSignal()
    : { signal, cleanup: () => {} };

  try {
    const userText = buildUserPrompt({ text, mode });
    const rawOut = await provider.humanize({
      system,
      text: userText,
      length,
      signal: chunkCtx.signal,
      onWait,
    });

    if (mode === "rewrite_explain") {
      const parsed = parseNotesResponse(rawOut);
      return { output: parsed.output, notes: parsed.notes, subChunks: 1 };
    }
    return { output: stripDraftTags(rawOut), notes: [], subChunks: 1 };
  } catch (err) {
    if (err?.code === "RESPONSE_TRUNCATED" && depth < MAX_TRUNCATION_SPLIT_DEPTH) {
      chunkCtx.cleanup();
      const halves = splitChunkInHalf(text);
      if (!halves) {
        throw Object.assign(
          new Error(
            "Model output was cut off, and this section is a single sentence that cannot be split without breaking mid-sentence."
          ),
          { status: 502, code: "RESPONSE_TRUNCATED" }
        );
      }

      const left = await callChunkWithTruncationRetry({
        provider,
        system,
        text: halves[0],
        voiceSample,
        mode,
        length,
        signal,
        createChunkSignal,
        onWait,
        depth: depth + 1,
      });
      const right = await callChunkWithTruncationRetry({
        provider,
        system,
        text: halves[1],
        voiceSample,
        mode,
        length,
        signal,
        createChunkSignal,
        onWait,
        depth: depth + 1,
      });

      const joiner = halves[0].includes("\n\n") || halves[1].includes("\n\n") ? "\n\n" : " ";
      return {
        output: `${left.output}${joiner}${right.output}`.trim(),
        notes: [...left.notes, ...right.notes],
        subChunks: left.subChunks + right.subChunks,
      };
    }
    throw err;
  } finally {
    chunkCtx.cleanup();
  }
}

/**
 * Rewrite or review a single chunk (used by POST /api/humanize-chunk).
 * Protected chunks are returned verbatim without invoking the LLM.
 */
export async function humanizeSingleChunk({
  text,
  tone = "neutral",
  strength = "medium",
  length = "same",
  mode = "rewrite",
  voiceSample = "",
  isProtected = false,
  kind = "prose",
  auditPass = false,
  signal,
  createChunkSignal,
  onWait,
  onAudit,
  providerOverride,
}) {
  if (typeof text !== "string" || !text.trim()) {
    throw Object.assign(new Error("Chunk text is empty."), {
      status: 400,
      code: "EMPTY_INPUT",
    });
  }

  const optionErrors = validateOptions({ tone, strength, length, mode });
  if (optionErrors.length) {
    throw Object.assign(new Error(optionErrors.join(" ")), {
      status: 400,
      code: "INVALID_OPTIONS",
    });
  }

  const { maxVoiceSampleChars } = getLimits();
  let cleanedVoiceSample = "";
  if (typeof voiceSample === "string" && voiceSample.trim()) {
    const vs = cleanupText(voiceSample);
    if (vs.text.length > maxVoiceSampleChars) {
      throw Object.assign(
        new Error(
          `Voice sample is too long (${vs.text.length.toLocaleString()} characters). Keep it under ${maxVoiceSampleChars.toLocaleString()} characters.`
        ),
        { status: 400, code: "VOICE_SAMPLE_TOO_LONG" }
      );
    }
    cleanedVoiceSample = vs.text;
  }

  if (isProtected) {
    return {
      output: text,
      notes: [],
      protected: true,
      kind,
      subChunks: 1,
      retriedSmaller: false,
      audited: false,
      auditSkipped: false,
      auditRemainingBefore: 0,
      auditRemainingAfter: 0,
      preservation: { ok: true, missing: { numbers: [], citations: [], placeholders: [] }, added: { numbers: [], citations: [], placeholders: [] }, issues: [] },
      provider: "passthrough",
    };
  }

  const provider = providerOverride || getProvider();
  const system = buildSystemPrompt({
    tone,
    strength,
    length,
    mode,
    voiceSample: cleanedVoiceSample,
  });

  const res = await callChunkWithTruncationRetry({
    provider,
    system,
    text,
    voiceSample: cleanedVoiceSample,
    mode,
    length,
    signal,
    createChunkSignal,
    onWait,
  });

  let finalOutput = res.output;
  let finalNotes = [...res.notes];
  let totalSubChunks = res.subChunks;
  let audited = false;
  let auditSkipped = false;
  let auditRemainingBefore = 0;
  let auditRemainingAfter = 0;

  if (auditPass && mode !== "review") {
    const remaining = scanPatterns(finalOutput);
    auditRemainingBefore = remaining.total;
    if (remaining.total > 0) {
      if (typeof onAudit === "function") {
        onAudit({
          remaining: remaining.total,
          patterns: remaining.byPattern,
          message: `Second pass (${remaining.total} pattern${remaining.total === 1 ? "" : "s"} left)...`,
        });
      }
      const auditSystem = buildAuditSystemPrompt({
        tone,
        length,
        voiceSample: cleanedVoiceSample,
        remainingPatterns: remaining.byPattern,
      });
      const auditRes = await callChunkWithTruncationRetry({
        provider,
        system: auditSystem,
        text: finalOutput,
        voiceSample: cleanedVoiceSample,
        mode: "rewrite",
        length,
        signal,
        createChunkSignal,
        onWait,
      });
      finalOutput = auditRes.output;
      totalSubChunks += auditRes.subChunks;
      audited = true;
      auditRemainingAfter = scanPatterns(finalOutput).total;
      if (mode === "rewrite_explain") {
        finalNotes.push(
          `Second pass targeted ${remaining.total} remaining pattern${remaining.total === 1 ? "" : "s"} (${auditRemainingAfter} left).`
        );
      }
    } else {
      auditSkipped = true;
    }
  }

  const preservation =
    mode === "review" ? null : checkPreservation(text, finalOutput);

  return {
    output: finalOutput,
    notes: finalNotes,
    protected: false,
    kind,
    strength,
    subChunks: totalSubChunks,
    retriedSmaller: res.subChunks > 1,
    audited,
    auditSkipped,
    auditRemainingBefore,
    auditRemainingAfter,
    preservation,
    provider: provider.name,
  };
}

/**
 * Full server-side orchestration (kept for POST /api/humanize compatibility).
 */
export async function humanizeText({
  text,
  tone = "neutral",
  strength = "medium",
  length = "same",
  mode = "rewrite",
  voiceSample = "",
  signal,
  createChunkSignal,
  providerOverride,
  onProgress,
}) {
  const plan = planDocumentChunks({
    text,
    tone,
    strength,
    length,
    mode,
    voiceSample,
  });

  const provider = providerOverride || getProvider();
  const cleanedVoiceSample =
    typeof voiceSample === "string" && voiceSample.trim()
      ? cleanupText(voiceSample).text
      : "";
  const system = buildSystemPrompt({
    tone,
    strength,
    length,
    mode,
    voiceSample: cleanedVoiceSample,
  });

  const outputs = [];
  const allNotes = [];
  let retriedSmallerChunks = 0;

  for (let i = 0; i < plan.chunks.length; i++) {
    const chunk = plan.chunks[i];
    if (typeof onProgress === "function") {
      onProgress({ index: i, total: plan.chunks.length, chunk });
    }

    if (chunk.protected) {
      outputs.push(chunk.text);
      continue;
    }

    try {
      const res = await callChunkWithTruncationRetry({
        provider,
        system,
        text: chunk.text,
        voiceSample: cleanedVoiceSample,
        mode,
        length,
        signal,
        createChunkSignal,
      });
      outputs.push(res.output);
      if (res.subChunks > 1) retriedSmallerChunks += 1;
      for (const note of res.notes) {
        allNotes.push(
          plan.chunks.length > 1 ? `[Section ${i + 1}] ${note}` : note
        );
      }
    } catch (err) {
      const prefix =
        plan.chunks.length > 1
          ? `Error while rewriting section ${i + 1} of ${plan.chunks.length}: `
          : "";
      err.message = prefix + (err.message || "Rewrite failed.");
      err.failedChunkIndex = i;
      throw err;
    }
  }

  const resultText = outputs.join("\n\n").trim();
  const afterStats = mode === "review" ? null : computeStats(resultText);
  const afterPatterns = mode === "review" ? null : summarizePatterns(resultText);

  return {
    input: plan.input,
    output: resultText,
    notes: allNotes,
    mode,
    provider: provider.name,
    settings: plan.settings,
    cleanup: plan.cleanup,
    chunks: plan.totalChunks,
    protectedChunks: plan.protectedChunks,
    retriedSmallerChunks,
    stats: {
      before: plan.stats.before,
      after: afterStats,
    },
    patterns: {
      before: plan.patterns.before,
      after: afterPatterns,
    },
  };
}

export {
  TONES,
  STRENGTHS,
  LENGTHS,
  MODES,
  MAX_VOICE_SAMPLE_CHARS,
  splitIntoChunks,
  planChunks,
};
