import { getTemperature, makeProviderError, readErrorDetail } from "./utils.js";
import {
  SlidingWindowTokenLimiter,
  MAX_429_RETRIES,
  abortableSleep,
  estimateRequestTokens,
  getConfiguredTpmLimit,
  isDailyLimitError,
  parseRetryAfterMs,
} from "../rateLimiter.js";

const DEFAULT_MODEL = "openai/gpt-oss-120b";
const API_URL = "https://api.groq.com/openai/v1/chat/completions";
const FALLBACK_429_BACKOFF_MS = [5000, 10000, 20000, 30000, 45000];
const ATTEMPT_TIMEOUT_MS = 120_000;

export const groqLimiter = new SlidingWindowTokenLimiter();

export function getModel() {
  return process.env.GROQ_MODEL || DEFAULT_MODEL;
}

export function getTpmLimit() {
  return getConfiguredTpmLimit();
}

export function checkReadiness() {
  const model = getModel();
  if (!process.env.GROQ_API_KEY) {
    return {
      ready: false,
      model,
      message: "GROQ_API_KEY is not set in .env.",
    };
  }
  return {
    ready: true,
    model,
    message: `Ready (${model} via Groq · ${getTpmLimit().toLocaleString()} TPM).`,
  };
}

function createAttemptSignal(parentSignal) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ATTEMPT_TIMEOUT_MS);
  const onParentAbort = () => controller.abort();
  if (parentSignal) {
    if (parentSignal.aborted) controller.abort();
    else parentSignal.addEventListener("abort", onParentAbort, { once: true });
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      if (parentSignal) parentSignal.removeEventListener("abort", onParentAbort);
    },
  };
}

export async function humanize({
  system,
  text,
  length = "same",
  signal,
  onWait,
  fetchImpl = fetch,
  limiter = groqLimiter,
  sleepImpl = abortableSleep,
}) {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    throw makeProviderError(
      "GROQ_API_KEY is not set. Add it to your .env file.",
      400,
      "MISSING_API_KEY"
    );
  }

  const model = getModel();
  const tpmLimit = getTpmLimit();
  const estimatedTokens = estimateRequestTokens({ system, text, length });

  return limiter.runExclusive(async () => {
    for (let attempt = 0; attempt <= MAX_429_RETRIES; attempt++) {
      await limiter.waitForCapacity(estimatedTokens, {
        signal,
        onWait,
        limit: tpmLimit,
      });

      const attemptCtx = createAttemptSignal(signal);
      let res;
      try {
        res = await fetchImpl(API_URL, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model,
            temperature: getTemperature(0.65),
            messages: [
              { role: "system", content: system },
              { role: "user", content: text },
            ],
          }),
          signal: attemptCtx.signal,
        });
      } finally {
        attemptCtx.cleanup();
      }

      if (res.status === 429) {
        const detail = await readErrorDetail(res);
        if (isDailyLimitError(detail)) {
          throw makeProviderError(
            `Groq daily rate limit reached. Stop for now and try again after the limit resets.${detail ? ` (${detail})` : ""}`,
            429,
            "DAILY_RATE_LIMIT"
          );
        }

        if (attempt >= MAX_429_RETRIES) {
          throw makeProviderError(
            `Groq rate limit exceeded after ${MAX_429_RETRIES} retries.${detail ? ` (${detail})` : ""}`,
            429,
            "RATE_LIMIT_EXHAUSTED"
          );
        }

        const retryAfterHeader = res.headers?.get?.("retry-after");
        const parsedMs = parseRetryAfterMs(retryAfterHeader, detail);
        const fallbackMs =
          FALLBACK_429_BACKOFF_MS[Math.min(attempt, FALLBACK_429_BACKOFF_MS.length - 1)];
        // Always add 1 second padding after retry-after / parsed wait time.
        const waitMs = (parsedMs ?? fallbackMs) + 1000;
        const seconds = Math.max(1, Math.ceil(waitMs / 1000));

        if (typeof onWait === "function") {
          onWait({
            waitMs,
            seconds,
            reason: "rate_limit",
            attempt: attempt + 1,
            maxRetries: MAX_429_RETRIES,
            message: `Waiting for rate limit (${seconds}s)`,
          });
        }

        await sleepImpl(waitMs, signal);
        continue;
      }

      if (!res.ok) {
        const detail = await readErrorDetail(res);
        throw makeProviderError(
          `Groq API error (${res.status}): ${detail || res.statusText}`,
          res.status,
          "PROVIDER_ERROR"
        );
      }

      const data = await res.json();
      const actualTokens =
        Number.isFinite(data?.usage?.total_tokens) && data.usage.total_tokens > 0
          ? data.usage.total_tokens
          : estimatedTokens;
      limiter.recordUsage(actualTokens);

      const choice = data.choices?.[0];
      if (choice?.finish_reason === "length") {
        throw makeProviderError(
          "Groq response was cut off (token limit reached). Retrying with a smaller section.",
          502,
          "RESPONSE_TRUNCATED"
        );
      }

      const out = (choice?.message?.content || "").trim();
      if (!out) {
        throw makeProviderError(
          "Groq returned an empty response.",
          502,
          "EMPTY_RESPONSE"
        );
      }
      return out;
    }
  });
}
