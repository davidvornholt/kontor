# Kontor

Kontor keeps a read-only, append-only archive of David's bank accounts, fetched over FinTS, answers agent queries about it, and sends the payments agents propose and David approves. `kontor help` lists its commands, and `kontor <command> --help` describes one.

## FinTS library

Kontor uses [lib-fints](https://github.com/robocode13/lib-fints) through David's fork build [`@davidvornholt/lib-fints`](https://github.com/davidvornholt/lib-fints/blob/dv/FORK.md), pinned exactly, with python-fints as the fallback.

- It runs in the same Bun and TypeScript process as the rest of Kontor, so the bank code shares Effect's error handling, the types and the tests, and the container needs no second runtime.
- It covers what a Sparkasse needs for phase 1: balances (HKSAL), statements as CAMT (HKCAZ) and MT940 (HKKAZ), touchdown paging (3040), and the decoupled pushTAN flow with status polling.
- python-fints is older and more widely used against Sparkassen, but it would add a Python runtime and a process boundary for the same features. Switch to it if lib-fints fails against the real bank in a way Kontor can't work around.

The fork build is upstream's latest release plus what Kontor needs and upstream hasn't released: SEPA credit transfers with verification of payee (upstream pull request 50), the TAN media listed in a dialog of their own (HKTAB) with only the active ones kept, and checks that stop a 3040 continuation repeating its mark, don't follow a redirect, and fail a reply that carries no answer. Its workflow merges each upstream release and each change of pull request 50, tests and publishes a new patch version, which reaches Kontor as a Dependabot pull request that the auto-merge lands. When it can't, it opens an issue in the fork, and Kontor stays on the last version. Once an upstream release contains SEPA transfers, Kontor moves back to `lib-fints`, as [FORK.md](https://github.com/davidvornholt/lib-fints/blob/dv/FORK.md) describes.

lib-fints's debug mode logs bank responses, which carry account data. Kontor never enables it.

## Approvals and blocked syncs

Syncing stops when the bank asks for a TAN mid-sync, when it refuses anything (a 9xxx answer, such as a wrong PIN), when an approval the bank asks for during a login is declined or left unanswered, or when the approval's assumed validity runs out. It also stops when Kontor can't tell how the bank answered a request, because the reply was lost, unreadable, without an answer or a redirect, or because the sync died before recording it: that request may have carried a wrong PIN. A failure before anything reached the bank, such as an address that doesn't resolve or a refused connection, lets the next sync go ahead, and so do a statement continuation the bank answered without refusing and statements the bank sent that Kontor can't read. A sync records its bank contact before the first request, so `kontor status` reports `outcome-unclear` while a sync is running. Only one sync or login talks to the bank at a time, because each holds a PostgreSQL advisory lock from its status check until it has recorded the bank's answer: a sync that finds the lock taken records a skipped run, and a login stops with "try again in a minute". It stays stopped until David runs `kontor login` at a terminal and completes any approval the bank asks for.

Never retry a refused login blindly: three wrong PINs in a row lock David's online banking. If the refusal names the PIN or login name, correct that secret first. `kontor login` tries again after a refusal only with `--retry-after-rejection`.

`kontor status --json` answers Contract 6: `lastSyncAt`, `approvalExpiresAt`, `daysLeft` and `approvalNeeded`, plus `reason` and `lastSyncOutcome`. `lastSyncAt` is the end of the last sync or login that read every account. A run that stops early keeps what it read from the accounts before, so the archive can hold bookings while `lastSyncAt` is null. `lastSyncOutcome` stays null until Kontor records its first run, whatever the outcome. /wrap relies on `approvalNeeded` and on that null, and shows only whether an approval is needed, never amounts.

## Archive

PostgreSQL holds the archive. A switch between CAMT and MT940 changes the bookings' fingerprints and would archive the same bookings again.

## Agent door

Agents reach Kontor only over a restricted SSH key on prod-1, whose forced command ends in `kontor door` inside a fresh reader container. The door runs only the read commands, and its container connects as `kontor_reader`, so even a command that slipped through could not write. The SSH setup lives in personal-infra. On a workstation, `kontor` is nix-config's SSH client for the door: it wraps each argument in single quotes and sends a `'` as `'"'"'`, so `tokenize` in `features/door/door.ts` must keep reading that as the original words.

The agent skill is in `apps/cli/skills/kontor`. Don't install it globally: Kontor is for life threads, never for code repositories. life's AGENTS.md points its threads to the skill in the z890's checkout, `~/dev/kontor/apps/cli/skills/kontor/SKILL.md`.

## Payment door

Agents propose payments through a door of their own, so the agent door stays read-only. Its forced command is `kontor payment-door`, which serves only `propose-payment`, `payments`, `approve-payment` and `cancel-payment`. It runs as `kontor_sync` with the bank secrets, like `kontor-login`, because `approve-payment` talks to the bank; the reader role sees no payments. Its SSH key and forced command belong in personal-infra, and its client, `kontor-pay`, in nix-config.

Money moves only after David approves, usually twice (issue #7):

- `propose-payment` records a proposal and contacts no bank. It shows the invoice, payee, IBAN, amount, reference, the account it comes from, and how often the archive shows that IBAN was paid before.
- `approve-payment` is the first approval: the agent runs it after David approved the proposal in the thread, repeating the IBAN and amount he saw. The bank checks the payee before anything else, because the DK specification has no check without the order. Any result but a match drops the transfer (`payee_mismatch`), or ends as `outcome_unclear` when lib-fints can't confirm that the bank won't execute it, such as when the answer to the dialog end is lost. Kontor confirms nothing: it also drops a match the bank hands back for confirmation instead of asking for the pushTAN, because a bank that waives strong authentication executes on the confirmation alone. On a match the bank sends the pushTAN, the second approval, and Kontor waits up to 5 minutes for it, at the pace the bank's parameters ask for.
- A proposal reaches the bank at most once: the database keeps what was proposed unchanged and lets the status only move forward, from `proposed` to `cancelled` or `submitted`, and from `submitted` to `executed`, `payee_mismatch`, `not_executed` or `outcome_unclear`. A payment that stays `submitted` belongs to a run that died. While a payment with the same IBAN, amount and reference is `proposed`, `submitted` or `outcome_unclear`, Kontor refuses to propose it again, because the bank may have executed it before the archive shows it; David checks his banking app instead.

A payment run holds the bank lock and records its bank contact like a sync, and it stops syncs in the same cases: a refusal before the payee check, which may be the PIN, a login approval the bank asks for, or a request whose answer never arrived. It doesn't count as a sync in `kontor status`, and its run record names only the outcome, because the reader role can read it. The online transfer limit stays set at the bank. Kontor sends a transfer only when the bank's parameters say it asks for a TAN for transfers, but a bank may still waive the pushTAN for one it considers low-risk, and then the first approval alone moves the money; Kontor can't prevent that.

## Web page

`apps/web` is a Next.js page for quick checks from a phone or laptop: balances, recent bookings, a search over bookings, and purchase hints that name the Amazon order or PayPal merchant to look up in the order mails. It reads the archive as `kontor_reader` and has no form or action that writes, so nothing on it can change anything at the bank, and it shows no payments.

Only one GitHub account can sign in: the one whose numeric ID is `KONTOR_WEB_GITHUB_ACCOUNT_ID`. Sessions live only in an encrypted cookie, signed with the secret in `KONTOR_WEB_AUTH_SECRET_FILE`, so the page keeps no session table and a restart signs no one out; rotating that secret signs everyone out. Of Better Auth's endpoints, the page serves only GitHub's callback, because the others would let a signed-in browser change its user.

The container runs it with `kontor-web` (Next.js's standalone server under Bun) and needs `DATABASE_URL` for the reader, `KONTOR_WEB_URL`, `KONTOR_WEB_GITHUB_CLIENT_ID`, `KONTOR_WEB_GITHUB_CLIENT_SECRET_FILE`, `KONTOR_WEB_AUTH_SECRET_FILE` and `KONTOR_WEB_GITHUB_ACCOUNT_ID`, plus `PORT` and `HOSTNAME` for where it listens.

To look at the page without GitHub, build it and run `bun browser/serve.ts` in `apps/web`: it serves a seeded synthetic archive on 127.0.0.1:3185 and leaves a signed-in browser session in `test-results/browser-session.json` for Playwright.

## Development

```sh
just dev-db-start
just dev-env-generate
bun run check
```

Tests run against a simulated bank (`apps/cli/src/testing/bank-simulator`), never the real one. It covers accounts and balances, CAMT and MT940, 3040 paging, the decoupled pushTAN flow with its expiry, a TAN request mid-sync, a wrong PIN, and SEPA transfers with verification of payee: a match asks for the pushTAN at once, while a close match, no match or a check that wasn't possible comes back without a TAN and executes only after HKVPA. It enforces an online transfer limit and books executed transfers, so the next sync sees them. It encodes its answers with lib-fints's own codec, so it tests how Kontor handles a bank's behaviour, not whether lib-fints speaks a real Sparkasse's dialect. The first login against the real bank is that test.
