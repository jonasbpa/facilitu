\set ON_ERROR_STOP on
BEGIN;
WITH assigned AS (
  UPDATE "InstanceSettings"
  SET "ownerUserId" = :'owner_id'::uuid
  WHERE id = 1 AND "ownerUserId" IS NULL
    AND EXISTS (SELECT 1 FROM "User" WHERE id = :'owner_id'::uuid)
  RETURNING "ownerUserId"
), audit AS (
  INSERT INTO "InstanceEvent" ("actorId", type, result, code)
  SELECT "ownerUserId", 'admin', 'succeeded', 'owner_assigned' FROM assigned
  RETURNING id
)
SELECT EXISTS (SELECT FROM audit) AS assigned \gset
\if :assigned
COMMIT;
\else
ROLLBACK;
DO $$ BEGIN RAISE EXCEPTION 'Owner assignment requires an existing account and an unassigned instance'; END $$;
\endif
