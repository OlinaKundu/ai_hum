import "dotenv/config";
import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  humanizeText,
  planDocumentChunks,
  humanizeSingleChunk,
  getLimits,
  TONES,
  STRENGTHS,
  LENGTHS,
  MODES,
} from "./humanize.js";
import {
  getProviderName,
  listProviders,
  checkProviderReadiness,
} from "./providers/index.js";
import { extractPdfText, MAX_PDF_BYTES } from "./pdf.js";
import { renderPdfViaLatex, checkLatexAvailable } from "./latexPdf.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "..");

const CHUNK_TIMEOUT_MS = 120_000;

const app = express();
// 2 MB comfortably fits 100,000 multi-byte UTF-8 characters plus JSON overhead and voice sample.
app.use(express.json({ limit: "2mb" }));

// Serve the frontend and expose shared pure utilities from lib/.
app.use(express.static(path.join(ROOT, "public")));
app.use("/lib", express.static(path.join(ROOT, "lib")));

function attachAbortHelpers(res) {
  const requestController = new AbortController();
  const onClose = () => {
    if (!res.writableEnded) requestController.abort();
  };
  res.on("close", onClose);

  const createChunkSignal = () => {
    const chunkController = new AbortController();
    const timer = setTimeout(() => chunkController.abort(), CHUNK_TIMEOUT_MS);
    const onRequestAbort = () => chunkController.abort();
    requestController.signal.addEventListener("abort", onRequestAbort, {
      once: true,
    });
    return {
      signal: chunkController.signal,
      cleanup: () => {
        clearTimeout(timer);
        requestController.signal.removeEventListener("abort", onRequestAbort);
      },
    };
  };

  return {
    signal: requestController.signal,
    createChunkSignal,
    dispose: () => res.off("close", onClose),
  };
}

app.get("/api/health", async (_req, res) => {
  const [readiness, pdfExport] = await Promise.all([
    checkProviderReadiness(),
    checkLatexAvailable(),
  ]);
  const limits = getLimits();
  res.json({
    ok: true,
    provider: getProviderName(),
    model: readiness.model,
    ready: readiness.ready,
    statusMessage: readiness.message,
    providers: listProviders(),
    pdfExport,
    limits: {
      maxInputChars: limits.maxInputChars,
      chunkChars: limits.chunkChars,
      groqTpmLimit: limits.groqTpmLimit,
      maxVoiceSampleChars: limits.maxVoiceSampleChars,
      maxPdfBytes: MAX_PDF_BYTES,
    },
    options: {
      tones: TONES,
      strengths: STRENGTHS,
      lengths: LENGTHS,
      modes: MODES,
    },
  });
});

app.post("/api/plan-chunks", (req, res) => {
  const {
    text,
    tone = "neutral",
    strength = "medium",
    length = "same",
    mode = "rewrite",
    voiceSample = "",
  } = req.body || {};

  try {
    const plan = planDocumentChunks({
      text,
      tone,
      strength,
      length,
      mode,
      voiceSample,
    });
    res.json({ ok: true, ...plan });
  } catch (err) {
    const status = Number.isInteger(err?.status) ? err.status : 500;
    res.status(status).json({
      ok: false,
      error: err?.message || "Could not prepare sections.",
      code: err?.code || "PLAN_ERROR",
    });
  }
});

app.post("/api/humanize-chunk", async (req, res) => {
  const {
    text,
    tone = "neutral",
    strength = "medium",
    length = "same",
    mode = "rewrite",
    voiceSample = "",
    protected: isProtected = false,
    kind = "prose",
    auditPass = false,
  } = req.body || {};

  const wantsStream = (req.get("accept") || "").includes("application/x-ndjson");
  const abort = attachAbortHelpers(res);

  if (wantsStream) {
    res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();
  }

  const writeEvent = (obj) => {
    if (res.writableEnded) return;
    res.write(`${JSON.stringify(obj)}\n`);
  };

  try {
    const result = await humanizeSingleChunk({
      text,
      tone,
      strength,
      length,
      mode,
      voiceSample,
      isProtected: Boolean(isProtected),
      kind,
      auditPass: Boolean(auditPass),
      signal: abort.signal,
      onWait: wantsStream
        ? (info) => writeEvent({ type: "wait", ...info })
        : undefined,
      onAudit: wantsStream
        ? (info) => writeEvent({ type: "audit", ...info })
        : undefined,
    });
    if (wantsStream) {
      writeEvent({ type: "result", ok: true, ...result });
      res.end();
    } else {
      res.json({ ok: true, ...result });
    }
  } catch (err) {
    if (res.writableEnded) return;
    const isAbort = err?.name === "AbortError";
    const status = isAbort ? 504 : Number.isInteger(err?.status) ? err.status : 500;
    const payload = {
      ok: false,
      error: isAbort
        ? "This section timed out. You can retry just this section."
        : err?.message || "Request failed.",
      code: isAbort ? "TIMEOUT" : err?.code || "ERROR",
    };
    if (wantsStream) {
      writeEvent({ type: "error", status, ...payload });
      res.end();
    } else {
      res.status(status).json(payload);
    }
  } finally {
    abort.dispose();
  }
});

