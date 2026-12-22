# Humanizer

Live Deployed App: https://aihum.vercel.app

A local web app that rewrites stiff, AI-sounding text so it reads more naturally—without changing your facts, quotes, references, equations, or tables.

It uses **Groq** for rewriting and review, paired with local deterministic cleanup, an AI-writing pattern scanner, PDF text extraction (`unpdf`), and PDF-only export via LaTeX (`xelatex`). Your API key stays on the server.

Prompt structure and the 26-pattern editing guide are adapted from [blader/humanizer](https://github.com/blader/humanizer) (MIT License, Siqi Chen) and Wikipedia's [Signs of AI writing](https://en.wikipedia.org/wiki/Wikipedia:Signs_of_AI_writing).

## Features

- **Three modes:** **Rewrite**, **Rewrite + notes**, and **Review only**
- **Match my voice (optional):** paste 2–3 paragraphs of your own writing (capped at `1,500` chars) into the system prompt so the rewrite imitates only your style; falls back to the normal **Tone** setting when empty.
- **Per-section strength override:** keep a global **Strength** (`Light` / `Medium` / `Heavy`), preview sections before running, and override strength per section (`abstract`, `methods`, `results`, and equations default to `Light`; `introduction` and `related work` default to `Medium`).
- **Optional audit pass:** off by default (`Second pass on remaining AI-sounding patterns`). Runs `patterns.js` after rewriting and makes one focused second pass through the same TPM limiter only if patterns remain.
- **Preservation safety check:** compares numbers, citations (`[1]-[3]`, `(Author, Year)`), and placeholders (`[[EQ1]]`) after each chunk, flags mismatches, and offers a one-click **Restore original** button.
- **Controls:** tone (`casual`, `neutral`, `professional`, `academic`), strength (`light`, `medium`, `heavy`), and length (`shorter`, `same`, `longer`)
- **Long-document chunking:** up to `MAX_INPUT_CHARS=100000` characters split into `CHUNK_CHARS=6000` sections along headings, paragraphs, and sentences (never mid-sentence). Hard-wrapped PDF lines are rejoined into paragraphs before splitting.
- **Protected sections:** references lists, equations (`$$...$$`, `\[...\]`, `\begin{equation}`, standalone formulas), and tables (pipe or aligned multi-column) are kept verbatim without calling the LLM.
- **Live progress, cancel, & single-chunk retry:** sections appear in original order as each finishes, show `Section 3 of 8`, can be cancelled without losing completed work, and let you retry only failed section(s).
- **Groq rate-limit handling:** sends one request at a time with a rolling 60-second token limiter (`GROQ_TPM_LIMIT=8000`). On HTTP `429`, waits `Retry-After` (or parsed error duration) + 1 second and retries the same chunk up to 5 times while showing a live `Waiting for rate limit (Ns)` countdown. Stops clearly if a daily limit (TPD/RPD) is reached.
- **Auto-retry on truncation:** checks Groq `finish_reason === "length"`; if truncated, automatically splits that section smaller along a heading, paragraph, or sentence boundary and retries.
- **PDF input & PDF output:** click **Upload PDF** or drag and drop a `.pdf` (max 15 MB, optional page range like `1-3, 5`). After rewriting, click **Download PDF** to compile internally via LaTeX (`xelatex`) and download **only the PDF** (`.tex` and temp files are deleted immediately).
- **Instant rule-based pattern scanner (`lib/patterns.js`):** detects common AI-writing tells live (ignoring code and direct double quotes) and compares before/after counts.
- **Stats & word-level diff:** AI tells, average sentence length, sentence length variation, Flesch reading ease, word count, and prefix/suffix-trimmed LCS diff with paragraph fallback.
- **Rule-based cleanup (`lib/cleanup.js`):** removes zero-width/BOM/bidi-control/invisible characters and normalizes spaces/line endings while preserving emoji, non-English scripts, and table alignment.

## Project structure

```text
humanizer/
├── .env.example                 # config template (Groq)
├── package.json
├── README.md
├── lib/
│   ├── config.js                # shared MAX_INPUT_CHARS (100000), CHUNK_CHARS (6000), GROQ_TPM_LIMIT (8000)
│   ├── chunker.js               # PDF line reflow, protected-block detector, smart chunker
│   ├── cleanup.js               # rule-based cleanup (no LLM)
│   ├── preservation.js          # numbers/citations/placeholders safety check
│   ├── patterns.js              # rule-based AI-writing pattern scanner (no LLM)
│   └── stats.js                 # word/sentence stats + Flesch reading ease
├── server/
│   ├── index.js                 # Express server, routes, readiness check
│   ├── rateLimiter.js           # sliding-window TPM limiter, queue, 429 retry parser
│   ├── prompts.js               # 26-pattern prompt builder, voice sample, notes parser
│   ├── pdf.js                   # local PDF text extraction (unpdf) + page ranges
│   ├── latexPdf.js              # internal LaTeX (xelatex) -> PDF-only exporter
│   ├── humanize.js              # validation, cleanup, chunking, orchestration
│   └── providers/
│       ├── index.js             # Groq provider export
│       ├── utils.js             # shared error/temperature helpers
│       └── groq.js              # Groq Chat Completions client
├── public/
│   ├── index.html               # UI
│   ├── styles.css
│   ├── app.js                   # frontend logic
│   └── diff.js                  # prefix/suffix-trimmed LCS + paragraph diff
└── tests/
    ├── chunker.test.js
    ├── cleanup.test.js
    ├── diff.test.js
    ├── humanize.test.js
    ├── latexPdf.test.js
    ├── patterns.test.js
    └── stats.test.js
```

## Setup

### 1. Install dependencies

```bash
npm install
```

### 2. Configure `.env`

```bash
Copy-Item .env.example .env
```

Set your Groq key in `.env`:

```env
GROQ_API_KEY=your_groq_key_here
GROQ_MODEL=openai/gpt-oss-120b
```

Optional settings in `.env`:

- `MAX_INPUT_CHARS` — total input limit after cleanup (default: `100000`)
- `CHUNK_CHARS` — target section size for rewriting (default: `6000`)
- `GROQ_TPM_LIMIT` — rolling 60-second token limit enforced before each request (default: `8000`)
- `TEMPERATURE` — sampling temperature (default: `0.65`, set in `.env`)
- `HOST` — defaults to `127.0.0.1`
- `PORT` — defaults to `3000`

### 3. Run

```bash
npm start
```

Open http://127.0.0.1:3000 in your browser.

## API

- `GET /api/health` — returns Groq model, readiness status, PDF export status, limits, and options
- `POST /api/plan-chunks` — cleans, reflows wrapped PDF lines, isolates protected references/equations/tables, and returns ordered chunks
- `POST /api/humanize-chunk` — rewrites or reviews a single chunk (protected blocks returned verbatim; auto-splits on truncation)
- `POST /api/extract-pdf` — accepts raw `application/pdf` bytes (max 15 MB, optional `?pages=1-3,5`)
- `POST /api/export-pdf` — accepts `{ text, title, filename }`, compiles via `xelatex` in a temp dir, deletes `.tex`/aux files, and returns only `application/pdf`
- `POST /api/humanize` — full single-request rewrite endpoint

## Tests

```bash
npm test
```

## Credits

- Editing guidelines, voice-matching approach, and 26-pattern taxonomy adapted from [blader/humanizer](https://github.com/blader/humanizer) (MIT License, Copyright © 2025 Siqi Chen).
- Pattern foundations draw on Wikipedia's [Signs of AI writing](https://en.wikipedia.org/wiki/Wikipedia:Signs_of_AI_writing).
