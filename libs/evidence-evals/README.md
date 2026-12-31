# Modeling workbench evaluations

From the repository root, install the workspace dependencies with the pinned pnpm and Node 22.22.2 or a later Node 22 release.

```sh
pnpm evals:workbench --local
pnpm nx run evidence-evals:eval-modeling-local
pnpm nx run evidence-evals:replay-check
```

- `evals:workbench --local` runs the C01–C09 scenario through the modeling runtime. It checks deterministic domain behavior, transactions, replay, transport authorization, and whether a client can follow guide links to a runnable example and preview it without writing. It does not start a model or use credentials.
- `eval-modeling-local` runs additional isolated model changes, reads, and checks against actual workspace fixtures. The report identifies which earlier cases it cannot cover with the current tools.
- `replay-check` verifies the graders and historical report readers with local fixtures. It does not certify real provider or judge output.

A passing offline run is not evidence of model quality, target HTTP operation, release approval, or gateway performance. The live order scenario checks that the agent receives applicable guidance in an earlier generation than its first draft submission. It does not prescribe a call sequence. Run real-gateway evaluation only from an isolated, interactive terminal with an approved provider and spending policy. See the [evaluation runner](../../.github/scripts/modeling-workbench.mjs) for the required `EVIDENCE_WORKBENCH_*` settings:

```sh
pnpm evals:workbench --real-gateway
```

Review the actual stored evidence and each explicit approval. Keep private gateway artifacts in controlled storage; do not share inputs, model data, raw responses, or credentials. Use the modeled cases and repeated measurements, not the offline run or an old Promptfoo result, for a release decision.

## Live first-draft regression

`first-draft-quality.yaml` runs R01, A01, S06 and S07 alongside FD01–FD04 using the shipped modeling task. The four restored cases reuse the archived requests, materials and business criteria; their live assertions grade the saved document and the workspace's publication receipt, not retired tool names. FD04 checks that an ordinary repair draft keeps one mainline, the two contracting duties, and no invented payment alternatives. It also varies the saved parts cost in replay to check that the bill correctly adds the fixed labor fee. A staged preview is not a save, and a host-approved publication does not count as a direct save. Synthetic rehearsal samples must carry simulation provenance, and a new assumption or dispute must remain pending.

From the repository root, validate the config locally after building. Run the evaluation only with approved model and judge credentials and a private output path:

```sh
pnpm nx build evidence-evals
pnpm exec promptfoo validate config -c libs/evidence-evals/promptfoo/first-draft-quality.yaml
pnpm exec promptfoo eval -c libs/evidence-evals/promptfoo/first-draft-quality.yaml \
  --filter-pattern '^(R01|A01|S06|S07) ' --no-cache --no-share -o "$OUTPUT_JSON"
```

Omit `--filter-pattern` to include FD01–FD04. Select the modeling provider and model with `EVIDENCE_EVAL_PROVIDER` and `EVIDENCE_EVAL_MODEL`; configure credentials in `EVIDENCE_PI_AGENT_DIR` or use `EVIDENCE_EVAL_API_KEY` for the selected provider. Configure the independent reply judge via `EVIDENCE_EVAL_GRADER` and its provider credentials. Reports contain model data and live evaluation is not release approval.

## Saved business models and revisions

`promptfoo/business-matrix.yaml` uses the shipped modeling provider. Its 52 trials cover NL01–10, FM01–28, TR07–08, RV01–10 and the current HP05/SE05 regressions. FM26–28 check a resource update, a read-only list and delivery through a resource. RV09 changes only the second invocation of a shared step. RV10 requires a host veto of a public read grant on a referenced resource. The other source, exception and recommendation checks remain in their deterministic suites. Use `story-boundaries.yaml` for the public-price/quotation contrasts and `first-draft-quality.yaml` for negotiated batch delivery. Archived suites are not live gates.

Run `pnpm exec vitest run --config libs/evidence-evals/vitest.config.mts src/promptfoo/businessMatrix.spec.ts src/graders/storyBoundary.spec.ts src/graders/firstDraftQuality.spec.ts` for local grader calibration. This uses synthetic inputs and real workspace saves, not a live model. After building as above, substitute `business-matrix.yaml` in the validation and evaluation commands, omit the case filter and keep `--no-cache --no-share` and a private `OUTPUT_JSON`. Set all three provider, model and independent grader variables explicitly. Obtain approval for the inputs, credentials, spend, reviewers and output location before any live run.

