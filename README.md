# x0x Vault

A private, decentralised alternative to Dropbox, with group messaging, built on [x0x](https://github.com/saorsa-labs/x0x). Optional backups go to [Autonomi](https://autonomi.com).

- Groups share folders and files directly between their members' machines. There is no central server.
- Files are encrypted on your own machine before they leave it.
- Groups can chat, using x0x's own encrypted group chat.
- Optional storage nodes keep encrypted copies, so files are still available when members are offline.
- Optional Autonomi backups store encrypted copies permanently.

## Status

**Early design. Nothing works yet.** The first step, an investigation of what x0x already provides, is done:

- [Technical assessment](docs/technical-assessment.md): what x0x gives us, what we adapt, what we build, and the limits we found by testing.
- [Architecture](docs/architecture.md) (proposed).
- [Security design](docs/security.md) (proposed).
- [APIs](docs/api.md): the x0x routes the Vault uses.
- [Project state](docs/project-state.md): what is done, what works, what is next.

## Requirements

- x0x 0.62.1 or later (`x0xd` running locally).
- Node.js 20 or later.
- Optional: the Autonomi CLI `ant` 0.5.0 or later, for backups.

## Checking x0x

`tools/probe-x0x.mjs` starts three temporary x0x daemons and checks the x0x behaviour the design relies on. It does not touch your own x0x data.

```bash
node tools/probe-x0x.mjs
```
