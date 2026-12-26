-- Tiny smoke-test migration: proves the runner applies SQL and records it.
CREATE TABLE app_metadata (
  key text PRIMARY KEY,
  value text NOT NULL
);

INSERT INTO app_metadata (key, value)
VALUES ('runner_smoke_test', 'ok');
