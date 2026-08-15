---
name: Firetool CLI Main Instruction
version: 1.1.0
---

# Firetool CLI — Project Instructions

> **Source of truth and divergence.** This file is the curated, published agent
> instruction for the repository, derived from `CLAUDE.md`. `CLAUDE.md` and
> `AGENTS.md` are byte-identical and both are gitignored, so this is the only
> agent instruction file a contributor or Copilot receives when they clone.
> `CLAUDE.md` additionally carries Studio-specific sections (skills, agents,
> workflows, backlog tooling) that belong to the local authoring environment and
> are intentionally excluded here — their presence there is expected and requires
> no sync. When the two diverge on any section below — release discipline, the
> local-only contract, testing — `CLAUDE.md` is the source of truth and this file
> must be reconciled to it.

## Project identity

This repository is **Firetool CLI**, an open source command line tool for controlling Firebase emulators locally with predictable, agent-friendly behavior.

Repository URL: https://github.com/AJCastello/firetool-cli

Firetool exists to reduce the friction of inspecting, seeding, resetting, and automating Firebase Emulator Suite workflows. It is designed for developers, scripts, CI jobs, and AI agents that need structured output and safe local operations across Firebase Auth, Firestore, Realtime Database, Storage, Functions, Pub/Sub, and security rules.

## Core purpose

The CLI must remain **local-only**. It must never fall back to real Firebase resources. Sensitive operations should validate that the target emulator is configured, running locally, and unambiguous before mutating state.

The main value proposition is:

- one CLI surface for common Firebase emulator operations;
- JSON-first output for agents and automation;
- explicit error categories and exit codes;
- dry-run and force guardrails for destructive operations;
- discoverable commands through `firetool --help` and `firetool help-info --json`.

## Technology summary

The project uses:

- TypeScript for source code;
- Bun for local development, tests, dependency management, and scripts;
- tsdown for building the distributable Node CLI bundle;
- Commander for CLI command parsing;
- Zod for runtime schemas and contract validation;
- tRPC-style internal routers for strongly structured command procedures;
- Firebase Emulator Suite HTTP surfaces as the operational target;
- npm package metadata for future public distribution.

The distributable CLI entrypoint is:

```text
dist/cli/index.js
```

The published package should include only the runtime bundle and public package files. Repository-only agent assets must not be included in the npm package unless explicitly decided later.

## Open source readiness expectations

As the project evolves, keep the repository friendly to external contributors:

- maintain a clear README with scope, examples, and safety model;
- keep the MIT license present;
- add contribution and security guidance before broader promotion;
- prefer pull requests for public changes;
- protect the default branch before accepting external contributions;
- enable security features such as Dependabot alerts and dependency updates;
- keep issue and pull request templates concise and useful;
- keep releases and npm publishing reproducible through scripts.

## Releases publish through trusted publishing (OIDC)

Releases of this repository publish to npm through **trusted publishing (OIDC)**. There is no npm token stored anywhere. Never run `npm publish` by hand: it bypasses the pipeline and produces a release without build provenance. Pushing a `v<version>` tag is the only supported way to publish.

`main` is protected and requires a passing `validate` check plus one approving review. Every change reaches it through a pull request, including the version bump.

## Release sequence

1. land the work itself through its own pull request, verified and green;
2. open a separate release pull request that moves `[Unreleased]` in `CHANGELOG.md` into a dated `[<version>]` section and bumps `version` in `package.json`;
3. run `bun run release:check` locally — this is exactly what the release workflow runs;
4. merge the release pull request;
5. pull `main` and create an annotated `v<version>` tag **on the merged commit**, then push the tag.

The workflow refuses to release when the tag does not match `package.json`. The job graph is `validate → publish-npm → github-release`, so the GitHub release only appears after the package is on npm. A failed publish leaves nothing half-done: delete the tag, fix, re-tag the same version.

## A green workflow is not evidence of a release

This is the failure mode this project has actually hit, more than once. A publish step guarded by a missing secret skipped itself and reported success, which looks identical to a release that worked. Always confirm against the registry rather than the Actions tab:

```bash
npm view firetool-cli version
npm view firetool-cli@<version> dist.attestations
```

When a release changes runtime behavior, install the published package and exercise the change against a real local emulator before calling it done. Verify the user-visible symptom that motivated the fix, not a proxy for it.

## Scoping a version

Ship bug fixes so they reach the widest possible audience. Do not couple a fix to a breaking change — raising the declared Node floor, dropping a supported runtime, changing an output contract — because that denies the fix to exactly the users still running the broken version. Breaking changes deserve their own deliberate release.

A dependency bump that forces a change to this package's own `engines` is a product decision, not a routine update. Keep such a pull request open with the analysis recorded on it rather than merging or closing it. Raising the declared runtime floor is a breaking change and deserves its own release.

## Every promise the package makes must be exercised

Runtime dependencies are not bundled: `dist/cli/index.js` imports them and they resolve on the installing machine, so a dependency's own `engines` becomes this package's floor in practice.

The test suite runs under Bun while the published CLI runs under Node, so passing tests say nothing about the runtime the package advertises. CI therefore reads the declared minimum out of `package.json`, installs exactly that Node version, builds the bundle, and runs the CLI under it. Loading the bundle at all is the meaningful assertion: it proves the entrypoint and every external dependency resolve on the oldest runtime claimed.

Treat this as the general rule, not a one-off: a compatibility promise that nothing verifies is a defect waiting to be discovered by a user. When you find one, either verify it in CI or stop making it.

## Verifying claims before acting

Read the source, not the built bundle, and confirm behavior against a running emulator when one is available. Reproduce a reported failure before fixing it, and confirm the fix against the same reproduction. Scratch namespaces and throwaway project ids are the right tool for this; clean them up afterwards, and never exercise a test against another project's data.

Treat a report from another agent as a hypothesis worth checking, not as established fact. Its findings are often right and its recommendations often miss repository context it could not see.

## What the tool says about itself is part of the product

This CLI is consumed by agents, so anything it reports about its own surface is a contract: `--version`, `help-info`, command catalogs, error hints. A wrong answer there is as damaging as a wrong result, because it is confidently acted upon. Derive these from a single source of truth and cover them with tests that fail on drift, rather than restating them by hand.
