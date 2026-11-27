---
name: datova-schranka
description: Log into the user's Czech data box (datová schránka / ISDS / datovka.gov.cz) with their bank identity or other login, then list messages, read them and download attachments. Use when the user asks to check their datová schránka, data box, ISDS or datovka inbox, read a message from a government office, or get its attachments.
---

# Datová schránka

`isds` (in this skill's base directory) drives a headless Lightpanda browser: it logs in with the provider set in `~/.isds/config`, keeps the session open, and answers commands with JSON. Run it as `<base dir>/isds <command>`.

## Before logging in

- **Logging in is legal delivery.** Every message waiting in the box counts as delivered (doručeno) the moment the user logs in, which starts its deadlines. Say this once before the first `isds login` of a conversation and get a go-ahead. If messages were already delivered, logging in again changes nothing for them.
- No `~/.isds/config` yet: run `isds init`, then ask the user to fill in the file themselves (provider, username, date of birth…). Don't ask for these values in chat and never print the config file.
- Read-only: this tool can't send, delete or forward messages. Don't improvise those through the browser.

## Logging in

1. Start `isds login` **in the background** (it keeps running and holds the session). Watch its output for lines that start with `EVENT` (e.g. with Monitor: `grep --line-buffered '^EVENT'`).
2. Handle the events:
   - `STEP`: progress; a short note to the user is enough.
   - `APPROVE`: tell the user right away to confirm in the named app (e.g. George) and quote the `loginId` so they can match it on their phone. Login waits up to 5 minutes.
   - `BOXES`: the identity has several data boxes. Show them (ID, name, type) and ask which one; remind them that opening a box delivers its waiting messages. Then run `isds select <id>`. Suggest setting `ISDS_BOX` in the config to skip this next time.
   - `READY`: logged in. Run `isds inbox` and show the result.
   - `FAILED`: show `error` and the relevant part of `page`. Don't retry a rejected date of birth or password on your own: repeated failures can lock the user's bank login.
   - `CLOSED`: session ended (logout or 20 min without commands).

## Commands (once READY)

| Command | Returns |
|---|---|
| `isds inbox [--sent] [--limit N]` | messages: id, subject, from/to, delivered, daysToDelete |
| `isds message <id> [--sent]` | sender (name, address, box id), subject (`msgContent.dmAnnotation`), reference numbers, attachments (`msgAttachments`: id, name, size), delivery events |
| `isds download <id> [--sent] [--att N] [--out DIR]` | saves attachments, default `~/.isds/downloads/<id>/` |
| `isds status` | session phase and current page |
| `isds logout` | logs out and closes the browser |

Present results as a short table or summary rather than raw JSON. Messages often have no body text, and the content is in the attachments, so offer to download them. You can read the downloaded PDFs directly and summarise them (what the office says, deadlines, whether the user needs to do anything).

After each step, offer the next actions as a short numbered list, for example: open a message, download its attachments, sent messages, log out.

`daysToDelete` is how long the message stays in the box; the portal deletes messages 90 days after delivery unless the user has the paid data vault (Datový trezor). Mention it when it's low.

## Adding an identity provider

Providers are `providers/<name>.mjs`; the contract is at the top of `isds.mjs`. Bank and other NIA identities export `nia` (the tile label on the Identita občana page) and drive only their own login pages; `csas.mjs` is the reference. Datovka's own login exports `start` instead (`password.mjs`, untested). When writing a new one, have the user do a run and check the `FAILED` page text to see where it stopped.
