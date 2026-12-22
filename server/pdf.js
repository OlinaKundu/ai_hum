import { extractText, getDocumentProxy } from "unpdf";
import { cleanupText } from "../lib/cleanup.js";
import { reflowPdfParagraphs } from "../lib/chunker.js";
import { getLimits } from "./humanize.js";

export const MAX_PDF_BYTES = 15 * 1024 * 1024; // 15 MB

function makePdfError(message, status = 400, code = "PDF_ERROR") {
  return Object.assign(new Error(message), { status, code });
}

function hasPdfSignature(buffer) {
  const head = buffer.subarray(0, Math.min(buffer.length, 1024)).toString("latin1");
  return head.includes("%PDF-");
}

/**
 * Parse a human page-range string like "1-3, 5" into sorted unique 1-based page numbers.
 * Returns null if the input is empty/whitespace.
 */
export function parsePageRange(raw, totalPages = Infinity) {
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return null;
  }
  const text = String(raw).trim();
  const pages = new Set();
  const parts = text.split(",");

  for (const part of parts) {
    const token = part.trim();
    if (!token) continue;
    const rangeMatch = token.match(/^(\d+)\s*-\s*(\d+)$/);
    if (rangeMatch) {
      let start = Number(rangeMatch[1]);
      let end = Number(rangeMatch[2]);
      if (start < 1 || end < 1 || start > end) {
        throw makePdfError(
          `Invalid page range "${token}". Use ascending page numbers like "1-3, 5".`,
          400,
          "INVALID_PAGE_RANGE"
        );
      }
      if (end > totalPages) end = totalPages;
      for (let p = start; p <= end; p++) pages.add(p);
      continue;
    }
    if (/^\d+$/.test(token)) {
      const p = Number(token);
      if (p < 1) {
        throw makePdfError(
          `Invalid page number "${token}". Page numbers start at 1.`,
          400,
          "INVALID_PAGE_RANGE"
        );
      }
      if (p <= totalPages) pages.add(p);
      continue;
    }
    throw makePdfError(
      `Invalid page range "${token}". Use numbers and ranges like "1-3, 5".`,
      400,
      "INVALID_PAGE_RANGE"
    );
  }

  if (pages.size === 0) {
    throw makePdfError(
      totalPages < Infinity
        ? `No selected pages exist in this PDF (it has ${totalPages} page${totalPages === 1 ? "" : "s"}).`
        : "Page range did not contain any valid pages.",
      400,
      "INVALID_PAGE_RANGE"
    );
  }

  return [...pages].sort((a, b) => a - b);
}

/**
 * Extract and clean plain text from a PDF Buffer.
 * Runs completely locally using unpdf's bundled serverless PDF.js build.
 */
export async function extractPdfText(buffer, { pages } = {}) {
  if (!Buffer.isBuffer(buffer) && !(buffer instanceof Uint8Array)) {
    throw makePdfError("No PDF file data received.", 400, "EMPTY_PDF");
  }
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);

  if (buf.length === 0) {
    throw makePdfError("The uploaded PDF file is empty.", 400, "EMPTY_PDF");
  }
  if (buf.length > MAX_PDF_BYTES) {
    const mb = Math.round(MAX_PDF_BYTES / (1024 * 1024));
    throw makePdfError(
      `PDF is too large. Maximum file size is ${mb} MB.`,
      413,
      "PDF_TOO_LARGE"
    );
  }
  if (!hasPdfSignature(buf)) {
    throw makePdfError(
      "That file does not appear to be a valid PDF.",
      400,
      "INVALID_PDF"
    );
  }

  let pdf;
  try {
    pdf = await getDocumentProxy(new Uint8Array(buf));
    const totalPages = pdf.numPages;

    const selectedPages =
      typeof pages === "string"
        ? parsePageRange(pages, totalPages)
        : Array.isArray(pages) && pages.length > 0
          ? pages.filter((p) => Number.isInteger(p) && p >= 1 && p <= totalPages)
          : null;

    if (Array.isArray(pages) && pages.length > 0 && (!selectedPages || selectedPages.length === 0)) {
      throw makePdfError(
        `No selected pages exist in this PDF (it has ${totalPages} page${totalPages === 1 ? "" : "s"}).`,
        400,
        "INVALID_PAGE_RANGE"
      );
    }

    const extracted = await extractText(pdf, {
      mergePages: false,
      ...(selectedPages ? { pages: selectedPages } : {}),
    });

    const pageTexts = Array.isArray(extracted.text) ? extracted.text : [extracted.text];
    let removedHiddenCharacters = 0;
    const cleanedPages = pageTexts
      .map((page) => {
        const res = cleanupText(page || "", { preserveAlignment: true });
        removedHiddenCharacters += res.removedCount;
        return reflowPdfParagraphs(res.text);
      })
      .filter(Boolean);

    const text = cleanedPages.join("\n\n").trim();
    if (!text) {
      throw makePdfError(
        "No selectable text was found in this PDF. Scanned/image-only PDFs need OCR first.",
        422,
        "PDF_NO_TEXT"
      );
    }

    const { maxInputChars } = getLimits();
    return {
      text,
      totalPages,
      extractedPages: selectedPages ? selectedPages.length : totalPages,
      pages: selectedPages || Array.from({ length: totalPages }, (_, i) => i + 1),
      removedHiddenCharacters,
      exceedsLimit: text.length > maxInputChars,
      maxInputChars,
    };
  } catch (err) {
    if (err?.code && err?.status) throw err;
    const name = err?.name || "";
    const msg = String(err?.message || "");
    if (name === "PasswordException" || /password/i.test(msg)) {
      throw makePdfError(
        "This PDF is password-protected. Remove the password and try again.",
        422,
        "PDF_ENCRYPTED"
      );
    }
    throw makePdfError(
      `Could not read PDF: ${msg || "the file may be corrupted."}`,
      422,
      "PDF_PARSE_ERROR"
    );
  } finally {
    if (pdf && typeof pdf.destroy === "function") {
      await pdf.destroy().catch(() => {});
    }
  }
}
