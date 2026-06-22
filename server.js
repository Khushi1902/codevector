// server.js
require('dotenv').config();
const express = require('express');
const cors = require('cors');
const pool = require('./db');

const app = express();
app.use(cors());
app.use(express.json());

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

// --- cursor helpers --------------------------------------------------
// The cursor is just the (created_at, id) of the last row the client saw,
// base64-encoded so it's an opaque string to the client. This is the
// core trick: instead of "page number / OFFSET", the client says
// "give me what comes after this exact row".
function encodeCursor(row) {
  const payload = JSON.stringify({ created_at: row.created_at, id: row.id });
  return Buffer.from(payload, 'utf8').toString('base64url');
}

function decodeCursor(cursor) {
  try {
    const payload = Buffer.from(cursor, 'base64url').toString('utf8');
    const { created_at, id } = JSON.parse(payload);
    if (!created_at || !id) return null;
    return { created_at, id };
  } catch {
    return null;
  }
}

// --- GET /products -----------------------------------------------------
// Query params:
//   category  (optional) - exact match filter
//   limit     (optional) - page size, default 20, max 100
//   cursor    (optional) - opaque cursor from previous response's nextCursor
//
// Why keyset pagination instead of OFFSET/LIMIT:
//   OFFSET 100000 LIMIT 20 forces Postgres to scan and discard 100,000 rows
//   every single time -> gets slower the deeper you page, and on a live
//   table it's flat-out incorrect: if 50 new rows are inserted above your
//   current position, every OFFSET-based page shifts by 50, so you see
//   duplicates or skip products entirely.
//
//   Keyset pagination instead asks "give me rows strictly after
//   (created_at, id) = X, in (created_at DESC, id DESC) order". Because
//   that's a direct comparison against an indexed column, Postgres can
//   jump straight to the right spot via the index (idx_products_created_id
//   / idx_products_category_created_id) - no scanning, no discarding.
//
//   It's also correct under concurrent writes:
//     - New inserts get created_at = now(), so they sort to the TOP of the
//       "newest first" list, above everything the client has already
//       paged through. They never get inserted into the middle of pages
//       the client has already seen, so nothing shifts and nothing repeats.
//     - Updates to existing rows do NOT change created_at (only
//       updated_at), so an edited product stays exactly where it was in
//       the newest-first order. It won't reappear on a later page or
//       vanish from the page it was already shown on.
app.get('/products', async (req, res) => {
  try {
    const limit = Math.min(
      MAX_LIMIT,
      Math.max(1, parseInt(req.query.limit, 10) || DEFAULT_LIMIT)
    );
    const { category } = req.query;
    const cursor = req.query.cursor ? decodeCursor(req.query.cursor) : null;

    if (req.query.cursor && !cursor) {
      return res.status(400).json({ error: 'Invalid cursor' });
    }

    const conditions = [];
    const params = [];

    if (category) {
      params.push(category);
      conditions.push(`category = $${params.length}`);
    }

    if (cursor) {
      // Strict "before this row" comparison in (created_at DESC, id DESC)
      // order. The tuple comparison handles the created_at tie-break by id
      // in a single index-friendly expression.
      params.push(cursor.created_at);
      params.push(cursor.id);
      conditions.push(
        `(created_at, id) < ($${params.length - 1}, $${params.length})`
      );
    }

    const whereClause = conditions.length
      ? `WHERE ${conditions.join(' AND ')}`
      : '';

    // Fetch one extra row to know whether there's a next page, without a
    // separate COUNT(*) query (COUNT(*) on 200k+ rows is itself slow and
    // unnecessary here).
    params.push(limit + 1);
    const sql = `
      SELECT id, name, category, price, created_at, updated_at
      FROM products
      ${whereClause}
      ORDER BY created_at DESC, id DESC
      LIMIT $${params.length};
    `;

    const { rows } = await pool.query(sql, params);

    const hasMore = rows.length > limit;
    const items = hasMore ? rows.slice(0, limit) : rows;
    const nextCursor = hasMore ? encodeCursor(items[items.length - 1]) : null;

    res.json({
      items,
      nextCursor,
      hasMore,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// --- GET /categories -----------------------------------------------------
// Small helper endpoint so a UI can populate a category filter dropdown.
app.get('/categories', async (req, res) => {
  try {
    const { rows } = await pool.query(
      'SELECT DISTINCT category FROM products ORDER BY category;'
    );
    res.json({ categories: rows.map((r) => r.category) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// --- GET /health -----------------------------------------------------
app.get('/health', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ok' });
  } catch (err) {
    res.status(500).json({ status: 'db unreachable' });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Server listening on port ${PORT}`);
});
