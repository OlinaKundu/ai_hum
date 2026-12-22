/**
 * Safety check comparing numbers, citations, and placeholders between an
 * original chunk and its rewritten chunk.
 *
 * Pure ESM (zero deps) so it works on both server and browser.
 */

const PLACEHOLDER_RE = /\[\[[A-Za-z0-9_:\-]+\]\]/g;

// Matches bracketed numeric citations like [1], [1, 2], [1]-[3], [1–3], [1, 3-5]
// and common author-year citations like (Smith, 2024) or (Smith et al., 2023a).
const CITATION_RE =
  /\[\d+(?:\s*[-–—]\s*\d+)?\](?:\s*[-–—]\s*\[\d+\])+|\[\d+(?:\s*[,;\-–—]\s*\d+)*\]|\([A-Z][A-Za-z'’\-]+(?:\s+(?:et al\.|and\s+[A-Z][A-Za-z'’\-]+|&\s+[A-Z][A-Za-z'’\-]+))?,?\s+(?:19|20)\d{2}[a-z]?(?:\s*;\s*[A-Z][A-Za-z'’\-]+(?:\s+(?:et al\.|and\s+[A-Z][A-Za-z'’\-]+|&\s+[A-Z][A-Za-z'’\-]+))?,?\s+(?:19|20)\d{2}[a-z]?)*\)/g;

// Numbers including comma-separated thousands, decimals, percentages, and scientific notation.
// Require at least one comma in the grouped branch so "1000" matches as a single token, not "100" + "0".
const NUMBER_RE =
  /(?<![A-Za-z0-9_])[-+]?\d{1,3}(?:,\d{3})+(?:\.\d+)?(?:[eE][-+]?\d+)?%?(?![A-Za-z0-9_])|(?<![A-Za-z0-9_])[-+]?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?%?(?![A-Za-z0-9_])/g;

function normalizeCitation(raw) {
  return raw.replace(/\s+/g, " ").replace(/\s*,\s*/g, ", ").trim();
}

function normalizeNumber(raw) {
  // Remove thousands commas only for comparison ("1,000" == "1000").
  return raw.replace(/,/g, "").trim();
}

function blankMatches(str, regex) {
  regex.lastIndex = 0;
  return str.replace(regex, (m) => " ".repeat(m.length));
}

function extractMultiset(items) {
  const map = new Map();
  for (const item of items) {
    map.set(item, (map.get(item) || 0) + 1);
  }
  return map;
}

function diffMultisets(origMap, revMap) {
  const missing = [];
  const added = [];
  const keys = new Set([...origMap.keys(), ...revMap.keys()]);
  for (const key of keys) {
    const oCount = origMap.get(key) || 0;
    const rCount = revMap.get(key) || 0;
    if (oCount > rCount) {
      for (let i = 0; i < oCount - rCount; i++) missing.push(key);
    } else if (rCount > oCount) {
      for (let i = 0; i < rCount - oCount; i++) added.push(key);
    }
  }
  return { missing, added };
}

/**
 * Extract placeholders, citations, and standalone numbers from text.
 * Masks placeholders before extracting citations, and masks both before
 * extracting numbers so a single citation change isn't double-counted.
 */
export function extractPreservedTokens(input) {
  const text = typeof input === "string" ? input : "";
  if (!text) return { placeholders: [], citations: [], numbers: [] };

  const placeholders = text.match(PLACEHOLDER_RE) || [];
  const withoutPlaceholders = blankMatches(text, PLACEHOLDER_RE);

  const rawCitations = withoutPlaceholders.match(CITATION_RE) || [];
  const citations = rawCitations.map(normalizeCitation);
  const withoutCitations = blankMatches(withoutPlaceholders, CITATION_RE);

  const rawNumbers = withoutCitations.match(NUMBER_RE) || [];
  const numbers = rawNumbers.map(normalizeNumber);

  return { placeholders, citations, numbers };
}

function summarizeList(list, maxItems = 6) {
  if (list.length <= maxItems) return list.join(", ");
  return `${list.slice(0, maxItems).join(", ")} (+${list.length - maxItems} more)`;
}

/**
 * Compare numbers, citations, and placeholders between original and rewritten text.
 * @returns {{
 *   ok: boolean,
 *   missing: { numbers: string[], citations: string[], placeholders: string[] },
 *   added: { numbers: string[], citations: string[], placeholders: string[] },
 *   issues: string[]
 * }}
 */
export function checkPreservation(original, rewritten) {
  const orig = extractPreservedTokens(original);
  const rev = extractPreservedTokens(rewritten);

  const placeholdersDiff = diffMultisets(
    extractMultiset(orig.placeholders),
    extractMultiset(rev.placeholders)
  );
  const citationsDiff = diffMultisets(
    extractMultiset(orig.citations),
    extractMultiset(rev.citations)
  );
  const numbersDiff = diffMultisets(
    extractMultiset(orig.numbers),
    extractMultiset(rev.numbers)
  );

  const issues = [];
  if (placeholdersDiff.missing.length) {
    issues.push(`Missing placeholders: ${summarizeList(placeholdersDiff.missing)}`);
  }
  if (placeholdersDiff.added.length) {
    issues.push(`Added placeholders: ${summarizeList(placeholdersDiff.added)}`);
  }
  if (citationsDiff.missing.length) {
    issues.push(`Missing citations: ${summarizeList(citationsDiff.missing)}`);
  }
  if (citationsDiff.added.length) {
    issues.push(`Added citations: ${summarizeList(citationsDiff.added)}`);
  }
  if (numbersDiff.missing.length) {
    issues.push(`Missing numbers: ${summarizeList(numbersDiff.missing)}`);
  }
  if (numbersDiff.added.length) {
    issues.push(`Added numbers: ${summarizeList(numbersDiff.added)}`);
  }

  return {
    ok: issues.length === 0,
    missing: {
      numbers: numbersDiff.missing,
      citations: citationsDiff.missing,
      placeholders: placeholdersDiff.missing,
    },
    added: {
      numbers: numbersDiff.added,
      citations: citationsDiff.added,
      placeholders: placeholdersDiff.added,
    },
    issues,
  };
}
