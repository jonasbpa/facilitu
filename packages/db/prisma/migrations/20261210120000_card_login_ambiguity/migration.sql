-- Card bill payments pair only on a bank login with a single card (docs/architecture.md). A
-- member who cannot see another member's private card would count one card and decide
-- differently, so the decision comes from all of the workspace's cards. Only the ids of logins
-- with more than one card leave this function, never an account or its owner. Logins are
-- already visible to every member of the workspace ("Connection" policy).
CREATE FUNCTION app_ambiguous_card_logins() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT "connectionId" FROM "Account"
    WHERE "workspaceId" = app_workspace_id()
      AND type = 'CREDIT_CARD'
      AND "connectionId" IS NOT NULL
    GROUP BY "connectionId"
    HAVING count(*) > 1
  $$;

REVOKE ALL ON FUNCTION app_ambiguous_card_logins() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_ambiguous_card_logins() TO facilitu_app;
