/**
 * Word-level diff using prefix/suffix-trimmed LCS, with a paragraph-level
 * fallback so long documents still get readable word diffs.
 * Returns tokens: { type: 'equal'|'add'|'del', value: string }
 */

function tokenize(text) {
  // Keep words and whitespace/punctuation as separate tokens so we can reconstruct.
  return (
    text.match(/[\p{L}\p{N}]+(?:['’\u2019-][\p{L}\p{N}]+)*|\s+|[^\s\p{L}\p{N}]+/gu) ||
    []
  );
}

function mergePush(result, type, value) {
  if (!value) return;
  const last = result[result.length - 1];
  if (last && last.type === type) last.value += value;
  else result.push({ type, value });
}

function lcsDiffTokens(a, b, maxCells = 4_000_000) {
  const n = a.length;
  const m = b.length;
  if (n === 0 && m === 0) return [];
  if (n === 0) return [{ type: "add", value: b.join("") }];
  if (m === 0) return [{ type: "del", value: a.join("") }];

  // Trim identical prefix and suffix first to shrink the DP table drastically.
  let start = 0;
  const minLen = Math.min(n, m);
  while (start < minLen && a[start] === b[start]) start++;

  let endA = n;
  let endB = m;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }

  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);

  const result = [];
  if (start > 0) mergePush(result, "equal", a.slice(0, start).join(""));

  if (midA.length === 0) {
    if (midB.length > 0) mergePush(result, "add", midB.join(""));
  } else if (midB.length === 0) {
    mergePush(result, "del", midA.join(""));
  } else if (midA.length * midB.length > maxCells) {
    return null;
  } else {
    const dp = new Array(midA.length + 1);
    for (let i = 0; i <= midA.length; i++) {
      dp[i] = new Uint16Array(midB.length + 1);
    }
    for (let i = midA.length - 1; i >= 0; i--) {
      const row = dp[i];
      const next = dp[i + 1];
      for (let j = midB.length - 1; j >= 0; j--) {
        row[j] =
          midA[i] === midB[j]
            ? next[j + 1] + 1
            : Math.max(next[j], row[j + 1]);
      }
    }

    let i = 0;
    let j = 0;
    while (i < midA.length && j < midB.length) {
      if (midA[i] === midB[j]) {
        mergePush(result, "equal", midA[i]);
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        mergePush(result, "del", midA[i]);
        i++;
      } else {
        mergePush(result, "add", midB[j]);
        j++;
      }
    }
    while (i < midA.length) mergePush(result, "del", midA[i++]);
    while (j < midB.length) mergePush(result, "add", midB[j++]);
  }

  if (endA < n) mergePush(result, "equal", a.slice(endA).join(""));
  return result;
}

function splitParagraphsWithSeparators(text) {
  return text.split(/(\n{2,})/);
}

function diffByParagraph(original, rewritten, maxCells) {
  const partsA = splitParagraphsWithSeparators(original);
  const partsB = splitParagraphsWithSeparators(rewritten);
  const count = Math.max(partsA.length, partsB.length);
  const out = [];

  for (let i = 0; i < count; i++) {
    const segA = partsA[i] ?? "";
    const segB = partsB[i] ?? "";
    if (segA === segB) {
      mergePush(out, "equal", segA);
      continue;
    }
    const sub = lcsDiffTokens(tokenize(segA), tokenize(segB), maxCells);
    if (sub) {
      for (const tok of sub) mergePush(out, tok.type, tok.value);
    } else {
      mergePush(out, "del", segA);
      mergePush(out, "add", segB);
    }
  }
  return out;
}

export function diffWords(original, rewritten, { maxCells = 4_000_000 } = {}) {
  const aText = typeof original === "string" ? original : "";
  const bText = typeof rewritten === "string" ? rewritten : "";
  if (aText === bText) return aText ? [{ type: "equal", value: aText }] : [];

  const a = tokenize(aText);
  const b = tokenize(bText);
  const direct = lcsDiffTokens(a, b, maxCells);
  if (direct) return direct;

  return diffByParagraph(aText, bText, maxCells);
}
