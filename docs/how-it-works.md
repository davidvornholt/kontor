# How Kontor works

This is the detail behind the [README](../README.md): what Kontor does in each case, and why. To set it up, read the [setup guide](setup.md).

## Approvals and blocked syncs

Syncing stops when the bank asks for a TAN mid-sync, when it refuses anything (a 9xxx answer, such as a wrong PIN), when an approval the bank asks for during a login is declined or left unanswered, or when the approval's assumed validity runs out. It also stops when Kontor can't tell how the bank answered a request, because the reply was lost, unreadable, without an answer or a redirect, or because the sync died before recording it: that request may have carried a wrong PIN. A failure before anything reached the bank, such as an address that doesn't resolve or a refused connection, lets the next sync go ahead, and so do a statement continuation the bank answered without refusing and statements the bank sent that Kontor can't read. A sync records its bank contact before the first request, so `kontor status` reports `outcome-unclear` while a sync is running. Only one sync or login talks to the bank at a time, because each holds a lock in PostgreSQL from its status check until it has recorded the bank's answer: a sync that finds the lock taken records a skipped run, and a login stops with "try again in a minute". It stays stopped until I run `kontor login` at a terminal and complete any approval the bank asks for.

Never retry a refused login blindly: three wrong PINs in a row lock my online banking. If the refusal names the PIN or login name, correct that secret first. `kontor login` tries again after a refusal only with `--retry-after-rejection`.

`kontor status --json` answers with `lastSyncAt`, `approvalExpiresAt`, `daysLeft` and `approvalNeeded`, plus `reason` and `lastSyncOutcome`. `lastSyncAt` is the end of the last sync or login that read every account. A run that stops early keeps what it read from the accounts before, so the archive can hold bookings while `lastSyncAt` is null. `lastSyncOutcome` stays null until Kontor records its first run, whatever the outcome. One of my own scripts relies on `approvalNeeded` and on that null.

## Archive

PostgreSQL holds the archive. Banks send statements in one of two formats, CAMT or the older MT940. A switch between them changes the bookings' fingerprints and would archive the same bookings again.

## Agent door

Agents reach Kontor only over a restricted SSH key, whose forced command ends in `kontor door` inside a fresh reader container. The door runs only the read commands, and its container connects as `kontor_reader`, so even a command that slipped through could not write. My server's SSH setup and client live in private repositories; [the setup guide](setup.md#let-an-agent-in-over-ssh) has a version of both. On a workstation, `kontor` is an SSH client for the door: it wraps each argument in single quotes and sends a `'` as `'"'"'`, so `tokenize` in `features/door/door.ts` must keep reading that as the original words.

The agent skill is in `apps/cli/skills/kontor`. On my own computers it isn't installed for every agent: only my personal chats with an agent use Kontor, never the ones that work on code, and they read the skill from a local checkout.

## Payment door

Agents propose payments through a door of their own, so the agent door stays read-only. Its forced command is `kontor payment-door`, which serves only `propose-payment`, `payments`, `approve-payment` and `cancel-payment`. It runs as `kontor_sync` with the bank secrets, like `kontor-login`, because `approve-payment` talks to the bank; the reader role sees no payments. It has its own SSH key, and its client is called `kontor-pay`.

Money moves only after I approve, usually twice.

- `propose-payment` records a proposal and contacts no bank. It shows the invoice, payee, IBAN, amount, reference, the account it comes from, and how often the archive shows that IBAN was paid before.
- `approve-payment` is the first approval: the agent runs it after I approved the proposal in the thread, repeating the IBAN and amount I saw. The bank checks the payee before anything else, because FinTS, as the German banks' association (DK) specifies it, has no check without the order. Any result but a match drops the transfer (`payee_mismatch`), or ends as `outcome_unclear` when lib-fints can't confirm that the bank won't execute it, such as when the answer to the dialog end is lost. Kontor confirms nothing: it also drops a match the bank hands back for confirmation instead of asking for the pushTAN, because a bank that waives strong authentication executes on the confirmation alone. On a match the bank sends the pushTAN, the second approval, and Kontor waits up to 5 minutes for it, at the pace the bank's parameters ask for.
- A proposal reaches the bank at most once: the database keeps what was proposed unchanged and lets the status only move forward, from `proposed` to `cancelled` or `submitted`, and from `submitted` to `executed`, `payee_mismatch`, `not_executed` or `outcome_unclear`. A payment that stays `submitted` belongs to a run that died. While a payment with the same IBAN, amount and reference is `proposed`, `submitted` or `outcome_unclear`, Kontor refuses to propose it again, because the bank may have executed it before the archive shows it; I check my banking app instead.

