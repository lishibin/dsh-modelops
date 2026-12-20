# DSH ModelOps

[![DSH Market Listed](https://raw.githubusercontent.com/2BingLing/dsh-market/master/assets/readme/badge-listed-en.svg)](https://dsh.market/)

**Unofficial community plugin** · [npm](https://www.npmjs.com/package/dsh-modelops) · [Install the DSH bundle](https://github.com/lishibin/dsh-modelops/tree/main/market#english) · [Community discussion](https://github.com/deepseek-ai/deepseek-harness/discussions/15408) · [中文](../README.md)

A local model selection plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness). It compares two model routes on matched coding tasks, keeps static baselines and evaluates calibrated routing on held-out task groups. The default workflow is offline. Version 0.2 adds single-task execution through an isolated, opt-in DSH profile.

## When is delegation worth the cost?

In a [16-task study using real model calls](field-study.md), Flash alone and Pro with two Flash workers each solved all six splittable holdout tasks. With full rechecking, the team cost 19.1 times as much per accepted task at published API rates. These short JavaScript exercises do not establish a general ranking. The report archive includes the questions and per-call counts.

With the 0.3.1 CLI installed, run `dsh-modelops plans demo artifacts/plans` and open the printed HTML path. This demo uses synthetic data and requires no credentials.

Compare a strong solo model (A), a light solo model (B), a strong coordinator with two strong workers (C), and the same coordinator with two light workers (D). C versus A isolates the effect of splitting work. D versus C isolates the change in worker route. Only preregistered, independently verifiable read-only work is eligible for C and D. The full held-out comparison also includes tasks that cannot be split, with single-model fallback.

The new `plans` commands never start workers or activate Auto. Session owners may use `ctx.modelOps.bindPlan` to observe a fresh root and its direct local workers. Independent dispatch and final acceptance records are required. Missing evidence suppresses savings. The `review` verdict means the thresholds were met for human review. `retain` favors an existing strategy and `insufficient` calls for better evidence.

Replay the synthetic files to check your integration from a checkout.

```sh
npm run demo:plans
files=artifacts/v0.3/demo/fixtures
study=.modelops/plan-replay
node src/cli.mjs plans init "$files/design.json" "$study"
node src/cli.mjs plans check "$study" "$files/run.json" --proof "$files/proof.json"
node src/cli.mjs plans import "$study" "$files/run.json" --proof "$files/proof.json"
node src/cli.mjs plans report "$study"
```

See the [sample design](../examples/execution-plan.json) and [protocol and evidence guide in Chinese](execution-plans.md). Keep v1 and v2 directories separate.

## Install the DSH plugin

For an offline report, skip to the [CLI demo](#quick-start). Run this command for a first install in the target Web profile. It follows the npm latest tag. If you already have 0.2.0 or 0.3.0, follow the [upgrade steps](#upgrade-an-existing-installation).

```sh
dsh plugin --profile web add dsh-modelops
```

You can also install the bundle through either of these interfaces.

- With [DSH Plugin Hub](https://dsh-plugin.org/plugins/lishibin/dsh-modelops) installed, open **Settings → Plugin Hub**, search for `ModelOps`, check that [the result](https://github.com/lishibin/dsh-modelops/blob/main/market/hub-en.png) lists `@lishibin`, then select **Install**.
- In **Plugins → Discover**, add the [custom index](https://raw.githubusercontent.com/lishibin/dsh-modelops/main/market/index.json), install `dsh-modelops@0.3.1`, then [enable the bundle](https://github.com/lishibin/dsh-modelops/blob/main/market/enable.png).

The integration owner must bind a fresh session to the Cordis service `ctx.modelOps`. Ordinary chats remain unchanged. There is no new Web panel. Use the standalone CLI and a separate profile for opt-in routing.

Version 0.3.1 declares `engines.dsh` as `>=0.2.2-rc.5 <0.4.0-0`. This fixes installation on DSH 0.3.0-rc.4. We tested DSH `0.2.2-rc.5`, `0.3.0-rc.2`, `0.3.0-rc.3` and `0.3.0-rc.4` with Node.js 24.22.3. Study designs and Auto accept only those four exact host versions.

## Upgrade an existing installation

An existing Web profile can retain the old version. Specify the version explicitly, check that the list shows `dsh-modelops` at `0.3.1`, then restart the target Web service. You can upgrade in place.

```sh
dsh plugin --profile web add dsh-modelops@0.3.1
dsh plugin --profile web list --depth=0 --json
```

## Quick start

This installs the standalone CLI globally and runs a simulated demo on Node.js 22.19+. No API key or DSH installation is required.

```sh
npm install --global dsh-modelops@0.3.1 --registry=https://registry.npmjs.org/
dsh-modelops demo artifacts/demo
```

Open the HTML path printed by the command. In this synthetic example, both routing strategies pass 72 of 72 held-out tasks. Fixed routing costs USD 0.070 per accepted task and the threshold policy costs USD 0.055. [A second example](https://github.com/lishibin/dsh-modelops/blob/main/market/retain.png) keeps the cheaper single model. These examples illustrate the decision rules. Production savings depend on your own tasks, prices and independent checks.

![Offline report comparing both single models, fixed routing and the calibrated threshold](https://raw.githubusercontent.com/lishibin/dsh-modelops/main/market/compare.png)

From the source checkout, compare route choices and try the other report outcomes.

```sh
npm run demo:auto
node src/cli.mjs demo artifacts/retain --scenario retain
node src/cli.mjs demo artifacts/missing --scenario insufficient
node src/cli.mjs demo artifacts/borderline --scenario borderline
```

Open the returned HTML path locally. The sample uses the included invoice project for verifier controls. Model outputs, prices and duration are synthetic. Reports and policy drafts remain local. Fixture data cannot authorize execution.

## Use the DSH CLI

Set `dshVersion` in your study design to the output of `dsh --version` before planning. Repeat the study and review the policy when changing hosts. Auto declines a version mismatch before sending a model request. This optional profile uses a new home, leaving installed profiles alone. Keep the package at its original location.

```sh
node src/cli.mjs profile .modelops/home
DSH_HOME="$PWD/.modelops/home" dsh modelops demo artifacts/host
```

## Evaluate a repository

Start from [the design template](../examples/design.json). Replace fixture values with your own route, price, verifier, case and repository identifiers. Register a new study before collecting trials. Use one run per route. Independent receipts must bind each allocation, trace digest, actual provider, backend revision, verifier control results, wall time and cost coverage. The optional `proof` command creates a blank template for the trusted verifier. It never certifies a result on its own.

```sh
node src/cli.mjs plan design.json .modelops/study
# Run each model with the registered benchmark, seed and repetitions.
node src/cli.mjs proof .modelops/study light light.run.json light.template.json
node src/cli.mjs proof .modelops/study strong strong.run.json strong.template.json
# Produce independent receipts before using --proof.
node src/cli.mjs import .modelops/study light light.run.json --proof light.checks.json
node src/cli.mjs import .modelops/study strong strong.run.json --proof strong.checks.json
node src/cli.mjs report .modelops/study
```

Run JSON follows `dsh-eval@0.5.40`. The old eval runner expects a different session filename and API version. The isolated compatibility harness uses the original eval library and a test-only launcher. See [integration tests](validation.md) and [receipt fields](evidence.md). Omitting receipts is supported for diagnostics.

The report includes a stable JSON verdict, a Chinese HTML and Markdown review, a read-only policy diff and individual findings. The possible verdicts are `publishable`, `retain` and `insufficient`. Ordinary chats and existing DSH profiles remain untouched.

## Opt in to Auto

Before registering a real study, include `endpointSha256` in both route definitions. Use `dsh-modelops endpoint BASE_URL` with the provider's configured root. Collect independently observed matching endpoint fingerprints in each trial's `actual` receipt. Pre-0.2 evidence remains usable for offline reports. Auto requires fresh, complete, verified repository evidence.

From the project root, use private paths outside the workspace. Set `STUDY` to the imported study and use new paths for `PROFILE` and `CONTROL`.

```sh
PROFILE="$HOME/.dsh-modelops/profiles/project-v02"
CONTROL="$HOME/.dsh-modelops/project"
dsh-modelops profile "$PROFILE"
dsh-modelops access "$STUDY" "$CONTROL"
DSH_HOME="$PROFILE" dsh modelops catalog "$CONTROL"
```

The initial access file denies all routes. Verify the endpoint, model revision, prices and data boundary in `$CONTROL/access.json`. Explicitly allow only approved routes in `allowedRoutes`, set `authorized` and `dataAllowed`, and supply tested `context`, `tools` and `modalities`. Set an optional per-task `warningUsd`. Warnings do not enforce a spending cap. Use an explicit reasoning effort for a model with an adapter default. Only registered, locally verifiable providers are eligible.

```sh
dsh-modelops review "$STUDY" "$CONTROL" --strategy calibrated-pair
# Inspect the proposal before substituting its full version below.
dsh-modelops activate "$CONTROL" --confirm VERSION
DSH_HOME="$PROFILE" dsh modelops preview "$CONTROL" task.json
```

Use the [task example](../examples/task.json) and a unique run ID. The threshold strategy requires a positive holdout verdict. A verified static strategy may also be selected with `fixed-by-task`, `light` or `strong`. Unknown categories try only the authorized strong baseline. If no eligible route remains, the plugin abstains without submitting a task.

**The following command can incur model charges and execute tools.** Inspect the preview, replace the placeholder with its `confirm` digest and supply the prompt on stdin. The digest covers the structured task and routing decision. Prompt text stays outside the routing decision and the ModelOps ledger. DSH retains its usual session logging.

```sh
DSH_HOME="$PROFILE" dsh modelops run "$CONTROL" task.json --confirm PREVIEW_HASH < prompt.txt
```

Inspect `dsh-modelops receipt "$CONTROL" RUN_ID`. A completed turn still needs independent acceptance. Use `proof-run CONTROL RUN_ID empty.json` to obtain a template, `accept CONTROL checked.json` to import a verifier receipt and `ledger CONTROL` to see observed outcomes. Missing costs suppress cost per success. A pending claim requires reconciliation before attempting any independent rerun.

Use `dsh-modelops suspend "$CONTROL"` to block new tasks and subsequent controlled model calls. It cannot undo requests or tool effects. Activating a previous version rechecks the original evidence and current access. See the [full operating guide in Chinese](auto.md) for shadow comparisons, repricing and removal.

[Apache-2.0](../LICENSE)
