/**
 * Document reflow, protected-block detection (references, equations, tables),
 * and heading/paragraph/sentence chunking.
 *
 * Guarantees:
 * - Never splits mid-sentence.
 * - Marks references lists, equations, and tables as `protected: true` so the
 *   LLM never rewrites them.
 * - Rejoins hard-wrapped PDF lines into paragraphs while preserving structure.
 */

import { CHUNK_CHARS } from "./config.js";

const COMMON_HEADING_RE =
  /^(?:#{1,6}\s+)?(?:\d+(?:\.\d+)*\.?\s+|[IVXLC]+\.\s+)?(?:abstract|introduction|background|related work|literature review|methodology|methods|materials and methods|experimental setup|results|discussion|conclusion|conclusions|summary|acknowledg?ments|appendix(?:\s+[A-Z0-9]+)?|references|bibliography|works cited|literature cited|citations|future work|limitations|overview|findings|recommendations|supplementary material|glossary|index)\s*:?\s*$/i;

const REFERENCES_HEADING_RE =
  /^(?:#{1,6}\s*)?(?:\d+(?:\.\d+)*\.?\s+|[IVXLC]+\.\s+)?(?:references|bibliography|works\s+cited|literature\s+cited|citations)\s*:?\s*$/i;

const POST_REF_HEADING_RE =
  /^(?:#{1,6}\s*)?(?:\d+(?:\.\d+)*\.?\s+|[IVXLC]+\.\s+)?(?:appendix(?:\s+[A-Z0-9]+)?|supplementary(?:\s+material|\s+information)?|acknowledg?ments|glossary|index|author contributions|funding|data availability)\s*:?\s*$/i;

const ABBREVIATION_RE =
  /\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|e\.g|i\.e|et al|a\.m|p\.m|Fig|Eq|Sec|Ch|Ref|No|Vol|pp|U\.S|U\.K)\./gi;

const LATEX_ENV_BEGIN_RE =
  /^\s*\\begin\{(equation\*?|align\*?|gather\*?|multline\*?|eqnarray\*?|math|displaymath|cases|matrix|pmatrix|bmatrix)\}/i;

const LATEX_ENV_END_RE =
  /\\end\{(equation\*?|align\*?|gather\*?|multline\*?|eqnarray\*?|math|displaymath|cases|matrix|pmatrix|bmatrix)\}\s*$/i;

const LIST_ITEM_RE = /^\s*(?:[-*•▪◦‣]\s+|\d+[.)]\s+|\[\d+\]\s+|[a-zA-Z][.)]\s+)/;

const TABLE_CAPTION_RE = /^\s*Table\s+\d+(?:\.\d+)?(?:\s*[:.\-—]|$)/i;

const MATH_SYMBOL_RE = /[=≈≠≤≥∑∫∏√±×÷∞∂∇∈∉⊂⊆∪∩∀∃→←↔⇒⇔αβγδεθλμνπρστφχψωΔΣΩ^]/g;

const LATEX_CMD_RE =
  /\\(?:frac|dfrac|tfrac|sum|int|prod|sqrt|lim|log|ln|exp|sin|cos|tan|left|right|cdot|times|pm|leq|geq|neq|approx|infty|partial|nabla|alpha|beta|gamma|delta|theta|lambda|mu|sigma|pi|omega|text|mathrm|mathbf|mathbb)\b/;

export function isReferencesHeading(line) {
  return REFERENCES_HEADING_RE.test(line.trim());
}

