import { computeStats } from "/lib/stats.js";
import { scanPatterns } from "/lib/patterns.js";
import { checkPreservation } from "/lib/preservation.js";
import {
  MAX_INPUT_CHARS as DEFAULT_MAX_INPUT_CHARS,
  CHUNK_CHARS as DEFAULT_CHUNK_CHARS,
  MAX_VOICE_SAMPLE_CHARS as DEFAULT_MAX_VOICE_SAMPLE_CHARS,
} from "/lib/config.js";
import { diffWords } from "/diff.js";

const originalPanel = document.getElementById("originalPanel");
const pdfInput = document.getElementById("pdfInput");
const uploadPdfBtn = document.getElementById("uploadPdfBtn");
const pdfBar = document.getElementById("pdfBar");
const pdfNameEl = document.getElementById("pdfName");
const pdfPagesMetaEl = document.getElementById("pdfPagesMeta");
const pdfPagesInput = document.getElementById("pdfPagesInput");
const pdfReloadBtn = document.getElementById("pdfReloadBtn");
const pdfDismissBtn = document.getElementById("pdfDismissBtn");

const inputEl = document.getElementById("inputText");
const outputEl = document.getElementById("outputText");
const modeEl = document.getElementById("mode");
const toneEl = document.getElementById("tone");
const strengthEl = document.getElementById("strength");
const lengthEl = document.getElementById("length");
const auditPassEl = document.getElementById("auditPass");
const voiceSampleEl = document.getElementById("voiceSample");
const voiceCharsEl = document.getElementById("voiceChars");
const voiceSummaryMeta = document.getElementById("voiceSummaryMeta");

const previewBtn = document.getElementById("previewBtn");
const humanizeBtn = document.getElementById("humanizeBtn");
const cancelBtn = document.getElementById("cancelBtn");
const copyBtn = document.getElementById("copyBtn");
const downloadPdfBtn = document.getElementById("downloadPdfBtn");
const useAsInputBtn = document.getElementById("useAsInputBtn");
const clearBtn = document.getElementById("clearBtn");

const progressSection = document.getElementById("progressSection");
const progressTitle = document.getElementById("progressTitle");
const progressSub = document.getElementById("progressSub");
const progressTrack = document.getElementById("progressTrack");
const progressFill = document.getElementById("progressFill");
const preservationWarningsEl = document.getElementById("preservationWarnings");
const chunkList = document.getElementById("chunkList");
const retryFailedBtn = document.getElementById("retryFailedBtn");
const resumeBtn = document.getElementById("resumeBtn");

const outputHeading = document.getElementById("outputHeading");
const outputSub = document.getElementById("outputSub");
const inputMeta = document.getElementById("inputMeta");
const outputMeta = document.getElementById("outputMeta");
const inputChars = document.getElementById("inputChars");
const outputChars = document.getElementById("outputChars");
const statusNote = document.getElementById("statusNote");
const cleanupNote = document.getElementById("cleanupNote");
const providerBadge = document.getElementById("providerBadge");
const providerName = document.getElementById("providerName");
const notesSection = document.getElementById("notesSection");
const notesList = document.getElementById("notesList");
const patternsOutput = document.getElementById("patternsOutput");
const diffSection = document.getElementById("diffSection");
const diffOutput = document.getElementById("diffOutput");

const statFields = {
  tellsBefore: document.getElementById("statTellsBefore"),
  tellsAfter: document.getElementById("statTellsAfter"),
  tellsCaption: document.getElementById("statTellsCaption"),
  avgBefore: document.getElementById("statAvgBefore"),
  avgAfter: document.getElementById("statAvgAfter"),
  varBefore: document.getElementById("statVarBefore"),
  varAfter: document.getElementById("statVarAfter"),
  fleschBefore: document.getElementById("statFleschBefore"),
  fleschAfter: document.getElementById("statFleschAfter"),
  wordsBefore: document.getElementById("statWordsBefore"),
  wordsAfter: document.getElementById("statWordsAfter"),
};

let maxInputChars = DEFAULT_MAX_INPUT_CHARS;
let chunkChars = DEFAULT_CHUNK_CHARS;
let maxVoiceSampleChars = DEFAULT_MAX_VOICE_SAMPLE_CHARS;
let maxPdfBytes = 15 * 1024 * 1024;
let pdfExportAvailable = true;
let lastPdfFile = null;
let lastPdfName = "";
let lastResult = null;
let currentJob = null;
let currentSourceText = "";
let activeController = null;
let waitTimer = null;
let busy = false;
let cancelled = false;

function clearWaitCountdown() {
  if (waitTimer) {
    clearInterval(waitTimer);
    waitTimer = null;
  }
}

function startWaitCountdown(job, chunk, info) {
  clearWaitCountdown();
  const endsAt = Date.now() + Math.max(0, Number(info.waitMs) || 0);
  const update = () => {
    const secs = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
    const msg =
      secs > 0
        ? `Waiting for rate limit (${secs}s)`
        : "Resuming request...";
    chunk.status = "waiting";
    chunk.waitMessage = msg;
    setStatus(msg, "warn");
    renderProgress(job, chunk.index);
    if (secs <= 0) clearWaitCountdown();
  };
  update();
  waitTimer = setInterval(update, 500);
}

function formatNum(value) {
  if (value === null || value === undefined || Number.isNaN(value)) return "-";
  return String(value);
}

function wordLabel(n) {
  return `${n} word${n === 1 ? "" : "s"}`;
}

function charLabel(n) {
  return `${n.toLocaleString()} char${n === 1 ? "" : "s"}`;
}

