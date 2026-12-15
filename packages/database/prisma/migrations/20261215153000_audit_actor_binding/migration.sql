-- Bind audit authorship to the verified request context.
-- Historical rows are not rewritten. Application roles lose direct INSERT.

SET ROLE sgr_owner;

CREATE OR REPLACE FUNCTION sgr_insert_audit_log(
  p_actor_user_id uuid,
  p_actor_name text,
  p_action text,
  p_entity_type text,
  p_entity_id text,
  p_parent_entity_type text,
  p_parent_entity_id text,
  p_old_value jsonb,
  p_new_value jsonb,
  p_reason text,
  p_source public."AuditSource",
  p_occurred_at timestamptz,
  p_ip_address text,
  p_request_id text
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  new_id uuid;
  trusted_actor uuid;
  trusted_name text;
  maintenance boolean;
BEGIN
  -- current_user is the function owner inside SECURITY DEFINER.
  -- session_user is the login role, which is a member of a NOLOGIN group.
  maintenance := pg_has_role(session_user, 'sgr_owner', 'member');

  IF maintenance THEN
    trusted_actor := p_actor_user_id;
    trusted_name := p_actor_name;
  ELSIF public.sgr_ctx_user_id() IS NOT NULL THEN
    trusted_actor := public.sgr_ctx_user_id();
    SELECT u."fullName" INTO trusted_name
    FROM public.users u
    WHERE u.id = trusted_actor;
    IF trusted_name IS NULL THEN
      RAISE EXCEPTION 'audit actor requires verified context' USING ERRCODE = '42501';
    END IF;
  ELSIF public.sgr_ctx_is_worker() OR pg_has_role(session_user, 'sgr_worker', 'member') THEN
    IF p_source IS DISTINCT FROM 'SYSTEM'::public."AuditSource" THEN
      RAISE EXCEPTION 'worker audit must be a system event' USING ERRCODE = '42501';
    END IF;
    trusted_actor := NULL;
    trusted_name := NULL;
  ELSIF pg_has_role(session_user, 'sgr_auth', 'member') AND p_actor_user_id IS NULL THEN
    trusted_actor := NULL;
    trusted_name := NULL;
  ELSE
    RAISE EXCEPTION 'audit actor requires verified context' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.audit_logs (
    id,
    "actorUserId",
    "actorName",
    action,
    "entityType",
    "entityId",
    "parentEntityType",
    "parentEntityId",
    "oldValue",
    "newValue",
    reason,
    source,
    "occurredAt",
    "ipAddress",
    "requestId"
  ) VALUES (
    gen_random_uuid(),
    trusted_actor,
    trusted_name,
    p_action,
    p_entity_type,
    p_entity_id,
    p_parent_entity_type,
    p_parent_entity_id,
    p_old_value,
    p_new_value,
    p_reason,
    p_source,
    clock_timestamp(),
    p_ip_address,
    p_request_id
  )
  RETURNING id INTO new_id;
  RETURN new_id;
END;
$$;

REVOKE ALL ON FUNCTION sgr_insert_audit_log(
  uuid, text, text, text, text, text, text, jsonb, jsonb, text, public."AuditSource", timestamptz, text, text
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sgr_insert_audit_log(
  uuid, text, text, text, text, text, text, jsonb, jsonb, text, public."AuditSource", timestamptz, text, text
) TO sgr_app, sgr_auth, sgr_worker;

REVOKE INSERT ON TABLE public.audit_logs FROM sgr_app, sgr_auth, sgr_worker;
GRANT EXECUTE ON FUNCTION sgr_set_request_context(text) TO sgr_auth;
GRANT EXECUTE ON FUNCTION sgr_clear_request_context() TO sgr_auth;

RESET ROLE;