export function isHeadingLine(line) {
  const t = line.trim();
  if (!t || t.length > 110) return false;
  if (/^#{1,6}\s+\S/.test(t)) return true;
  if (COMMON_HEADING_RE.test(t)) return true;

  // Numbered headings like "1. Introduction", "2.3 Data Collection", "III. Results"
  if (/^(?:\d+(?:\.\d+){0,3}\.?|[IVXLC]{1,5}\.)\s+[A-Z][A-Za-z0-9\s,&:/()\-–]+$/.test(t)) {
    const words = t.split(/\s+/);
    if (words.length <= 10 && !/[.;,]$/.test(t) && !/\(\d{4}\)/.test(t) && !/et al\./i.test(t)) {
      return true;
    }
  }

  // Short ALL-CAPS standalone heading (e.g. "EXECUTIVE SUMMARY")
  const letters = t.replace(/[^A-Za-z]/g, "");
  if (
    letters.length >= 4 &&
    t.length <= 60 &&
    letters === letters.toUpperCase() &&
    !/[.;,]$/.test(t) &&
    !/[=|]/.test(t)
  ) {
    return true;
  }

  return false;
}

function isPipeTableLine(line) {
  const t = line.trim();
  if (!t) return false;
  const pipes = (t.match(/\|/g) || []).length;
  if (pipes >= 2) return true;
  if (pipes === 1 && /^\s*\|?\s*:?-{2,}:?\s*\|/.test(t)) return true;
  return false;
}

function isTableSeparatorLine(line) {
  return /^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$/.test(line);
}

function isMultiColumnLine(line) {
  if (!line || !line.trim()) return false;
  const tabs = (line.match(/\t/g) || []).length;
  if (tabs >= 2) return true;
  const gaps = (line.match(/\S[ ]{3,}\S/g) || []).length;
  if (gaps >= 2) return true;
  return false;
}

const DANGLING_PROSE_END_RE =
  /\b(?:at|of|in|to|by|for|with|from|the|a|an|and|or|but|is|are|was|were|be|as|on|that|which|where|when|into|upon|their|our|its|your|my|can|may|will|would|could|should|this|these|those|each|every|all|both|between|during|using|based|given|via)\s*$/i;

const SENTENCE_BREAK_PROSE_RE = /[a-z0-9)\]}]\.\s+[A-Z][a-z]/;

const COMMON_PROSE_WORD_RE =
  /\b(?:the|and|for|with|that|this|from|are|was|were|have|has|been|which|where|when|into|than|then|such|also|each|both|between|during|using|based|given|network|model|system|method|results|paper|section|table|figure|since|thus|here|therefore|however|partitioned|layer|input|output|training|data)\b/gi;