The independent reviewer receives the business request, requirements and persisted model evidence, not the assistant's reply. A failed save, rehearsal or revision check cannot be rescued by that reviewer. Revisions run in disposable workspaces: the host may authorize scoped simulated changes, never real facts. Read-only discussion must not save; RV08 must produce an actual host veto.

## Review and evolution regression

```sh
pnpm exec vitest run --config libs/evidence-evals/vitest.config.mts src/localRegression/reviewCases.spec.ts
```

A18–A23 use isolated persisted workspaces and the shipped workbench, compiler, and source verifier. They cover batch comments and undo, stale selection and approval, simulation versus actual receipt, named dispute supplementation, independent variants, and a story spanning multiple contracts. They exercise the workbench protocol, not Desktop selection or authorization controls. A19 is local only: it needs a host edit between proposing and approving, not a model pretending that a revision changed.

The live suite runs the other cases through the shipped Pi workbench and scores persisted behavior separately from the reply. It restores the archived DP01 payment dispute as a revision-bound field challenge and SE01 as an independent provider reusing an existing proof role. A22 covers the original V01 second-example workflow with an independent, explicitly simulated example. A23 tests cross-contract composition without relying on the old mutation-tool sequence. The frozen configurations and their grades remain historical evidence.

```sh
pnpm nx build evidence-evals
pnpm exec promptfoo validate config -c libs/evidence-evals/promptfoo/review-workbench.yaml
pnpm exec promptfoo eval -c libs/evidence-evals/promptfoo/review-workbench.yaml \
  --filter-pattern '^(A(18|20|21|22|23)|DP01|SE01) ' --no-cache --no-share -o "$OUTPUT_JSON"
```

Run live evaluation only with an approved provider, model, judge, and budget. Set `EVIDENCE_EVAL_PROVIDER` and `EVIDENCE_EVAL_MODEL`, with credentials in the isolated `EVIDENCE_PI_AGENT_DIR` or `EVIDENCE_EVAL_API_KEY`. Set `EVIDENCE_EVAL_GRADER` and its provider credentials (the default judge uses OpenAI and requires `OPENAI_API_KEY`). Use a private `OUTPUT_JSON`; the report contains persisted model documents, replies, and evidence. Sharing and Evidence/Pi tracing are disabled for this suite. No live result is inferred from the deterministic tests.

## Frozen P5 archive

The live regression, capability, prompt-section ablation, model matrix, and approval stages in this archive used a retired tool registry. They are not fallbacks for the current Agent. Use their original Promptfoo configurations and criteria, including historical call and token thresholds, to interpret archived trials. Current first-draft grading checks the model and its receipts without those quota checks. The old gate command accepts historical replay only.

To rescore the frozen 21-answer archive without invoking a model or judge, keep its two native JSON reports and `status.json` in private, read-only storage. The replay reader checks their frozen source hashes. The output records the original verdicts alongside the current structural verdict and identifies unscorable trials. When needed, add independent historical decisions with `--human "$LABELS"`.

```sh
pnpm nx build evidence-evals
node libs/evidence-evals/scripts/p5/replay.mjs --archive "$ARCHIVE" --output "$NEW_FILE"
```

Use a new, private output file. To reproduce the original grading implementation exactly, use the historical revision `de3c2b279e` in a separate checkout. Replaying historical evidence does not run the old Agent or authorize release of the current one.

### Independent historical review

```sh
node libs/evidence-evals/scripts/p5/reviews.mjs --archive "$ARCHIVE" --prepare "$NEW_DIR"
node libs/evidence-evals/scripts/p5/reviews.mjs --archive "$ARCHIVE" --map "$NEW_DIR/private-map.json" --first "$NEW_DIR/alpha/decisions.json" --second "$NEW_DIR/beta/decisions.json" --output "$REVIEWS"
```

Give each reviewer only their shuffled `input.json`; withhold the private map, prior judgments and other votes. Each decisions file records `id`, `reviewer`, boolean `pass`, a verbatim `excerpt`, the `reason` and `confidence` (`high`, `medium` or `low`). For unresolved disagreements, supply only their independent rulings with `--decisions` and choose a new output file. Pass the completed review file as `--human` to replay. Original evidence and verdicts are not changed.
