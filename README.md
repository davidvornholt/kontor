# Kontor

Kontor keeps a copy of my German bank accounts in a database of my own, so that I and the AI agents I work with can answer questions like "what did I spend on Amazon this year?" without logging in to the bank. An agent can also prepare a payment for an invoice, and Kontor sends it once I approve it.

![Kontor's web page with two accounts, their balances and recent bookings, all invented](docs/images/overview.png)

It has three parts:

- **An archive.** On a schedule you set, Kontor fetches balances and bookings over FinTS, the interface German banks offer to finance software, into a PostgreSQL database. It only ever adds to the archive, so bookings stay when the bank no longer shows them.
- **A command line**, `kontor`, that answers in JSON: balances, bookings that match a search, and totals. An agent can get it over SSH with a key that can only read.
- **A web page** for a quick look from a phone. It can't change or pay anything.

## Who it's for

I built Kontor for myself and run it on my own server. It may suit you if

- your bank is in Germany and offers FinTS with approvals in an app (pushTAN or similar),
- you run your own server or an always-on computer, and are comfortable with Docker and a terminal, and
- you want the raw data and a command line, not budgets, categories or charts.

It serves one person. I've only used it with one bank. There are no releases, `main` can change at any time, and I can't promise to help.

## Try it without a bank

Kontor comes with a simulated bank, which holds invented accounts. With Git and [Docker](https://docs.docker.com/get-started/get-docker/) (Compose 2.24.4 or newer), this takes a few minutes and contacts no real bank:

```sh
git clone https://github.com/davidvornholt/kontor.git
cd kontor/deploy
cp simulated-bank/example.env .env
docker compose run --rm migrate
docker compose run --rm kontor-bank login
docker compose run --rm kontor balances
```

The [setup guide](docs/setup.md) explains these commands and goes on from there: searching, paying an invoice, and then your own bank.

## What you have to provide

For the simulated bank, only Git, Docker and an x86-64 computer; on ARM, such as a Mac with Apple silicon, you build the image yourself first. For your own bank:

| What | Where it comes from |
| --- | --- |
| A bank account with FinTS access and an approval app | Your bank. Some switch FinTS on only when you ask, and some don't offer it. |
| The bank's FinTS address and bank code (BLZ) | Your bank, or the association's bank list, which only registered users get (next row) |
| A FinTS product registration number | You [register with the German banks' association](https://www.fints.org/de/hersteller/produktregistrierung) by e-mail, with your contact details, a website and a name for the product. The form is made for companies. It's [currently free](https://www.fints.org/de/hersteller/faq-produktregistrierung) and usually takes 10 to 15 working days. Kontor doesn't come with one. |
| Your online banking login name and PIN | You store them in files on your server. Anyone who can read them can see your accounts. |
| A computer that is always on, with Docker | You. You also schedule the syncs and look after updates and backups. |
| Your approval in the bank's app about every 90 days | You, at a terminal. Until then, syncs pause. |
| For the web page: a GitHub account and an OAuth app | You create the app in GitHub's settings. To open the page from other devices, you also need HTTPS. |
| For agents on another computer: an SSH server, a key and a small client script | You set up the server. The setup guide has the script. |

The setup guide covers each of these. How your bank behaves is the part nobody can promise: the first login is the test.

## What can go wrong with your money

- Three wrong PINs in a row lock your online banking. Kontor therefore stops after a refused login, and doesn't try again until you tell it to.
- Kontor sends a payment only after someone runs `approve-payment` with its ID, IBAN and amount. Whoever may use the payment commands can do that, so an agent with access to them must be one you trust to ask you first. Your bank usually asks for a second approval in its app, but it may skip that for a payment it considers low-risk.
- The simplest protection is to leave payments out: an agent that gets only the read-only SSH key can't pay anything.

[How Kontor works](docs/how-it-works.md) describes when syncs stop, what happens to a payment in each case, and how access is separated.

## Development

This needs Docker and [Bun](https://bun.sh) in the version that `package.json` names. Bun's installer needs `curl` and `unzip`, and you open a new terminal after it. In the checkout, run:

```sh
curl -fsSL https://bun.sh/install | bash -s "bun-v$(sed -n 's/.*"packageManager": "bun@\(.*\)".*/\1/p' package.json)"
```

The tests use the simulated bank and a local PostgreSQL:

```sh
bun install --frozen-lockfile
docker run --detach --name kontor-dev --publish 127.0.0.1:15435:5432 --env POSTGRES_USER=kontor --env POSTGRES_PASSWORD=kontor --env POSTGRES_DB=kontor_dev docker.io/library/postgres:18
until docker exec kontor-dev pg_isready --host=127.0.0.1 --username=kontor; do sleep 1; done
export DATABASE_URL=postgresql://kontor:kontor@127.0.0.1:15435/kontor_dev
bunx turbo run lint check-types test build
```

The browser tests also need Chromium: run `bunx playwright install --with-deps chromium` in `apps/web`, then `bun run test:browser`. The first command also installs system packages, so it needs `sudo`. The tests print a warning about `next start` and `output: standalone`, which you can ignore.

`docker rm --force --volumes kontor-dev` removes the database again.

I use the same checks through these commands, which work only for me, because they decrypt files with my key and check this repository's GitHub settings:

```sh
just dev-env-generate
just dev-db-start
bun --env-file=packages/db/.env.local run check
```

## License

[MIT](LICENSE) © David Vornholt