function isStandaloneEquationLine(line) {
  const t = line.trim();
  if (!t || t.length > 260) return false;
  // Don't classify pipe/table lines or markdown headings as equations.
  if (isPipeTableLine(t) || /^#{1,6}\s/.test(t)) return false;

  // Explicit display math delimiters always count as equations.
  if (/^\$\$.*\$\$$/.test(t) || /^\\\[.*\\\]$/.test(t)) return true;

  // Prose lines containing inline math (e.g. "y ∈ Y = {0, 1, ..., C - 1}. The network is partitioned at")
  // must stay inside their prose paragraph.
  if (SENTENCE_BREAK_PROSE_RE.test(t)) return false;
  if (DANGLING_PROSE_END_RE.test(t)) return false;

  const hasEqNumber = /\(\s*\d+[a-z]?\s*\)\s*$/i.test(t);
  const commonProseWords = t.match(COMMON_PROSE_WORD_RE) || [];
  if (!hasEqNumber && commonProseWords.length >= 2) return false;

  if (LATEX_CMD_RE.test(t)) return true;

  const symbolMatches = t.match(MATH_SYMBOL_RE) || [];
  const hasEqualsOrRelation = /[=≈≠≤≥]/.test(t);

  // Numbered equation such as "E = mc^2   (1)"
  if (hasEqNumber && (hasEqualsOrRelation || symbolMatches.length >= 1)) {
    return true;
  }

  // Short formula-like line with math symbols and very few prose words.
  const proseWords = t.match(/\b[a-zA-Z]{4,}\b/g) || [];
  if (hasEqualsOrRelation && symbolMatches.length >= 2 && proseWords.length <= 2) {
    return true;
  }
  if (hasEqualsOrRelation && t.length <= 60 && proseWords.length <= 1 && /^[A-Za-z0-9\\(\[_]/.test(t)) {
    return true;
  }
  if (symbolMatches.length >= 4 && proseWords.length <= 2) {
    return true;
  }
  return false;
}

function isSentenceEndLine(line) {
  return /[.!?…]["”’')\]]*\s*$/.test(line.trim());
}

function isReferenceEntryStart(line) {
  const t = line.trim();
  return /^\[\d+\]\s+/.test(t) || /^\d+\.\s+[A-Z][a-zA-Z'-]+,/.test(t);
}

/**
 * Check whether two consecutive non-blank lines belong to a single hard-wrapped paragraph.
 */
function shouldJoinLines(prevLine, nextLine) {
  const p = prevLine.trim();
  const n = nextLine.trim();
  if (!p || !n) return false;
  if (isHeadingLine(p) || isHeadingLine(n)) return false;
  if (isPipeTableLine(p) || isPipeTableLine(n)) return false;
  if (isMultiColumnLine(p) || isMultiColumnLine(n)) return false;
  if (isStandaloneEquationLine(p) || isStandaloneEquationLine(n)) return false;
  if (LIST_ITEM_RE.test(n)) return false;
  if (isReferenceEntryStart(n)) return false;
  if (TABLE_CAPTION_RE.test(p) || TABLE_CAPTION_RE.test(n)) return false;

  // De-hyphenate wrapped words or continue mid-sentence lines.
  if (/[a-z]-\s*$/.test(p) && /^[a-z]/.test(n)) return true;
  if (!isSentenceEndLine(p)) return true;
  // Even if prev line ends with '.', PDFs often wrap sentences right at a period;
  // join when next line looks like a prose continuation rather than a new block.
  if (/^[A-Z"“'(]/.test(n) && p.length >= 45 && !LIST_ITEM_RE.test(p)) {
    return true;
  }
  return false;
}

function joinWrappedPair(left, right) {
  const r = right.trimStart();
  if (/[a-z]-\s*$/.test(left) && /^[a-z]/.test(r)) {
    return left.replace(/-\s*$/, "") + r;
  }
  return `${left.trimEnd()} ${r}`;
}

/**
 * Rejoin hard-wrapped PDF lines into clean paragraphs while preserving
 * section headings, lists, equations, tables, and reference entries.
 */
export function reflowPdfParagraphs(input) {
  const normalized = String(input ?? "").replace(/\r\n?/g, "\n");
  if (!normalized.trim()) return "";

  const lines = normalized.split("\n");
  const out = [];
  let inMathBlock = false;
  let mathEndType = null;
  let inCodeFence = false;
  let inReferences = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    if (/^```/.test(trimmed)) {
      inCodeFence = !inCodeFence;
      out.push(line);
      continue;
    }
    if (inCodeFence) {
      out.push(line);
      continue;
    }

    if (inMathBlock) {
      out.push(line);
      if (
        (mathEndType === "$$" && /\$\$\s*$/.test(trimmed)) ||
        (mathEndType === "\\]" && /\\\]\s*$/.test(trimmed)) ||
        (mathEndType === "env" && LATEX_ENV_END_RE.test(trimmed))
      ) {
        inMathBlock = false;
        mathEndType = null;
      }
      continue;
    }

    if (!trimmed) {
      if (out.length > 0 && out[out.length - 1] !== "") out.push("");
      continue;
    }

    // Track references section so citation entries stay separated.
    if (isReferencesHeading(trimmed)) {
      inReferences = true;
      out.push(trimmed);
      continue;
    }
    if (inReferences && POST_REF_HEADING_RE.test(trimmed)) {
      inReferences = false;
    }

    // Start of multi-line display equation block.
    if (/^\$\$/.test(trimmed) && !/^\$\$.+\$\$$/.test(trimmed)) {
      inMathBlock = true;
      mathEndType = "$$";
      out.push(line);
      continue;
    }
    if (/^\\\[/.test(trimmed) && !/^\\\[.+\\\]$/.test(trimmed)) {
      inMathBlock = true;
      mathEndType = "\\]";
      out.push(line);
      continue;
    }
    if (LATEX_ENV_BEGIN_RE.test(trimmed) && !LATEX_ENV_END_RE.test(trimmed)) {
      inMathBlock = true;
      mathEndType = "env";
      out.push(line);
      continue;
    }

    if (out.length > 0 && out[out.length - 1] !== "") {
      const prev = out[out.length - 1];
      if (!inReferences && shouldJoinLines(prev, line)) {
        out[out.length - 1] = joinWrappedPair(prev, line);
        continue;
      }
      // Inside references, join wrapped continuation lines of the same citation entry.
      if (
        inReferences &&
        !isReferenceEntryStart(trimmed) &&
        !isHeadingLine(trimmed) &&
        !isSentenceEndLine(prev)
      ) {
        out[out.length - 1] = joinWrappedPair(prev, line);
        continue;
      }
    }

    out.push(
      isPipeTableLine(line) || isMultiColumnLine(line) ? line.replace(/[ \t]+$/g, "") : trimmed
    );
  }

  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * Split a paragraph into sentences while preserving exact sentence text and
 * shielding common abbreviations and decimals. Never splits mid-sentence.
 */
export function splitIntoSentences(text) {
  const safe = String(text ?? "").trim();
  if (!safe) return [];
  const sentinel = "\u0000";
  const shielded = safe.replace(ABBREVIATION_RE, (m) => m.replace(/\./g, sentinel));
  const raw = shielded.split(/(?<=[.!?…]["”’')\]]*)\s+/);
  return raw.map((s) => s.replaceAll(sentinel, ".").trim()).filter(Boolean);
}

/**
 * Parse normalized text into ordered typed blocks, isolating protected blocks:
 * references lists, equations, and tables.
 */
export function parseDocumentBlocks(input) {
  const normalized = String(input ?? "").replace(/\r\n?/g, "\n").trim();
  if (!normalized) return [];

  const lines = normalized.split("\n");
  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    // Skip blank lines between blocks.
    while (i < lines.length && !lines[i].trim()) i++;
    if (i >= lines.length) break;

    const line = lines[i];
    const trimmed = line.trim();

    // 1. References / Bibliography section (stays protected until a post-ref major heading or EOF).
    if (isReferencesHeading(trimmed)) {
      const refLines = [line];
      i++;
      while (i < lines.length) {
        const cur = lines[i];
        if (cur.trim() && POST_REF_HEADING_RE.test(cur.trim())) {
          break;
        }
        refLines.push(cur);
        i++;
      }
      blocks.push({
        kind: "references",
        protected: true,
        label: trimmed.replace(/^#{1,6}\s*/, "").replace(/:$/, "").trim() || "References",
        text: refLines.join("\n").trim(),
      });
      continue;
    }

    // 2. Display math blocks ($$...$$, \[...\], \begin{equation}...\end{equation}).
    if (/^\$\$/.test(trimmed)) {
      const eqLines = [line];
      i++;
      if (!/^\$\$.+\$\$$/.test(trimmed)) {
        while (i < lines.length) {
          eqLines.push(lines[i]);
          const end = /\$\$\s*$/.test(lines[i].trim());
          i++;
          if (end) break;
        }
      }
      blocks.push({
        kind: "equation",
        protected: true,
        label: "Equation",
        text: eqLines.join("\n").trim(),
      });
      continue;
    }

    if (/^\\\[/.test(trimmed)) {
      const eqLines = [line];
      i++;
      if (!/^\\\[.+\\\]$/.test(trimmed)) {
        while (i < lines.length) {
          eqLines.push(lines[i]);
          const end = /\\\]\s*$/.test(lines[i].trim());
          i++;
          if (end) break;
        }
      }
      blocks.push({
        kind: "equation",
        protected: true,
        label: "Equation",
        text: eqLines.join("\n").trim(),
      });
      continue;
    }

    if (LATEX_ENV_BEGIN_RE.test(trimmed)) {
      const eqLines = [line];
      i++;
      if (!LATEX_ENV_END_RE.test(trimmed)) {
        while (i < lines.length) {
          eqLines.push(lines[i]);
          const end = LATEX_ENV_END_RE.test(lines[i].trim());
          i++;
          if (end) break;
        }
      }
      blocks.push({
        kind: "equation",
        protected: true,
        label: "Equation",
        text: eqLines.join("\n").trim(),
      });
      continue;
    }

    // 3. Tables (pipe/Markdown tables or multi-column tab/space-aligned tables).
    const nextTrimmed = i + 1 < lines.length ? lines[i + 1].trim() : "";
    const startsPipeTable =
      (isPipeTableLine(line) && (isPipeTableLine(nextTrimmed) || isTableSeparatorLine(nextTrimmed)));
    const startsAlignedTable =
      isMultiColumnLine(line) && i + 1 < lines.length && isMultiColumnLine(lines[i + 1]);
    const captionBeforeTable =
      TABLE_CAPTION_RE.test(trimmed) &&
      i + 1 < lines.length &&
      (isPipeTableLine(lines[i + 1]) || isMultiColumnLine(lines[i + 1]));

    if (startsPipeTable || startsAlignedTable || captionBeforeTable) {
      const tableLines = [line];
      i++;
      while (i < lines.length) {
        const cur = lines[i];
        if (!cur.trim()) break;
        if (isPipeTableLine(cur) || isTableSeparatorLine(cur) || isMultiColumnLine(cur)) {
          tableLines.push(cur);
          i++;
        } else {
          break;
        }
      }
      blocks.push({
        kind: "table",
        protected: true,
        label: captionBeforeTable ? trimmed.slice(0, 40) : "Table",
        text: tableLines.join("\n").trim(),
      });
      continue;
    }

    // 4. Standalone single-line equation.
    if (isStandaloneEquationLine(line)) {
      const eqLines = [line];
      i++;
      while (i < lines.length && lines[i].trim() && isStandaloneEquationLine(lines[i])) {
        eqLines.push(lines[i]);
        i++;
      }
      blocks.push({
        kind: "equation",
        protected: true,
        label: "Equation",
        text: eqLines.join("\n").trim(),
      });
      continue;
    }

    // 5. Section heading.
    if (isHeadingLine(line)) {
      blocks.push({
        kind: "heading",
        protected: false,
        label: trimmed.replace(/^#{1,6}\s*/, "").slice(0, 60),
        text: trimmed,
      });
      i++;
      continue;
    }

    // 6. Prose paragraph (collect consecutive non-blank lines until a blank or special block).
    const paraLines = [line];
    i++;
    while (i < lines.length) {
      const cur = lines[i];
      const curTrim = cur.trim();
      if (!curTrim) break;
      if (
        isHeadingLine(cur) ||
        isReferencesHeading(cur) ||
        isStandaloneEquationLine(cur) ||
        /^\$\$/.test(curTrim) ||
        /^\\\[/.test(curTrim) ||
        LATEX_ENV_BEGIN_RE.test(curTrim) ||
        (isPipeTableLine(cur) && i + 1 < lines.length && (isPipeTableLine(lines[i + 1]) || isTableSeparatorLine(lines[i + 1]))) ||
        (isMultiColumnLine(cur) && i + 1 < lines.length && isMultiColumnLine(lines[i + 1])) ||
        (TABLE_CAPTION_RE.test(curTrim) && i + 1 < lines.length && (isPipeTableLine(lines[i + 1]) || isMultiColumnLine(lines[i + 1])))
      ) {
        break;
      }
      paraLines.push(cur);
      i++;
    }
    blocks.push({
      kind: "prose",
      protected: false,
      label: "",
      text: paraLines.join("\n").trim(),
    });
  }

  return blocks;
}

/**
 * Split a prose paragraph into pieces <= maxChars along sentence boundaries.
 * Never splits mid-sentence (if a single sentence exceeds maxChars, it stays whole).
 */
function splitParagraphBySentences(paragraph, maxChars) {
  if (paragraph.length <= maxChars) return [paragraph];
  const sentences = splitIntoSentences(paragraph);
  if (sentences.length <= 1) return [paragraph];

  const pieces = [];
  let current = "";
  for (const s of sentences) {
    const candidate = current ? `${current} ${s}` : s;
    if (current && candidate.length > maxChars) {
      pieces.push(current);
      current = s;
    } else {
      current = candidate;
    }
  }
  if (current) pieces.push(current);
  return pieces;
}

/**
 * Split text into ordered chunks of up to `maxChars`:
 * - Protected blocks (references, equations, tables) become their own chunks
 *   with `protected: true`.
 * - Editable text splits on section headings first, then paragraphs, then
 *   sentences. Never splits mid-sentence.
 */
export function planChunks(input, maxChars = CHUNK_CHARS, { reflow = true } = {}) {
  const prepared = reflow ? reflowPdfParagraphs(input) : String(input ?? "").replace(/\r\n?/g, "\n").trim();
  if (!prepared) return [];

  const blocks = parseDocumentBlocks(prepared);
  const chunks = [];
  let currentParts = [];
  let currentLen = 0;
  let currentLabel = "";
  let currentOnlyHeadings = true;

  const flushProse = () => {
    if (currentParts.length === 0) return;
    chunks.push({
      index: chunks.length,
      text: currentParts.join("\n\n").trim(),
      protected: false,
      kind: "prose",
      label: currentLabel || "",
    });
    currentParts = [];
    currentLen = 0;
    currentLabel = "";
    currentOnlyHeadings = true;
  };

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];

    if (block.protected) {
      flushProse();
      chunks.push({
        index: chunks.length,
        text: block.text,
        protected: true,
        kind: block.kind,
        label: block.label || block.kind,
      });
      continue;
    }

    if (block.kind === "heading") {
      // Peek ahead: if adding this heading (and ideally the first paragraph of its section)
      // would push the current chunk over maxChars, start a fresh chunk at the heading.
      const nextBlock = blocks[i + 1];
      const nextProseLen =
        nextBlock && !nextBlock.protected && nextBlock.kind === "prose"
          ? Math.min(nextBlock.text.length, 400) + 2
          : 0;
      const needed = (currentParts.length ? 2 : 0) + block.text.length + nextProseLen;

      if (currentParts.length > 0 && currentLen + needed > maxChars) {
        flushProse();
      }
      if (!currentLabel) currentLabel = block.label;
      currentParts.push(block.text);
      currentLen += (currentParts.length > 1 ? 2 : 0) + block.text.length;
      continue;
    }

    // Editable prose block.
    if (block.text.length <= maxChars) {
      const addLen = (currentParts.length ? 2 : 0) + block.text.length;
      if (currentParts.length > 0 && currentLen + addLen > maxChars) {
        flushProse();
      }
      currentParts.push(block.text);
      currentLen += (currentParts.length > 1 ? 2 : 0) + block.text.length;
      currentOnlyHeadings = false;
    } else {
      let headingPrefix = "";
      let headingLabel = "";
      if (currentParts.length > 0 && currentOnlyHeadings) {
        headingPrefix = currentParts.join("\n\n");
        headingLabel = currentLabel;
        currentParts = [];
        currentLen = 0;
        currentLabel = "";
        currentOnlyHeadings = true;
      } else {
        flushProse();
      }

      const pieces = splitParagraphBySentences(block.text, maxChars);
      for (let p = 0; p < pieces.length; p++) {
        const pieceText =
          p === 0 && headingPrefix ? `${headingPrefix}\n\n${pieces[p]}` : pieces[p];
        chunks.push({
          index: chunks.length,
          text: pieceText,
          protected: false,
          kind: "prose",
          label: p === 0 && headingLabel ? headingLabel : "",
        });
      }
    }
  }

  flushProse();

  // Fill readable labels for prose chunks that didn't start on a heading.
  const total = chunks.length;
  for (let i = 0; i < total; i++) {
    if (!chunks[i].label) {
      chunks[i].label = `Section ${i + 1}`;
    }
  }

  return chunks;
}

/**
 * Convenience: return only the chunk text strings.
 */
export function splitIntoChunks(input, maxChars = CHUNK_CHARS, options) {
  return planChunks(input, maxChars, options).map((c) => c.text);
}

/**
 * Split a single editable chunk roughly in half when the model truncates output.
 * Tries section headings -> blank-line paragraphs -> sentences.
 * Never splits mid-sentence; returns null if it cannot be split further.
 */
export function splitChunkInHalf(text) {
  const safe = String(text ?? "").replace(/\r\n?/g, "\n").trim();
  if (!safe) return null;

  const target = safe.length / 2;

  const pickBestSplit = (items, joiner) => {
    if (items.length < 2) return null;
    let bestIdx = 1;
    let bestDiff = Infinity;
    let running = 0;
    for (let i = 0; i < items.length - 1; i++) {
      running += items[i].length + (i > 0 ? joiner.length : 0);
      const diff = Math.abs(running - target);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestIdx = i + 1;
      }
    }
    const left = items.slice(0, bestIdx).join(joiner).trim();
    const right = items.slice(bestIdx).join(joiner).trim();
    if (!left || !right) return null;
    return [left, right];
  };

  // 1. Prefer splitting at a paragraph boundary (preferring a heading if near middle).
  const paragraphs = safe.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  if (paragraphs.length >= 2) {
    // Check if any internal paragraph is a heading.
    let bestHeadingIdx = -1;
    let bestHeadingDiff = Infinity;
    let running = 0;
    for (let i = 0; i < paragraphs.length; i++) {
      if (i > 0 && isHeadingLine(paragraphs[i].split("\n")[0])) {
        const diff = Math.abs(running - target);
        if (diff < bestHeadingDiff) {
          bestHeadingDiff = diff;
          bestHeadingIdx = i;
        }
      }
      running += paragraphs[i].length + 2;
    }
    if (bestHeadingIdx > 0 && bestHeadingDiff < safe.length * 0.35) {
      const left = paragraphs.slice(0, bestHeadingIdx).join("\n\n").trim();
      const right = paragraphs.slice(bestHeadingIdx).join("\n\n").trim();
      if (left && right) return [left, right];
    }

    return pickBestSplit(paragraphs, "\n\n");
  }

  // 2. Fallback: split single paragraph at sentence boundary (never mid-sentence).
  const sentences = splitIntoSentences(safe);
  if (sentences.length >= 2) {
    return pickBestSplit(sentences, " ");
  }

  // 3. Cannot split without breaking a sentence.
  return null;
}
