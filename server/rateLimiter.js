/**
 * Sliding-window token-per-minute (TPM) limiter, serialized request queue,
 * and Retry-After / Groq error-message parser.
 */

import { GROQ_TPM_LIMIT as DEFAULT_GROQ_TPM_LIMIT } from "../lib/config.js";

export const WINDOW_MS = 60_000;
export const MAX_429_RETRIES = 5;

export function estimateTokens(text) {
  const str = typeof text === "string" ? text : "";
  if (!str) return 0;
  return Math.ceil(str.length / 4);
}

export function estimateRequestTokens({ system = "", text = "", length = "same" }) {
  const inputTokens = estimateTokens(system) + estimateTokens(text);
  const outMultiplier =
    length === "longer" ? 1.2 : length === "shorter" ? 0.8 : 1.05;
  const expectedOutputTokens = Math.ceil(estimateTokens(text) * outMultiplier);
  return inputTokens + expectedOutputTokens + 64;
}

export function isDailyLimitError(message) {
  const s = String(message || "");
  return /tokens\s+per\s+day|requests\s+per\s+day|\bTPD\b|\bRPD\b|daily\s+(?:rate\s+)?limit/i.test(
    s
  );
}

/**
 * Parse wait duration (in ms) from HTTP `Retry-After` header or Groq error text
 * (e.g. "Please try again in 12.34s", "1m15.2s", "450ms", "1h2m3s").
 * Returns null if no duration is found.
 */
export function parseRetryAfterMs(retryAfterHeader, errorMessage = "", now = Date.now()) {
  if (retryAfterHeader !== undefined && retryAfterHeader !== null) {
    const raw = String(retryAfterHeader).trim();
    if (raw) {
      if (/^\d+(?:\.\d+)?$/.test(raw)) {
        const seconds = Number(raw);
        if (Number.isFinite(seconds) && seconds >= 0) {
          return Math.ceil(seconds * 1000);
        }
      }
      const asDate = Date.parse(raw);
      if (Number.isFinite(asDate)) {
        return Math.max(0, asDate - now);
      }
    }
  }

  const msg = String(errorMessage || "");
  const tryMatch = msg.match(
    /try\s+again\s+in\s+((?:\d+(?:\.\d+)?h)?(?:\d+(?:\.\d+)?m(?!s))?(?:\d+(?:\.\d+)?s)?(?:\d+(?:\.\d+)?ms)?)/i
  );
  if (tryMatch && tryMatch[1]) {
    const token = tryMatch[1];
    let totalMs = 0;
    let matched = false;
    const h = token.match(/(\d+(?:\.\d+)?)h/i);
    const m = token.match(/(\d+(?:\.\d+)?)m(?!s)/i);
    const s = token.match(/(\d+(?:\.\d+)?)s/i);
    const ms = token.match(/(\d+(?:\.\d+)?)ms/i);
    if (h) {
      totalMs += Number(h[1]) * 3_600_000;
      matched = true;
    }
    if (m) {
      totalMs += Number(m[1]) * 60_000;
      matched = true;
    }
    if (s) {
      totalMs += Number(s[1]) * 1000;
      matched = true;
    }
    if (ms) {
      totalMs += Number(ms[1]);
      matched = true;
    }
    if (matched && Number.isFinite(totalMs)) {
      return Math.ceil(totalMs);
    }
  }

  return null;
}

export function abortableSleep(ms, signal) {
  const duration = Math.max(0, Math.ceil(ms));
  if (duration === 0) return Promise.resolve();
  if (signal?.aborted) {
    return Promise.reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener("abort", onAbort);
      resolve();
    }, duration);
    const onAbort = () => {
      clearTimeout(timer);
      reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
    };
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
  });
}

export function getConfiguredTpmLimit() {
  const raw = process.env.GROQ_TPM_LIMIT;
  if (raw !== undefined && raw !== "") {
    const n = Number(raw);
    if (Number.isInteger(n) && n > 0) return n;
  }
  return DEFAULT_GROQ_TPM_LIMIT;
}

export class SlidingWindowTokenLimiter {
  constructor({
    windowMs = WINDOW_MS,
    now = () => Date.now(),
    sleep = abortableSleep,
  } = {}) {
    this.windowMs = windowMs;
    this.now = now;
    this.sleep = sleep;
    this.entries = [];
    this._tail = Promise.resolve();
  }

  _prune() {
    const cutoff = this.now() - this.windowMs;
    while (this.entries.length > 0 && this.entries[0].timestamp <= cutoff) {
      this.entries.shift();
    }
  }

  getUsedTokens() {
    this._prune();
    return this.entries.reduce((sum, e) => sum + e.tokens, 0);
  }

  recordUsage(tokens) {
    const n = Number(tokens);
    if (!Number.isFinite(n) || n <= 0) return;
    this._prune();
    this.entries.push({ timestamp: this.now(), tokens: Math.ceil(n) });
  }

  /**
   * Compute milliseconds to wait before sending a request needing `estimatedTokens`
   * so usage in the rolling 60-second window stays <= `limit`.
   */
  computeWaitMs(estimatedTokens, limit = getConfiguredTpmLimit()) {
    this._prune();
    const used = this.entries.reduce((sum, e) => sum + e.tokens, 0);
    if (used + estimatedTokens <= limit || this.entries.length === 0) {
      return 0;
    }

    const needToFree =
      estimatedTokens >= limit ? used : used + estimatedTokens - limit;
    let freed = 0;
    const currentNow = this.now();
    for (const entry of this.entries) {
      freed += entry.tokens;
      if (freed >= needToFree) {
        const expiresAt = entry.timestamp + this.windowMs;
        // +250ms buffer so clock drift doesn't trigger an immediate extra 429.
        return Math.max(0, expiresAt - currentNow + 250);
      }
    }
    const last = this.entries[this.entries.length - 1];
    return Math.max(0, last.timestamp + this.windowMs - currentNow + 250);
  }

  async waitForCapacity(
    estimatedTokens,
    { signal, onWait, limit = getConfiguredTpmLimit() } = {}
  ) {
    while (true) {
      const waitMs = this.computeWaitMs(estimatedTokens, limit);
      if (waitMs <= 0) return;
      const usedTokens = this.getUsedTokens();
      const secs = Math.max(1, Math.ceil(waitMs / 1000));
      if (typeof onWait === "function") {
        onWait({
          waitMs,
          seconds: secs,
          reason: "tpm",
          estimatedTokens,
          usedTokens,
          limit,
          message: `Waiting for rate limit (${secs}s)`,
        });
      }
      await this.sleep(waitMs, signal);
    }
  }

  /**
   * Serialize tasks so strictly one Groq request runs at a time.
   */
  runExclusive(fn) {
    const run = this._tail.then(fn, fn);
    this._tail = run.catch(() => {});
    return run;
  }
}