app.post("/api/humanize", async (req, res) => {
  const {
    text,
    tone = "neutral",
    strength = "medium",
    length = "same",
    mode = "rewrite",
    voiceSample = "",
  } = req.body || {};

  const abort = attachAbortHelpers(res);

  try {
    const result = await humanizeText({
      text,
      tone,
      strength,
      length,
      mode,
      voiceSample,
      signal: abort.signal,
      createChunkSignal: abort.createChunkSignal,
    });
    res.json({ ok: true, ...result });
  } catch (err) {
    if (res.writableEnded) return;
    if (err?.name === "AbortError") {
      res.status(504).json({
        ok: false,
        error: "The request timed out. Try shorter text or try again.",
        code: "TIMEOUT",
      });
      return;
    }

    const status = Number.isInteger(err?.status) ? err.status : 500;
    const message =
      status >= 500
        ? err?.message || "Something went wrong while rewriting the text."
        : err?.message || "Request failed.";
    res.status(status).json({
      ok: false,
      error: message,
      code: err?.code || "ERROR",
      ...(Number.isInteger(err?.failedChunkIndex)
        ? { failedChunkIndex: err.failedChunkIndex }
        : {}),
    });
  } finally {
    abort.dispose();
  }
});

app.post(
  "/api/extract-pdf",
  express.raw({
    type: ["application/pdf", "application/octet-stream"],
    limit: MAX_PDF_BYTES,
  }),
  async (req, res) => {
    try {
      const rawName = req.get("x-file-name") || "document.pdf";
      let filename = rawName;
      try {
        filename = decodeURIComponent(rawName);
      } catch {
        // Keep raw header if not URI-encoded.
      }
      const pages = typeof req.query.pages === "string" ? req.query.pages : undefined;
      const result = await extractPdfText(req.body, { pages });
      res.json({ ok: true, filename, ...result });
    } catch (err) {
      const status = Number.isInteger(err?.status) ? err.status : 500;
      res.status(status).json({
        ok: false,
        error: err?.message || "Failed to extract text from PDF.",
        code: err?.code || "PDF_ERROR",
      });
    }
  }
);

app.post("/api/export-pdf", async (req, res) => {
  const { text, title = "", filename = "document" } = req.body || {};
  try {
    const result = await renderPdfViaLatex(text, { title, filename });
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${result.filename}"`
    );
    res.setHeader("X-Export-Filename", result.filename);
    res.send(result.buffer);
  } catch (err) {
    const status = Number.isInteger(err?.status) ? err.status : 500;
    res.status(status).json({
      ok: false,
      error: err?.message || "Failed to generate PDF.",
      code: err?.code || "PDF_COMPILE_ERROR",
    });
  }
});

// Convert body-parser errors (e.g. oversized payload or invalid JSON) to clean JSON.
app.use((err, req, res, next) => {
  if (!err) return next();
  if (err.type === "entity.too.large") {
    const isPdf = req.path === "/api/extract-pdf";
    const mb = Math.round(MAX_PDF_BYTES / (1024 * 1024));
    res.status(413).json({
      ok: false,
      error: isPdf
        ? `PDF is too large. Maximum file size is ${mb} MB.`
        : "Request body is too large.",
      code: isPdf ? "PDF_TOO_LARGE" : "PAYLOAD_TOO_LARGE",
    });
    return;
  }
  if (err instanceof SyntaxError && "body" in err) {
    res.status(400).json({
      ok: false,
      error: "Invalid JSON request body.",
      code: "INVALID_JSON",
    });
    return;
  }
  next(err);
});

// Return JSON 404 for unknown API routes instead of index.html.
app.all("/api/*", (req, res) => {
  res.status(404).json({
    ok: false,
    error: `API endpoint not found: ${req.method} ${req.path}`,
    code: "NOT_FOUND",
  });
});

// Fallback to index.html for root/frontend paths.
app.get("*", (_req, res) => {
  res.sendFile(path.join(ROOT, "public", "index.html"));
});

const isDirectRun =
  !process.env.VERCEL &&
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === __filename;

if (isDirectRun) {
  const port = Number(process.env.PORT) || 3000;
  const host = process.env.HOST || "127.0.0.1";
  app.listen(port, host, () => {
    const limits = getLimits();
    console.log(`Humanizer running at http://${host}:${port}`);
    console.log(`Provider: ${getProviderName()}`);
    console.log(
      `Limits: MAX_INPUT_CHARS=${limits.maxInputChars}, CHUNK_CHARS=${limits.chunkChars}, GROQ_TPM_LIMIT=${limits.groqTpmLimit}`
    );
  });
}

export default app;
