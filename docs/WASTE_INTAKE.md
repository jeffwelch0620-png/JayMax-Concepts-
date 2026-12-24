# Raw waste intake (Staff Companion → Inventory)

One route takes each waste entry the Staff Companion logs. The entry waits, as typed, until a manager reviews
it. Receiving an entry changes no stock, count, par or cost.

Most entries start as a photo, with the item and amount blank until somebody fills them in, so every detail is
optional and can be sent later.

```mermaid
flowchart LR
  A[Cook taps Log Waste] --> B[Companion server]
  B -- "intake key, one call per entry" --> C[(waste_reports: waiting)]
  B -. "same entry ID again: fills what was blank" .-> C
  C --> D{Manager reviews in Prep > Waste reports}
  D -- "item + measured amount" --> E[Waste recorded in Inventory]
  D -- "duplicate, not waste, too little detail" --> F[Closed, nothing recorded]
  F -- "reopened, or more detail came" --> C
  E -- "record voided" --> C
```

## What the Companion sends

`POST /api/pg/waste-intake` from the Companion's **server**, never from a phone or browser.

| Header | Value |
| --- | --- |
| `Authorization` | `Bearer <intake key>` |
| `Content-Type` | `application/json` |

| Field | Required | Rule |
| --- | --- | --- |
| `entry_id` | yes | The Companion's own ID for the entry, 8 to 100 letters, digits, `.`, `_`, `:` or `-`. **A resend, or details sent later, keep the same ID.** |
| `store` | yes | `berts`, `rudds` or `papa` |
| `logged_at` | yes | ISO 8601 time with its offset, e.g. `2026-12-21T21:15:00-05:00`. At most 90 days old. |
| `logged_by` | yes | Who logged it, as the reviewer should see it (up to 120 characters) |
| `item`, `unit`, `reason` | no | Free text as typed (200, 40 and 200 characters) |
| `amount` | no | A number above zero, if one was typed |
| `note` | no | Free text (up to 2,000 characters) |
| `photo_ref` | no | The Companion's photo ID, or an `https` address that opens only with a Companion sign-in at that store. No query string, signed link or public link, and never the photo itself. |

Every optional field may be left out, `null` or empty, all of them included. Other fields are refused.

```json
{ "entry_id": "cmp-waste-000123", "store": "berts", "logged_at": "2026-12-21T21:15:00-05:00",
  "logged_by": "Invented Cook", "note": "dropped a tray", "photo_ref": "photo-000123" }
```

### Details filled in later

Send the entry again with the same `entry_id`, `store`, `logged_at` and `logged_by`, plus the details it now has
(the photo reference too, if that comes later). What was still blank is filled. A detail left out or blank in a
later send stays as it was. A detail that already has a value is never changed: a send with a different value is
refused whole, and the reviewer enters the measured amount in any case.

It works at any point. Details that come after a manager recorded or closed the entry are kept and shown in the
daily log. If the entry was closed for too little detail, it goes back to *Waiting*.

## What comes back

| Status | Meaning | What to do |
| --- | --- | --- |
| 201 | Kept | Done |
| 200 | The entry was already kept: `"added"` names the details this send filled in, or `"replayed": true` means it held nothing new | Done |
| 401 | The key is missing or wrong | Stop and tell the Inventory side |
| 409 | This `entry_id` was already sent with a different value for the fields the reply names; what came first is kept and nothing from this send is | Do not resend it as it is; a new entry needs a new ID |
| 413, 422 | Too big, or a field breaks a rule (the reply names the field) | Fix it before sending again |
| 429, 503, no reply | Busy, not switched on, or the reply was lost | Send the **same** entry with the **same** ID later |

## What the key can do

Only add an entry to this queue. It is not a login: every other route refuses it, and it cannot read entries
back. Staff and manager logins are not accepted here. Inventory stores the key's SHA-256, never the key.

## The review

**Prep → Waste reports**, for a Kitchen Manager, Prep Manager, General Manager, the Operations & Integration
Lead or an owner, at their own stores. *Waiting* lists what needs review, oldest first. *Daily waste log* lists
everything logged at one store on one day with its outcome.

An entry with no details says so. The manager still picks the item and enters the amount, or closes it as too
little detail. If details arrive while a manager has the entry open, the save is refused and the entry shows again
with them.

*Match and record* uses the waste journal's own preview and save, so it needs a verified item, a measured amount
and, for prepared food, the batch. What staff typed is never used as the amount. The record and the review save
together or not at all, and an entry can be recorded once. Voiding that record later puts the entry back in
*Waiting*.

## Switching it on

Off by default. In this order, staging first:

1. Apply `migrations/20261222_waste_reports.sql`.
2. Create the key once, on a private machine, and keep it out of chats, tickets and this repository:
   `python3 -c "import hashlib,secrets; k=secrets.token_urlsafe(48); print('key for the Companion:', k); print('hash for Inventory:', hashlib.sha256(k.encode()).hexdigest())"`
3. Backend settings: `WASTE_INTAKE_KEY_SHA256` (the hash), `WASTE_INTAKE_ENABLED=true` and, if photos have an
   address, `WASTE_INTAKE_PHOTO_HOST` (the Companion's host). Frontend: `REACT_APP_WASTE_INTAKE=true`, then rebuild.
4. Put the key in the Companion server's secret store. Staging and production each get their own key.

To replace the key, set both hashes separated by a comma, move the Companion to the new key, then remove the old
hash. To cut the Companion off, remove its hash; entries already received stay.
