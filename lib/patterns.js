/**
 * Rule-based AI-writing pattern scanner (no LLM).
 * Inspired by Wikipedia's "Signs of AI writing" and blader/humanizer (MIT).
 *
 * Designed to be transparent and conservative:
 * - Ignores direct double-quoted text and fenced/inline code.
 * - Marks individual weak tells (like a single stock word or dash) separately
 *   from strong structural tells so counts stay honest.
 */

const PATTERN_RULES = [
  // A. Staging instead of stating
  {
    id: "not_x_but_y",
    category: "Staging",
    label: "Not X, but Y contrast",
    strength: "strong",
    regex:
      /\b(?:not just|not only|isn['’]t just|it['’]s not (?:just|merely|simply)|not merely|rather than simply|less about)\b(?:[^.!?\n]{1,90}\b(?:but|it['’]s|more about)\b|[^.!?\n]{1,80}\.\s+it['’]s\b)/gi,
  },
  {
    id: "one_line_closer",
    category: "Staging",
    label: "Generic closer / verdict",
    strength: "strong",
    regex:
      /\b(?:let that sink in|that['’]s the real win|that is the real win|this matters because|and that makes all the difference|at the end of the day|in conclusion|to sum up|all in all)\b|\b(?:ultimately|overall),/gi,
  },
  {
    id: "fake_profundity",
    category: "Staging",
    label: "Sound-deep phrasing",
    strength: "strong",
    regex:
      /\b(?:at its core|what really matters|the deeper issue|the currency of|the architecture of|the real question is|the bottom line is)\b/gi,
  },
  {
    id: "staged_runup",
    category: "Staging",
    label: "Staged run-up / throat clearing",
    strength: "strong",
    regex:
      /\b(?:here['’]s the thing|here['’]s what you need to know|let['’]s dive in|let['’]s explore|let['’]s break (?:this|it) down|the part (?:nobody|no one) tells you|i['’]m (?:thrilled|excited) to announce|we['’]re (?:thrilled|excited) to announce|in today['’]s (?:fast-paced |ever-changing |digital |modern )?world|it(?:'|’|\s+i)s important to note(?: that)?|it is worth noting(?: that)?|it is evident(?: that)?|plays a (?:critical|crucial|key|vital|pivotal) role|due to the fact that|a wide range of|needless to say)\b/gi,
  },
  {
    id: "arguing_with_no_one",
    category: "Staging",
    label: "Unprompted disclaimer",
    strength: "strong",
    regex:
      /\b(?:i['’]m not saying|don['’]t get me wrong|some might say|a tempting approach would be|let['’]s be clear)\b|\bto be clear,/gi,
  },

  // B. Rhythm by rule
  {
    id: "stacked_qualifiers",
    category: "Rhythm",
    label: "Stacked hedges / qualifiers",
    strength: "weak",
    regex:
      /\b(?:could potentially|might arguably|may possibly|potentially could|might potentially|could arguably|arguably might|seems? to suggest|tends? to indicate)\b/gi,
  },

  // C. Inflation and borrowed authority
  {
    id: "stock_ai_words",
    category: "Inflation",
    label: "Overused AI vocabulary",
    strength: "weak",
    regex:
      /\b(?:delve|delving|tapestry|testament|pivotal|crucial|underscore|underscores|intricate|landscape|vibrant|robust|showcase|showcases|additionally|moreover|furthermore|enduring|quietly|meaningful|realm|beacon|embark|foster|fostering|synergy|holistic|leverage|leveraging|seamlessly|seamless|game[- ]changer|unlock(?:ing)?|elevat(?:e|ing)|multifaceted|nuanced|comprehensive|cornerstone|linchpin)\b/gi,
  },
  {
    id: "inflated_significance",
    category: "Inflation",
    label: "Inflated significance",
    strength: "strong",
    regex:
      /\b(?:marks a pivotal moment|a major milestone|a turning point|changes how (?:teams|people|we) think about|poised to reshape|redefines? the|transforming the landscape|shapes? the future of)\b/gi,
  },
  {
    id: "shallow_ing_tail",
    category: "Inflation",
    label: "Shallow -ing interpretation",
    strength: "strong",
    regex:
      /,\s*(?:highlighting|underscoring|reflecting|symbolizing|showcasing|emphasizing|fostering|cementing|reinforcing|paving the way)\b/gi,
  },
  {
    id: "sales_language",
    category: "Inflation",
    label: "Promotional / sales phrasing",
    strength: "strong",
    regex:
      /\b(?:nestled in the heart of|breathtaking|groundbreaking|must-visit|unmatched|unparalleled|cutting-edge|world-class|next-level|best-in-class|empowering you to|send with confidence)\b/gi,
  },
  {
    id: "borrowed_authority",
    category: "Inflation",
    label: "Vague borrowed authority",
    strength: "weak",
    regex:
      /\b(?:experts say|industry experts|many experts|studies show|research suggests|it is widely (?:believed|known|accepted))\b/gi,
  },
  {
    id: "avoiding_be_have",
    category: "Inflation",
    label: "Avoiding is / are / has",
    strength: "weak",
    regex:
      /\b(?:serves as|stands as|boasts a|boasts an|acts as a|functions as)\b/gi,
  },

  // E. Leftovers from chat and draft
  {
    id: "chatbot_residue",
    category: "Chat residue",
    label: "Chatbot opener / sign-off",
    strength: "strong",
    regex:
      /\b(?:you['’]re absolutely right|i['’]d be happy to help|i hope this helps|let me know if you['’]d like(?: me to)?|want me to go deeper|feel free to ask)\b|\b(?:great question|certainly|of course|absolutely)!/gi,
  },
  {
    id: "knowledge_disclaimer",
    category: "Chat residue",
    label: "Knowledge-limit disclaimer",
    strength: "strong",
    regex:
      /\b(?:as of my (?:last|knowledge)|my training cutoff|not publicly available|little is known about|no publicly available information)\b/gi,
  },
];

// Replace protected spans (code blocks, inline code, double-quoted quotes)
// with spaces of equal length so match indices remain aligned with the original.
function maskProtectedSpans(text) {
  const blank = (m) => " ".repeat(m.length);
  return text
    .replace(/```[\s\S]*?```/g, blank)
    .replace(/`[^`\n]*`/g, blank)
    .replace(/“[^”\n]{1,400}”/g, blank)
    .replace(/"[^"\n]{1,400}"/g, blank);
}

// Count em-dashes / spaced en-dashes / double hyphens used as clause connectors.
// Numeric ranges like 20–25 or 12-18 are excluded.
function findClauseDashes(masked, original) {
  const re = /\u2014|\s\u2013\s|\s--\s/g;
  const hits = [];
  let m;
  while ((m = re.exec(masked)) !== null) {
    hits.push({
      index: m.index,
      text: original.slice(m.index, m.index + m[0].length),
    });
  }
  const words = (masked.match(/[\p{L}\p{N}]+/gu) || []).length;
  // Flag only when clustered (at least 3, or >= 2 per ~100 words).
  const threshold = Math.max(3, Math.ceil(words / 60));
  if (hits.length < threshold) return [];
  return hits;
}

// Detect 3+ consecutive sentences starting with the exact same opening word.
function findRepeatedOpenings(masked, original) {
  const sentenceRe = /[^.!?…\n]+[.!?…]+|[^.!?…\n]+$/g;
  const sentences = [];
  let m;
  while ((m = sentenceRe.exec(masked)) !== null) {
    const raw = m[0];
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const firstWordMatch = trimmed.match(/^([A-Za-z][A-Za-z'’]*)\b/);
    if (!firstWordMatch) {
      sentences.push(null);
      continue;
    }
    const leadOffset = raw.indexOf(firstWordMatch[1]);
    sentences.push({
      word: firstWordMatch[1].toLowerCase(),
      index: m.index + leadOffset,
      length: firstWordMatch[1].length,
    });
  }

  const hits = [];
  let i = 0;
  while (i < sentences.length) {
    if (!sentences[i]) {
      i += 1;
      continue;
    }
    let j = i + 1;
    while (j < sentences.length && sentences[j]?.word === sentences[i].word) {
      j += 1;
    }
    if (j - i >= 3) {
      const start = sentences[i].index;
      const last = sentences[j - 1];
      hits.push({
        index: start,
        text: `${original.slice(start, start + sentences[i].length)}… (×${j - i} sentences)`,
      });
      void last;
    }
    i = j;
  }
  return hits;
}

/**
 * Scan text for common AI-writing tells using deterministic rules.
 * @param {string} input
 * @returns {{
 *   total: number,
 *   strong: number,
 *   weak: number,
 *   byPattern: Array<{ id: string, category: string, label: string, strength: string, count: number, examples: string[] }>,
 *   matches: Array<{ id: string, category: string, label: string, strength: string, index: number, text: string }>
 * }}
 */
export function scanPatterns(input) {
  const original = typeof input === "string" ? input : "";
  if (!original.trim()) {
    return { total: 0, strong: 0, weak: 0, byPattern: [], matches: [] };
  }

  const masked = maskProtectedSpans(original);
  const matches = [];
  const byPattern = [];

  for (const rule of PATTERN_RULES) {
    rule.regex.lastIndex = 0;
    const found = [];
    let m;
    while ((m = rule.regex.exec(masked)) !== null) {
      const snippet = original.slice(m.index, m.index + m[0].length).trim();
      if (!snippet) continue;
      found.push({ index: m.index, text: snippet });
      matches.push({
        id: rule.id,
        category: rule.category,
        label: rule.label,
        strength: rule.strength,
        index: m.index,
        text: snippet,
      });
    }
    if (found.length > 0) {
      byPattern.push({
        id: rule.id,
        category: rule.category,
        label: rule.label,
        strength: rule.strength,
        count: found.length,
        examples: [...new Set(found.map((f) => f.text))].slice(0, 4),
      });
    }
  }

  // Clustered clause dashes
  const dashHits = findClauseDashes(masked, original);
  if (dashHits.length > 0) {
    byPattern.push({
      id: "dash_overuse",
      category: "Rhythm",
      label: "Heavy dash usage",
      strength: "weak",
      count: dashHits.length,
      examples: ["—"],
    });
    for (const hit of dashHits) {
      matches.push({
        id: "dash_overuse",
        category: "Rhythm",
        label: "Heavy dash usage",
        strength: "weak",
        index: hit.index,
        text: hit.text.trim() || "—",
      });
    }
  }

  // Repeated sentence openings (3+ in a row)
  const repeatHits = findRepeatedOpenings(masked, original);
  if (repeatHits.length > 0) {
    byPattern.push({
      id: "repeated_openings",
      category: "Rhythm",
      label: "Repeated sentence openings",
      strength: "strong",
      count: repeatHits.length,
      examples: repeatHits.slice(0, 3).map((h) => h.text),
    });
    for (const hit of repeatHits) {
      matches.push({
        id: "repeated_openings",
        category: "Rhythm",
        label: "Repeated sentence openings",
        strength: "strong",
        index: hit.index,
        text: hit.text,
      });
    }
  }

  // Sort strong first, then highest count.
  byPattern.sort((a, b) => {
    if (a.strength !== b.strength) return a.strength === "strong" ? -1 : 1;
    return b.count - a.count;
  });

  const strong = matches.filter((x) => x.strength === "strong").length;
  const weak = matches.filter((x) => x.strength === "weak").length;

  return {
    total: matches.length,
    strong,
    weak,
    byPattern,
    matches,
  };
}
