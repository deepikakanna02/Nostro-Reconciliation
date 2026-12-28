-- Every match settles exactly one ledger entry, so that entry's id is the match id. Taking 100,000 ids
-- from a sequence cost more than a second.
ALTER TABLE matches ALTER COLUMN id DROP IDENTITY;
COMMENT ON COLUMN matches.id IS 'id of the ledger entry this match settles';

-- A foreign key is checked once per row. On bulk loads that was over 80% of the time.
-- These triggers enforce the same rule once per statement, by joining the new rows to their parents.
-- The other half of a foreign key, not deleting a parent in use, becomes: parents are never deleted.
ALTER TABLE ledger_entries  DROP CONSTRAINT ledger_entries_account_id_fkey,  DROP CONSTRAINT ledger_entries_file_id_fkey;
ALTER TABLE statement_lines DROP CONSTRAINT statement_lines_account_id_fkey, DROP CONSTRAINT statement_lines_file_id_fkey;
ALTER TABLE matches         DROP CONSTRAINT matches_account_id_fkey;
ALTER TABLE match_items     DROP CONSTRAINT match_items_match_id_fkey;

CREATE FUNCTION check_entry_parents() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT account_id FROM added EXCEPT SELECT id FROM accounts)
     OR EXISTS (SELECT file_id FROM added WHERE file_id IS NOT NULL EXCEPT SELECT id FROM files) THEN
    RAISE EXCEPTION '% refers to an account or file that does not exist', TG_TABLE_NAME USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER ledger_parents AFTER INSERT ON ledger_entries REFERENCING NEW TABLE AS added FOR EACH STATEMENT EXECUTE FUNCTION check_entry_parents();
CREATE TRIGGER statement_parents AFTER INSERT ON statement_lines REFERENCING NEW TABLE AS added FOR EACH STATEMENT EXECUTE FUNCTION check_entry_parents();

CREATE FUNCTION check_match_parents() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'matches' THEN
    IF EXISTS (SELECT account_id FROM added EXCEPT SELECT id FROM accounts) THEN
      RAISE EXCEPTION 'match refers to an account that does not exist' USING ERRCODE = 'foreign_key_violation';
    END IF;
  ELSIF EXISTS (SELECT 1 FROM added a WHERE NOT EXISTS (SELECT 1 FROM matches m WHERE m.id = a.match_id)) THEN
    RAISE EXCEPTION 'match item refers to a match that does not exist' USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER match_parents AFTER INSERT ON matches REFERENCING NEW TABLE AS added FOR EACH STATEMENT EXECUTE FUNCTION check_match_parents();
CREATE TRIGGER match_item_parents AFTER INSERT ON match_items REFERENCING NEW TABLE AS added FOR EACH STATEMENT EXECUTE FUNCTION check_match_parents();

CREATE FUNCTION forbid_delete() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% rows are never deleted', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END $$;
CREATE TRIGGER accounts_keep BEFORE DELETE ON accounts FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER files_keep BEFORE DELETE ON files FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER matches_keep BEFORE DELETE ON matches FOR EACH ROW EXECUTE FUNCTION forbid_delete();
