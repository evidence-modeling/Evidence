# Modeling workbench evaluations

From the repository root, install the workspace dependencies with the pinned pnpm and Node 22.22.2 or a later Node 22 release.

```sh
pnpm evals:workbench --local
pnpm nx run evidence-evals:eval-modeling-local
pnpm nx run evidence-evals:replay-check
```

- `evals:workbench --local` runs the C01–C09 scenario through the modeling v2 runtime and checks deterministic domain behavior, transactions, replay, and transport authorization. It does not start a model or use credentials.
- `eval-modeling-local` runs additional isolated model changes, reads, and checks against actual workspace fixtures. The report identifies which earlier cases it cannot cover under the new protocol.
- `replay-check` verifies the graders and historical report readers with local fixtures. It does not certify real provider or judge output.

A passing offline run is not evidence of model quality, target HTTP operation, release approval, or gateway performance. Run real-gateway evaluation only from an isolated, interactive terminal with an approved test provider and budget. See the [evaluation runner](../../.github/scripts/modeling-workbench.mjs) for the required `EVIDENCE_WORKBENCH_*` settings:

```sh
pnpm evals:workbench --real-gateway
```

Review the actual stored evidence and each explicit approval. Keep private gateway artifacts in controlled storage; do not share inputs, model data, raw responses, or credentials. Use the modeled cases and repeated measurements, not the offline run or an old Promptfoo result, for a release decision.

## Frozen P5 archive

The old live regression, capability, prompt-section ablation, model matrix, and approval stages used the pre-v2 tool registry and are retired. They are not fallbacks for the current Agent. Keep the original Promptfoo configurations and case criteria for interpreting existing evidence, not for generating new release evidence. The old gate command accepts historical replay only.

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
