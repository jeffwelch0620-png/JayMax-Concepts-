# Toast sales on staging: the read-only door

Staging shows the restaurants' real Toast sales by asking production for them each time. Nothing is copied into
staging, and staging can change nothing in production.

```mermaid
flowchart LR
  T[Toast, each morning] --> P[(Production: Toast sales)]
  P --- D{{Read-only door: sales figures only}}
  S[Staging server] -- "door key, store, dates" --> D
  D -- "figures" --> S
  S --> O[Owner dashboard, Analytics, menu portions]
```

| Server | Where its sales come from | Settings |
| --- | --- | --- |
| Production | Its own database, as before | None. Leave all three unset. |
| Staging | The door | `TOAST_SALES_URL`, `TOAST_SALES_API_KEY`, `TOAST_SALES_DOOR_KEY` |

What the screens say when there are no sales to show:

- **Real Toast sales aren't linked here yet:** this server's own database holds only made-up sample sales, so none are shown.
- **Couldn't read Toast sales just now:** the door is set up but didn't answer, or a setting is missing or wrong. The
  server log has one line with the kind of failure, never a key. It does not fall back to other numbers.

## Why a door and not a database login

A login on a Supabase project can't be held to a few tables. Every login may use the network extension (schema
`net`): it can send web requests from the database and read that extension's queue, and only Supabase can take that
away. The door is one function that:

- returns figures for one store and at most 100 days (200 for the daily totals it compares with);
- reads `toast_daily_sales`, `toast_item_sales`, `toast_modifier_sales` and `toast_location_map`, and never names
  employees, wages, jobs, raw orders or any app table;
- can't write, because Postgres refuses writes inside it;
- answers only a request that carries the door key. Production keeps the key's SHA-256, never the key.

The API key staging also sends is the project's **publishable** key, which is made to be public and reaches no table.

## Setting it up

By a person, about ten minutes. Never paste a key into a chat, a pull request or a document.

1. **Production, SQL editor:** run `tools/ops/toast_sales_door.sql`. It adds one function and one small table and
   changes nothing else.
2. **Production, SQL editor:** make the door key. This saves its SHA-256 and shows the key once.

   ```sql
   WITH made AS (SELECT encode(extensions.gen_random_bytes(32), 'hex') AS door_key),
   saved AS (INSERT INTO integrations.toast_sales_door_keys (key_sha256, used_by)
             SELECT sha256(convert_to(door_key, 'UTF8')), 'staging' FROM made)
   SELECT door_key FROM made;
   ```

3. **Production, Project Settings:** under Data API, check that the API is on and `public` is an exposed schema, and
   copy the project URL. Under API Keys, copy the **publishable** key. Never the secret key.
4. **Render, the staging API service only, Environment:** add the three settings and save. The service restarts once.

   | Setting | Value |
   | --- | --- |
   | `TOAST_SALES_URL` | The project URL, `https://….supabase.co`, with nothing after it |
   | `TOAST_SALES_API_KEY` | The publishable key |
   | `TOAST_SALES_DOOR_KEY` | The door key from step 2 |

5. **Staging:** open the owner dashboard. Each store shows its last 7 days, and the same day's net sales match
   Toast's own Sales Summary.

## Changing or closing it

- **New key:** repeat step 2, put the new key in Render, then delete the older row:
  `DELETE FROM integrations.toast_sales_door_keys WHERE created_at < (SELECT max(created_at) FROM integrations.toast_sales_door_keys);`
- **Close it now:** `DELETE FROM integrations.toast_sales_door_keys;` Every request is refused from that moment.
- **Take it away:** the two lines at the end of the SQL file, then remove the three settings.

If a later lockdown removes the anonymous role's function rights in `public`, the door closes too, and staging says it
couldn't read. Grant that one function again afterwards if staging still needs it.
