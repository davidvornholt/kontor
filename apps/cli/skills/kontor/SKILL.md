---
name: kontor
description: Look up David's bank bookings, balances and spending totals in Kontor's read-only archive, and match Amazon and PayPal bookings to their order mails with pim. Use when David asks about a payment, a charge, a refund, how much David spent, or which order a bank booking belongs to.
---

# Kontor

Kontor archives David's bank accounts. Agents reach it only through its read-only door on prod-1, as the SSH host alias `kontor`:

```sh
ssh kontor 'transactions --text amazon --from 2026-10-01'
```

Pass the command line as one single-quoted string, and put values with spaces in double quotes inside it: `ssh kontor 'totals --counterparty "PayPal Europe" --group-by month'`. The door does not run a shell, so pipes, `;` and `$(...)` are plain text to it. `ssh kontor help` lists the commands and `ssh kontor 'transactions --help'` the options. Output is JSON on stdout. Errors are JSON on stderr and exit 1, or 2 for invalid arguments.

- The door serves `status`, `accounts`, `balances`, `transactions` and `totals`. Only David can sync or log in to the bank.
- Amounts are euro strings with a sign: negative is money out. For any sum, run `totals` with the same filters. Never add amounts up yourself.
- `transactions` lists the newest 100 matches by default. When `more` is true, narrow the filters or raise `--limit` (at most 1000).
- The archive is only as fresh as `status` says (`lastSyncAt`). When `approvalNeeded` is true, Kontor has stopped syncing; tell David to run `sudo kontor-login` on prod-1 and approve the push in S-pushTAN.
- If `ssh kontor` cannot resolve the host or is refused, the door is not set up on this machine. Tell David instead of trying other hosts or keys.

## Matching Amazon and PayPal bookings to mail

A bank booking says little about what was bought; the order mail does. Use the pim-mail skill for the mail side.

1. Find the bookings: `ssh kontor 'transactions --text amazon --from <date>'`, or `--text paypal`. Amazon bookings usually carry the order number (`302-1234567-1234567`) in `remittance`. PayPal bookings carry a PayPal transaction code and often the merchant (`Ihr Einkauf bei Spotify`).
2. Search mail around the booking date with `pim mail search --since <booking date minus 14 days>`: first `--query <order number>`, then the amount in both spellings (`34,99` and `34.99`) with `--from amazon` or `--from paypal`, then the merchant name. Amazon charges when an order ships, often days after the order mail. A refund arrives as a positive booking weeks later.
3. Count a booking as matched only when the amount agrees and either the order number or the merchant and a close date do. Say how sure you are, and list the bookings you could not match instead of guessing.
4. Split shipments charge one order several times. To check a set of charges against an order total, run `totals --text <order number>`.
