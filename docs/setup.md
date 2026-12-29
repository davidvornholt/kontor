# Set up Kontor

Start with the simulated bank, even if you want Kontor for your own accounts: the commands are the same, and nothing can go wrong. The second part connects your own bank. The parts after that are optional and work with both.

- [Part 1: The simulated bank](#part-1-the-simulated-bank)
- [Part 2: Your own bank](#part-2-your-own-bank)
- [The web page](#the-web-page)
- [Let an agent in over SSH](#let-an-agent-in-over-ssh)
- [Command reference](#command-reference)

You need Git and [Docker](https://docs.docker.com/engine/install/) with Compose 2.24.4 or newer (`docker compose version` shows yours). The commands are written for Bash on Linux.

Everything runs from the folder `deploy`. Its `compose.yaml` describes the containers, and a file named `.env`, which you create, says which bank they use. Four services matter:

| Service | What it does | May talk to the bank |
| --- | --- | --- |
| `migrate` | Creates or updates the database tables | No |
| `kontor` | Reads the archive | No |
| `kontor-bank` | Logs in, syncs and pays; the only one that sees your PIN | Yes |
| `web` | Serves the web page | No |

You run a command as `docker compose run --rm <service> <command>`. Compose starts the database by itself when a command needs it. Kontor's own messages name only the command: `kontor login` in a message means `docker compose run --rm kontor-bank login` here.

## Part 1: The simulated bank

The simulated bank runs in a container of its own. It has a current and a savings account of an invented customer, and nothing in this part leaves your computer except the downloads.

### Install

If you've already run the README's commands, stay in `deploy` and go on with the `sync` command below.

```sh
git clone https://github.com/davidvornholt/kontor.git
cd kontor/deploy
cp simulated-bank/example.env .env
```

The published Kontor image is for x86-64 only. On an ARM computer, such as a Mac with Apple silicon, build the image yourself before you go on. I haven't tried this on ARM.

```sh
docker build --tag kontor:local ..
echo 'KONTOR_IMAGE=kontor:local' >> .env
```

Create the database tables:

```sh
docker compose run --rm migrate
```

This downloads PostgreSQL and Kontor the first time and ends with `"migrated": true`.

### Log in and sync

```sh
docker compose run --rm kontor-bank login
```

Compose first builds the simulated bank. Then Kontor logs in and says `Approve the request in your pushTAN app; Kontor is waiting.` A real bank would now ask you in its app. The simulated one approves by itself after a few seconds, so just wait. The command ends with `"outcome": "ok"`, two accounts read and eight bookings added.

A login also fetches the bookings of the last 85 days. From now on, for as long as the approval is valid, a sync needs nobody at the keyboard:

```sh
docker compose run --rm kontor-bank sync
```

It reports `"outcome": "ok"` and no new bookings, because the login has just fetched them all.

### Ask questions

```sh
docker compose run --rm kontor status
docker compose run --rm kontor accounts
docker compose run --rm kontor balances
docker compose run --rm kontor transactions --text amazon
docker compose run --rm kontor totals --group-by month
```

The answers are JSON. Negative amounts are money you spent. `docker compose run --rm kontor help` lists all commands, and `docker compose run --rm kontor transactions --help` the options of one.

### Fetch older bookings

A bank gives out bookings older than 90 days only with another approval, so they come with a login. Give a date about six months ago:

```sh
docker compose run --rm kontor-bank login --history-from "$(date --date='6 months ago' +%F)"
```

This asks for approval twice, once per account, and adds three older bookings.

### Pay an invoice

First comes a proposal. It is only a note in Kontor's database, and nothing reaches the bank:

```sh
docker compose run --rm kontor-bank propose-payment \
  --invoice 'Stadtwerke Köln, invoice 4711' \
  --payee 'Stadtwerke Köln' \
  --iban DE02370501980001802057 \
  --amount 89.99 \
  --reference 'Rechnung 4711' \
  --from DE15370501980001234567
```

The answer shows the payment's `id`. Approve it by repeating the ID, the IBAN and the amount:

```sh
docker compose run --rm kontor-bank approve-payment \
  --id <the id> --iban DE02370501980001802057 --amount 89.99
```

The bank compares the payee's name with the IBAN's owner, asks for the approval in the app, which it again gives itself, and the payment ends as `"status": "executed"`. Its `message` adds that the bank accepted the transfer without saying that it has executed it already, as a real bank may. The German `notice` comes with every name check at the simulated bank, even a successful one, and says that if you approve although the name doesn't match, your bank isn't liable. Here the name matched (`"result": "match"`). The next sync archives the booking:

```sh
docker compose run --rm kontor-bank sync
docker compose run --rm kontor transactions --text 'Rechnung 4711'
```

Now try a payee whose name doesn't belong to the IBAN:

```sh
docker compose run --rm kontor-bank propose-payment \
  --invoice 'Invoice with a wrong name' \
  --payee 'Max Mustermann' \
  --iban DE02370501980001802057 \
  --amount 12.50 \
  --reference 'Rechnung 4712' \
  --from DE15370501980001234567
docker compose run --rm kontor-bank approve-payment \
  --id <the id> --iban DE02370501980001802057 --amount 12.50
```

The bank reports the mismatch and Kontor drops the payment. It ends as `payee_mismatch`, and nothing is paid.

### Clean up

```sh
docker compose --profile '*' down --volumes
```

This deletes the simulated archive and stops the simulated bank. If you don't want to go on with Kontor, add `--rmi all` to delete the downloaded images too, about 1.5 GB. The bank keeps its state only in memory, so when its container restarts, such as after a reboot, it has forgotten your approval and your payments. Clean up and start again from `migrate` then.

## Part 2: Your own bank

### Before you start

1. **Check that your bank fits.** It must offer FinTS with PIN and TAN for private customers, and a way to approve logins and payments in an app without typing a number. A TAN is the one-time number that banks used to ask for. The method without a number is usually called pushTAN, and in FinTS it's a "decoupled" TAN method. If FinTS or "HBCI/FinTS" has to be switched on for your account, do that in your online banking or ask the bank.
2. **Register for a product number.** German banks answer only registered FinTS programs. Download the form from the [registration page](https://www.fints.org/de/hersteller/produktregistrierung) (in German) and send it in by e-mail. It's [currently free](https://www.fints.org/de/hersteller/faq-produktregistrierung) and usually takes 10 to 15 working days. The form is made for companies, and the pages don't say how a private person fills it in. It asks for a company, which it describes as the owner of the product, and for a contact with postal address, phone number, e-mail address and website, a product name, and a category such as desktop software or web server. No category fits a command line on your own server exactly. If you aren't sure what to enter, ask at the address on the form. Agree to join the "FinTS-Verteiler", the mailing list that sends out the bank list whenever it changes.
3. **Get your bank's FinTS address and bank code.** The address starts with `https://`. Ask your bank, or look in the bank list, the "FinTS-Bankenliste". Only registered users get it, so if it hasn't come with your number, ask for it at the address on the form. The bank code (Bankleitzahl, BLZ) has eight digits, and in a German IBAN it is the part from the 5th to the 12th character.
4. **Choose a computer that is always on,** with Git and Docker. The PIN will be stored on it in a readable file, so nobody else should have access to it. Anyone who may run Docker commands there can read the PIN too.

### Create the configuration

If you did part 1 in this checkout, clean it up first as described there, and then delete its configuration with `rm .env`. On a new computer, clone the repository as in part 1 and go to `kontor/deploy`, but don't copy the example `.env`.

This writes a new `.env` with random database passwords. Replace the two values in angle brackets before you run it:

```sh
(umask 077; cat > .env <<EOF
COMPOSE_PROJECT_NAME=kontor
KONTOR_USER=$(id -u):$(id -g)
KONTOR_OWNER_PASSWORD=$(openssl rand -hex 24)
KONTOR_SYNC_PASSWORD=$(openssl rand -hex 24)
KONTOR_READER_PASSWORD=$(openssl rand -hex 24)
KONTOR_FINTS_URL=<https address of your bank>
KONTOR_FINTS_BANK_CODE=<eight digits>
EOF
)
```

PostgreSQL takes the passwords over when it first starts, so changing them in `.env` later has no effect on the database. On an ARM computer, build the image and add `KONTOR_IMAGE` as in part 1.

Now store your login name, PIN and product number. This asks for each one, shows nothing while you type and keeps them out of your shell history:

```sh
mkdir -p -m 700 credentials credentials/bank
for name in login pin product-id; do
  read -rsp "$name: " value; echo
  (umask 077; printf '%s\n' "$value" > "credentials/bank/$name")
done
unset value
```

`login` is the login name you use for online banking. Git ignores `.env` and `credentials`.

Kontor refuses a value that looks like a placeholder, which is one that contains `<`, `>`, `replace`, `placeholder`, `changeme`, `example` or `todo`. If your real PIN does, change it at your bank.

### Log in for the first time

```sh
docker compose run --rm migrate
docker compose run --rm kontor-bank login
```

Have your phone ready: you have five minutes to approve. The command ends with `"outcome": "ok"` and the number of accounts it read. Otherwise its `message` says what happened:

- **The bank refused the login (`bank_rejected`).** Don't just try again, because three wrong PINs in a row lock your online banking. Check your login name and PIN on the bank's website, correct the file in `credentials/bank`, and run `login --retry-after-rejection`.
- **The bank lists several TAN devices,** which are the phones or other devices you set up for approvals. Run `login --tan-media '<name>'` with the one that should receive the approvals.
- **The request never reached the bank.** Check `KONTOR_FINTS_URL` in `.env` and the computer's internet connection, and run `login` again.
- **The bank offers no decoupled TAN method,** so no approval in an app without a number. Kontor doesn't work with this account.

`login --history-from 2025-01-01` fetches older bookings. How far back a bank goes differs.

### Sync on a schedule

Kontor has no timer of its own. With cron, `crontab -e` and this line sync every day at 7:07 and 19:07. Replace the path with yours:

```cron
7 7,19 * * * cd /home/you/kontor/deploy && docker compose --progress quiet run --rm -T kontor-bank sync >/dev/null
```

Check now and then how it's doing:

```sh
docker compose run --rm kontor status
```

When `approvalNeeded` is true, syncs pause until you run `docker compose run --rm kontor-bank login` again. That happens about every 90 days, or earlier if the bank asks. Kontor doesn't notify you, and a sync that is paused still exits with 0, so a monitor has to check `approvalNeeded` and `lastSyncAt` in this answer instead. If your bank accepts an approval for longer, set `KONTOR_APPROVAL_VALIDITY_DAYS` in `.env` to at most 180.

### Back up and update

The archive can hold bookings your bank no longer gives out, so back it up:

```sh
mkdir -p -m 700 ~/kontor-backups
(umask 077; docker compose exec -T db pg_dump --username=kontor --format=custom kontor \
  > ~/kontor-backups/"kontor-$(date +%F-%H%M%S).dump")
```

The file holds all your bookings, so store it as carefully as the PIN, and keep a copy on another computer. To restore it on a new computer, create the configuration as above, but skip "Log in for the first time" and run this into the empty database:

```sh
docker compose up --detach --wait db
docker compose exec -T db pg_restore --username=kontor --dbname=kontor --exit-on-error < ~/kontor-backups/<file>
docker compose run --rm migrate
docker compose exec -T db psql --username=kontor --command="update payment set status = 'cancelled', finished_at = now() where status = 'proposed'"
```

The last command drops every payment that was still waiting for approval when you made the backup. It may have been paid since, and Kontor would send it again.

To update Kontor, make a backup, then:

```sh
git pull
docker compose pull db migrate
docker compose run --rm migrate
```

If you build the image yourself, run `docker compose pull db` and `docker build --pull --tag kontor:local ..` instead of the second command. If the web page runs, start it again with `docker compose up --detach --wait web`. The published image follows `main`. To stay on one version, set `KONTOR_IMAGE=ghcr.io/davidvornholt/kontor:<full commit hash>` in `.env` and check out the same commit.

## The web page

The web page shows balances, recent bookings, a search, and hints for Amazon and PayPal purchases. You sign in with GitHub, and only your account gets in. This also works with the simulated bank.

1. In GitHub, open Settings, Developer settings, [OAuth Apps](https://github.com/settings/developers), and create an app. The homepage URL is `http://localhost:3000`, and the authorization callback URL is `http://localhost:3000/api/auth/callback/github`. Generate a client secret.
2. Look up the numeric ID of your account, which is `id` in the answer of `curl https://api.github.com/users/<your GitHub name>`.
3. Add the app's client ID and your account's ID to `.env`. `KONTOR_USER` lets the page read the files from step 4; if it's already there from part 2, the second line does no harm.

   ```sh
   cat >> .env <<EOF
   KONTOR_USER=$(id -u):$(id -g)
   KONTOR_WEB_URL=http://localhost:3000
   KONTOR_WEB_GITHUB_CLIENT_ID=<client ID>
   KONTOR_WEB_GITHUB_ACCOUNT_ID=<numeric ID>
   EOF
   ```

4. Store the client secret, create a secret for the sign-in cookies, and start the page:

   ```sh
   mkdir -p -m 700 credentials credentials/web
   read -rsp 'client secret: ' value; echo
   (umask 077; printf '%s\n' "$value" > credentials/web/github-client-secret
    openssl rand -hex 32 > credentials/web/auth-secret)
   unset value
   docker compose up --detach --wait web
   ```

If this ends with `unhealthy`, `docker compose logs web` names the setting that is missing or wrong.

Now open <http://localhost:3000>. If Kontor runs on a server, `ssh -L 3000:localhost:3000 <server>` on your own computer makes the same address work there. To open it from a phone, put a reverse proxy with HTTPS, such as Caddy, in front of port 3000, and use its address in `KONTOR_WEB_URL` and in the OAuth app. I keep mine in a private network and recommend that.

When syncs are paused, the page tells you to run `sudo kontor-login`. That's a small script on my server. Yours can be `/usr/local/bin/kontor-login`:

```sh
#!/bin/sh
cd /home/you/kontor/deploy && exec docker compose run --rm kontor-bank login "$@"
```

## Let an agent in over SSH

An AI agent with a terminal, such as Claude Code, can use Kontor from another computer without getting an account on the server. It gets an SSH key that can do nothing except run Kontor's read commands. You need an SSH server on Kontor's computer.

On the agent's computer, create the key:

```sh
ssh-keygen -t ed25519 -N '' -f ~/.ssh/kontor-agent
```

On Kontor's computer, add one line to `~/.ssh/authorized_keys` of the user who runs Kontor. Replace the path, and the end with the content of `kontor-agent.pub`:

```text
command="cd /home/you/kontor/deploy && docker compose --progress quiet run --rm -T -e SSH_ORIGINAL_COMMAND kontor door",restrict ssh-ed25519 AAAA…
```

Back on the agent's computer, save this as `kontor` in a folder on the `PATH`, such as `~/.local/bin`, make it executable with `chmod +x`, and replace `you@server`:

```sh
#!/bin/sh
# Sends each argument in single quotes, as Kontor's door expects them.
line=
for argument in "$@"; do
  line="$line '$(printf %s "$argument" | sed "s/'/'\"'\"'/g")'"
done
exec ssh -T -o IdentitiesOnly=yes -i ~/.ssh/kontor-agent you@server "$line"
```

Connect once by hand, because SSH asks whether you trust the server. `kontor balances` now works there, while `kontor sync` is refused.

**Payments** need a second key, because whoever holds it can approve payments as well as propose them. Kontor can't tell whether you or the agent ran `approve-payment`, so set this up only for an agent you trust to ask you first. Your bank may execute a payment it considers low-risk without asking in its app, and then this key alone moves the money. Repeat the steps with a key named `kontor-pay`, the ending `kontor-bank payment-door` instead of `kontor door`, and a script named `kontor-pay` that uses this key.

The folder [`apps/cli/skills/kontor`](../apps/cli/skills/kontor) holds the instructions I give my agents, in the skill format that Claude Code and others read. They expect the scripts `kontor`, `kontor-pay` and `kontor-login` from above. The error `DoorUnavailable` they mention comes from my own script; with yours, SSH's own error says that the server can't be reached. For matching purchases to order e-mails, they use my mail tool [pim](https://github.com/davidvornholt/pim), which is optional.

## Command reference

`docker compose run --rm kontor help` lists the commands. These run with `kontor`: `status`, `accounts`, `balances`, `transactions` and `totals`. These need `kontor-bank`: `login`, `sync`, `propose-payment`, `payments`, `approve-payment` and `cancel-payment`.

A command exits with 0 when it worked, which includes a sync that was skipped or needs your approval (its `outcome` says so), with 1 when it failed and with 2 when its arguments were wrong. Errors are JSON with a `message`. `login` needs a terminal, so it doesn't work in a script or a scheduled job.
