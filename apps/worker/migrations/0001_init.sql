CREATE TABLE submissions (
  id TEXT PRIMARY KEY,             -- random UUID, returned to the visitor as the receipt
  site_id TEXT NOT NULL,
  request_id TEXT NOT NULL,        -- client-generated per send intent; makes retries idempotent
  content_hash TEXT NOT NULL,      -- SHA-256 of the client's submission without the Turnstile token, to compare retries
  form_revision INTEGER NOT NULL,
  created_at INTEGER NOT NULL,     -- unix ms
  expires_at INTEGER NOT NULL,     -- unix ms
  category TEXT NOT NULL,
  rating_kind TEXT,                -- 'thumbs' | 'stars' | NULL
  rating INTEGER,                  -- thumbs: -1 or 1; stars: 1..5
  message TEXT,
  contact TEXT,
  page_url TEXT,
  context TEXT,                    -- JSON object, site-supplied
  system TEXT,                     -- JSON object, only when the visitor opted in
  status TEXT NOT NULL DEFAULT 'new',
  UNIQUE (site_id, request_id)
);
CREATE INDEX submissions_site_created ON submissions (site_id, created_at DESC);
CREATE INDEX submissions_expires ON submissions (expires_at);

CREATE TABLE deliveries (
  id TEXT PRIMARY KEY,             -- random UUID, stable across attempts; sent to receivers for dedupe
  submission_id TEXT NOT NULL REFERENCES submissions (id) ON DELETE CASCADE,
  site_id TEXT NOT NULL,
  target_id TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending',  -- 'pending' | 'sent' | 'failed'
  attempts INTEGER NOT NULL DEFAULT 0,
  due_at INTEGER NOT NULL,
  lease_id TEXT,
  lease_expires_at INTEGER,
  last_error TEXT,                 -- short reason code, never response bodies or visitor content
  sent_at INTEGER,
  UNIQUE (submission_id, target_id)
);
CREATE INDEX deliveries_due ON deliveries (state, due_at);