A payment run holds the bank lock and records its bank contact like a sync, and it stops syncs in the same cases: a refusal before the payee check, which may be the PIN, a login approval the bank asks for, or a request whose answer never arrived. It doesn't count as a sync in `kontor status`, and its run record names only the outcome, because the reader role can read it. The online transfer limit stays set at the bank. Kontor sends a transfer only when the bank's parameters say it asks for a TAN for transfers, but a bank may still waive the pushTAN for one it considers low-risk, and then the first approval alone moves the money; Kontor can't prevent that.

## Web page

`apps/web` is a Next.js page for quick checks from a phone or laptop: balances, recent bookings, a search over bookings, and purchase hints that name the Amazon order or PayPal merchant to look up in the order mails. It reads the archive as `kontor_reader` and has no form or action that writes, so nothing on it can change anything at the bank, and it shows no payments.

Only one GitHub account can sign in: the one whose numeric ID is `KONTOR_WEB_GITHUB_ACCOUNT_ID`. Sessions live only in an encrypted cookie, signed with the secret in `KONTOR_WEB_AUTH_SECRET_FILE`, so the page keeps no session table and a restart signs no one out; rotating that secret signs everyone out. Of Better Auth's endpoints, the page serves only GitHub's callback, because the others would let a signed-in browser change its user.

The container runs it with `kontor-web` (Next.js's standalone server under Bun) and needs `DATABASE_URL` for the reader, `KONTOR_WEB_URL`, `KONTOR_WEB_GITHUB_CLIENT_ID`, `KONTOR_WEB_GITHUB_CLIENT_SECRET_FILE`, `KONTOR_WEB_AUTH_SECRET_FILE` and `KONTOR_WEB_GITHUB_ACCOUNT_ID`, plus `PORT` and `HOSTNAME` for where it listens.

To look at the page without GitHub, build it, set `DATABASE_URL` as in the README's development section and run `bun browser/serve.ts` in `apps/web`: it serves a seeded synthetic archive on 127.0.0.1:3185 and leaves a signed-in browser session in `test-results/browser-session.json` for Playwright.

## FinTS library

Kontor uses [lib-fints](https://github.com/robocode13/lib-fints) through my fork build [`@davidvornholt/lib-fints`](https://github.com/davidvornholt/lib-fints/blob/dv/FORK.md), pinned exactly, because it needs SEPA credit transfers with verification of payee that upstream hasn't released. FORK.md describes what the fork adds, how its builds reach Kontor, and when Kontor moves back to `lib-fints`.

- lib-fints runs in the same Bun and TypeScript process as the rest of Kontor, so the bank code shares Effect's error handling, the types and the tests, and the container needs no second runtime.
- python-fints is older and more widely used, but it would add a Python runtime and a process boundary for the same features. Switch to it if lib-fints fails against the real bank in a way Kontor can't work around.

lib-fints's debug mode logs bank responses, which carry account data. Kontor never enables it.

## Simulated bank

Tests run against a simulated bank (`apps/cli/src/testing/bank-simulator`), never the real one. It covers accounts and balances, CAMT and MT940, statements that arrive in several portions (which the bank announces with code 3040), the decoupled pushTAN flow with its expiry, a TAN request mid-sync, a wrong PIN, and SEPA transfers with verification of payee: a match asks for the pushTAN at once, while a close match, no match or a check that wasn't possible comes back without a TAN and executes only after Kontor confirms it with a second order, called HKVPA. It enforces an online transfer limit and books executed transfers, so the next sync sees them. It encodes its answers with lib-fints's own codec, so it tests how Kontor handles a bank's behaviour, not whether lib-fints speaks a real bank's dialect. The first login against the real bank is that test.