function setStatus(message, kind = "") {
  statusNote.textContent = message;
  statusNote.className = "foot-note" + (kind ? ` ${kind}` : "");
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function updateVoiceMeta() {
  const len = voiceSampleEl.value.length;
  voiceCharsEl.textContent = `${len.toLocaleString()} / ${maxVoiceSampleChars.toLocaleString()} chars`;
  voiceCharsEl.className =
    "foot-right" + (len > maxVoiceSampleChars ? " error" : "");
  voiceSummaryMeta.textContent = voiceSampleEl.value.trim()
    ? `Sample active (${wordLabel(computeStats(voiceSampleEl.value).words)}) · overrides Tone`
    : "Paste 2–3 paragraphs of your own writing (style only)";
}

function updateModeUI() {
  const mode = modeEl.value;
  const isReview = mode === "review";
  strengthEl.disabled = busy || isReview;
  lengthEl.disabled = busy || isReview;
  auditPassEl.disabled = busy || isReview;
  previewBtn.disabled = busy || isReview;
  humanizeBtn.querySelector(".btn-label").textContent = isReview
    ? "Review"
    : "Humanize";
  outputHeading.textContent = isReview ? "Review feedback" : "Humanized";
  outputSub.textContent = isReview
    ? "Specific passages flagged for AI-writing patterns."
    : "Sections appear here in order as each finishes.";
  outputEl.placeholder = isReview
    ? "Review notes will appear here..."
    : "Your humanized text will appear here...";
  if (isReview) {
    diffSection.hidden = true;
    notesSection.hidden = true;
  } else {
    diffSection.hidden = false;
  }
}

function renderStats(before, after, beforePatterns, afterPatterns) {
  statFields.tellsBefore.textContent = beforePatterns ? String(beforePatterns.total) : "0";
  statFields.tellsAfter.textContent = afterPatterns ? String(afterPatterns.total) : "-";
  if (beforePatterns && beforePatterns.total > 0) {
    statFields.tellsCaption.textContent = `${beforePatterns.strong} strong, ${beforePatterns.weak} weak`;
  } else {
    statFields.tellsCaption.textContent = "rule-based scan (strong + weak)";
  }

  statFields.avgBefore.textContent = before ? formatNum(before.avgSentenceLength) : "-";
  statFields.avgAfter.textContent = after ? formatNum(after.avgSentenceLength) : "-";
  statFields.varBefore.textContent = before ? formatNum(before.sentenceLengthVariation) : "-";
  statFields.varAfter.textContent = after ? formatNum(after.sentenceLengthVariation) : "-";
  statFields.fleschBefore.textContent = before ? formatNum(before.fleschReadingEase) : "-";
  statFields.fleschAfter.textContent = after ? formatNum(after.fleschReadingEase) : "-";
  statFields.wordsBefore.textContent = before ? formatNum(before.words) : "-";
  statFields.wordsAfter.textContent = after ? formatNum(after.words) : "-";
}

function renderPatterns(beforeScan, afterScan, hasInput) {
  if (!hasInput) {
    patternsOutput.className = "patterns-output empty";
    patternsOutput.textContent = "Paste text above to scan for common AI-writing patterns.";
    return;
  }

  const beforeMap = new Map((beforeScan?.byPattern || []).map((p) => [p.id, p]));
  const afterMap = new Map((afterScan?.byPattern || []).map((p) => [p.id, p]));
  const allIds = [...new Set([...beforeMap.keys(), ...afterMap.keys()])];

  if (allIds.length === 0) {
    patternsOutput.className = "patterns-output empty";
    patternsOutput.textContent = "No rule-based AI-writing patterns spotted.";
    return;
  }

  const rows = allIds
    .map((id) => {
      const b = beforeMap.get(id);
      const a = afterMap.get(id);
      const meta = b || a;
      const beforeCount = b?.count || 0;
      const afterCount = afterScan ? a?.count || 0 : null;
      return { meta, beforeCount, afterCount };
    })
    .sort((x, y) => {
      if (x.meta.strength !== y.meta.strength) {
        return x.meta.strength === "strong" ? -1 : 1;
      }
      return y.beforeCount - x.beforeCount;
    });

  patternsOutput.className = "patterns-output";
  const chips = rows
    .map(({ meta, beforeCount, afterCount }) => {
      const cleared = afterCount !== null && afterCount === 0 && beforeCount > 0;
      const improved = afterCount !== null && afterCount < beforeCount;
      const countText =
        afterCount === null ? `${beforeCount}×` : `${beforeCount} → ${afterCount}`;
      const examples = (meta.examples || [])
        .slice(0, 3)
        .map((ex) => `"${escapeHtml(ex)}"`)
        .join(", ");
      return `<div class="pattern-chip ${escapeHtml(meta.strength)}${cleared ? " cleared" : ""}">
        <div class="pattern-top">
          <span class="pattern-name">${escapeHtml(meta.label)}</span>
          <span class="pattern-counts${improved ? " improved" : ""}">${escapeHtml(countText)}</span>
        </div>
        <div class="pattern-examples">${examples}</div>
      </div>`;
    })
    .join("");
  patternsOutput.innerHTML = `<div class="patterns-grid">${chips}</div>`;
}

function renderNotes(notes) {
  if (!notes || notes.length === 0) {
    notesSection.hidden = true;
    notesList.innerHTML = "";
    return;
  }
  notesList.innerHTML = notes.map((n) => `<li>${escapeHtml(n)}</li>`).join("");
  notesSection.hidden = false;
}

function renderDiff(original, rewritten) {
  if (!rewritten) {
    diffOutput.className = "diff-output empty";
    diffOutput.textContent = "Run Humanize to see a highlighted diff.";
    return;
  }
  if (original === rewritten) {
    diffOutput.className = "diff-output";
    diffOutput.textContent = "No changes (the rewrite matched the input after cleanup).";
    return;
  }

  const parts = diffWords(original, rewritten);
  const html = parts
    .map((p) => {
      const safe = escapeHtml(p.value);
      if (p.type === "add") return `<ins>${safe}</ins>`;
      if (p.type === "del") return `<del>${safe}</del>`;
      return safe;
    })
    .join("");
  diffOutput.className = "diff-output";
  diffOutput.innerHTML = html;
}

function renderPreservationWarnings(job) {
  if (!job) {
    preservationWarningsEl.hidden = true;
    preservationWarningsEl.innerHTML = "";
    return;
  }
  const flagged = job.chunks.filter(
    (c) => c.status === "done" && c.preservation && !c.preservation.ok && !c.restored
  );
  if (flagged.length === 0) {
    preservationWarningsEl.hidden = true;
    preservationWarningsEl.innerHTML = "";
    return;
  }
  preservationWarningsEl.hidden = false;
  preservationWarningsEl.innerHTML = flagged
    .map((c) => {
      const detail = (c.preservation.issues || []).join(" · ");
      return `<div class="preservation-warning-row">
        <span class="preservation-warning-text"><strong>Section ${c.index + 1} (${escapeHtml(c.label)}):</strong> ${escapeHtml(detail)}</span>
        <button type="button" class="chunk-restore-btn" data-restore-index="${c.index}">Restore original</button>
      </div>`;
    })
    .join("");
}

function renderProgress(job, currentIdx = -1) {
  if (!job || job.chunks.length === 0) {
    progressSection.hidden = true;
    return;
  }

  const total = job.chunks.length;
  const doneCount = job.chunks.filter(
    (c) => c.status === "done" || c.status === "protected"
  ).length;
  const protectedCount = job.chunks.filter((c) => c.status === "protected").length;
  const failedChunks = job.chunks.filter((c) => c.status === "failed");
  const pendingChunks = job.chunks.filter((c) => c.status === "pending");
  const warningChunks = job.chunks.filter(
    (c) => c.status === "done" && c.preservation && !c.preservation.ok && !c.restored
  );
  const pct = Math.round((doneCount / total) * 100);

  progressSection.hidden = false;
  progressTrack.setAttribute("aria-valuenow", String(pct));
  progressFill.style.width = `${pct}%`;

  if (busy && currentIdx >= 0) {
    progressTitle.textContent = `Section ${currentIdx + 1} of ${total}`;
    const cur = job.chunks[currentIdx];
    if (cur?.status === "waiting" && cur.waitMessage) {
      progressSub.textContent = cur.waitMessage;
    } else if (cur?.status === "auditing" && cur.waitMessage) {
      progressSub.textContent = cur.waitMessage;
    } else if (cur?.protected) {
      progressSub.textContent = `Keeping ${cur.label} unchanged.`;
    } else {
      progressSub.textContent = `Rewriting ${cur?.label || `section ${currentIdx + 1}`} (${doneCount} of ${total} complete).`;
    }
  } else if (failedChunks.length > 0) {
    progressTitle.textContent = `${doneCount} of ${total} done · ${failedChunks.length} failed`;
    progressSub.textContent =
      failedChunks[0].error || "Retry only the failed section without losing completed work.";
  } else if (pendingChunks.length > 0) {
    progressTitle.textContent =
      doneCount === 0
        ? `Ready (${total} section${total === 1 ? "" : "s"})`
        : `Paused (${doneCount} of ${total} done)`;
    progressSub.textContent =
      doneCount === 0
        ? "Adjust per-section strength below, then click Humanize."
        : "Completed sections are kept. Click Resume remaining to finish.";
  } else {
    progressTitle.textContent =
      total === 1 ? "Complete (1 section)" : `Complete (${total} sections)`;
    const protectedNote =
      protectedCount > 0
        ? ` · ${protectedCount} protected block${protectedCount === 1 ? "" : "s"} kept unchanged`
        : "";
    const retriedCount = job.chunks.filter((c) => c.retriedSmaller).length;
    const splitNote =
      retriedCount > 0 ? ` · ${retriedCount} auto-split` : "";
    const auditedCount = job.chunks.filter((c) => c.audited).length;
    const auditNote =
      auditedCount > 0 ? ` · ${auditedCount} audited` : "";
    const warnNote =
      warningChunks.length > 0
        ? ` · ${warningChunks.length} preservation warning${warningChunks.length === 1 ? "" : "s"}`
        : "";
    progressSub.textContent = `Chunk size: ~${chunkChars.toLocaleString()} chars${protectedNote}${splitNote}${auditNote}${warnNote}.`;
  }

  retryFailedBtn.hidden = busy || failedChunks.length === 0;
  retryFailedBtn.textContent =
    failedChunks.length === 1
      ? `Retry section ${failedChunks[0].index + 1}`
      : `Retry failed (${failedChunks.length})`;

  resumeBtn.hidden = busy || pendingChunks.length === 0 || doneCount === 0;

  renderPreservationWarnings(job);

  const isReview = job.settings?.mode === "review";
  chunkList.innerHTML = job.chunks
    .map((c) => {
      const hasWarning =
        c.status === "done" && c.preservation && !c.preservation.ok && !c.restored;
      let pillClass = c.status;
      if (hasWarning) pillClass = "warning";

      let statusLabel = c.status;
      if (c.status === "protected") {
        statusLabel = "kept as-is";
      } else if (c.status === "waiting" || c.status === "auditing") {
        statusLabel = c.waitMessage || c.status;
      } else if (c.status === "done") {
        if (c.restored) {
          statusLabel = "restored";
        } else {
          const tags = ["done"];
          if (c.retriedSmaller) tags.push(`${c.subChunks}×`);
          if (c.audited) tags.push("audited");
          if (hasWarning) tags.push("check");
          statusLabel = tags.join(" · ");
        }
      }

      const activeStrength = c.strength || c.defaultStrength || strengthEl.value;
      const strengthSelect =
        !c.protected && !isReview
          ? `<select class="chunk-strength-select" data-strength-index="${c.index}" title="${c.strengthOverridden ? "Custom section strength" : "Default section strength (click to override)"}"${busy ? " disabled" : ""}>
              <option value="light"${activeStrength === "light" ? " selected" : ""}>Light</option>
              <option value="medium"${activeStrength === "medium" ? " selected" : ""}>Medium</option>
              <option value="heavy"${activeStrength === "heavy" ? " selected" : ""}>Heavy</option>
            </select>`
          : "";

      const retryBtn =
        !busy && c.status === "failed"
          ? `<button type="button" class="chunk-retry-btn" data-retry-index="${c.index}">Retry</button>`
          : "";
      const restoreBtn =
        !busy && hasWarning
          ? `<button type="button" class="chunk-restore-btn" data-restore-index="${c.index}">Restore original</button>`
          : "";

      const tooltipParts = [c.label];
      if (c.error) tooltipParts.push(c.error);
      if (hasWarning) tooltipParts.push((c.preservation.issues || []).join(" | "));
      const title = escapeHtml(tooltipParts.join(" — "));

      return `<div class="chunk-pill ${escapeHtml(pillClass)}" title="${title}">
        <span class="chunk-dot"></span>
        <span>${c.index + 1}. ${escapeHtml(c.label)}</span>
        ${strengthSelect}
        <span class="chunk-pill-meta">${escapeHtml(statusLabel)}</span>
        ${restoreBtn}
        ${retryBtn}
      </div>`;
    })
    .join("");
}

function assembleOutput(job) {
  if (!job) return "";
  return job.chunks
    .filter((c) => typeof c.output === "string" && c.output.length > 0)
    .map((c) => c.output)
    .join("\n\n")
    .trim();
}

function assembleNotes(job) {
  if (!job) return [];
  const all = [];
  for (const c of job.chunks) {
    for (const note of c.notes || []) {
      all.push(job.chunks.length > 1 ? `[Section ${c.index + 1}] ${note}` : note);
    }
  }
  return all;
}

function updateInputMeta() {
  const text = inputEl.value;
  const stats = computeStats(text);
  const scan = scanPatterns(text);
  inputMeta.textContent = wordLabel(stats.words);
  inputChars.textContent = `${text.length.toLocaleString()} / ${maxInputChars.toLocaleString()} chars`;
  if (text.length > maxInputChars) {
    inputChars.className = "foot-right error";
  } else if (text.length > maxInputChars * 0.9) {
    inputChars.className = "foot-right warn";
  } else {
    inputChars.className = "foot-right";
  }

  if (lastResult && lastResult.mode !== "review") {
    renderStats(
      stats,
      lastResult.stats?.after || null,
      scan,
      lastResult.patterns?.after || null
    );
    renderPatterns(scan, lastResult.patterns?.after || null, Boolean(text.trim()));
  } else {
    renderStats(stats, null, scan, null);
    renderPatterns(scan, null, Boolean(text.trim()));
  }
}

function updateOutputMeta() {
  const text = outputEl.value;
  const stats = computeStats(text);
  outputMeta.textContent = wordLabel(stats.words);
  outputChars.textContent = charLabel(text.length);
  const hasOutput = Boolean(text.trim());
  const isReview = lastResult?.mode === "review" || modeEl.value === "review";
  copyBtn.disabled = !hasOutput;
  useAsInputBtn.disabled = !hasOutput || isReview;
  downloadPdfBtn.disabled = !hasOutput || isReview || !pdfExportAvailable || busy;
  if (!pdfExportAvailable) {
    downloadPdfBtn.title = "Install LaTeX (xelatex) to enable PDF export.";
  } else {
    downloadPdfBtn.title = "Compile and download as PDF";
  }
}

function setBusy(isBusy) {
  busy = isBusy;
  humanizeBtn.disabled = isBusy;
  humanizeBtn.classList.toggle("loading", isBusy);
  cancelBtn.hidden = !isBusy;
  modeEl.disabled = isBusy;
  toneEl.disabled = isBusy;
  strengthEl.disabled = isBusy || modeEl.value === "review";
  lengthEl.disabled = isBusy || modeEl.value === "review";
  auditPassEl.disabled = isBusy || modeEl.value === "review";
  previewBtn.disabled = isBusy || modeEl.value === "review";
  voiceSampleEl.disabled = isBusy;
  uploadPdfBtn.disabled = isBusy;
  pdfReloadBtn.disabled = isBusy;
  if (isBusy) downloadPdfBtn.disabled = true;
}

async function loadHealth() {
  try {
    const res = await fetch("/api/health");
    if (!res.ok) throw new Error("health check failed");
    const data = await res.json();
    if (data.limits?.maxInputChars) maxInputChars = data.limits.maxInputChars;
    if (data.limits?.chunkChars) chunkChars = data.limits.chunkChars;
    if (data.limits?.maxVoiceSampleChars) {
      maxVoiceSampleChars = data.limits.maxVoiceSampleChars;
    }
    if (data.limits?.maxPdfBytes) maxPdfBytes = data.limits.maxPdfBytes;
    if (data.pdfExport && typeof data.pdfExport.available === "boolean") {
      pdfExportAvailable = data.pdfExport.available;
    }

    const modelLabel = data.model ? ` (${data.model})` : "";
    providerName.textContent = `${data.provider}${modelLabel}`;
    providerBadge.classList.remove("ok", "warn", "err");
    providerBadge.classList.add(data.ready ? "ok" : "warn");
    providerBadge.title = data.statusMessage || `Active provider: ${data.provider}`;
    updateInputMeta();
    updateVoiceMeta();
  } catch {
    providerName.textContent = "server offline";
    providerBadge.classList.remove("ok", "warn", "err");
    providerBadge.classList.add("err");
    providerBadge.title = "Could not reach the local server.";
  }
}

function finalizeJob(job) {
  const output = assembleOutput(job);
  const notes = assembleNotes(job);
  const mode = job.settings.mode;
  outputEl.value = output;
  updateOutputMeta();

  const allDone = job.chunks.every(
    (c) => c.status === "done" || c.status === "protected"
  );
  const beforeStats = computeStats(job.input);
  const afterStats = mode === "review" || !output ? null : computeStats(output);
  const beforePatterns = scanPatterns(job.input);
  const afterPatterns = mode === "review" || !output ? null : scanPatterns(output);

  lastResult = {
    input: job.input,
    output,
    notes,
    mode,
    stats: { before: beforeStats, after: afterStats },
    patterns: { before: beforePatterns, after: afterPatterns },
  };

  renderStats(beforeStats, afterStats, beforePatterns, afterPatterns);
  renderPatterns(beforePatterns, afterPatterns, Boolean(job.input));

  if (mode === "review") {
    renderNotes([]);
    diffSection.hidden = true;
  } else {
    renderNotes(notes);
    diffSection.hidden = false;
    if (allDone) {
      renderDiff(job.input, output);
    }
  }
}

async function fetchChunkWithStream(payload, signal, { onWait, onAudit } = {}) {
  const res = await fetch("/api/humanize-chunk", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/x-ndjson",
    },
    signal,
    body: JSON.stringify(payload),
  });

  const contentType = res.headers.get("content-type") || "";
  if (!contentType.includes("application/x-ndjson")) {
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.ok) {
      const err = new Error(data?.error || `Request failed (${res.status}).`);
      err.code = data?.code || "ERROR";
      throw err;
    }
    return data;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let finalResult = null;

  const handleLine = (line) => {
    if (!line) return;
    let evt;
    try {
      evt = JSON.parse(line);
    } catch {
      return;
    }
    if (evt.type === "wait") {
      onWait?.(evt);
    } else if (evt.type === "audit") {
      onAudit?.(evt);
    } else if (evt.type === "result") {
      finalResult = evt;
    } else if (evt.type === "error") {
      const err = new Error(evt.error || "Request failed.");
      err.code = evt.code || "ERROR";
      throw err;
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let nlIdx;
    while ((nlIdx = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, nlIdx).trim();
      buf = buf.slice(nlIdx + 1);
      handleLine(line);
    }
  }

  if (buf.trim()) handleLine(buf.trim());

  if (!finalResult) {
    throw new Error("Connection closed before section finished.");
  }
  return finalResult;
}

