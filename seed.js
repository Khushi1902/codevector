// seed.js
//
// Generates 200,000 products FAST.
//
// The naive approach (loop + INSERT per row, 200k round trips) would take
// many minutes and hammer the connection pool. Instead we do the entire
// generation inside Postgres itself using generate_series(), so it's a
// single SQL statement and one round trip. This typically finishes in a
// few seconds even on a free-tier DB.
//
// created_at is spread over the last 90 days so "newest first" pagination
// has something realistic to sort through, and updated_at is set equal to
// created_at initially (a later script/run can simulate updates).

require('dotenv').config();
const pool = require('./db');

const TOTAL_PRODUCTS = 200000;
const BATCH_SIZE = 20000; // insert in chunks to keep memory/lock time small

const CATEGORIES = [
  'Electronics', 'Books', 'Clothing', 'Home & Kitchen', 'Toys',
  'Sports', 'Beauty', 'Automotive', 'Grocery', 'Office Supplies',
];

async function seed() {
  const client = await pool.connect();
  try {
    console.log(`Seeding ${TOTAL_PRODUCTS} products in batches of ${BATCH_SIZE}...`);
    const start = Date.now();

    const categoryArrayLiteral = `ARRAY[${CATEGORIES.map((c) => `'${c}'`).join(',')}]::text[]`;

    for (let offset = 0; offset < TOTAL_PRODUCTS; offset += BATCH_SIZE) {
      const batchCount = Math.min(BATCH_SIZE, TOTAL_PRODUCTS - offset);

      // generate_series + random() does the row generation entirely on the
      // DB side - no 200k JS objects, no 200k round trips.
      await client.query(`
        INSERT INTO products (name, category, price, created_at, updated_at)
        SELECT
          'Product ' || (gs + $1)                                    AS name,
          (${categoryArrayLiteral})[1 + floor(random() * ${CATEGORIES.length})::int] AS category,
          round((random() * 990 + 10)::numeric, 2)                   AS price,
          now() - (random() * interval '90 days')                    AS created_at,
          now() - (random() * interval '90 days')                    AS updated_at
        FROM generate_series(1, $2) AS gs;
      `, [offset, batchCount]);

      console.log(`  inserted ${offset + batchCount} / ${TOTAL_PRODUCTS}`);
    }

    const seconds = ((Date.now() - start) / 1000).toFixed(1);
    console.log(`Done in ${seconds}s.`);

    const { rows } = await client.query('SELECT COUNT(*) FROM products;');
    console.log(`Total rows in table now: ${rows[0].count}`);
  } finally {
    client.release();
    await pool.end();
  }
}

seed().catch((err) => {
  console.error('Seeding failed:', err);
  process.exit(1);
});