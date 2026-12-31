-- Additive-only, idempotent migration for Firebase -> Neon Postgres platform tables.
-- Safe to run multiple times; contains no DROP or destructive statements.

CREATE TABLE IF NOT EXISTS "repair_requests" (
  "rms_number" text PRIMARY KEY NOT NULL,
  "status" text NOT NULL DEFAULT 'kit_requested',
  "claimed_by_sub" text NOT NULL DEFAULT 'guest',
  "customer_email" text NOT NULL,
  "item_details" jsonb NOT NULL,
  "shipping_kit" jsonb NOT NULL,
  "sop_checklist" jsonb NOT NULL,
  "terms_acceptance" jsonb NOT NULL,
  "estimated_cost" jsonb NOT NULL,
  "estimated_completion_date" text,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "repair_requests_email_idx" ON "repair_requests" ("customer_email");
CREATE INDEX IF NOT EXISTS "repair_requests_status_idx" ON "repair_requests" ("status");
CREATE INDEX IF NOT EXISTS "repair_requests_claimed_by_sub_idx" ON "repair_requests" ("claimed_by_sub");

CREATE TABLE IF NOT EXISTS "app_users" (
  "auth0_sub" text PRIMARY KEY NOT NULL,
  "email" text NOT NULL UNIQUE,
  "role" text NOT NULL DEFAULT 'User',
  "name" text,
  "phone_number" text,
  "email_verified" boolean NOT NULL DEFAULT false,
  "logins_count" integer NOT NULL DEFAULT 0,
  "metadata" jsonb,
  "persona_inquiry_id" text,
  "persona_status" text,
  "tribal_verified" boolean,
  "tribal_nation" text,
  "tribal_masked_id" text,
  "tribal_verified_at" text,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "app_users_email_idx" ON "app_users" ("email");
CREATE INDEX IF NOT EXISTS "app_users_role_idx" ON "app_users" ("role");

CREATE TABLE IF NOT EXISTS "admin_settings" (
  "key" text PRIMARY KEY NOT NULL,
  "value" jsonb NOT NULL,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "security_events" (
  "id" serial PRIMARY KEY NOT NULL,
  "type" text NOT NULL,
  "severity" text NOT NULL,
  "path" text NOT NULL,
  "client_ip" text,
  "user_agent" text,
  "external_id" text,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);

ALTER TABLE "security_events" ADD COLUMN IF NOT EXISTS "external_id" text;

CREATE INDEX IF NOT EXISTS "security_events_created_at_idx" ON "security_events" ("created_at");
CREATE UNIQUE INDEX IF NOT EXISTS "security_events_external_id_uidx" ON "security_events" ("external_id") WHERE "external_id" IS NOT NULL;

CREATE TABLE IF NOT EXISTS "webhook_events" (
  "event_key" text PRIMARY KEY NOT NULL,
  "source" text NOT NULL,
  "user_id" text,
  "processed_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "audit_logs" (
  "id" text PRIMARY KEY NOT NULL,
  "event_type" text NOT NULL,
  "user_id" text NOT NULL,
  "email" text,
  "persona_inquiry_id" text,
  "source" text,
  "actor_sub" text,
  "action" text,
  "idempotency_key" text,
  "metadata" jsonb,
  "timestamp" timestamp with time zone NOT NULL DEFAULT now(),
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);

ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "source" text;
ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "actor_sub" text;
ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "action" text;
ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "idempotency_key" text;
ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "metadata" jsonb;

CREATE INDEX IF NOT EXISTS "audit_logs_created_at_idx" ON "audit_logs" ("created_at");