async function runChunkIndices(job, indices) {
  cancelled = false;
  let dailyLimitHit = false;
  let fatalMessage = "";
  setBusy(true);
  renderProgress(job, indices[0] ?? -1);

  for (const idx of indices) {
    if (cancelled) break;
    const chunk = job.chunks[idx];
    if (!chunk) continue;

    if (chunk.protected) {
      chunk.status = "protected";
      chunk.output = chunk.text;
      chunk.error = "";
      chunk.waitMessage = "";
      outputEl.value = assembleOutput(job);
      updateOutputMeta();
      renderProgress(job, idx);
      continue;
    }

    chunk.status = "running";
    chunk.error = "";
    chunk.waitMessage = "";
    chunk.restored = false;
    renderProgress(job, idx);
    setStatus(
      job.chunks.length > 1
        ? `Section ${idx + 1} of ${job.chunks.length}...`
        : job.settings.mode === "review"
          ? "Reviewing..."
          : "Rewriting..."
    );

    activeController = new AbortController();
    try {
      const data = await fetchChunkWithStream(
        {
          text: chunk.text,
          tone: job.settings.tone,
          strength: chunk.strength || chunk.defaultStrength || job.settings.strength,
          length: job.settings.length,
          mode: job.settings.mode,
          voiceSample: job.voiceSample,
          protected: chunk.protected,
          kind: chunk.kind,
          auditPass: Boolean(auditPassEl.checked),
        },
        activeController.signal,
        {
          onWait: (waitInfo) => startWaitCountdown(job, chunk, waitInfo),
          onAudit: (auditInfo) => {
            clearWaitCountdown();
            chunk.status = "auditing";
            chunk.waitMessage =
              auditInfo.message ||
              `Second pass (${auditInfo.remaining || 0} left)...`;
            setStatus(chunk.waitMessage, "warn");
            renderProgress(job, chunk.index);
          },
        }
      );

      clearWaitCountdown();
      chunk.status = "done";
      chunk.waitMessage = "";
      chunk.output = data.output || "";
      chunk.notes = data.notes || [];
      chunk.retriedSmaller = Boolean(data.retriedSmaller);
      chunk.subChunks = data.subChunks || 1;
      chunk.audited = Boolean(data.audited);
      chunk.error = "";
      chunk.restored = false;
      chunk.preservation =
        job.settings.mode === "review"
          ? null
          : data.preservation || checkPreservation(chunk.text, chunk.output);

      outputEl.value = assembleOutput(job);
      updateOutputMeta();
      renderNotes(assembleNotes(job));
    } catch (err) {
      clearWaitCountdown();
      chunk.waitMessage = "";
      if (err?.name === "AbortError") {
        chunk.status = "pending";
        cancelled = true;
        break;
      }
      if (err?.code === "DAILY_RATE_LIMIT") {
        chunk.status = "pending";
        dailyLimitHit = true;
        fatalMessage = err.message;
        break;
      }
      chunk.status = "failed";
      chunk.error = err?.message || "Section failed.";
      if (err?.code === "MISSING_API_KEY" || err?.code === "INVALID_PROVIDER") {
        fatalMessage = err.message;
        break;
      }
    } finally {
      clearWaitCountdown();
      activeController = null;
    }
  }

  setBusy(false);
  finalizeJob(job);
  renderProgress(job, -1);

  const failedCount = job.chunks.filter((c) => c.status === "failed").length;
  const pendingCount = job.chunks.filter((c) => c.status === "pending").length;
  const warnCount = job.chunks.filter(
    (c) => c.status === "done" && c.preservation && !c.preservation.ok && !c.restored
  ).length;

  if (cancelled) {
    setStatus("Cancelled. Completed sections were kept.", "warn");
  } else if (dailyLimitHit) {
    setStatus(fatalMessage, "error");
    progressTitle.textContent = "Daily rate limit reached";
    progressSub.textContent = fatalMessage;
  } else if (fatalMessage) {
    setStatus(fatalMessage, "error");
  } else if (failedCount > 0) {
    setStatus(
      `${failedCount} section${failedCount === 1 ? "" : "s"} failed. Click Retry to re-run only failed work.`,
      "error"
    );
  } else if (pendingCount > 0) {
    setStatus(`${pendingCount} section${pendingCount === 1 ? "" : "s"} remaining.`, "warn");
  } else if (warnCount > 0) {
    setStatus(
      `Done with ${warnCount} preservation warning${warnCount === 1 ? "" : "s"}. Review or restore original.`,
      "warn"
    );
  } else {
    const chunkNote =
      job.chunks.length > 1 ? ` (${job.chunks.length} sections)` : "";
    const voiceNote = job.settings.usedVoiceSample ? " · voice matched" : "";
    setStatus(`Done${chunkNote}${voiceNote}.`, "success");
  }
}

