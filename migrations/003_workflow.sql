CREATE TABLE fixes (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  break_id    BIGINT NOT NULL REFERENCES breaks(id),
  kind        TEXT NOT NULL CHECK (kind IN ('POST_ENTRY', 'ACCEPT_MATCH', 'QUERY_BANK')),
  -- What the maker saw. If the break changes afterwards, the approval must not go through.
  diff_minor  BIGINT NOT NULL,
  gl_account  TEXT,
  narrative   TEXT NOT NULL,
  note        TEXT,
  state       TEXT NOT NULL DEFAULT 'PROPOSED' CHECK (state IN ('PROPOSED', 'APPROVED', 'REJECTED', 'VOID')),
  proposed_by BIGINT NOT NULL REFERENCES users(id),
  proposed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_by  BIGINT REFERENCES users(id),
  decided_at  TIMESTAMPTZ,
  reason      TEXT,
  CONSTRAINT maker_is_not_checker CHECK (decided_by IS NULL OR decided_by <> proposed_by),
  CHECK (state NOT IN ('APPROVED', 'REJECTED') OR decided_by IS NOT NULL),
  CHECK ((kind = 'POST_ENTRY') = (gl_account IS NOT NULL))
);
-- At most one fix waiting for a decision per break, however many people click at once.
CREATE UNIQUE INDEX one_pending_fix ON fixes (break_id) WHERE state = 'PROPOSED';
CREATE INDEX fixes_queue ON fixes (state, id);

-- Double entry: every correction has a nostro leg and an equal and opposite contra leg.
CREATE TABLE postings (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  fix_id       BIGINT NOT NULL REFERENCES fixes(id),
  gl_account   TEXT NOT NULL,
  amount_minor BIGINT NOT NULL CHECK (amount_minor <> 0),
  currency     CHAR(3) NOT NULL,
  ledger_id    BIGINT, -- set on the nostro leg
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (fix_id, gl_account)
);
CREATE TRIGGER postings_append_only BEFORE UPDATE OR DELETE ON postings FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- Checked at commit, once both legs are in.
CREATE FUNCTION postings_balance() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT sum(amount_minor) <> 0 OR count(DISTINCT currency) <> 1 FROM postings WHERE fix_id = NEW.fix_id) THEN
    RAISE EXCEPTION 'postings for fix % do not balance', NEW.fix_id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER postings_must_balance AFTER INSERT ON postings
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION postings_balance();

CREATE TABLE alerts (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind       TEXT NOT NULL CHECK (kind IN ('BREAK_NEAR_DEADLINE', 'JOB_FAILED')),
  subject    TEXT NOT NULL,
  message    TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (kind, subject)
);
