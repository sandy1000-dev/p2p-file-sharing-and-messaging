# x0x Vault: project state

Last updated: 10 December 2026.

## Done

- **Step 1, investigation.** x0x 0.62.1 source and docs read; key behaviour tested on three local daemons with [tools/probe-x0x.mjs](../tools/probe-x0x.mjs). Results and the reuse / adapt / develop list are in [technical-assessment.md](technical-assessment.md).
- Proposed designs written: [architecture.md](architecture.md), [security.md](security.md), [api.md](api.md).

## Works

Nothing yet. No Vault application code exists.

## Next

Step 2, the foundation:

- the Vault server (Node.js, `127.0.0.1` only);
- daemon discovery and the durable token kept in the server;
- a browser session;
- status, identity and peers;
- live events with reconnection.

Then the first milestone in the assessment: two users, one group, one file sent and downloaded.

## Open questions

See the list in [technical-assessment.md](technical-assessment.md#open-questions).
