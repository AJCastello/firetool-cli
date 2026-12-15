---
name: firetool-cli
description: Use Firetool CLI to control Firebase emulators safely from agent workflows.
version: 1.1.0
---

# Firetool CLI Agent Skill

Firetool CLI is an agent-first, local-only command line tool for interacting with Firebase emulators. Use it when a task needs to inspect, seed, mutate, reset, or diagnose local Firebase emulator state without touching real Firebase resources.

Firetool is designed for agent workflows because it supports structured JSON output, explicit error categories, local context discovery, and guardrails for destructive operations.

The CLI is the **primary** door. The same tool also ships an MCP server over stdio as a **second door**: the subcommand `firetool mcp` starts it, and it exposes the same operations as the 8 tools `firetool_doctor`, `firetool_auth`, `firetool_firestore`, `firetool_rtdb`, `firetool_storage`, `firetool_functions`, `firetool_pubsub` and `firetool_rules`.

## Prerequisites

The Firetool CLI binary must be installed in this environment before use. This skill provides procedural guidance only; it does not install the tool.

If `firetool --version` is not available, install it from npm:

```bash
npm install -g firetool-cli
```

Confirm the install succeeded before continuing:

```bash
firetool --version
```

## When to use

Use this skill when working with local Firebase Emulator Suite tasks involving Auth, Firestore, Realtime Database, Storage, Functions, Pub/Sub, security rules, or emulator diagnostics.

Do not assume production Firebase access. Firetool is intended for local emulator operations only.

## Choosing a door

Prefer the CLI for direct command execution. Use the MCP server when running inside an MCP client that has it configured; the server inherits the client's working directory to find `firebase.json`, so no absolute paths and no product-specific variables are needed.

If the MCP server is not available in the environment (no `firetool mcp` entry in the client configuration, or the server fails to start), fall back to the CLI and run the equivalent CLI operation for the same result: every MCP tool action maps to a `firetool <service> <action>` command with the same arguments, and every tool result is the same JSON that `firetool <service> <action> --json` prints.

## What enabling the MCP server grants

With the MCP server connected, the storage tools can touch the local filesystem at agent-chosen locations, in strict parity with the CLI and with no additional path restriction:

- `storage upload` reads a file from an arbitrary local file path chosen by the agent and uploads it to the Storage emulator;
- `storage download` downloads an object from the Storage emulator and writes a file to an arbitrary local file path chosen by the agent.

Enabling the server therefore grants read and write access to the local filesystem through these two operations. Everything else stays local to the emulator.

## Discovery-first workflow

Always discover the available CLI surface before choosing commands:

1. Run `firetool --help` to inspect top-level commands.
2. Run `firetool help-info --json` for the agent-oriented service catalog and error model.
3. Run `firetool help-info <service> --json` for service-specific guidance.
4. Run `firetool <service> --help` or `firetool <service> <method> --help` before invoking a method.

Prefer `--json` so results can be parsed reliably. Use `firetool doctor --json` before sensitive operations to confirm the Firebase project context and emulator status. Over MCP, call `firetool_doctor` for the same diagnosis.

## Safety expectations

- Treat Firetool as local-only; do not use it for real Firebase resources.
- Prefer `--dry-run` before operations that may overwrite, delete, seed, import, or clear data.
- Use `--force` only after the target and impact are explicit.
- If Firetool returns a structured error, follow the `code`, `message`, and `hint` fields instead of retrying blindly.

## Agent behavior

Do not memorize or duplicate the full command list in prompts. Use the CLI help and `help-info` commands as the source of truth, then execute the smallest command that satisfies the user request.