async function planCurrentDocument() {
  const text = inputEl.value;
  const mode = modeEl.value;
  if (!text.trim()) {
    setStatus("Please enter some text first.", "error");
    inputEl.focus();
    return null;
  }

  cleanupNote.textContent = "";
  cleanupNote.className = "foot-note";
  setStatus("Preparing sections...");

  const res = await fetch("/api/plan-chunks", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      text,
      tone: toneEl.value,
      strength: strengthEl.value,
      length: lengthEl.value,
      mode,
      voiceSample: voiceSampleEl.value,
    }),
  });

  const plan = await res.json().catch(() => null);
  if (!res.ok || !plan?.ok) {
    throw new Error(plan?.error || `Request failed (${res.status}).`);
  }

  const removed = plan.cleanup?.removedHiddenCharacters || 0;
  if (removed > 0) {
    cleanupNote.textContent = `Cleanup removed ${removed} hidden character${removed === 1 ? "" : "s"}.`;
  } else if (plan.cleanup?.changed) {
    cleanupNote.textContent = "Cleanup normalized spacing and wrapped lines.";
  } else {
    cleanupNote.textContent = "No hidden characters found.";
  }

  currentSourceText = text;
  currentJob = {
    input: plan.input,
    settings: { ...plan.settings, auditPass: Boolean(auditPassEl.checked) },
    voiceSample: voiceSampleEl.value,
    cleanup: plan.cleanup,
    chunks: plan.chunks.map((c) => ({
      ...c,
      defaultStrength: c.defaultStrength || plan.settings.strength,
      strength: c.defaultStrength || plan.settings.strength,
      strengthOverridden: false,
      status: c.protected ? "protected" : "pending",
      output: c.protected ? c.text : null,
      notes: [],
      error: "",
      waitMessage: "",
      retriedSmaller: false,
      subChunks: 1,
      audited: false,
      preservation: null,
      restored: false,
    })),
  };

  return currentJob;
}

