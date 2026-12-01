-- The first assignment of an official number is allowed.
-- A later change of the number, form, year, or sequence is still rejected.
-- A draft that never received a number may be cancelled.
-- Room search folds case without relying on the database locale and treats
-- LIKE metacharacters as ordinary text.

CREATE OR REPLACE FUNCTION public.prevent_act_official_number_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF OLD."officialNumber" IS NULL
     AND OLD."year" IS NULL
     AND OLD."sequence" IS NULL
     AND NEW."officialNumber" IS NOT NULL
     AND NEW."year" IS NOT NULL
     AND NEW."sequence" IS NOT NULL THEN
    RETURN NEW;
  END IF;

  IF NEW."officialNumber" IS DISTINCT FROM OLD."officialNumber"
     OR NEW."formCode" IS DISTINCT FROM OLD."formCode"
     OR NEW."year" IS DISTINCT FROM OLD."year"
     OR NEW."sequence" IS DISTINCT FROM OLD."sequence" THEN
    RAISE EXCEPTION 'Act official number and form identity cannot be changed after creation';
  END IF;
  RETURN NEW;
END;
$$;

SET ROLE sgr_owner;

ALTER TABLE public.acts DROP CONSTRAINT acts_imported_number_presence;

ALTER TABLE public.acts ADD CONSTRAINT acts_imported_number_presence CHECK (
  "officialNumber" IS NOT NULL
  OR "importBatchId" IS NOT NULL
  OR status IN ('NEW', 'CANCELLED')
);

CREATE OR REPLACE FUNCTION public.sgr_fold_search_text(value text)
RETURNS text
LANGUAGE sql
IMMUTABLE
STRICT
PARALLEL SAFE
SET search_path = pg_catalog, public
AS $$
  SELECT lower(
    translate(
      replace(replace(btrim(value), 'ё', 'е'), 'Ё', 'е'),
      'АБВГДЕЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯABCDEFGHIJKLMNOPQRSTUVWXYZ',
      'абвгдежзийклмнопрстуфхцчшщъыьэюяabcdefghijklmnopqrstuvwxyz'
    )
  );
$$;

CREATE OR REPLACE FUNCTION public.sgr_like_contains(value text)
RETURNS text
LANGUAGE sql
IMMUTABLE
STRICT
PARALLEL SAFE
SET search_path = pg_catalog, public
AS $$
  SELECT CASE
    WHEN btrim(value) = '' THEN NULL
    ELSE '%' || replace(
      replace(
        replace(public.sgr_fold_search_text(value), '\', '\\'),
        '%',
        '\%'
      ),
      '_',
      '\_'
    ) || '%'
  END;
$$;

REVOKE ALL ON FUNCTION public.sgr_fold_search_text(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.sgr_like_contains(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.sgr_fold_search_text(text) TO sgr_app, sgr_worker;
GRANT EXECUTE ON FUNCTION public.sgr_like_contains(text) TO sgr_app, sgr_worker;

RESET ROLE;
