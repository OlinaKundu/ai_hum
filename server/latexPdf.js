import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { parseDocumentBlocks, isHeadingLine } from "../lib/chunker.js";

const execFileAsync = promisify(execFile);

const COMPILE_TIMEOUT_MS = 45_000;

// Map common Unicode symbols/math/typography to safe LaTeX commands so standard
// Computer Modern / Latin Modern fonts render cleanly without missing glyphs.
const UNICODE_TO_LATEX = new Map([
  ["\u00A0", "~"],
  ["\u2013", "--"],
  ["\u2014", "---"],
  ["\u2018", "`"],
  ["\u2019", "'"],
  ["\u201C", "``"],
  ["\u201D", "''"],
  ["\u2026", "\\ldots{}"],
  ["\u2022", "\\textbullet{}"],
  ["\u2212", "$-$"],
  ["\u2032", "$'$"],
  ["\u2033", "$''$"],
  ["\u00B0", "$^{\\circ}$"],
  ["\u00B1", "$\\pm$"],
  ["\u00D7", "$\\times$"],
  ["\u00F7", "$\\div$"],
  ["\u00B7", "$\\cdot$"],
  ["\u00B9", "$^1$"],
  ["\u00B2", "$^2$"],
  ["\u00B3", "$^3$"],
  ["\u00BD", "$\\frac{1}{2}$"],
  ["\u00BC", "$\\frac{1}{4}$"],
  ["\u00BE", "$\\frac{3}{4}$"],
  ["\u00A7", "\\S{}"],
  ["\u00A9", "\\copyright{}"],
  ["\u00AE", "\\textregistered{}"],
  ["\u2122", "\\texttrademark{}"],
  ["\u20AC", "EUR"],
  ["\u00A3", "\\pounds{}"],
  ["\u00A5", "JPY"],
  ["\uFB00", "ff"],
  ["\uFB01", "fi"],
  ["\uFB02", "fl"],
  ["\uFB03", "ffi"],
  ["\uFB04", "ffl"],
  // Math relations & operators
  ["\u2208", "$\\in$"],
  ["\u2209", "$\\notin$"],
  ["\u220B", "$\\ni$"],
  ["\u2200", "$\\forall$"],
  ["\u2203", "$\\exists$"],
  ["\u2205", "$\\emptyset$"],
  ["\u2202", "$\\partial$"],
  ["\u2207", "$\\nabla$"],
  ["\u221E", "$\\infty$"],
  ["\u2211", "$\\sum$"],
  ["\u220F", "$\\prod$"],
  ["\u222B", "$\\int$"],
  ["\u221A", "$\\sqrt{}$"],
  ["\u2248", "$\\approx$"],
  ["\u2260", "$\\neq$"],
  ["\u2261", "$\\equiv$"],
  ["\u2264", "$\\leq$"],
  ["\u2265", "$\\geq$"],
  ["\u226A", "$\\ll$"],
  ["\u226B", "$\\gg$"],
  ["\u221D", "$\\propto$"],
  ["\u223C", "$\\sim$"],
  ["\u2243", "$\\simeq$"],
  ["\u2245", "$\\cong$"],
  ["\u2282", "$\\subset$"],
  ["\u2286", "$\\subseteq$"],
  ["\u2283", "$\\supset$"],
  ["\u2287", "$\\supseteq$"],
  ["\u222A", "$\\cup$"],
  ["\u2229", "$\\cap$"],
  ["\u2216", "$\\setminus$"],
  ["\u22C5", "$\\cdot$"],
  ["\u2295", "$\\oplus$"],
  ["\u2297", "$\\otimes$"],
  ["\u22A5", "$\\perp$"],
  ["\u2225", "$\\parallel$"],
  ["\u2190", "$\\leftarrow$"],
  ["\u2192", "$\\rightarrow$"],
  ["\u2194", "$\\leftrightarrow$"],
  ["\u21D0", "$\\Leftarrow$"],
  ["\u21D2", "$\\Rightarrow$"],
  ["\u21D4", "$\\Leftrightarrow$"],
  ["\u21A6", "$\\mapsto$"],
  ["\u22EF", "$\\cdots$"],
  ["\u22EE", "$\\vdots$"],
  ["\u22F1", "$\\ddots$"],
  ["\u2206", "$\\Delta$"],
  // Common blackboard/script math letters
  ["\u211D", "$\\mathbb{R}$"],
  ["\u2115", "$\\mathbb{N}$"],
  ["\u2124", "$\\mathbb{Z}$"],
  ["\u211A", "$\\mathbb{Q}$"],
  ["\u2102", "$\\mathbb{C}$"],
  ["\u2113", "$\\ell$"],
  // Greek lowercase
  ["\u03B1", "$\\alpha$"],
  ["\u03B2", "$\\beta$"],
  ["\u03B3", "$\\gamma$"],
  ["\u03B4", "$\\delta$"],
  ["\u03B5", "$\\epsilon$"],
  ["\u03F5", "$\\varepsilon$"],
  ["\u03B6", "$\\zeta$"],
  ["\u03B7", "$\\eta$"],
  ["\u03B8", "$\\theta$"],
  ["\u03D1", "$\\vartheta$"],
  ["\u03B9", "$\\iota$"],
  ["\u03BA", "$\\kappa$"],
  ["\u03BB", "$\\lambda$"],
  ["\u03BC", "$\\mu$"],
  ["\u03BD", "$\\nu$"],
  ["\u03BE", "$\\xi$"],
  ["\u03C0", "$\\pi$"],
  ["\u03C1", "$\\rho$"],
  ["\u03C3", "$\\sigma$"],
  ["\u03C4", "$\\tau$"],
  ["\u03C5", "$\\upsilon$"],
  ["\u03C6", "$\\phi$"],
  ["\u03D5", "$\\varphi$"],
  ["\u03C7", "$\\chi$"],
  ["\u03C8", "$\\psi$"],
  ["\u03C9", "$\\omega$"],
  // Greek uppercase
  ["\u0393", "$\\Gamma$"],
  ["\u0394", "$\\Delta$"],
  ["\u0398", "$\\Theta$"],
  ["\u039B", "$\\Lambda$"],
  ["\u039E", "$\\Xi$"],
  ["\u03A0", "$\\Pi$"],
  ["\u03A3", "$\\Sigma$"],
  ["\u03A6", "$\\Phi$"],
  ["\u03A8", "$\\Psi$"],
  ["\u03A9", "$\\Omega$"],
  // Arrows / checkmarks
  ["\u2713", "$\\checkmark$"],
  ["\u2714", "$\\checkmark$"],
  ["\u2717", "x"],
  ["\u2718", "x"],
  // Subscripts / superscripts sometimes found in PDF text
  ["\u2070", "$^0$"],
  ["\u2074", "$^4$"],
  ["\u2075", "$^5$"],
  ["\u2076", "$^6$"],
  ["\u2077", "$^7$"],
  ["\u2078", "$^8$"],
  ["\u2079", "$^9$"],
  ["\u207A", "$^+$"],
  ["\u207B", "$^-$"],
  ["\u207F", "$^n$"],
  ["\u2080", "$_0$"],
  ["\u2081", "$_1$"],
  ["\u2082", "$_2$"],
  ["\u2083", "$_3$"],
  ["\u2084", "$_4$"],
  ["\u2085", "$_5$"],
  ["\u2086", "$_6$"],
  ["\u2087", "$_7$"],
  ["\u2088", "$_8$"],
  ["\u2089", "$_9$"],
]);