async function handlePreviewSections() {
  if (busy) return;
  setBusy(true);
  try {
    const job = await planCurrentDocument();
    if (!job) return;
    outputEl.value = "";
    updateOutputMeta();
    renderNotes([]);
    renderDiff("", "");
    setBusy(false);
    renderProgress(job, -1);
    setStatus(
      `Prepared ${job.chunks.length} section${job.chunks.length === 1 ? "" : "s"}. Adjust strengths if needed, then click Humanize.`
    );
  } catch (err) {
    console.error(err);
    setStatus(err.message || "Could not prepare sections.", "error");
  } finally {
    if (busy) setBusy(false);
  }
}

async function handleHumanize() {
  if (busy) return;
  const text = inputEl.value;
  if (!text.trim()) {
    setStatus("Please enter some text to humanize.", "error");
    inputEl.focus();
    return;
  }

  // Reuse an already-previewed plan for the same text so per-section strength overrides stick.
  const canReusePreview =
    currentJob &&
    currentSourceText === text &&
    currentJob.settings.mode === modeEl.value &&
    currentJob.chunks.every((c) => c.status === "pending" || c.status === "protected");

  if (canReusePreview) {
    currentJob.settings.tone = toneEl.value;
    currentJob.settings.strength = strengthEl.value;
    currentJob.settings.length = lengthEl.value;
    currentJob.settings.auditPass = Boolean(auditPassEl.checked);
    currentJob.settings.usedVoiceSample = Boolean(voiceSampleEl.value.trim());
    currentJob.voiceSample = voiceSampleEl.value;
  } else {
    setBusy(true);
    try {
      const job = await planCurrentDocument();
      if (!job) {
        setBusy(false);
        return;
      }
    } catch (err) {
      console.error(err);
      setBusy(false);
      setStatus(err.message || "Something went wrong.", "error");
      return;
    }
  }

  outputEl.value = assembleOutput(currentJob);
  updateOutputMeta();
  renderNotes([]);
  renderDiff("", "");
  updateModeUI();

  const allIndices = currentJob.chunks.map((c) => c.index);
  await runChunkIndices(currentJob, allIndices);
}

