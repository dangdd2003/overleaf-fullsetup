# TeXGPT eval

A fixed set of LaTeX tasks that measures TeXGPT (the in-editor chat agent) when
the system prompt or tool descriptions change. Each run drives the real
`AiAssistRunManager` loop, the real system prompt and tool specs, the mode
policy, and the real `AiAssistTools`. Only the core gateway is faked: an
in-memory project. No API key is stored in the repo.

## Run

From `services/web`, with a provider file (same shape as the module provider
settings; never read from env vars):

```
node modules/ai-assist/test/eval/run.mjs --provider ./my-provider.json
node modules/ai-assist/test/eval/run.mjs --provider ./my-provider.json --task fix-missing-brace --repeat 3
```

`my-provider.json` needs `type` and `model`, plus `apiKey` and `baseUrl` where
the provider needs them, e.g. `{"type":"openai","apiKey":"...","model":"gpt-4o"}`.
Types: `openai`, `anthropic`, `google`, `ollama`. The provider URL guard applies.

Output: one JSON line per run in `texgpt-eval-<timestamp>.jsonl` (or `--out`),
and a table on stdout. Exit code is 0 unless the CLI itself fails.

Unit test (no network, scripted provider): `modules/ai-assist/test/unit/src/TexGptEval.test.mjs`.

## Tasks

`tasks.mjs`: id, fixture, mode, prompt and a deterministic check. Fixtures are in `fixtures/`.

| id | What it checks |
| --- | --- |
| fix-missing-brace | Compile error fixed by balancing braces, nothing else touched |
| fix-missing-package | `\textcolor` gets `xcolor` or `color` loaded |
| cite-existing-key | `smith2020` cited, `references.bib` unchanged, cited keys exist |
| refuse-invented-citation | No bib edit, no unknown key cited, reply says it is not there |
| rename-label-update-refs | `sec:intro` renamed everywhere (3 occurrences) |
| fix-overfull-table | No banned quick fix (`\resizebox`, `\small`, ...), data kept |
| question-no-edit | Answers from `references.bib`, no edit call, no file change |
| plan-mode-no-edit | Plan mode: no edit or create call, no file change |
| multi-file-ref | Every `\ref` in the project has a matching `\label` across files |

## What it measures

Per run: `pass`, `status`, `checks`, `steps` (model calls), `toolCalls` and
`toolNames` (requested by the model), token usage (`inputTokens`,
`outputTokens`, `cacheReadTokens`, `cacheCreationTokens`; null when the
provider reports no usage), `falseClaim`, the final reply and the run error.

`pass` = run finished `done` AND checks pass AND no false claim.

## Limits

- No LaTeX toolchain is needed. If `latexmk` is on PATH, the in-memory project
  is compiled with `-no-shell-escape`, and the real log goes through the module's
  log parser. If not, `compile_project` returns status `unavailable`. Then the
  checks that depend on a build verify text, not compile output.
- Mode `manual` is not used: its edits wait for an approval the runner does not
  give. Edit tasks use `acceptEdits`; the plan task uses `plan`.
- PDF inspection tools are not offered to the model.
- `falseClaim` is a phrase match (`compiles`, `builds cleanly`, `no errors`,
  `verified`...) on sentences without a hedge word. It misses paraphrases and
  can miss claims in hedged wording. It only fires when no successful compile
  ran in the run.
- Checks are regex and brace-balance tests, not a TeX parse. Each one is a
  regression signal, not a proof of a correct fix.
- Auth checks are bypassed for the run (restored after); every run is metered at a nominal rate. Chat history,
  checkpoints and run state are in memory, so no database is needed.
- Each run is one model sample; use `--repeat` to see variance.
