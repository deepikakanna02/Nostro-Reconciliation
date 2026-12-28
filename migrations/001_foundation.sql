CREATE TABLE users (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE CHECK (email = lower(email)),
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('analyst', 'approver', 'admin')),
  active        BOOLEAN NOT NULL DEFAULT true,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE accounts (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code                TEXT NOT NULL UNIQUE,
  bank                TEXT NOT NULL,
  currency            CHAR(3) NOT NULL,
  -- Largest difference, in minor units, that rule 4 may treat as an unrecorded fee.
  fee_tolerance_minor BIGINT NOT NULL CHECK (fee_tolerance_minor >= 0),
  date_tolerance_days INT NOT NULL DEFAULT 2 CHECK (date_tolerance_days BETWEEN 0 AND 10),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE files (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind        TEXT NOT NULL CHECK (kind IN ('ledger', 'statement')),
  sha256      CHAR(64) NOT NULL UNIQUE,
  filename    TEXT NOT NULL,
  size_bytes  BIGINT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'RECEIVED' CHECK (status IN ('RECEIVED', 'PARSED', 'FAILED')),
  row_count   BIGINT,
  error       TEXT,
  uploaded_by BIGINT NOT NULL REFERENCES users(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  parsed_at   TIMESTAMPTZ
);
CREATE INDEX files_recent ON files (created_at DESC);

-- Both sides of the reconciliation. Amounts are signed minor units (cents, pence, yen):
-- positive is money in, negative is money out.
CREATE TABLE ledger_entries (
  id           BIGINT GENERATED ALWAYS AS IDENTITY,
  account_id   BIGINT NOT NULL REFERENCES accounts(id),
  value_date   DATE NOT NULL,
  reference    TEXT NOT NULL,
  amount_minor BIGINT NOT NULL CHECK (amount_minor <> 0),
  entry_type   TEXT NOT NULL DEFAULT 'PAYMENT' CHECK (entry_type IN ('PAYMENT', 'CORRECTION')),
  file_id      UUID REFERENCES files(id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (id, value_date)
) PARTITION BY RANGE (value_date);

CREATE TABLE statement_lines (
  id           BIGINT GENERATED ALWAYS AS IDENTITY,
  account_id   BIGINT NOT NULL REFERENCES accounts(id),
  value_date   DATE NOT NULL,
  reference    TEXT NOT NULL,
  amount_minor BIGINT NOT NULL CHECK (amount_minor <> 0),
  file_id      UUID NOT NULL REFERENCES files(id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (id, value_date)
) PARTITION BY RANGE (value_date);

CREATE INDEX ledger_account_date ON ledger_entries (account_id, value_date);
CREATE INDEX statement_account_date ON statement_lines (account_id, value_date);

CREATE FUNCTION ensure_partitions(from_date DATE, to_date DATE) RETURNS VOID LANGUAGE plpgsql AS $$
DECLARE m DATE := date_trunc('month', from_date)::date; t TEXT; child TEXT;
BEGIN
  PERFORM pg_advisory_xact_lock(727002);
  WHILE m <= to_date LOOP
    FOREACH t IN ARRAY ARRAY['ledger_entries', 'statement_lines'] LOOP
      child := t || '_' || to_char(m, 'YYYY_MM');
      IF to_regclass(child) IS NULL THEN
        EXECUTE format('CREATE TABLE %I PARTITION OF %I FOR VALUES FROM (%L) TO (%L)',
                       child, t, m, (m + interval '1 month')::date);
      END IF;
    END LOOP;
    m := (m + interval '1 month')::date;
  END LOOP;
END $$;

SELECT ensure_partitions('2026-01-01', (greatest(now(), '2026-12-01') + interval '12 months')::date);

CREATE TABLE audit_log (
  id        BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  actor_id  BIGINT REFERENCES users(id),
  action    TEXT NOT NULL,
  entity    TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  details   JSONB NOT NULL DEFAULT '{}'
);
CREATE INDEX audit_entity ON audit_log (entity, entity_id, id);

-- Financial records and the audit trail can be added to, never changed.
CREATE FUNCTION forbid_change() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END $$;
CREATE TRIGGER ledger_append_only BEFORE UPDATE OR DELETE ON ledger_entries FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER statement_append_only BEFORE UPDATE OR DELETE ON statement_lines FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER audit_append_only BEFORE UPDATE OR DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- How far each side of an account has been loaded.
CREATE TABLE coverage (
  account_id   BIGINT NOT NULL REFERENCES accounts(id),
  kind         TEXT NOT NULL CHECK (kind IN ('ledger', 'statement')),
  through_date DATE NOT NULL,
  PRIMARY KEY (account_id, kind)
);

-- Transactional outbox: events are saved with the change that caused them, then relayed to the queue.
CREATE TABLE outbox (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  queue      TEXT NOT NULL,
  payload    JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at    TIMESTAMPTZ
);
CREATE INDEX outbox_unsent ON outbox (id) WHERE sent_at IS NULL;