function handleRetryFailed() {
  if (!currentJob || busy) return;
  const failed = currentJob.chunks
    .filter((c) => c.status === "failed")
    .map((c) => c.index);
  if (failed.length === 0) return;
  runChunkIndices(currentJob, failed);
}

function handleResumeRemaining() {
  if (!currentJob || busy) return;
  const remaining = currentJob.chunks
    .filter((c) => c.status === "pending" || c.status === "failed")
    .map((c) => c.index);
  if (remaining.length === 0) return;
  runChunkIndices(currentJob, remaining);
}

function handleRestoreChunk(idx) {
  if (!currentJob || busy) return;
  const chunk = currentJob.chunks[idx];
  if (!chunk) return;
  chunk.output = chunk.text;
  chunk.restored = true;
  chunk.preservation = {
    ok: true,
    missing: { numbers: [], citations: [], placeholders: [] },
    added: { numbers: [], citations: [], placeholders: [] },
    issues: [],
  };
  finalizeJob(currentJob);
  renderProgress(currentJob, -1);
  setStatus(`Restored original text for section ${idx + 1}.`, "success");
}

function handleCancel() {
  cancelled = true;
  clearWaitCountdown();
  if (activeController) activeController.abort();
}

async function handleCopy() {
  const text = outputEl.value;
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    const old = copyBtn.textContent;
    copyBtn.textContent = "Copied!";
    setTimeout(() => {
      copyBtn.textContent = old;
    }, 1200);
  } catch {
    outputEl.focus();
    outputEl.select();
    setStatus("Select the text and press Ctrl+C to copy.", "warn");
  }
}

