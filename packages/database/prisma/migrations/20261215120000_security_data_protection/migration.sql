-- Expand-only storage for optional field encryption, optional TOTP, and
-- attachment ciphertext metadata. Plaintext columns and object keys stay.
-- No backfill. Runtime roles do not receive the sensitive-field table.

SET ROLE sgr_owner;

ALTER TABLE public.attachments
  ADD COLUMN "contentEncryption" text;

CREATE TABLE public.user_sensitive_fields (
  "userId" uuid PRIMARY KEY,
  "phoneCipher" text,
  "birthDateCipher" text,
  "sourceVersion" integer NOT NULL,
  "kekId" text NOT NULL,
  "updatedAt" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT user_sensitive_fields_user_fkey
    FOREIGN KEY ("userId") REFERENCES public.users(id) ON DELETE CASCADE
);

CREATE TABLE public.user_mfa (
  "userId" uuid PRIMARY KEY,
  "secretCipher" text NOT NULL,
  "kekId" text NOT NULL,
  "confirmedAt" timestamptz,
  "disabledAt" timestamptz,
  "lastAcceptedStep" integer,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT user_mfa_user_fkey
    FOREIGN KEY ("userId") REFERENCES public.users(id) ON DELETE CASCADE
);

CREATE TABLE public.user_recovery_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "userId" uuid NOT NULL,
  "codeHash" text NOT NULL,
  "usedAt" timestamptz,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT user_recovery_codes_user_fkey
    FOREIGN KEY ("userId") REFERENCES public.users(id) ON DELETE CASCADE
);

CREATE INDEX user_recovery_codes_user_used_idx
  ON public.user_recovery_codes ("userId", "usedAt");

ALTER TABLE public.user_sensitive_fields ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_sensitive_fields FORCE ROW LEVEL SECURITY;
ALTER TABLE public.user_mfa ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_mfa FORCE ROW LEVEL SECURITY;
ALTER TABLE public.user_recovery_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_recovery_codes FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.user_sensitive_fields FROM PUBLIC, sgr_app, sgr_auth, sgr_worker;
REVOKE ALL ON TABLE public.user_mfa FROM PUBLIC, sgr_app, sgr_auth, sgr_worker;
REVOKE ALL ON TABLE public.user_recovery_codes FROM PUBLIC, sgr_app, sgr_auth, sgr_worker;

GRANT SELECT, INSERT, UPDATE ON TABLE public.user_mfa TO sgr_auth;
GRANT SELECT, INSERT, UPDATE ON TABLE public.user_recovery_codes TO sgr_auth;

CREATE POLICY user_mfa_auth_select ON public.user_mfa
  FOR SELECT TO sgr_auth
  USING (true);
CREATE POLICY user_mfa_auth_insert ON public.user_mfa
  FOR INSERT TO sgr_auth
  WITH CHECK (true);
CREATE POLICY user_mfa_auth_update ON public.user_mfa
  FOR UPDATE TO sgr_auth
  USING (true) WITH CHECK (true);

CREATE POLICY user_recovery_auth_select ON public.user_recovery_codes
  FOR SELECT TO sgr_auth
  USING (true);
CREATE POLICY user_recovery_auth_insert ON public.user_recovery_codes
  FOR INSERT TO sgr_auth
  WITH CHECK (true);
CREATE POLICY user_recovery_auth_update ON public.user_recovery_codes
  FOR UPDATE TO sgr_auth
  USING (true) WITH CHECK (true);

RESET ROLE;
