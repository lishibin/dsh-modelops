# DSH ModelOps

A local, read-only model selection plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness). Given matched coding trials from two routes, it checks whether a fixed task map or a calibrated threshold beats the best feasible static model. A missing cost, a failing verifier control or an inconclusive savings interval blocks a positive recommendation. The runtime has no npm dependencies.

## Quick start

Use Node.js 22.19+ in the source checkout.

```sh
npm run demo
node src/cli.mjs demo artifacts/retain --scenario retain
node src/cli.mjs demo artifacts/missing --scenario insufficient
node src/cli.mjs demo artifacts/borderline --scenario borderline
```

Open the returned HTML path locally. The sample uses the included invoice project for verifier controls. Model outputs, prices and duration are synthetic. Reports and policy drafts remain local. The package never deploys a route.

## Use the DSH CLI

The tested host is `@deepseek-ai/dsh@0.2.2-rc.5`. This optional profile uses a new home, leaving installed profiles alone. Keep the package at its original location.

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

The report includes a stable JSON verdict, a Chinese HTML and Markdown review, a read-only policy diff and individual findings. The possible verdicts are `publishable`, `retain` and `insufficient`. Only explicit fresh sessions can be bound to the Cordis service. v0.1 never routes normal chats or writes to an existing DSH profile.

[Apache-2.0](../LICENSE)