function handleUseAsInput() {
  const text = outputEl.value;
  if (!text || lastResult?.mode === "review") return;
  inputEl.value = text;
  outputEl.value = "";
  lastResult = null;
  currentJob = null;
  currentSourceText = "";
  progressSection.hidden = true;
  renderNotes([]);
  renderDiff("", "");
  cleanupNote.textContent = "";
  cleanupNote.className = "foot-note";
  setStatus("Moved rewrite into Original. Ready for another pass.");
  updateInputMeta();
  updateOutputMeta();
  inputEl.focus();
}

function hidePdfBar() {
  pdfBar.hidden = true;
  lastPdfFile = null;
  lastPdfName = "";
  pdfPagesInput.value = "";
  pdfInput.value = "";
}

async function handlePdfFile(file, pages = "") {
  if (!file) return;
  const isPdfType =
    file.type === "application/pdf" || /\.pdf$/i.test(file.name || "");
  if (!isPdfType) {
    cleanupNote.textContent = "Please choose a .pdf file.";
    cleanupNote.className = "foot-note error";
    return;
  }
  if (file.size > maxPdfBytes) {
    const mb = Math.round(maxPdfBytes / (1024 * 1024));
    cleanupNote.textContent = `PDF is too large (max ${mb} MB).`;
    cleanupNote.className = "foot-note error";
    return;
  }

  uploadPdfBtn.disabled = true;
  pdfReloadBtn.disabled = true;
  cleanupNote.textContent = `Extracting text from ${file.name}...`;
  cleanupNote.className = "foot-note";

  try {
    const query = pages.trim()
      ? `?pages=${encodeURIComponent(pages.trim())}`
      : "";
    const res = await fetch(`/api/extract-pdf${query}`, {
      method: "POST",
      headers: {
        "content-type": "application/pdf",
        "x-file-name": encodeURIComponent(file.name || "document.pdf"),
      },
      body: file,
    });

    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.ok) {
      throw new Error(data?.error || `PDF extraction failed (${res.status}).`);
    }

    lastPdfFile = file;
    lastPdfName = data.filename || file.name || "document.pdf";
    inputEl.value = data.text || "";
    pdfNameEl.textContent = data.filename || file.name;
    pdfNameEl.title = data.filename || file.name;
    pdfPagesMetaEl.textContent = `(${data.extractedPages} of ${data.totalPages} page${data.totalPages === 1 ? "" : "s"})`;
    pdfBar.hidden = false;

    const cleanHint =
      data.removedHiddenCharacters > 0
        ? ` Removed ${data.removedHiddenCharacters} hidden char${data.removedHiddenCharacters === 1 ? "" : "s"}.`
        : "";
    if (data.exceedsLimit) {
      cleanupNote.textContent = `PDF exceeds ${maxInputChars.toLocaleString()} chars — select a smaller page range or trim the text.${cleanHint}`;
      cleanupNote.className = "foot-note warn";
    } else {
      cleanupNote.textContent = `Loaded ${data.filename}.${cleanHint}`;
      cleanupNote.className = "foot-note success";
    }

    if (lastResult) {
      setStatus("PDF loaded. Run Humanize again to update.", "warn");
    }
    updateInputMeta();
  } catch (err) {
    console.error(err);
    cleanupNote.textContent = err.message || "Could not read PDF.";
    cleanupNote.className = "foot-note error";
  } finally {
    uploadPdfBtn.disabled = busy;
    pdfReloadBtn.disabled = busy;
    pdfInput.value = "";
  }
}

