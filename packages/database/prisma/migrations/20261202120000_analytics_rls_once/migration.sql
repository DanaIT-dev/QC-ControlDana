-- Staff, super-admin, and worker visibility does not depend on the row.
-- A bare call inside a row policy is executed for every scanned row.
-- The same boolean, wrapped in a scalar subquery, is an InitPlan: once per
-- statement. A true result still admits the row. A false result still falls
-- through to the existing per-row checks.
-- Attempt and financial policies stay as they are. Wrapping those predicates
-- made the analytics overview join treat the remaining per-row checks as part
-- of a much larger plan.

SET ROLE sgr_owner;

DROP POLICY IF EXISTS acts_select ON public.acts;
CREATE POLICY acts_select ON public.acts FOR SELECT TO sgr_app, sgr_worker
  USING (
    (SELECT
      public.sgr_ctx_is_worker()
      OR public.sgr_is_super_admin()
      OR (public.sgr_ctx_verified() AND public.sgr_is_staff())
    )
    OR public.sgr_app_visible_object("objectId")
    OR public.sgr_contractor_can_see_act(id)
    OR (
      status = 'NEW'
      AND "createdById" IS NOT NULL
      AND "createdById" = public.sgr_ctx_user_id()
    )
    OR (
      public.sgr_is_responsible()
      AND "createdById" IS NOT NULL
      AND "createdById" = public.sgr_ctx_user_id()
    )
  );

DROP POLICY IF EXISTS defects_select ON public.defect_items;
CREATE POLICY defects_select ON public.defect_items FOR SELECT TO sgr_app, sgr_worker
  USING (
    (SELECT
      public.sgr_ctx_is_worker()
      OR public.sgr_is_super_admin()
      OR (public.sgr_ctx_verified() AND public.sgr_is_staff())
    )
    OR public.sgr_app_visible_object((SELECT a."objectId" FROM public.acts a WHERE a.id = "actId"))
    OR public.sgr_contractor_can_see_defect(id)
    OR EXISTS (
      SELECT 1
      FROM public.acts a
      WHERE a.id = "actId"
        AND a.status = 'NEW'
        AND a."createdById" IS NOT NULL
        AND a."createdById" = public.sgr_ctx_user_id()
    )
    OR EXISTS (
      SELECT 1
      FROM public.acts a
      WHERE a.id = "actId"
        AND public.sgr_is_responsible()
        AND a."createdById" IS NOT NULL
        AND a."createdById" = public.sgr_ctx_user_id()
    )
  );

RESET ROLE;
