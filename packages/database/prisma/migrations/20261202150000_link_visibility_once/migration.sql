-- Engineer and liable-link visibility for staff, a worker, or a super-admin
-- does not depend on the row. Those checks sit beside per-row predicates, so
-- the planner treats the policy as highly selective and repeats the row checks.
-- The same boolean in a scalar subquery is an InitPlan: once per statement.
-- A true result still admits every row. A false result still uses the
-- existing per-row checks. Write policies are unchanged.

SET ROLE sgr_owner;

DROP POLICY IF EXISTS die_select ON public.defect_item_engineers;
CREATE POLICY die_select ON public.defect_item_engineers FOR SELECT TO sgr_app, sgr_worker
  USING (
    (SELECT
      public.sgr_ctx_is_worker()
      OR public.sgr_is_super_admin()
      OR (public.sgr_ctx_verified() AND public.sgr_is_staff())
    )
    OR public.sgr_defect_assigned("defectItemId")
    OR public.sgr_app_visible_object((
      SELECT a."objectId"
      FROM public.defect_items d
      JOIN public.acts a ON a.id = d."actId"
      WHERE d.id = "defectItemId"
    ))
  );

DROP POLICY IF EXISTS dlo_select ON public.defect_item_liable_organizations;
CREATE POLICY dlo_select ON public.defect_item_liable_organizations FOR SELECT TO sgr_app, sgr_worker
  USING (
    (SELECT
      public.sgr_ctx_is_worker()
      OR public.sgr_is_super_admin()
      OR (public.sgr_ctx_verified() AND public.sgr_is_staff())
    )
    OR (
      public.sgr_ctx_verified()
      AND (
        public.sgr_contractor_can_see_defect("defectItemId")
        OR public.sgr_defect_assigned("defectItemId")
      )
    )
  );

RESET ROLE;
