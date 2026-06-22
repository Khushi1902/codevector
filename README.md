# Product Browser Backend — CodeVector Take-Home

## What I chose, and why

- **Node.js + Express** for the API, **PostgreSQL** (hosted on Neon) for the database.
- **Keyset (cursor) pagination** instead of `OFFSET/LIMIT`. The cursor is the
  `(created_at, id)` of the last row the client saw, base64-encoded.
  - `OFFSET 100000 LIMIT 20` makes Postgres scan and throw away 100,000 rows
    every request — it gets slower the deeper you page, and at 200k rows
    that's noticeable.
  - It's also wrong on a live table: if rows are inserted while someone is
    paging, every later OFFSET page shifts, so the client either sees the
    same product twice or skips one entirely.
  - Keyset pagination asks Postgres "give me rows strictly after this exact
    `(created_at, id)`, in that sort order" — a direct indexed comparison,
    so it can jump straight to the right spot instead of scanning.
- **Why it stays correct while data changes:**
  - New inserts get `created_at = now()`, so they land at the *top* of the
    newest-first list — above anything the client has already paged past.
    They never get inserted into the middle of pages already served.
  - Updates to existing rows only touch `updated_at`, never `created_at`,
    so an edited product doesn't move in the newest-first order. It can't
    reappear on a later page or vanish from the page it was already on.
  - `id` is the tiebreaker for rows with identical `created_at` (very
    likely with bulk-inserted seed data), so the sort order is fully
    deterministic — no row can be ambiguous about its position.
- **Indexes:** `(created_at DESC, id DESC)` and `(category, created_at DESC, id DESC)`
  so both the unfiltered and category-filtered "newest first" queries are
  index seeks, not sequential scans.
- **Seeding 200k rows:** done with a single SQL statement using
  `generate_series()` + `random()`, run in batches of 20k — entirely inside
  Postgres, so it's one round trip per batch instead of 200,000 individual
  `INSERT`s from the app.

## What I'd improve with more time

- Add a proper integration test suite (the included `simulate-writes.js`
  is a manual proof-of-correctness script, not a real test).
- Add rate limiting and basic auth/API-key protection before exposing this
  publicly long-term.
- Cache the `/categories` endpoint (it barely changes) instead of querying
  on every call.
- Consider a covering index (`INCLUDE (name, price)`) if `name`/`price`
  become hot enough to want index-only scans.
- For true real-time correctness guarantees under heavy concurrent writes,
  I'd look at serializable transaction isolation or a `WHERE created_at <= snapshot_time`
  bound passed from the client on the first page load, so a session has a
  fully consistent "as of" view even if I later want sorting that *can*
  change (e.g. by `updated_at`).

## How I used AI

- Used Claude to think through pagination strategies (offset vs keyset vs
  seek-based) and to sanity-check the SQL for the seed script and the
  cursor comparison query.
- It correctly flagged that `(created_at, id) < (a, b)` as a single tuple
  comparison is what lets Postgres use the composite index efficiently,
  versus writing it as two separate `OR` conditions (which I'd initially
  drafted and which doesn't use the index the same way).
- One thing I caught and fixed myself: an early draft of the seed script
  generated all 200,000 rows as JS objects before inserting, which would
  have been slow and memory-heavy — I changed it to generate the data
  inside Postgres via `generate_series()` instead, so there's no large
  in-memory array at all.
