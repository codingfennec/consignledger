// Ordered, reversible schema migrations. Every money column is INTEGER cents.
// up/down are idempotent at the runner level (schema_migrations tracking);
// the SQL itself also uses IF NOT EXISTS / IF EXISTS so re-runs are safe.
export const migrations = [
  {
    version: 1,
    name: "consignors-and-items",
    up: `
      CREATE TABLE IF NOT EXISTS consignors (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        contact TEXT,
        base_pct INTEGER NOT NULL CHECK (base_pct BETWEEN 0 AND 100),
        active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS items (
        id INTEGER PRIMARY KEY,
        consignor_id INTEGER NOT NULL REFERENCES consignors(id),
        isbn TEXT NOT NULL,
        title TEXT NOT NULL,
        category TEXT NOT NULL,
        condition TEXT NOT NULL CHECK (condition IN ('Fine','Very Good','Good','Fair')),
        status TEXT NOT NULL CHECK (status IN ('on_shelf','sold','returned','markdown')),
        asking_cents INTEGER NOT NULL CHECK (asking_cents >= 0),
        sold_cents INTEGER CHECK (sold_cents IS NULL OR sold_cents >= 0),
        received_at TEXT NOT NULL,
        sold_at TEXT,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_items_consignor ON items(consignor_id);
      CREATE INDEX IF NOT EXISTS idx_items_status ON items(status);
      -- Idempotent intake: same consignor + ISBN + condition never double-credits.
      CREATE UNIQUE INDEX IF NOT EXISTS uq_items_intake ON items(consignor_id, isbn, condition);
    `,
    down: `
      DROP TABLE IF EXISTS items;
      DROP TABLE IF EXISTS consignors;
    `,
  },
  {
    version: 2,
    name: "ledger-events-and-audit",
    up: `
      CREATE TABLE IF NOT EXISTS ledger_events (
        id INTEGER PRIMARY KEY,
        item_id INTEGER NOT NULL REFERENCES items(id),
        consignor_id INTEGER NOT NULL REFERENCES consignors(id),
        kind TEXT NOT NULL CHECK (kind IN ('intake','sale','return','markdown','adjustment')),
        amount_cents INTEGER NOT NULL,
        occurred_at TEXT NOT NULL,
        note TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_ledger_item ON ledger_events(item_id);
      CREATE INDEX IF NOT EXISTS idx_ledger_consignor ON ledger_events(consignor_id);
      CREATE TABLE IF NOT EXISTS audit_log (
        id INTEGER PRIMARY KEY,
        actor TEXT NOT NULL,
        action TEXT NOT NULL,
        entity TEXT NOT NULL,
        entity_id INTEGER,
        amount_cents INTEGER,
        at TEXT NOT NULL,
        note TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_log(entity, entity_id);
    `,
    down: `
      DROP TABLE IF EXISTS audit_log;
      DROP TABLE IF EXISTS ledger_events;
    `,
  },
  {
    version: 3,
    name: "split-rules-and-statements",
    up: `
      CREATE TABLE IF NOT EXISTS split_rules (
        id INTEGER PRIMARY KEY,
        consignor_id INTEGER NOT NULL REFERENCES consignors(id),
        category TEXT,
        base_pct INTEGER CHECK (base_pct IS NULL OR (base_pct BETWEEN 0 AND 100)),
        deduction_kind TEXT CHECK (deduction_kind IS NULL OR deduction_kind IN ('damage','handling','returns')),
        deduction_pct INTEGER CHECK (deduction_pct IS NULL OR (deduction_pct BETWEEN 0 AND 100)),
        deduction_cents INTEGER CHECK (deduction_cents IS NULL OR deduction_cents >= 0),
        priority INTEGER NOT NULL DEFAULT 0,
        active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_rules_consignor ON split_rules(consignor_id);
      CREATE TABLE IF NOT EXISTS statements (
        id INTEGER PRIMARY KEY,
        consignor_id INTEGER NOT NULL REFERENCES consignors(id),
        period_start TEXT NOT NULL,
        period_end TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','issued','paid','disputed')),
        gross_cents INTEGER NOT NULL DEFAULT 0,
        deductions_cents INTEGER NOT NULL DEFAULT 0,
        payout_cents INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_statements_period ON statements(consignor_id, period_start, period_end);
      CREATE TABLE IF NOT EXISTS statement_lines (
        id INTEGER PRIMARY KEY,
        statement_id INTEGER NOT NULL REFERENCES statements(id) ON DELETE CASCADE,
        item_id INTEGER REFERENCES items(id),
        event_id INTEGER REFERENCES ledger_events(id),
        kind TEXT NOT NULL,
        amount_cents INTEGER NOT NULL,
        deduction_cents INTEGER NOT NULL DEFAULT 0,
        net_cents INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_lines_statement ON statement_lines(statement_id);
    `,
    down: `
      DROP TABLE IF EXISTS statement_lines;
      DROP TABLE IF EXISTS statements;
      DROP TABLE IF EXISTS split_rules;
    `,
  },
  {
    version: 4,
    name: "intake-idempotency-keys",
    // Idempotency key for intake: consignor + ISBN + condition + accession.
    // Accession identifies the physical copy, so the same ISBN + condition can
    // legitimately arrive twice from one consignor — but re-submitting the same
    // accession never double-credits. Consignor names are unique (case-insensitive).
    up: `
      ALTER TABLE items ADD COLUMN accession TEXT NOT NULL DEFAULT '';
      DROP INDEX IF EXISTS uq_items_intake;
      CREATE UNIQUE INDEX IF NOT EXISTS uq_items_intake ON items(consignor_id, isbn, condition, accession);
      CREATE UNIQUE INDEX IF NOT EXISTS uq_consignors_name ON consignors(name COLLATE NOCASE);
    `,
    down: `
      DROP INDEX IF EXISTS uq_consignors_name;
      DROP INDEX IF EXISTS uq_items_intake;
      CREATE UNIQUE INDEX IF NOT EXISTS uq_items_intake ON items(consignor_id, isbn, condition);
      ALTER TABLE items DROP COLUMN accession;
    `,
  },
  {
    version: 5,
    name: "item-lifecycle-and-audit-append-only",
    // items.status becomes the full lifecycle vocabulary
    // (received → graded → priced → listed → sold | returned | markdown).
    // SQLite cannot change a CHECK in place, so the table is rebuilt and
    // copied: 'on_shelf' maps forward to 'listed'. audit_log gains
    // append-only triggers (UPDATE/DELETE abort), and ledger_events stays
    // append-only by convention (engine never updates rows).
    up: `
      CREATE TABLE items_v5 (
        id INTEGER PRIMARY KEY,
        consignor_id INTEGER NOT NULL REFERENCES consignors(id),
        isbn TEXT NOT NULL,
        title TEXT NOT NULL,
        category TEXT NOT NULL,
        condition TEXT NOT NULL CHECK (condition IN ('Fine','Very Good','Good','Fair')),
        status TEXT NOT NULL CHECK (status IN ('received','graded','priced','listed','sold','returned','markdown')),
        asking_cents INTEGER NOT NULL CHECK (asking_cents >= 0),
        sold_cents INTEGER CHECK (sold_cents IS NULL OR sold_cents >= 0),
        received_at TEXT NOT NULL,
        sold_at TEXT,
        updated_at TEXT NOT NULL,
        accession TEXT NOT NULL DEFAULT ''
      );
      INSERT INTO items_v5 (id, consignor_id, isbn, title, category, condition, status,
                            asking_cents, sold_cents, received_at, sold_at, updated_at, accession)
        SELECT id, consignor_id, isbn, title, category, condition,
               CASE status WHEN 'on_shelf' THEN 'listed' ELSE status END,
               asking_cents, sold_cents, received_at, sold_at, updated_at, accession
        FROM items;
      DROP TABLE items;
      ALTER TABLE items_v5 RENAME TO items;
      CREATE INDEX IF NOT EXISTS idx_items_consignor ON items(consignor_id);
      CREATE INDEX IF NOT EXISTS idx_items_status ON items(status);
      CREATE UNIQUE INDEX IF NOT EXISTS uq_items_intake ON items(consignor_id, isbn, condition, accession);
      CREATE TRIGGER IF NOT EXISTS audit_log_no_update
      BEFORE UPDATE ON audit_log
      BEGIN SELECT RAISE(ABORT, 'audit_log is append-only: updates are forbidden'); END;
      CREATE TRIGGER IF NOT EXISTS audit_log_no_delete
      BEFORE DELETE ON audit_log
      BEGIN SELECT RAISE(ABORT, 'audit_log is append-only: deletes are forbidden'); END;
    `,
    down: `
      DROP TRIGGER IF EXISTS audit_log_no_delete;
      DROP TRIGGER IF EXISTS audit_log_no_update;
      CREATE TABLE items_v4 (
        id INTEGER PRIMARY KEY,
        consignor_id INTEGER NOT NULL REFERENCES consignors(id),
        isbn TEXT NOT NULL,
        title TEXT NOT NULL,
        category TEXT NOT NULL,
        condition TEXT NOT NULL CHECK (condition IN ('Fine','Very Good','Good','Fair')),
        status TEXT NOT NULL CHECK (status IN ('on_shelf','sold','returned','markdown')),
        asking_cents INTEGER NOT NULL CHECK (asking_cents >= 0),
        sold_cents INTEGER CHECK (sold_cents IS NULL OR sold_cents >= 0),
        received_at TEXT NOT NULL,
        sold_at TEXT,
        updated_at TEXT NOT NULL,
        accession TEXT NOT NULL DEFAULT ''
      );
      INSERT INTO items_v4 (id, consignor_id, isbn, title, category, condition, status,
                            asking_cents, sold_cents, received_at, sold_at, updated_at, accession)
        SELECT id, consignor_id, isbn, title, category, condition,
               CASE WHEN status IN ('received','graded','priced','listed') THEN 'on_shelf'
                    ELSE status END,
               asking_cents, sold_cents, received_at, sold_at, updated_at, accession
        FROM items;
      DROP TABLE items;
      ALTER TABLE items_v4 RENAME TO items;
      CREATE INDEX IF NOT EXISTS idx_items_consignor ON items(consignor_id);
      CREATE INDEX IF NOT EXISTS idx_items_status ON items(status);
      CREATE UNIQUE INDEX IF NOT EXISTS uq_items_intake ON items(consignor_id, isbn, condition, accession);
    `,
  },
  {
    version: 6,
    name: "auth-users",
    // Auth accounts: bcrypt password hashes only (never plaintext), role-gated
    // statement generation. Seeded at startup from env vars (AUTH_OWNER_PASSWORD
    // / AUTH_STAFF_PASSWORD); usernames are case-insensitively unique.
    up: `
      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY,
        username TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('owner','staff')),
        created_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_users_username ON users(username COLLATE NOCASE);
    `,
    down: `
      DROP INDEX IF EXISTS uq_users_username;
      DROP TABLE IF EXISTS users;
    `,
  },
  {
    version: 7,
    name: "markdown-proposals",
    // Aging/markdown scheduler: reason-coded proposals for listed stock.
    // The partial unique index keeps at most one OPEN proposal per item, so
    // scans are idempotent. Accepting a proposal drives a lifecycle markdown
    // transition (ledger event + audit row); the proposal row only records
    // the decision. All amounts INTEGER cents.
    up: `
      CREATE TABLE IF NOT EXISTS markdown_proposals (
        id INTEGER PRIMARY KEY,
        item_id INTEGER NOT NULL REFERENCES items(id),
        consignor_id INTEGER NOT NULL REFERENCES consignors(id),
        reason_code TEXT NOT NULL,
        reasons TEXT NOT NULL,
        bucket TEXT NOT NULL,
        days_on_shelf INTEGER NOT NULL,
        asking_cents INTEGER NOT NULL CHECK (asking_cents >= 0),
        proposed_cents INTEGER NOT NULL CHECK (proposed_cents >= 0 AND proposed_cents <= asking_cents),
        status TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','accepted','declined','stale')),
        created_at TEXT NOT NULL,
        decided_at TEXT,
        decided_by TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_proposals_status ON markdown_proposals(status);
      CREATE UNIQUE INDEX IF NOT EXISTS uq_open_proposal ON markdown_proposals(item_id) WHERE status = 'proposed';
    `,
    down: `
      DROP INDEX IF EXISTS uq_open_proposal;
      DROP INDEX IF EXISTS idx_proposals_status;
      DROP TABLE IF EXISTS markdown_proposals;
    `,
  },
];