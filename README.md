# datovka-skill

A [Claude Code](https://claude.com/claude-code) plugin that logs into your Czech **data box** (datová schránka, ISDS, [datovka.gov.cz](https://www.datovka.gov.cz)) and lets Claude list your messages, read them and download attachments. You talk to Claude; Claude drives a headless [Lightpanda](https://lightpanda.io) browser.

```
you:     check my datová schránka
claude:  Logging in counts as delivery of any waiting messages — go ahead?
you:     yes
claude:  Confirm the login in George on your phone (login ID AB12-3456)…
         Logged in. 1 message:
         | Finanční úřad | Výzva k podání daňového přiznání | delivered 3. 3. |
         1. open it  2. download attachments  3. sent messages  4. log out
```

> **Unofficial.** Not affiliated with Digitální a informační agentura, Česká pošta or any bank. Reading messages relies on the portal's **undocumented internal API** and can break whenever the portal changes.

## Important

- **Logging in is legal delivery.** Every message waiting in the box is *doručeno* the moment you log in, and its deadlines start running. The skill tells Claude to warn you first.
- **Read-only.** It can list, read and download. It can't send, delete or forward.
- **Your login data stays on your machine** in `~/.isds/config` (mode 600). The skill tells Claude not to ask for it in chat or print it.
- Failed logins count. If your bank rejects a value (for example the date of birth), fix the config before retrying. Repeated failures can lock your bank login.

## Identity providers

| Provider | Config | Status |
|---|---|---|
| `csas`: Česká spořitelna bank identity (via Identita občana), confirmed in George | `CS_USER`, `CS_DOB` | works |
| `password`: datovka's own username + password | `ISDS_USER`, `ISDS_PASS` | untested; no 2FA step yet |

Other banks, eObčanka, MojeID and NIA ID go through the same Identita občana page and need only a small provider file. See [Adding a provider](#adding-a-provider).

## Install

Requirements: macOS (arm64 or x86_64) or Linux (x86_64), Node.js 22+, Claude Code.

```sh
claude plugin marketplace add kink80/datovka-skill
claude plugin install datova-schranka@datovka-skill
```

Then, in Claude Code, ask *"check my datová schránka"*. The first time, Claude runs `isds init` and asks you to fill in `~/.isds/config`:

```sh
ISDS_PROVIDER=csas
ISDS_BOX=           # data box ID, if your identity has several (otherwise you're asked)
CS_USER=            # ČS username / client number
CS_DOB=             # DD.MM.YYYY
```

On first use, the `isds` script downloads a pinned, checksum-verified Lightpanda build into `~/.isds/bin` and installs its one npm dependency (`puppeteer-core`).

## Without Claude

The CLI works on its own too:

```sh
skills/datova-schranka/isds init
skills/datova-schranka/isds login          # keep it running; confirm on your phone
skills/datova-schranka/isds inbox          # in another terminal
skills/datova-schranka/isds message <id>
skills/datova-schranka/isds download <id>  # → ~/.isds/downloads/<id>/
skills/datova-schranka/isds logout
```

`login` prints `EVENT STEP|APPROVE|BOXES|READY|FAILED|CLOSED` lines and serves the other commands over a token-protected local HTTP port (token in `~/.isds/control.json`, mode 600). The session closes after 20 minutes without commands.

## Adding a provider

Create `skills/datova-schranka/providers/<name>.mjs` and set `ISDS_PROVIDER=<name>`:

```js
export const env = ['KB_USER'];          // config keys you need
export const nia = 'Komerční banka';     // tile label on the Identita občana page
// or: export const start = 'https://…'  // start URL for non-NIA logins

export async function login(page, { env, event, clickText }) {
  // Drive only the provider's own pages (puppeteer `page`), up to the point
  // where the user must confirm on their phone, then:
  event('APPROVE', { app: 'KB Klíč', loginId: '…' });
}
```

The core handles the rest: the NIA consent page, choosing the data box and landing in the portal. Use [`providers/csas.mjs`](skills/datova-schranka/providers/csas.mjs) as the reference. To find a new provider's form fields, run `isds login`: a `FAILED` event includes the text of the page where it stopped. Pull requests are welcome.

## License

[MIT](LICENSE)
