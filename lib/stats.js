/**
 * Text statistics: word count, sentence metrics, Flesch reading ease.
 * Works reasonably for English text; other languages get best-effort counts.
 */

const WORD_REGEX =
  /[\p{L}\p{N}]+(?:['’\u2019-][\p{L}\p{N}]+)*/gu;

const ABBREVIATION_REGEX =
  /\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|e\.g|i\.e|a\.m|p\.m|Fig|No|Vol|pp|U\.S|U\.K)\./gi;

function countWords(text) {
  if (!text || !text.trim()) return 0;
  const matches = text.match(WORD_REGEX);
  return matches ? matches.length : 0;
}

function splitSentences(text) {
  if (!text || !text.trim()) return [];
  // Normalize newlines and temporarily shield dots inside common abbreviations.
  const normalized = text.replace(/\r\n?/g, "\n").trim();
  const sentinel = "\u0000";
  const shielded = normalized.replace(ABBREVIATION_REGEX, (m) =>
    m.replace(/\./g, sentinel)
  );
  const parts = shielded
    .split(/(?<=[.!?…])\s+|\n+/)
    .map((s) => s.replaceAll(sentinel, ".").trim())
    .filter((s) => s.length > 0);
  return parts;
}

function normalizeLatinWord(word) {
  return word
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z]/g, "");
}

function countSyllablesInWord(word) {
  const w = normalizeLatinWord(word);
  if (!w) return 0;
  if (w.length <= 3) return 1;

  // Count vowel groups.
  const vowelGroups = w.match(/[aeiouy]+/g);
  let count = vowelGroups ? vowelGroups.length : 1;

  // Silent trailing 'e' (keep "le" when preceded by a consonant, e.g. "table").
  if (w.endsWith("e") && !/[^aeiouy]le$/.test(w) && count > 1) {
    count -= 1;
  }
  // Trailing '-ed' usually silent unless preceded by t or d ("walked" -> 1, "wanted" -> 2).
  // Skip words ending in "-eed" ("agreed" -> 2) or double vowels where the earlier step kept it.
  if (
    w.endsWith("ed") &&
    !w.endsWith("ted") &&
    !w.endsWith("ded") &&
    !w.endsWith("eed") &&
    count > 1
  ) {
    const beforeEd = w.slice(0, -2);
    if (!/[aeiouy]$/.test(beforeEd)) {
      count -= 1;
    }
  }

  return Math.max(1, count);
}

function countSyllables(text) {
  const words = text.match(/[\p{L}]+(?:['’\u2019][\p{L}]+)*/gu) || [];
  if (words.length === 0) return 0;

  let total = 0;
  let countedLatin = 0;
  for (const w of words) {
    const norm = normalizeLatinWord(w);
    if (norm.length > 0) {
      total += countSyllablesInWord(norm);
      countedLatin += 1;
    }
  }
  // Non-Latin words fall back to a rough 1.5 syllables per word estimate.
  const nonLatin = words.length - countedLatin;
  return total + nonLatin * 1.5;
}

/**
 * Flesch Reading Ease score.
 * Higher = easier to read (60-70 plain English, 30-50 academic, <30 very dense).
 * @param {string} text
 * @returns {number|null}
 */
function fleschReadingEase(text) {
  const alphaWords = (text.match(/[\p{L}]+(?:['’\u2019-][\p{L}]+)*/gu) || []).length;
  const sentences = splitSentences(text);
  if (alphaWords === 0 || sentences.length === 0) return null;

  const totalWords = countWords(text);
  const syllables = countSyllables(text);
  const wordsPerSentence = totalWords / sentences.length;
  const syllablesPerWord = syllables / alphaWords;

  const score = 206.835 - 1.015 * wordsPerSentence - 84.6 * syllablesPerWord;
  return Math.round(Math.max(-50, Math.min(121, score)) * 10) / 10;
}

function round1(n) {
  return Math.round(n * 10) / 10;
}

function stddev(values) {
  if (values.length === 0) return 0;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance =
    values.reduce((sum, v) => sum + (v - mean) * (v - mean), 0) / values.length;
  return Math.sqrt(variance);
}

/**
 * Compute text stats.
 * @param {string} text
 */
export function computeStats(text) {
  const safe = typeof text === "string" ? text : "";
  const words = countWords(safe);
  const sentences = splitSentences(safe);
  const sentenceWordCounts = sentences.map((s) => countWords(s));
  const sentenceCount = sentences.length;

  const avgSentenceLength =
    sentenceCount > 0 ? round1(words / sentenceCount) : 0;
  const sentenceLengthVariation =
    sentenceCount > 0 ? round1(stddev(sentenceWordCounts)) : 0;
  const flesch = fleschReadingEase(safe);

  return {
    words,
    sentences: sentenceCount,
    avgSentenceLength,
    sentenceLengthVariation,
    fleschReadingEase: flesch,
  };
}

export { countWords, splitSentences, countSyllables, fleschReadingEase };
