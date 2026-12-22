import test from "node:test";
import assert from "node:assert/strict";
import {
  SlidingWindowTokenLimiter,
  parseRetryAfterMs,
  isDailyLimitError,
  MAX_429_RETRIES,
} from "../server/rateLimiter.js";
import { humanize as groqHumanize } from "../server/providers/groq.js";

test("parseRetryAfterMs handles headers and Groq error messages", () => {
  assert.equal(parseRetryAfterMs("12", ""), 12000);
  assert.equal(parseRetryAfterMs("11.2", ""), 11200);
  assert.equal(
    parseRetryAfterMs(
      null,
      "Rate limit reached on tokens per minute (TPM): Limit 8000. Please try again in 14.25s."
    ),
    14250
  );
  assert.equal(
    parseRetryAfterMs(null, "Please try again in 1m15.5s."),
    75500
  );
  assert.equal(parseRetryAfterMs(null, "Please try again in 450ms."), 450);
  assert.equal(parseRetryAfterMs(null, "No wait duration here"), null);
});

test("isDailyLimitError detects daily TPD/RPD limits only", () => {
  assert.equal(
    isDailyLimitError("Rate limit reached on tokens per day (TPD): Limit 100000."),
    true
  );
  assert.equal(
    isDailyLimitError("Rate limit reached on requests per day (RPD)."),
    true
  );
  assert.equal(
    isDailyLimitError("Rate limit reached on tokens per minute (TPM): Limit 8000."),
    false
  );
});

test("SlidingWindowTokenLimiter waits before exceeding TPM and prunes after 60s", async () => {
  let fakeNow = 100_000;
  const waits = [];
  const limiter = new SlidingWindowTokenLimiter({
    windowMs: 60_000,
    now: () => fakeNow,
    sleep: async (ms) => {
      waits.push(ms);
      fakeNow += ms;
    },
  });

  limiter.recordUsage(5500);
  assert.equal(limiter.getUsedTokens(), 5500);

  // Requesting 3500 tokens would hit 9000 > 8000 -> must wait until 5500 expires.
  const events = [];
  await limiter.waitForCapacity(3500, {
    limit: 8000,
    onWait: (info) => events.push(info),
  });
  assert.equal(waits.length, 1);
  assert.ok(waits[0] >= 60_000);
  assert.equal(events[0].reason, "tpm");
  assert.match(events[0].message, /Waiting for rate limit \(\d+s\)/);
  assert.equal(limiter.getUsedTokens(), 0);
});

test("SlidingWindowTokenLimiter serializes requests one at a time", async () => {
  const limiter = new SlidingWindowTokenLimiter();
  const order = [];
  const p1 = limiter.runExclusive(async () => {
    order.push("start-1");
    await new Promise((r) => setTimeout(r, 20));
    order.push("end-1");
    return 1;
  });
  const p2 = limiter.runExclusive(async () => {
    order.push("start-2");
    order.push("end-2");
    return 2;
  });
  await Promise.all([p1, p2]);
  assert.deepEqual(order, ["start-1", "end-1", "start-2", "end-2"]);
});

test("groqHumanize retries 429 with retry-after + 1s and records usage", async () => {
  const oldKey = process.env.GROQ_API_KEY;
  process.env.GROQ_API_KEY = "gsk_test_key";
  try {
    let calls = 0;
    const sleeps = [];
    const waits = [];
    const limiter = new SlidingWindowTokenLimiter();

    const mockFetch = async () => {
      calls++;
      if (calls === 1) {
        return new Response(
          JSON.stringify({
            error: {
              message:
                "Rate limit reached on tokens per minute (TPM). Please try again in 11s.",
            },
          }),
          {
            status: 429,
            headers: {
              "content-type": "application/json",
              "retry-after": "11",
            },
          }
        );
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: "Rewritten cleanly." }, finish_reason: "stop" }],
          usage: { total_tokens: 1234 },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    };

    const out = await groqHumanize({
      system: "Edit text.",
      text: "Original text.",
      fetchImpl: mockFetch,
      limiter,
      sleepImpl: async (ms) => {
        sleeps.push(ms);
      },
      onWait: (info) => waits.push(info),
    });

    assert.equal(out, "Rewritten cleanly.");
    assert.equal(calls, 2);
    // 11s from retry-after + 1s padding = 12000ms
    assert.deepEqual(sleeps, [12000]);
    assert.equal(waits[0].reason, "rate_limit");
    assert.equal(waits[0].message, "Waiting for rate limit (12s)");
    assert.equal(limiter.getUsedTokens(), 1234);
  } finally {
    if (oldKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = oldKey;
  }
});

test("groqHumanize stops after 5 retries on persistent 429", async () => {
  const oldKey = process.env.GROQ_API_KEY;
  process.env.GROQ_API_KEY = "gsk_test_key";
  try {
    let calls = 0;
    const sleeps = [];
    const limiter = new SlidingWindowTokenLimiter();
    const mockFetch = async () => {
      calls++;
      return new Response(
        JSON.stringify({
          error: { message: "Rate limit reached on tokens per minute (TPM). Please try again in 2s." },
        }),
        { status: 429, headers: { "content-type": "application/json" } }
      );
    };

    await assert.rejects(
      () =>
        groqHumanize({
          system: "Edit.",
          text: "Text.",
          fetchImpl: mockFetch,
          limiter,
          sleepImpl: async (ms) => sleeps.push(ms),
        }),
      (err) => err.code === "RATE_LIMIT_EXHAUSTED"
    );
    assert.equal(calls, MAX_429_RETRIES + 1); // 1 initial + 5 retries = 6
    assert.equal(sleeps.length, MAX_429_RETRIES);
    assert.ok(sleeps.every((ms) => ms === 3000)); // 2s + 1s
  } finally {
    if (oldKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = oldKey;
  }
});

test("groqHumanize stops immediately on daily limit without retrying", async () => {
  const oldKey = process.env.GROQ_API_KEY;
  process.env.GROQ_API_KEY = "gsk_test_key";
  try {
    let calls = 0;
    const sleeps = [];
    const limiter = new SlidingWindowTokenLimiter();
    const mockFetch = async () => {
      calls++;
      return new Response(
        JSON.stringify({
          error: { message: "Rate limit reached on tokens per day (TPD): Limit 100000." },
        }),
        { status: 429, headers: { "content-type": "application/json" } }
      );
    };

    await assert.rejects(
      () =>
        groqHumanize({
          system: "Edit.",
          text: "Text.",
          fetchImpl: mockFetch,
          limiter,
          sleepImpl: async (ms) => sleeps.push(ms),
        }),
      (err) => err.code === "DAILY_RATE_LIMIT"
    );
    assert.equal(calls, 1);
    assert.equal(sleeps.length, 0);
  } finally {
    if (oldKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = oldKey;
  }
});