function handleClear() {
  handleCancel();
  inputEl.value = "";
  outputEl.value = "";
  lastResult = null;
  currentJob = null;
  currentSourceText = "";
  progressSection.hidden = true;
  hidePdfBar();
  cleanupNote.textContent = "";
  cleanupNote.className = "foot-note";
  setStatus("Ready.");
  renderNotes([]);
  renderDiff("", "");
  updateInputMeta();
  updateOutputMeta();
  inputEl.focus();
}

async function handleDownloadPdf() {
  const text = outputEl.value.trim();
  if (!text) return;

  downloadPdfBtn.disabled = true;
  const oldLabel = downloadPdfBtn.textContent;
  downloadPdfBtn.textContent = "Building PDF...";
  setStatus("Generating PDF via LaTeX...");

  try {
    const res = await fetch("/api/export-pdf", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        text,
        filename: lastPdfName || "document",
      }),
    });

    if (!res.ok) {
      const errData = await res.json().catch(() => null);
      throw new Error(errData?.error || `PDF export failed (${res.status}).`);
    }

    const blob = await res.blob();
    const outName =
      res.headers.get("X-Export-Filename") || "document-humanized.pdf";
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = outName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatus(`Downloaded ${outName}.`, "success");
  } catch (err) {
    console.error(err);
    setStatus(err.message || "Could not generate PDF.", "error");
  } finally {
    downloadPdfBtn.textContent = oldLabel;
    updateOutputMeta();
  }
}

previewBtn.addEventListener("click", handlePreviewSections);
humanizeBtn.addEventListener("click", handleHumanize);
cancelBtn.addEventListener("click", handleCancel);
retryFailedBtn.addEventListener("click", handleRetryFailed);
resumeBtn.addEventListener("click", handleResumeRemaining);
copyBtn.addEventListener("click", handleCopy);
downloadPdfBtn.addEventListener("click", handleDownloadPdf);
useAsInputBtn.addEventListener("click", handleUseAsInput);
clearBtn.addEventListener("click", handleClear);
modeEl.addEventListener("change", updateModeUI);
voiceSampleEl.addEventListener("input", updateVoiceMeta);

strengthEl.addEventListener("change", () => {
  if (!currentJob) return;
  // Update any non-overridden section that uses the global fallback.
  for (const c of currentJob.chunks) {
    if (!c.protected && !c.strengthOverridden && c.status === "pending") {
      // Only update chunks that didn't receive a specific academic default unless they match the old global strength.
      if (c.strength === currentJob.settings.strength) {
        c.strength = strengthEl.value;
      }
    }
  }
  currentJob.settings.strength = strengthEl.value;
  renderProgress(currentJob, -1);
});

chunkList.addEventListener("change", (e) => {
  const sel = e.target.closest("[data-strength-index]");
  if (!sel || !currentJob || busy) return;
  const idx = Number(sel.getAttribute("data-strength-index"));
  const chunk = currentJob.chunks[idx];
  if (!chunk) return;
  chunk.strength = sel.value;
  chunk.strengthOverridden = true;
});

chunkList.addEventListener("click", (e) => {
  const retryBtn = e.target.closest("[data-retry-index]");
  if (retryBtn && currentJob && !busy) {
    const idx = Number(retryBtn.getAttribute("data-retry-index"));
    if (Number.isInteger(idx)) runChunkIndices(currentJob, [idx]);
    return;
  }
  const restoreBtn = e.target.closest("[data-restore-index]");
  if (restoreBtn && currentJob && !busy) {
    const idx = Number(restoreBtn.getAttribute("data-restore-index"));
    if (Number.isInteger(idx)) handleRestoreChunk(idx);
  }
});

preservationWarningsEl.addEventListener("click", (e) => {
  const restoreBtn = e.target.closest("[data-restore-index]");
  if (!restoreBtn || !currentJob || busy) return;
  const idx = Number(restoreBtn.getAttribute("data-restore-index"));
  if (Number.isInteger(idx)) handleRestoreChunk(idx);
});

uploadPdfBtn.addEventListener("click", () => pdfInput.click());
pdfInput.addEventListener("change", () => {
  const file = pdfInput.files?.[0];
  if (file) {
    pdfPagesInput.value = "";
    handlePdfFile(file);
  }
});
pdfReloadBtn.addEventListener("click", () => {
  if (lastPdfFile) handlePdfFile(lastPdfFile, pdfPagesInput.value);
});
pdfPagesInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && lastPdfFile) {
    e.preventDefault();
    handlePdfFile(lastPdfFile, pdfPagesInput.value);
  }
});
pdfDismissBtn.addEventListener("click", hidePdfBar);

let dragDepth = 0;
originalPanel.addEventListener("dragenter", (e) => {
  e.preventDefault();
  dragDepth++;
  originalPanel.classList.add("drag-over");
});
originalPanel.addEventListener("dragover", (e) => {
  e.preventDefault();
});
originalPanel.addEventListener("dragleave", () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) originalPanel.classList.remove("drag-over");
});
originalPanel.addEventListener("drop", (e) => {
  e.preventDefault();
  dragDepth = 0;
  originalPanel.classList.remove("drag-over");
  const file = e.dataTransfer?.files?.[0];
  if (file) {
    pdfPagesInput.value = "";
    handlePdfFile(file);
  }
});

inputEl.addEventListener("input", () => {
  if (lastResult) {
    setStatus("Input changed. Run Humanize again to update.", "warn");
  }
  updateInputMeta();
});

// Ctrl/Cmd+Enter to humanize/review.
document.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
    e.preventDefault();
    if (!busy) handleHumanize();
  }
});

updateModeUI();
updateVoiceMeta();
updateInputMeta();
updateOutputMeta();
renderDiff("", "");
loadHealth();
