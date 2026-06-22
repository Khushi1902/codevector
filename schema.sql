-- schema.sql
-- Run this once against your Neon/Supabase Postgres database before seeding.

CREATE TABLE IF NOT EXISTS products (
  id          BIGSERIAL PRIMARY KEY,
  name        TEXT NOT NULL,
  category    TEXT NOT NULL,
  price       NUMERIC(10, 2) NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- This is the index that makes "newest first" pagination fast (index seek,
-- not a full scan/sort) and lets us paginate with a keyset/cursor instead
-- of OFFSET. id is included as a tiebreaker for rows with identical
-- created_at timestamps (very likely at 200k-row scale with bulk inserts).
CREATE INDEX IF NOT EXISTS idx_products_created_id
  ON products (created_at DESC, id DESC);

-- Same idea, scoped per category, since "filter by category, newest first"
-- is the other hot path.
CREATE INDEX IF NOT EXISTS idx_products_category_created_id
  ON products (category, created_at DESC, id DESC);
