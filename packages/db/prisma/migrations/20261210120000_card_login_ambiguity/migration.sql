-- Card bill payments pair only on a bank login with a single card (docs/architecture.md). A
-- member who cannot see another member's private card would count one card and decide
-- differently, so the decision comes from all of the workspace's cards. Only the ids of logins
-- with more than one card leave this function, never an account, its owner or its balance.
-- Logins are already visible to every member of the workspace ("Connection" policy).
--
-- Accepted aggregate exception to the private-account rule: a member may infer that a login
-- they see has another card (a shared bill becomes "payment not confirmed"), never which card,
-- whose, or anything in it.
--
-- Hardened as a SECURITY DEFINER function: every name is schema-qualified and the search path
-- holds only the system catalog, so no object another role creates can be picked up.
CREATE FUNCTION public.app_ambiguous_card_logins() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT a."connectionId" FROM public."Account" a
    WHERE a."workspaceId" = public.app_workspace_id()
      AND a.type = 'CREDIT_CARD'::public."AccountType"
      AND a."connectionId" IS NOT NULL
    GROUP BY a."connectionId"
    HAVING count(*) > 1
  $$;

REVOKE ALL ON FUNCTION public.app_ambiguous_card_logins() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_ambiguous_card_logins() TO facilitu_app;
