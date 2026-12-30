import {
  pgTable,
  text,
  boolean,
  integer,
  jsonb,
  timestamp,
  serial,
  index,
} from 'drizzle-orm/pg-core'

/**
 * Platform schema migrating Firestore collections to Neon Postgres.
 * Additive-only tables — safe to deploy alongside existing Drizzle tables.
 */

export const repairRequests = pgTable(
  'repair_requests',
  {
    rmsNumber: text('rms_number').primaryKey(),
    status: text('status').notNull().default('kit_requested'),
    claimedBySub: text('claimed_by_sub').notNull().default('guest'),
    customerEmail: text('customer_email').notNull(),
    itemDetails: jsonb('item_details').notNull(),
    shippingKit: jsonb('shipping_kit').notNull(),
    sopChecklist: jsonb('sop_checklist').notNull(),
    termsAcceptance: jsonb('terms_acceptance').notNull(),
    estimatedCost: jsonb('estimated_cost').notNull(),
    estimatedCompletionDate: text('estimated_completion_date'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({
    emailIdx: index('repair_requests_email_idx').on(t.customerEmail),
    statusIdx: index('repair_requests_status_idx').on(t.status),
    claimedBySubIdx: index('repair_requests_claimed_by_sub_idx').on(t.claimedBySub),
  })
)

export const appUsers = pgTable(
  'app_users',
  {
    auth0Sub: text('auth0_sub').primaryKey(),
    email: text('email').notNull().unique(),
    role: text('role').notNull().default('User'), // 'owner' | 'User' (owner strictly allowlisted)
    name: text('name'),
    phoneNumber: text('phone_number'),
    emailVerified: boolean('email_verified').notNull().default(false),
    loginsCount: integer('logins_count').notNull().default(0),
    metadata: jsonb('metadata'),
    personaInquiryId: text('persona_inquiry_id'),
    personaStatus: text('persona_status'),
    tribalVerified: boolean('tribal_verified'),
    tribalNation: text('tribal_nation'),
    tribalMaskedId: text('tribal_masked_id'),
    tribalVerifiedAt: text('tribal_verified_at'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({
    emailIdx: index('app_users_email_idx').on(t.email),
    roleIdx: index('app_users_role_idx').on(t.role),
  })
)

export const platformAdminSettings = pgTable('admin_settings', {
  key: text('key').primaryKey(), // e.g. 'slack_notifications'
  value: jsonb('value').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
})

export const securityEvents = pgTable(
  'security_events',
  {
    id: serial('id').primaryKey(),
    type: text('type').notNull(), // RATE_LIMIT_EXCEEDED | CORS_VIOLATION | UNAUTHORIZED_ACCESS
    severity: text('severity').notNull(), // low | medium | high
    path: text('path').notNull(),
    clientIp: text('client_ip'),
    userAgent: text('user_agent'),
  externalId: text('external_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({
    createdAtIdx: index('security_events_created_at_idx').on(t.createdAt),
  })
)

export const webhookEvents = pgTable('webhook_events', {
  eventKey: text('event_key').primaryKey(),
  source: text('source').notNull(),
  userId: text('user_id'),
  processedAt: timestamp('processed_at', { withTimezone: true }).defaultNow().notNull(),
})

export const platformAuditLogs = pgTable(
  'audit_logs',
  {
    id: text('id').primaryKey(),
    eventType: text('event_type').notNull(),
    userId: text('user_id').notNull(),
    email: text('email'),
    personaInquiryId: text('persona_inquiry_id'),
    source: text('source'),
    actorSub: text('actor_sub'),
    action: text('action'),
    idempotencyKey: text('idempotency_key'),
    metadata: jsonb('metadata'),
    timestamp: timestamp('timestamp', { withTimezone: true }).defaultNow().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({
    createdAtIdx: index('audit_logs_created_at_idx').on(t.createdAt),
  })
)
