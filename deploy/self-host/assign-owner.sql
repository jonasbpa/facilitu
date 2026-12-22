\set ON_ERROR_STOP on
BEGIN;
WITH assigned AS (
  UPDATE "InstanceSettings"
  SET "ownerUserId" = (SELECT id FROM "User" WHERE lower(email) = lower(:'owner_email'))
  WHERE id = 1 AND "ownerUserId" IS NULL
    AND EXISTS (SELECT 1 FROM "User" WHERE lower(email) = lower(:'owner_email'))
  RETURNING "ownerUserId"
), audit AS (
  INSERT INTO "InstanceEvent" ("actorId", type, result, code)
  SELECT "ownerUserId", 'admin', 'succeeded', 'owner_assigned' FROM assigned
  RETURNING id
)
SELECT EXISTS (SELECT FROM audit) AS assigned \gset
\if :assigned
COMMIT;
\echo 'Instance owner assigned.'
\else
ROLLBACK;
DO $$ BEGIN RAISE EXCEPTION 'Owner assignment needs an existing account and an instance without an owner'; END $$;
\endif
