-- The previous function walked every support row in PL/pgSQL and probed the
-- caller's temp scope once per row. A large insight with no early hit held the
-- overview statement until statement_timeout. One EXISTS is the same answer:
-- true when any visible support defect is in the current scope.
-- The body stays PL/pgSQL so creation does not require the per-session temp table.

SET ROLE sgr_owner;

CREATE OR REPLACE FUNCTION public.sgr_insight_intersects_scope(target_insight uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog, public
AS $$
BEGIN
  RETURN EXISTS (
    SELECT 1
    FROM public.analytics_insight_defects link
    JOIN pg_temp.analytics_scope_defects scope_row
      ON scope_row.id = link."defectItemId"
    WHERE link."insightId" = target_insight
  );
END;
$$;

REVOKE ALL ON FUNCTION public.sgr_insight_intersects_scope(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.sgr_insight_intersects_scope(uuid) TO sgr_app;
ALTER FUNCTION public.sgr_insight_intersects_scope(uuid) OWNER TO sgr_owner;

RESET ROLE;