const LATEX_SPECIALS = {
  "\\": "\\textbackslash{}",
  "{": "\\{",
  "}": "\\}",
  "$": "\\$",
  "&": "\\&",
  "#": "\\#",
  "_": "\\_",
  "%": "\\%",
  "~": "\\textasciitilde{}",
  "^": "\\textasciicircum{}",
};

/**
 * Escape plain text safely for LaTeX while converting common Unicode math/typography.
 */
export function escapeLatex(input) {
  const str = String(input ?? "").replace(/\r\n?/g, "\n");
  let out = "";
  for (const ch of str) {
    if (LATEX_SPECIALS[ch]) {
      out += LATEX_SPECIALS[ch];
      continue;
    }
    const mapped = UNICODE_TO_LATEX.get(ch);
    if (mapped !== undefined) {
      out += mapped;
      continue;
    }
    // Strip control chars other than newline/tab.
    const code = ch.codePointAt(0);
    if (code < 0x20 && ch !== "\n" && ch !== "\t") continue;
    // Strip combining zero-width / bidi leftovers if any.
    if (
      code === 0x200b ||
      code === 0x200c ||
      code === 0x200d ||
      code === 0xfeff
    ) {
      continue;
    }
    out += ch;
  }
  // Support **bold** Markdown cleanly without breaking literal asterisks.
  return out;
}

