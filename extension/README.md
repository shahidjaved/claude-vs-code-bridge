# Claude VS Code Bridge

Exposes VS Code language features (diagnostics, symbol search, definitions, references, hover, call hierarchy, rename, code actions, organize imports, formatting) to Claude Code over a local named pipe or unix socket. It is token-authenticated and has no network access.

Use it together with the `vscode-bridge` Claude Code plugin. See the repository README for install steps and recommended settings.

Commands: **Claude Bridge: Show Status**, **Claude Bridge: Restart Server**. Logs: the *Claude Bridge* output channel.
