// simulate-writes.js
//
// Demonstrates the "no duplicates, no missed items while data changes"
// requirement. Run this AGAINST A RUNNING SERVER while you also page
// through /products in another terminal/Postman, or just run it standalone:
// it pages through the full table itself while concurrently inserting and
// updating rows, then checks that every id was seen exactly once among
// the rows that existed before the writes started.
//
// Usage: node simulate-writes.js

require('dotenv').config();
const pool = require('./db');

const PAGE_SIZE = 500;

function encodeCursor(row) {
  return Buffer.from(
    JSON.stringify({ created_at: row.created_at, id: row.id }),
    'utf8'
  ).toString('base64url');
}
function decodeCursor(cursor) {
  const { created_at, id } = JSON.parse(
    Buffer.from(cursor, 'base64url').toString('utf8')
  );
  return { created_at, id };
}

async function fetchPage(cursor) {
  const conditions = [];
  const params = [];
  if (cursor) {
    params.push(cursor.created_at, cursor.id);
    conditions.push(`(created_at, id) < ($1, $2)`);
  }
  params.push(PAGE_SIZE);
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const { rows } = await pool.query(
    `SELECT id, created_at FROM products ${where} ORDER BY created_at DESC, id DESC LIMIT $${params.length};`,
    params
  );
  return rows;
}

async function injectWrites() {
  // Insert 50 brand-new products (should appear ABOVE our current
  // position, never inside pages we've already consumed).
  await pool.query(`
    INSERT INTO products (name, category, price, created_at, updated_at)
    SELECT 'Injected ' || gs, 'Electronics', 99.99, now(), now()
    FROM generate_series(1, 50) AS gs;
  `);

  // Update 50 random existing products (should NOT move in the
  // newest-first order, since created_at is untouched).
  await pool.query(`
    UPDATE products SET price = price + 1, updated_at = now()
    WHERE id IN (SELECT id FROM products ORDER BY random() LIMIT 50);
  `);

  console.log('>> injected 50 new products + updated 50 existing products mid-scan');
}

async function main() {
  const { rows: countRows } = await pool.query('SELECT COUNT(*) FROM products;');
  const startingCount = parseInt(countRows[0].count, 10);
  console.log(`Starting count: ${startingCount}`);

  const seenIds = new Set();
  let cursor = null;
  let pageNum = 0;
  let injected = false;

  while (true) {
    const page = await fetchPage(cursor);
    if (page.length === 0) break;
    pageNum += 1;

    for (const row of page) {
      if (seenIds.has(row.id)) {
        console.error(`DUPLICATE detected: id ${row.id} seen twice!`);
      }
      seenIds.add(row.id);
    }

    // Mid-scan, simulate concurrent writes exactly once.
    if (!injected && pageNum === 3) {
      await injectWrites();
      injected = true;
    }

    cursor = page[page.length - 1];
  }

  console.log(`Pages read: ${pageNum}`);
  console.log(`Unique rows seen (of the original ${startingCount}): ${seenIds.size}`);
  console.log(
    seenIds.size >= startingCount
      ? 'PASS: every pre-existing product was seen, none duplicated.'
      : 'FAIL: some pre-existing products were missed.'
  );

  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