function formatInlineMarkdown(text) {
  // Split around inline code `...` and **bold** spans cleanly.
  const parts = String(text ?? "").split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/g);
  return parts
    .map((part) => {
      if (part.startsWith("`") && part.endsWith("`") && part.length >= 2) {
        return `\\texttt{${escapeLatex(part.slice(1, -1))}}`;
      }
      if (part.startsWith("**") && part.endsWith("**") && part.length >= 4) {
        return `\\textbf{${escapeLatex(part.slice(2, -2))}}`;
      }
      return escapeLatex(part);
    })
    .join("");
}

function renderHeading(text) {
  const t = text.trim();
  const md = t.match(/^(#{1,6})\s+(.*)$/);
  if (md) {
    const level = md[1].length;
    const title = formatInlineMarkdown(md[2].trim());
    if (level === 1) return `\\section*{${title}}`;
    if (level === 2) return `\\subsection*{${title}}`;
    return `\\subsubsection*{${title}}`;
  }
  // Sub-numbered headings like "2.1 Methods" or "A. Overview" -> subsection*.
  if (/^(?:\d+\.\d+|[A-Z]\.)\s+/.test(t)) {
    return `\\subsection*{${formatInlineMarkdown(t)}}`;
  }
  return `\\section*{${formatInlineMarkdown(t)}}`;
}

function parseTableRows(rawText) {
  const lines = rawText
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0);

  let caption = "";
  let dataLines = lines;
  if (lines.length > 1 && /^\s*Table\s+\d+(?:\.\d+)?(?:\s*[:.\-—]|$)/i.test(lines[0])) {
    caption = lines[0].trim();
    dataLines = lines.slice(1);
  }

  const isPipe = dataLines.some((l) => l.includes("|"));
  let rows = [];
  if (isPipe) {
    for (const line of dataLines) {
      if (/^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$/.test(line)) {
        continue; // separator row
      }
      const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
      rows.push(trimmed.split("|").map((c) => c.trim()));
    }
  } else {
    rows = dataLines.map((line) => {
      if (line.includes("\t")) {
        return line.split(/\t+/).map((c) => c.trim());
      }
      return line.trim().split(/[ ]{3,}/).map((c) => c.trim());
    });
  }

  const colCount = Math.max(0, ...rows.map((r) => r.length));
  return { caption, rows, colCount };
}

function renderTable(rawText, { safeFallback = false } = {}) {
  const { caption, rows, colCount } = parseTableRows(rawText);
  if (safeFallback || colCount < 2 || colCount > 12 || rows.length === 0) {
    const body = rawText
      .split("\n")
      .map((l) => escapeLatex(l))
      .join(" \\\\\n");
    return `\\begin{quote}\n\\small\\ttfamily\n${body}\n\\end{quote}`;
  }

  const padRow = (r) => {
    const out = r.slice(0, colCount);
    while (out.length < colCount) out.push("");
    return out;
  };

  const widthFrac = Math.max(0.08, Math.floor((0.92 / colCount) * 100) / 100);
  const colSpec = Array(colCount)
    .fill(`>{\\raggedright\\arraybackslash}p{${widthFrac}\\textwidth}`)
    .join(" ");

  const lines = [];
  lines.push("\\begin{center}");
  if (caption) {
    lines.push(`\\textbf{${formatInlineMarkdown(caption)}}\\\\[4pt]`);
  }
  lines.push("\\small");
  lines.push(`\\begin{tabular}{${colSpec}}`);
  lines.push("\\toprule");

  const header = padRow(rows[0]).map((c) => `\\textbf{${formatInlineMarkdown(c)}}`);
  lines.push(`${header.join(" & ")} \\\\`);
  lines.push("\\midrule");

  for (let i = 1; i < rows.length; i++) {
    const cells = padRow(rows[i]).map((c) => formatInlineMarkdown(c));
    lines.push(`${cells.join(" & ")} \\\\`);
  }

  lines.push("\\bottomrule");
  lines.push("\\end{tabular}");
  lines.push("\\end{center}");
  return lines.join("\n");
}

function renderEquation(rawText, { safeFallback = false } = {}) {
  const trimmed = rawText.trim();
  if (safeFallback) {
    const escaped = trimmed
      .split("\n")
      .map((l) => escapeLatex(l))
      .join(" \\\\\n");
    return `\\begin{quote}\n${escaped}\n\\end{quote}`;
  }

  if (/^\\begin\{(equation\*?|align\*?|gather\*?|multline\*?|eqnarray\*?|math|displaymath|cases)\}/i.test(trimmed)) {
    return trimmed;
  }
  if (/^\$\$[\s\S]*\$\$$/.test(trimmed)) {
    const inner = trimmed.slice(2, -2).trim();
    return `\\[\n${inner}\n\\]`;
  }
  if (/^\\\[[\s\S]*\\\]$/.test(trimmed)) {
    return trimmed;
  }
  // If it already contains LaTeX math commands, wrap in display math directly.
  if (/\\[a-zA-Z]+/.test(trimmed)) {
    return `\\[\n${trimmed}\n\\]`;
  }
  // Plain Unicode formula: render safely with our escaper inside a centered line.
  const escaped = trimmed
    .split("\n")
    .map((l) => escapeLatex(l))
    .join(" \\\\\n");
  return `\\begin{center}\n${escaped}\n\\end{center}`;
}

function renderReferences(rawText) {
  const lines = rawText.split("\n");
  const out = [];
  let first = true;
  let currentEntry = "";

  const flushEntry = () => {
    if (!currentEntry.trim()) return;
    out.push(`\\noindent\\hangindent=1.5em\\hangafter=1 ${formatInlineMarkdown(currentEntry.trim())}\\par`);
    currentEntry = "";
  };

  for (const rawLine of lines) {
    const t = rawLine.trim();
    if (!t) {
      flushEntry();
      continue;
    }
    if (first && isHeadingLine(t)) {
      out.push(renderHeading(t));
      first = false;
      continue;
    }
    first = false;
    if (/^(?:\[\d+\]|\d+[.)])\s+/.test(t)) {
      flushEntry();
      currentEntry = t;
    } else if (currentEntry) {
      currentEntry += ` ${t}`;
    } else {
      currentEntry = t;
    }
  }
  flushEntry();
  return out.join("\n");
}

