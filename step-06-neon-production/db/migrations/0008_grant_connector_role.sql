-- Allow the table owner to SET ROLE to the connector for tests/diagnostics.
-- The connector role itself remains NOBYPASSRLS.
DO $$
DECLARE
  owner_role text;
BEGIN
  SELECT tableowner INTO owner_role
  FROM pg_tables
  WHERE schemaname = 'public' AND tablename = 'customers'
  LIMIT 1;

  IF owner_role IS NOT NULL AND owner_role <> 'step06_app' THEN
    EXECUTE format('GRANT step06_app TO %I', owner_role);
  END IF;
END
$$;