# Kontor

Kontor keeps a read-only, append-only archive of David's bank accounts, fetched over FinTS, and answers agent queries about it. `kontor help` lists its commands, and `kontor <command> --help` describes one.

## FinTS library

Kontor uses [lib-fints](https://github.com/robocode13/lib-fints) 1.5.3, pinned exactly, with python-fints as the fallback.

- It runs in the same Bun and TypeScript process as the rest of Kontor, so the bank code shares Effect's error handling, the types and the tests, and the container needs no second runtime.
- It covers what a Sparkasse needs for phase 1: balances (HKSAL), statements as CAMT (HKCAZ) and MT940 (HKKAZ), touchdown paging (3040), and the decoupled pushTAN flow with status polling.
- python-fints is older and more widely used against Sparkassen, but it would add a Python runtime and a process boundary for the same features. Switch to it if lib-fints fails against the real bank in a way Kontor can't work around.

Known gaps, which Kontor handles in `apps/cli/src/features/sync/bank-session.ts` and `fetch.ts`:

- lib-fints doesn't follow a 3040 continuation in the response to an approved order, so Kontor requests again from the last day it received. A login that fetches deep history can therefore ask for more than one approval, and a day with more bookings than the bank sends at once ends the login with an error that names the account and the day.
- lib-fints reports a statement it can't parse only through `console.warn`, and dumps undecodable responses to `console.error`. Kontor captures the console during bank calls, turns the first into an error and keeps the second out of its logs.
- Its debug mode logs requests including the PIN. Kontor never enables it.

## Approvals and blocked syncs

Syncing stops when the bank asks for a TAN mid-sync, when it refuses anything (a 9xxx answer, such as a wrong PIN), when an approval the bank asks for during a login is declined or left unanswered, or when the approval's assumed validity runs out. It also stops when Kontor can't tell how the bank answered a request, because the reply was lost, unreadable, without an answer or a redirect, or because the sync died before recording it: that request may have carried a wrong PIN. A failure before anything reached the bank, such as an address that doesn't resolve or a refused connection, lets the next sync go ahead, and so does a statement continuation the bank answered without refusing. A sync records its bank contact before the first request, so `kontor status` reports `outcome-unclear` while a sync is running. Only one sync or login talks to the bank at a time, because each holds a PostgreSQL advisory lock from its status check until it has recorded the bank's answer: a sync that finds the lock taken records a skipped run, and a login stops with "try again in a minute". It stays stopped until David runs `kontor login` at a terminal and completes any approval the bank asks for.

Never retry a refused login blindly: three wrong PINs in a row lock David's online banking. If the refusal names the PIN or login name, correct that secret first. `kontor login` tries again after a refusal only with `--retry-after-rejection`.

`kontor status --json` answers Contract 6: `lastSyncAt`, `approvalExpiresAt`, `daysLeft` and `approvalNeeded`, plus `reason` and `lastSyncOutcome`. `lastSyncAt` is the end of the last sync or login that read every account. A run that stops earlier keeps what it read, so the archive can hold bookings while `lastSyncAt` is null. `lastSyncOutcome` stays null until Kontor records its first run, whatever the outcome. /wrap relies on `approvalNeeded` and on that null, and shows only whether an approval is needed, never amounts.

## Archive

PostgreSQL holds the archive. A switch between CAMT and MT940 changes the bookings' fingerprints and would archive the same bookings again.

## Agent door

Agents reach Kontor only over a restricted SSH key on prod-1, whose forced command ends in `kontor door` inside a fresh reader container. The door runs only the read commands, and its container connects as `kontor_reader`, so even a command that slipped through could not write. The SSH setup lives in personal-infra. On a workstation, `kontor` is nix-config's SSH client for the door: it wraps each argument in single quotes and sends a `'` as `'"'"'`, so `tokenize` in `features/door/door.ts` must keep reading that as the original words.

The agent skill is in `apps/cli/skills/kontor`. Don't install it globally: Kontor is for life threads, never for code repositories. life's AGENTS.md points its threads to the skill in the z890's checkout, `~/dev/kontor/apps/cli/skills/kontor/SKILL.md`.

## Web page

`apps/web` is a Next.js page for quick checks from a phone or laptop: balances, recent bookings, a search over bookings, and purchase hints that name the Amazon order or PayPal merchant to look up in the order mails. It reads the archive as `kontor_reader` and has no form or action that writes, so nothing on it can change anything at the bank.

Only one GitHub account can sign in: the one whose numeric ID is `KONTOR_WEB_GITHUB_ACCOUNT_ID`. Sessions live only in an encrypted cookie, signed with the secret in `KONTOR_WEB_AUTH_SECRET_FILE`, so the page keeps no session table and a restart signs no one out; rotating that secret signs everyone out. Of Better Auth's endpoints, the page serves only GitHub's callback, because the others would let a signed-in browser change its user. personal-infra serves the page on the tailnet only, behind this login.

The container runs it with `kontor-web` (Next.js's standalone server under Bun) and needs `DATABASE_URL` for the reader, `KONTOR_WEB_URL`, `KONTOR_WEB_GITHUB_CLIENT_ID`, `KONTOR_WEB_GITHUB_CLIENT_SECRET_FILE`, `KONTOR_WEB_AUTH_SECRET_FILE` and `KONTOR_WEB_GITHUB_ACCOUNT_ID`, plus `PORT` and `HOSTNAME` for where it listens.

To look at the page without GitHub, build it and run `bun a11y/server.ts` in `apps/web`: it serves a seeded synthetic archive on 127.0.0.1:3185 and leaves a signed-in browser session in `test-results/a11y-session.json` for Playwright.

## Development

```sh
just dev-db-start
just dev-env-generate
bun run check
```

Tests run against a simulated bank (`apps/cli/src/testing/bank-simulator`), never the real one. It covers accounts and balances, CAMT and MT940, 3040 paging, the decoupled pushTAN flow with its expiry, a TAN request mid-sync, and a wrong PIN. It encodes its answers with lib-fints's own codec, so it tests how Kontor handles a bank's behaviour, not whether lib-fints speaks a real Sparkasse's dialect. The first login against the real bank is that test.