function renderProse(rawText) {
  const lines = rawText.split("\n").map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) return "";
  // Keep bullet/numbered list lines separated cleanly.
  const isList = lines.some((l) => /^(?:[-*•]\s+|\d+[.)]\s+)/.test(l));
  if (isList) {
    return lines
      .map((l) => `${formatInlineMarkdown(l)}\\\\`)
      .join("\n")
      .replace(/\\\\$/, "");
  }
  return formatInlineMarkdown(lines.join(" "));
}

/**
 * Convert document text into a clean standalone LaTeX source string (internal only).
 */
export function buildLatexSource(text, { title = "", safeFallback = false } = {}) {
  const blocks = parseDocumentBlocks(text);
  const bodyParts = [];

  for (const block of blocks) {
    if (block.kind === "heading") {
      bodyParts.push(renderHeading(block.text));
    } else if (block.kind === "references") {
      bodyParts.push(renderReferences(block.text));
    } else if (block.kind === "table") {
      bodyParts.push(renderTable(block.text, { safeFallback }));
    } else if (block.kind === "equation") {
      bodyParts.push(renderEquation(block.text, { safeFallback }));
    } else {
      const rendered = renderProse(block.text);
      if (rendered) bodyParts.push(rendered);
    }
  }

  const titleBlock = title
    ? `\\begin{center}\n{\\LARGE\\bfseries ${formatInlineMarkdown(title)}\\par}\n\\vspace{0.6em}\n\\end{center}\n`
    : "";

  return `\\documentclass[11pt,a4paper]{article}
\\usepackage[margin=0.9in]{geometry}
\\usepackage{amsmath,amssymb}
\\usepackage{booktabs}
\\usepackage{array}
\\usepackage[T1]{fontenc}
\\usepackage{parskip}
\\setlength{\\parindent}{0pt}
\\setlength{\\parskip}{0.6em}
\\sloppy
\\begin{document}
${titleBlock}${bodyParts.join("\n\n")}
\\end{document}
`;
}

