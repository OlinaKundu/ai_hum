/**
 * Rule-based text cleanup (no LLM).
 * - Removes hidden/invisible characters (zero-width, BOM, bidi controls, soft hyphens).
 * - Normalizes spaces and line endings.
 * - Preserves emoji, ZWJ/ZWNJ (needed for emoji and some scripts), and non-English scripts.
 */

const HIDDEN_CHAR_REGEX =
  /[\u00AD\u034F\u061C\u180E\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF]/g;

// Unicode "space separator" chars except regular space and newlines/tabs we handle separately.
// Includes NBSP, Ogham space mark, en/em/thin/etc, ideographic space, narrow NBSP, medium math space, etc.
const UNUSUAL_SPACE_REGEX = /[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]/g;

function normalizeNewlines(text) {
  return text.replace(/\r\n?/g, "\n");
}

function removeHiddenCharacters(text) {
  return text.replace(HIDDEN_CHAR_REGEX, "");
}

// Lines that look like pipe tables, multi-column tab/space tables, or display math.
function isStructuredDataLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return false;
  if (/\|.*\|/.test(trimmed)) return true;
  if ((line.match(/\t/g) || []).length >= 2) return true;
  if ((line.match(/\S[ ]{3,}\S/g) || []).length >= 2) return true;
  return false;
}

function normalizeSpaces(text, { preserveAlignment = false } = {}) {
  let out = text.replace(UNUSUAL_SPACE_REGEX, " ");
  if (preserveAlignment) {
    out = out
      .split("\n")
      .map((line) => {
        if (isStructuredDataLine(line)) {
          return line.replace(/[ \t]+$/g, "");
        }
        return line.replace(/[ \t]{2,}/g, " ").replace(/[ \t]+$/g, "");
      })
      .join("\n");
  } else {
    // Collapse runs of spaces/tabs (but not newlines) into a single space.
    out = out.replace(/[ \t]{2,}/g, " ");
    // Remove trailing spaces/tabs on each line.
    out = out.replace(/[ \t]+$/gm, "");
  }
  // Remove spaces/tabs on an otherwise-empty line.
  out = out.replace(/^[ \t]+$/gm, "");
  // Collapse 3+ blank lines down to 2.
  out = out.replace(/\n{3,}/g, "\n\n");
  return out;
}

/**
 * Clean text while preserving meaning and legitimate characters.
 * @param {string} input
 * @param {{ preserveAlignment?: boolean }} [options]
 * @returns {{ text: string, removedCount: number, changed: boolean }}
 */
export function cleanupText(input, options = {}) {
  const original = typeof input === "string" ? input : String(input ?? "");
  let text = normalizeNewlines(original);
  const beforeHidden = text;
  text = removeHiddenCharacters(text);
  const removedCount = beforeHidden.length - text.length;
  text = normalizeSpaces(text, options);
  // Trim outer whitespace but keep internal structure.
  text = text.trim();
  return {
    text,
    removedCount,
    changed: text !== original,
  };
}

/**
 * Convenience: return only cleaned text.
 * @param {string} input
 * @returns {string}
 */
export function cleanText(input) {
  return cleanupText(input).text;
}
