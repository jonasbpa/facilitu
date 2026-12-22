CREATE TABLE "InstanceSettings" (
    "id" INTEGER NOT NULL DEFAULT 1 PRIMARY KEY CHECK ("id" = 1),
    "ownerUserId" UUID UNIQUE REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    "pluggy" TEXT,
    "resend" TEXT,
    "autoUpdate" BOOLEAN NOT NULL DEFAULT true,
    "updateTime" TEXT NOT NULL DEFAULT '03:00' CHECK ("updateTime" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
    "updateRequest" TIMESTAMP(3),
    "updaterSeenAt" TIMESTAMP(3),
    "reconcileAt" TIMESTAMP(3),
    "updaterStatus" JSONB
);

INSERT INTO "InstanceSettings" ("id") VALUES (1);

CREATE TABLE "InstanceEvent" (
    "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    "actorId" UUID,
    "type" TEXT NOT NULL CHECK ("type" IN ('update','backup','sync','webhook','notification','admin')),
    "result" TEXT NOT NULL CHECK ("result" IN ('started','succeeded','failed','blocked')),
    "code" TEXT NOT NULL CHECK ("code" ~ '^[a-z0-9_]{1,50}$'),
    "fromVersion" TEXT,
    "toVersion" TEXT,
    "trigger" TEXT CHECK ("trigger" IN ('manual','automatic')),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX "InstanceEvent_createdAt_idx" ON "InstanceEvent" ("createdAt");
REVOKE ALL ON "InstanceSettings", "InstanceEvent" FROM facilitu_app;

CREATE FUNCTION trim_instance_events() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM "InstanceEvent" WHERE "createdAt" < now() - interval '30 days';
  DELETE FROM "InstanceEvent" WHERE id IN (
    SELECT id FROM "InstanceEvent" ORDER BY "createdAt" DESC, id DESC OFFSET 2000
  );
  RETURN NULL;
END;
$$;

CREATE TRIGGER instance_event_retention AFTER INSERT ON "InstanceEvent"
FOR EACH STATEMENT EXECUTE FUNCTION trim_instance_events();