export function sanitizePdfFilename(rawName) {
  const base = path
    .basename(String(rawName || "document"))
    .replace(/\.(pdf|tex|txt)$/i, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return `${base || "document"}-humanized.pdf`;
}

let cachedAvailability = null;

/**
 * Check whether xelatex is installed and runnable.
 */
export async function checkLatexAvailable() {
  if (cachedAvailability !== null) return cachedAvailability;
  try {
    await execFileAsync("xelatex", ["--version"], { timeout: 5000 });
    cachedAvailability = { available: true, engine: "xelatex" };
  } catch {
    cachedAvailability = { available: false, engine: "xelatex" };
  }
  return cachedAvailability;
}

async function runXelatex(tmpDir, texPath) {
  await execFileAsync(
    "xelatex",
    [
      "-interaction=nonstopmode",
      "-halt-on-error",
      `-output-directory=${tmpDir}`,
      texPath,
    ],
    {
      timeout: COMPILE_TIMEOUT_MS,
      maxBuffer: 4 * 1024 * 1024,
    }
  );
}

/**
 * Compile text into a PDF Buffer using LaTeX (xelatex) inside a temporary
 * directory. Always removes all temp files (.tex, .aux, .log, .pdf) before
 * returning — only the PDF bytes are returned.
 */
export async function renderPdfViaLatex(text, { title = "", filename = "document" } = {}) {
  const safeText = typeof text === "string" ? text.trim() : "";
  if (!safeText) {
    throw Object.assign(new Error("There is no text to export as PDF."), {
      status: 400,
      code: "EMPTY_EXPORT",
    });
  }

  const avail = await checkLatexAvailable();
  if (!avail.available) {
    throw Object.assign(
      new Error("LaTeX (xelatex) is not installed on this machine, so PDF export is unavailable."),
      { status: 503, code: "LATEX_UNAVAILABLE" }
    );
  }

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "humanizer-pdf-"));
  const texPath = path.join(tmpDir, "document.tex");
  const pdfPath = path.join(tmpDir, "document.pdf");

  try {
    const primaryTex = buildLatexSource(safeText, { title, safeFallback: false });
    await fs.writeFile(texPath, primaryTex, "utf8");

    try {
      await runXelatex(tmpDir, texPath);
    } catch {
      // Retry once with equations and tables safely escaped so malformed source math
      // never blocks getting a clean PDF back.
      const fallbackTex = buildLatexSource(safeText, { title, safeFallback: true });
      await fs.writeFile(texPath, fallbackTex, "utf8");
      try {
        await runXelatex(tmpDir, texPath);
      } catch (fallbackErr) {
        const detail = String(fallbackErr?.stderr || fallbackErr?.stdout || fallbackErr?.message || "")
          .split("\n")
          .filter((l) => /^!|error/i.test(l))
          .slice(0, 3)
          .join(" ")
          .trim();
        throw Object.assign(
          new Error(`Failed to compile PDF${detail ? `: ${detail}` : "."}`),
          { status: 500, code: "PDF_COMPILE_ERROR" }
        );
      }
    }

    const pdfBuffer = await fs.readFile(pdfPath);
    return {
      buffer: pdfBuffer,
      filename: sanitizePdfFilename(filename),
    };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}
