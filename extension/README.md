# Claude Code Bridge

Give Claude Code the same view of your code that VS Code has.

This extension connects [Claude Code](https://code.claude.com/) to the language servers, test runners and debuggers already running in your VS Code window. Instead of shelling out to `grep`, `tsc`, `pyright` or `pytest`, or adding print statements, Claude asks VS Code directly and gets precise, compact answers.

It supports **Python, C#, TypeScript and JavaScript**.

## What Claude gets

- **Diagnostics:** the real errors and warnings from Pylance, Roslyn and the TypeScript server, fresh after every edit.
- **Navigation:** find symbols, go to definition, find references, call hierarchy, outlines and type info.
- **Refactoring:** semantic rename across files, quick fixes and code actions, organize imports, and formatting. Changed files are saved.
- **Tests:** runs pytest, `dotnet test`, vitest, jest or `node --test` and returns only the failures, with `file:line`. It can also run just the tests affected by your changes.
- **Debugging:** breakpoints (with conditions), stepping, variables, evaluate, and stopping on exceptions, through debugpy, the JavaScript debugger and coreclr.
- **Editor context:** what you're looking at (file, cursor, selection, open tabs), completions, signature help, and recent IDE events.
- **Tasks and terminal:** runs your VS Code tasks with exit codes and problems, and runs commands in a visible terminal with their output.
- **Validation:** compares errors against a baseline captured before the change began, and runs the affected tests.

## Approvals and the panel

Edits, tasks, terminal commands and VS Code commands ask for your approval by default. A notification offers **Allow**, **Allow for this session** or **Deny**, and the request also waits in the **Claude Bridge** panel in the activity bar. The panel shows the connection, pending approvals, recent calls, files changed, tests, tasks and debug state. Policies are set in your user settings only, so a repository cannot change them.

## How it works

The extension starts a small server on a **local named pipe or unix socket**, never a network port, for each workspace folder. Every request must carry a random token, which is stored in a discovery file in your user profile. A companion Claude Code plugin provides the MCP tools, plus hooks that steer Claude to them.

The extension does not run in Restricted Mode. Breakpoints you set yourself are never touched.

## Setup

This extension is one half of the setup. You also need the `vscode-bridge` Claude Code plugin from the same repository; follow the step-by-step guide in the repository README.

## Commands

- **Claude Bridge: Show Status**: shows which folders are being served.
- **Claude Bridge: Restart Server**
- **Claude Bridge: Reset Session Approvals**: forget "Allow for this session" answers.
- **Claude Bridge: Clear Activity History**

Logs and test or debug progress appear in the **Claude Bridge** output channel.

## Settings

| Setting | Default | Description |
|---|---|---|
| `claudeBridge.requestTimeoutMs` | `15000` | Maximum time for a single request. Test runs and debug sessions have their own, longer limits. |
| `claudeBridge.maxResults` | `50` | Default cap on results per tool call. |
| `claudeBridge.permissions` | edit/run/command `ask`, others `allow` | Per category: `allow`, `ask` or `deny`. User settings only. |
| `claudeBridge.approvalTimeoutMs` | `120000` | How long a call waits for approval before it is denied. |
| `claudeBridge.events.enabled` | `true` | Record IDE events (names and paths only) for Claude. |
| `claudeBridge.events.categories` | all | Which event categories to record. |
