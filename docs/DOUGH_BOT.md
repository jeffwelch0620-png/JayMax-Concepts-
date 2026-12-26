# Dough Bot

Dough balls needed by size and day at Rudd's and Papa's, and what to mix today for which day, worked out from Toast
sales. **Everything it shows is provisional.** It sets no par, makes no prep list and changes no count or stock.
Bert's is on hold and the page says so.

Owners and the Operations & Integration Lead only, while it is tested. No manager or employee sees the page.

```mermaid
flowchart LR
  A[Toast sales by day] --> B[Balls used each day, by size]
  S[This store's settings] --> C
  B --> C[Balls needed for each of the next 7 days]
  M[This morning's dough count, if there is one] --> D
  C --> D[What to mix today, and for which day]
```

## The math

| Step | How |
| --- | --- |
| Balls used | Each item sold takes the balls in `RULES` (`backend/dough_plan.py`). Every item counted, and every one that looks like dough and wasn't, is listed on the page. |
| Usually sells | The average of the last 4 same weekdays |
| Needed | Usually sells + the buffer % of an average day (last 4 weeks), never above the busiest day of the last 8 weeks, rounded up |
| Mix today | The larger of two sums: what the **day after next** is short of, and what the **next open day** is short of. With a long rest or closed days in a row, a later day that no later mixing could cover gets its own sum. |

Each mixing sum is *balls that day needs − balls still good that day + what the open days before it run short*. Dough
sells oldest first, and nothing past the toss time counts. When dough mixed today would be past its best by the day
after next, only the next open day is used. Dough mixed today that won't be rested by tomorrow isn't counted on for it.

A day with no sales on its weekday to go by (a store opening on a day it is usually closed) is never read as zero. The
page asks for a number, and the days after it wait for that number too.

With no count this morning the page assumes the dough an ordinary few weeks would leave, and says so. It can't know
what was already mixed for a holiday or a big order, so near one of those it asks for a count before anything is mixed.

## Settings

New values go in on the page, with no code change.

Typed on the page for each store, kept in `prep_inventory.dough_settings`, never in the code. **One that nobody typed
shows as missing, and what needs it is left out. No value is ever made up.** Each one is *Provisional* until it is
ticked *Approved*, and changing it takes the tick off.

| Setting | Without it |
| --- | --- |
| Closed days, buffer for the next open day | Only what usually sells shows |
| Buffer for the day after next, rest, best until and toss times | No mixing plan |
| Ball weights and what a batch weighs | No batches |
| Balls on a tray, by size | No trays |
| Days that are different (a holiday, a big order) | The weekday's average is used |

This repository is public: keep real weights, buffers, pars and sales out of it. Tests use invented ones.

## Switching it on

1. Apply `migrations/20261226_dough_bot.sql`. It adds two append-only tables, `prep_inventory.dough_settings` and
   `prep_inventory.dough_counts`, puts nothing in them and touches no other table. Before it is applied the page still
   shows what sales say and saves nothing. To undo it, run
   `tools/ops/undo_20261226_dough_bot.sql` by hand: it drops empty tables and keeps filled ones under another name.
2. Set `DOUGH_BOT_ENABLED=true` on the API and `REACT_APP_DOUGH_BOT=true` on the site, which has to be rebuilt.
   `backend/deployment_readiness.py` holds when only one is on, or when it is on without its two tables. It never
   applies the migration.
3. Open **Prep > Dough Bot** as an owner and type the store's settings.

While Toast sales can't be read the page shows no dough numbers, and the count and settings can still be saved.

Sales come through the read-only door in [TOAST_SALES_DOOR.md](TOAST_SALES_DOOR.md) when a server is linked to it, and
otherwise from its own tables. Nothing new is needed for either. To switch it off, set both back to `false`.

## What it doesn't know

- Items typed in by hand on the register reach the app without an ID, so their dough isn't counted and the page can't
  list them.
- Catering orders and anything else that looks like dough but has no rule aren't counted. The page lists those names.
- Each day's picked sizes are checked against the pizzas that needed one (`PICKED` and `NO_SIZE` in
  `backend/dough_plan.py`). When they don't match, the page names the day and marks every number that rests on it
  *Uncertain*. A new pizza without "pizza" in its name shows up this way until it is added to `PICKED`.
- Toast gives a day's picked sizes without the item each was picked on. On a day that sold pizzas both with a size in the
  name and with a size picked, the page says how many could be counted twice or under the wrong size, even when the
  numbers match.
- Every day the page names for a doubtful count, or that Toast marked for a check, marks the numbers that rest on it
  *Uncertain*. A day with a blank order count is left out and named, never read as a day with no orders.
- A date under *Days that are different* goes by what it says there before its weekday: a special opening on a closed
  weekday counts toward the averages and the busiest day, and a day listed as closed doesn't.
- Days with a doubtful count are named for as long as any number can still come from them, up to 8 weeks or more back.
- A usually open day with 10 orders or fewer is left out of the averages and named on the page. List it under *Days that
  are different*: as closed if it was, or without *Closed* if the store was open and slow, and then its sales count. A complete day
  with no orders counts as a real zero only when it is listed without *Closed* and without numbers.
- Dough age goes by the calendar day it was mixed, not the hour. It is a planning number, not a food safety release.
- Dough that is tossed, dropped or given away isn't in sales. The buffer covers it.
- Numbers move a little each day as new sales come in.
