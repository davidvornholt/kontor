# Kontor

Kontor keeps a read-only, append-only archive of David's bank accounts, fetched over FinTS, and answers agent queries about it.

## FinTS library

Kontor uses [lib-fints](https://github.com/robocode13/lib-fints) 1.5.3, pinned exactly, with python-fints as the fallback.

- It runs in the same Bun and TypeScript process as the rest of Kontor, so the bank code shares Effect's error handling, the types and the tests, and the container needs no second runtime.
- It covers what a Sparkasse needs for phase 1: balances (HKSAL), statements as CAMT (HKCAZ) and MT940 (HKKAZ), touchdown paging (3040), and the decoupled pushTAN flow with status polling.
- python-fints is older and more widely used against Sparkassen, but it would add a Python runtime and a process boundary for the same features. Switch to it if lib-fints fails against the real bank in a way Kontor can't work around.

Known gaps, which Kontor handles in `apps/cli/src/features/sync/bank-session.ts` and `fetch.ts`:

- lib-fints doesn't follow a 3040 continuation in the response to an approved order, so Kontor requests again from the last day it received. A login that fetches deep history can therefore ask for more than one approval, and a day with more bookings than the bank sends at once ends the login with an error that names the account and the day.
- lib-fints reports a statement it can't parse only through `console.warn`, and dumps undecodable responses to `console.error`. Kontor captures the console during bank calls, turns the first into an error and keeps the second out of its logs.
- Its debug mode logs requests including the PIN. Kontor never enables it.

## How Kontor talks to the bank

Only two commands contact the bank:

- `kontor sync` runs from a timer. It archives balances and the bookings of the last 85 days, and only while the last pushTAN approval is valid and nothing since has blocked syncing. Otherwise it records a skipped run without contacting the bank.
- `kontor login` runs at a terminal, by David. It opens a dialog David approves in S-pushTAN, which lets syncs run unattended for about 90 days. `--history-from YYYY-MM-DD` also fetches older bookings.

Kontor works out the approval's state from the archive alone, so `kontor status` never contacts the bank. Syncing stops when the bank asks for a TAN mid-sync, when it refuses anything (a 9xxx answer, such as a wrong PIN), when an approval the bank asks for during a login is declined or left unanswered, or when the approval's assumed validity runs out. After a refusal, `kontor login` refuses to try again without `--retry-after-rejection`: a few wrong PINs in a row lock David's online banking.

`kontor status --json` answers Contract 6: `lastSyncAt`, `approvalExpiresAt`, `daysLeft` and `approvalNeeded`, plus `reason` and `lastSyncOutcome`. `lastSyncAt` counts a login's fetch as a sync.

## Archive

PostgreSQL holds the archive. Every archive table rejects UPDATE, DELETE and TRUNCATE through triggers, for the owner too; `bank_connection` is the one mutable table, and holds what lib-fints needs to resume talking to the bank. A booking is identified by a fingerprint of its fields plus its occurrence among identical bookings on the same day, so overlapping fetches add each booking once. A switch between CAMT and MT940 changes fingerprints and would archive the same bookings again.

The migrations create two roles where they don't exist: `kontor_sync` (insert and read the archive, update the connection) and `kontor_reader` (read the archive, never the connection).

## Configuration

| Variable | Used by | Meaning |
| --- | --- | --- |
| `DATABASE_URL` | all commands | The archive database. |
| `KONTOR_APPROVAL_VALIDITY_DAYS` | all commands | How long an approval is assumed valid, 1 to 180 days. Defaults to 90. |
| `KONTOR_FINTS_URL` | sync, login | The bank's FinTS endpoint. |
| `KONTOR_FINTS_BANK_CODE` | sync, login | The bank code (BLZ). |
| `KONTOR_FINTS_LOGIN_FILE` | sync, login | A file holding the online banking login name. |
| `KONTOR_FINTS_PIN_FILE` | sync, login | A file holding the PIN. |
| `KONTOR_FINTS_PRODUCT_ID_FILE` | sync, login | A file holding the FinTS product registration number. |

Secrets are files, so they never appear in the environment. A value that still looks like a placeholder, such as `REPLACE_ME`, stops sync and login before they contact the bank.

## Agent door

Agents reach Kontor only over a restricted SSH key on prod-1 whose forced command runs `kontor door`, which reads the agent's command line from `SSH_ORIGINAL_COMMAND`. The door splits the line itself, with no shell, and runs it only if it is one of the read commands: `status`, `accounts`, `balances`, `transactions` and `totals`. The door's container connects as `kontor_reader`, so even a command that slipped through could not write. The SSH setup lives in personal-infra.

The agent skill is in `apps/cli/skills/kontor`. Don't install it globally: Kontor is for life threads, never for code repositories. Link it into the skills directory of each life-thread project that needs it. It expects an SSH host alias `kontor` on the workstation.

## Development

```sh
just dev-db-start
just dev-env-generate
bun run check
```

Tests run against a simulated bank (`apps/cli/src/testing/bank-simulator`), never the real one. It covers accounts and balances, CAMT and MT940, 3040 paging, the decoupled pushTAN flow with its expiry, a TAN request mid-sync, and a wrong PIN. It encodes its answers with lib-fints's own codec, so it tests how Kontor handles a bank's behaviour, not whether lib-fints speaks a real Sparkasse's dialect. The first login against the real bank is that test.
