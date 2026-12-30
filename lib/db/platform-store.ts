import { desc, eq, sql } from 'drizzle-orm'
import { randomBytes, randomUUID } from 'node:crypto'
import { getPlatformDb } from './platform-db'
import {
  repairRequests,
  appUsers,
  platformAdminSettings,
  securityEvents,
  webhookEvents,
  platformAuditLogs,
} from './schema/platform'

export interface RepairRequestRecord {
  rmsNumber: string
  status: string
  claimedByUid?: string
  claimedBySub?: string
  customerEmail?: string
  itemDetails: object
  shippingKit: object
  sopChecklist: object
  termsAcceptance: object
  estimatedCost: object
  estimatedCompletionDate?: string | null
  createdAt?: string | Date
  updatedAt?: string | Date
}

export interface AppUserRecord {
  auth0Sub: string
  uid: string
  email: string
  role: string
  name?: string | null
  phoneNumber?: string | null
  emailVerified?: boolean
  loginsCount?: number
  metadata?: Record<string, unknown> | null
  personaInquiryId?: string | null
  personaStatus?: string | null
  tribalVerified?: boolean | null
  tribalNation?: string | null
  tribalMaskedId?: string | null
  tribalVerifiedAt?: string | null
  createdAt?: string
  updatedAt?: string
}

export interface SecurityEventRecord {
  id: string
  type: 'RATE_LIMIT_EXCEEDED' | 'CORS_VIOLATION' | 'UNAUTHORIZED_ACCESS' | string
  severity: 'low' | 'medium' | 'high' | string
  path: string
  clientIp: string
  userAgent?: string
  timestamp: string
}

function toIsoDate(value: Date | string | null | undefined): string {
  if (!value) return new Date().toISOString()
  if (value instanceof Date) return value.toISOString()
  return String(value)
}

/**
 * Generates a hard-to-guess server-side RMS tracking number (48 bits of CSPRNG entropy)
 * compatible with RMS_PATTERN (/^[A-Z0-9-]{4,40}$/) and customer lookup.
 */
export function generateRmsNumber(): string {
  return `DCP-RMS-${randomBytes(6).toString('hex').toUpperCase()}`
}

/**
 * Public create path: strictly INSERT-ONLY with server-generated IDs and collision retry.
 * Never overwrites an existing repair request.
 */
export async function createRepairRequestPg(
  record: Omit<RepairRequestRecord, 'rmsNumber'>,
  options?: { generateId?: () => string; maxRetries?: number }
): Promise<{ saved: boolean; rmsNumber?: string; collisionExhausted?: boolean }> {
  const pg = getPlatformDb()
  if (!pg) return { saved: false }

  const shippingKit = (record.shippingKit || {}) as Record<string, unknown>
  const customerEmail = (
    record.customerEmail ||
    (typeof shippingKit.email === 'string' ? shippingKit.email : '')
  )
    .trim()
    .toLowerCase()
  const claimedBySub = record.claimedBySub || record.claimedByUid || 'guest'
  const now = new Date()
  const generateId = options?.generateId || generateRmsNumber
  const maxRetries = Math.max(1, options?.maxRetries ?? 5)

  for (let attempt = 0; attempt < maxRetries; attempt++) {
    const candidateRms = generateId()
    const inserted = await pg
      .insert(repairRequests)
      .values({
        rmsNumber: candidateRms,
        status: record.status || 'kit_requested',
        claimedBySub,
        customerEmail,
        itemDetails: record.itemDetails || {},
        shippingKit,
        sopChecklist: record.sopChecklist || {},
        termsAcceptance: record.termsAcceptance || {},
        estimatedCost: record.estimatedCost || {},
        estimatedCompletionDate: record.estimatedCompletionDate ?? null,
        createdAt: record.createdAt ? new Date(record.createdAt) : now,
        updatedAt: record.updatedAt ? new Date(record.updatedAt) : now,
      })
      .onConflictDoNothing({ target: repairRequests.rmsNumber })
      .returning({ rmsNumber: repairRequests.rmsNumber })

    if (inserted.length > 0) {
      return { saved: true, rmsNumber: inserted[0].rmsNumber }
    }
  }

  return { saved: false, collisionExhausted: true }
}

/**
 * Backfill-only upsert for Firestore -> Neon migration.
 * Never overwrites an existing Neon row whose updated_at is newer or equal.
 */
export async function upsertRepairRequestBackfillPg(
  record: RepairRequestRecord
): Promise<'inserted' | 'updated' | 'skipped_newer' | 'not_configured'> {
  const pg = getPlatformDb()
  if (!pg) return 'not_configured'

  const shippingKit = (record.shippingKit || {}) as Record<string, unknown>
  const customerEmail = (
    record.customerEmail ||
    (typeof shippingKit.email === 'string' ? shippingKit.email : '')
  )
    .trim()
    .toLowerCase()
  const claimedBySub = record.claimedBySub || record.claimedByUid || 'guest'
  const now = new Date()
  const createdAt = record.createdAt ? new Date(record.createdAt) : now
  const updatedAt = record.updatedAt ? new Date(record.updatedAt) : now

  const existing = await pg
    .select({ rmsNumber: repairRequests.rmsNumber })
    .from(repairRequests)
    .where(eq(repairRequests.rmsNumber, record.rmsNumber))
    .limit(1)
  const existed = existing.length > 0

  const rows = await pg
    .insert(repairRequests)
    .values({
      rmsNumber: record.rmsNumber,
      status: record.status || 'kit_requested',
      claimedBySub,
      customerEmail,
      itemDetails: record.itemDetails || {},
      shippingKit,
      sopChecklist: record.sopChecklist || {},
      termsAcceptance: record.termsAcceptance || {},
      estimatedCost: record.estimatedCost || {},
      estimatedCompletionDate: record.estimatedCompletionDate ?? null,
      createdAt,
      updatedAt,
    })
    .onConflictDoUpdate({
      target: repairRequests.rmsNumber,
      set: {
        status: record.status || 'kit_requested',
        claimedBySub,
        customerEmail,
        itemDetails: record.itemDetails || {},
        shippingKit,
        sopChecklist: record.sopChecklist || {},
        termsAcceptance: record.termsAcceptance || {},
        estimatedCost: record.estimatedCost || {},
        estimatedCompletionDate: record.estimatedCompletionDate ?? null,
        updatedAt,
      },
      setWhere: sql`${repairRequests.updatedAt} < EXCLUDED.updated_at`,
    })
    .returning({ rmsNumber: repairRequests.rmsNumber })

  if (rows.length === 0) return 'skipped_newer'
  return existed ? 'updated' : 'inserted'
}

export async function getRepairRequestPg(rmsNumber: string): Promise<Record<string, unknown> | null> {
  const pg = getPlatformDb()
  if (!pg) return null

  const rows = await pg
    .select()
    .from(repairRequests)
    .where(eq(repairRequests.rmsNumber, rmsNumber))
    .limit(1)

  const row = rows[0]
  if (!row) return null

  return {
    rmsNumber: row.rmsNumber,
    status: row.status,
    claimedByUid: row.claimedBySub,
    claimedBySub: row.claimedBySub,
    email: row.customerEmail,
    customerEmail: row.customerEmail,
    itemDetails: row.itemDetails,
    shippingKit: row.shippingKit,
    sopChecklist: row.sopChecklist,
    termsAcceptance: row.termsAcceptance,
    estimatedCost: row.estimatedCost,
    estimatedCompletion: row.estimatedCompletionDate ?? undefined,
    estimatedCompletionDate: row.estimatedCompletionDate ?? undefined,
    createdAt: toIsoDate(row.createdAt),
    updatedAt: toIsoDate(row.updatedAt),
  }
}

export async function updateRepairRequestStatusPg(
  rmsNumber: string,
  newStatus: string,
  estimatedCompletionDate?: string | null
): Promise<{
  found: boolean
  oldStatus?: string
  customerEmail?: string
  deviceModel?: string
  estimatedCompletionDate?: string | null
}> {
  const pg = getPlatformDb()
  if (!pg) return { found: false }

  const existing = await pg
    .select()
    .from(repairRequests)
    .where(eq(repairRequests.rmsNumber, rmsNumber))
    .limit(1)

  const row = existing[0]
  if (!row) return { found: false }

  const nextEstimated =
    estimatedCompletionDate !== undefined ? estimatedCompletionDate : row.estimatedCompletionDate

  await pg
    .update(repairRequests)
    .set({
      status: newStatus,
      estimatedCompletionDate: nextEstimated,
      updatedAt: new Date(),
    })
    .where(eq(repairRequests.rmsNumber, rmsNumber))

  const item = (row.itemDetails || {}) as Record<string, unknown>
  const deviceModel = [item.deviceBrand, item.deviceModel]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .join(' ')

  return {
    found: true,
    oldStatus: row.status,
    customerEmail: row.customerEmail,
    deviceModel: deviceModel || 'DisplayCell Device',
    estimatedCompletionDate: nextEstimated,
  }
}

export async function getAppUserPg(auth0Sub: string): Promise<AppUserRecord | null> {
  const pg = getPlatformDb()
  if (!pg) return null

  const rows = await pg.select().from(appUsers).where(eq(appUsers.auth0Sub, auth0Sub)).limit(1)
  const row = rows[0]
  if (!row) return null

  return {
    auth0Sub: row.auth0Sub,
    uid: row.auth0Sub,
    email: row.email,
    role: row.role,
    name: row.name,
    phoneNumber: row.phoneNumber,
    emailVerified: row.emailVerified,
    loginsCount: row.loginsCount,
    metadata: (row.metadata as Record<string, unknown> | null) ?? null,
    personaInquiryId: row.personaInquiryId,
    personaStatus: row.personaStatus,
    tribalVerified: row.tribalVerified,
    tribalNation: row.tribalNation,
    tribalMaskedId: row.tribalMaskedId,
    tribalVerifiedAt: row.tribalVerifiedAt,
    createdAt: toIsoDate(row.createdAt),
    updatedAt: toIsoDate(row.updatedAt),
  }
}

export async function upsertAppUserPg(input: {
  auth0Sub: string
  email: string
  role?: string
  name?: string | null
  phoneNumber?: string | null
  emailVerified?: boolean
  loginsCount?: number
  metadata?: Record<string, unknown> | null
  personaInquiryId?: string | null
  personaStatus?: string | null
  tribalVerified?: boolean | null
  tribalNation?: string | null
  tribalMaskedId?: string | null
  tribalVerifiedAt?: string | null
}): Promise<boolean> {
  const pg = getPlatformDb()
  if (!pg) return false

  const now = new Date()
  const normalizedEmail = input.email.trim().toLowerCase()

  const updateSet: Record<string, unknown> = {
    email: normalizedEmail,
    updatedAt: now,
  }
  if (input.role !== undefined) updateSet.role = input.role
  if (input.name !== undefined) updateSet.name = input.name
  if (input.phoneNumber !== undefined) updateSet.phoneNumber = input.phoneNumber
  if (input.emailVerified !== undefined) updateSet.emailVerified = input.emailVerified
  if (input.loginsCount !== undefined) updateSet.loginsCount = input.loginsCount
  if (input.metadata !== undefined) updateSet.metadata = input.metadata
  if (input.personaInquiryId !== undefined) updateSet.personaInquiryId = input.personaInquiryId
  if (input.personaStatus !== undefined) updateSet.personaStatus = input.personaStatus
  if (input.tribalVerified !== undefined) updateSet.tribalVerified = input.tribalVerified
  if (input.tribalNation !== undefined) updateSet.tribalNation = input.tribalNation
  if (input.tribalMaskedId !== undefined) updateSet.tribalMaskedId = input.tribalMaskedId
  if (input.tribalVerifiedAt !== undefined) updateSet.tribalVerifiedAt = input.tribalVerifiedAt

  await pg
    .insert(appUsers)
    .values({
      auth0Sub: input.auth0Sub,
      email: normalizedEmail,
      role: input.role ?? 'User',
      name: input.name ?? null,
      phoneNumber: input.phoneNumber ?? null,
      emailVerified: input.emailVerified ?? false,
      loginsCount: input.loginsCount ?? 0,
      metadata: input.metadata ?? null,
      personaInquiryId: input.personaInquiryId ?? null,
      personaStatus: input.personaStatus ?? null,
      tribalVerified: input.tribalVerified ?? null,
      tribalNation: input.tribalNation ?? null,
      tribalMaskedId: input.tribalMaskedId ?? null,
      tribalVerifiedAt: input.tribalVerifiedAt ?? null,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: appUsers.auth0Sub,
      set: updateSet,
    })

  return true
}

export async function updateAppUserRolePg(auth0Sub: string, role: string): Promise<boolean> {
  const pg = getPlatformDb()
  if (!pg) return false

  const updated = await pg
    .update(appUsers)
    .set({ role, updatedAt: new Date() })
    .where(eq(appUsers.auth0Sub, auth0Sub))
    .returning({ auth0Sub: appUsers.auth0Sub })

  return updated.length > 0
}

export async function listAppUsersPg(limit = 200): Promise<AppUserRecord[] | null> {
  const pg = getPlatformDb()
  if (!pg) return null

  const rows = await pg
    .select()
    .from(appUsers)
    .orderBy(desc(appUsers.createdAt))
    .limit(limit)

  return rows.map((row) => ({
    auth0Sub: row.auth0Sub,
    uid: row.auth0Sub,
    email: row.email,
    role: row.role,
    name: row.name,
    phoneNumber: row.phoneNumber,
    emailVerified: row.emailVerified,
    loginsCount: row.loginsCount,
    personaInquiryId: row.personaInquiryId,
    personaStatus: row.personaStatus,
    tribalVerified: row.tribalVerified,
    tribalNation: row.tribalNation,
    tribalMaskedId: row.tribalMaskedId,
    tribalVerifiedAt: row.tribalVerifiedAt,
    createdAt: toIsoDate(row.createdAt),
    updatedAt: toIsoDate(row.updatedAt),
  }))
}

export async function getAdminSettingPg(key: string): Promise<Record<string, unknown> | null> {
  const pg = getPlatformDb()
  if (!pg) return null

  const rows = await pg
    .select()
    .from(platformAdminSettings)
    .where(eq(platformAdminSettings.key, key))
    .limit(1)

  const row = rows[0]
  if (!row) return null

  return {
    ...((row.value as Record<string, unknown>) || {}),
    updatedAt: toIsoDate(row.updatedAt),
  }
}

export async function upsertAdminSettingPg(
  key: string,
  value: Record<string, unknown>
): Promise<boolean> {
  const pg = getPlatformDb()
  if (!pg) return false

  const now = new Date()
  await pg
    .insert(platformAdminSettings)
    .values({
      key,
      value,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: platformAdminSettings.key,
      set: {
        value,
        updatedAt: now,
      },
    })

  return true
}

export async function listSecurityEventsPg(limit = 50): Promise<SecurityEventRecord[] | null> {
  const pg = getPlatformDb()
  if (!pg) return null

  const rows = await pg
    .select()
    .from(securityEvents)
    .orderBy(desc(securityEvents.createdAt))
    .limit(limit)

  return rows.map((row) => ({
    id: String(row.id),
    type: row.type,
    severity: row.severity,
    path: row.path,
    clientIp: row.clientIp || 'unknown',
    userAgent: row.userAgent || undefined,
    timestamp: toIsoDate(row.createdAt),
  }))
}

export async function recordSecurityEventPg(input: {
  type: string
  severity: string
  path: string
  clientIp?: string | null
  userAgent?: string | null
  externalId?: string | null
}): Promise<boolean> {
  const pg = getPlatformDb()
  if (!pg) return false

  const query = pg.insert(securityEvents).values({
    type: input.type,
    severity: input.severity,
    path: input.path,
    clientIp: input.clientIp ?? null,
    userAgent: input.userAgent ?? null,
    externalId: input.externalId ?? null,
  })
  if (input.externalId) {
    await query.onConflictDoNothing()
  } else {
    await query
  }
  return true
}

export async function hasWebhookEventPg(eventKey: string): Promise<boolean | null> {
  const pg = getPlatformDb()
  if (!pg) return null

  const rows = await pg
    .select({ eventKey: webhookEvents.eventKey })
    .from(webhookEvents)
    .where(eq(webhookEvents.eventKey, eventKey))
    .limit(1)

  return rows.length > 0
}

export async function recordWebhookEventPg(input: {
  eventKey: string
  source: string
  userId?: string | null
}): Promise<boolean> {
  const pg = getPlatformDb()
  if (!pg) return false

  await pg
    .insert(webhookEvents)
    .values({
      eventKey: input.eventKey,
      source: input.source,
      userId: input.userId ?? null,
      processedAt: new Date(),
    })
    .onConflictDoNothing()

  return true
}

export async function appendAuditLogPg(input: {
  id?: string
  eventType: string
  userId: string
  email?: string | null
  personaInquiryId?: string | null
  source?: string | null
  actorSub?: string | null
  action?: string | null
  idempotencyKey?: string | null
  metadata?: Record<string, unknown> | null
  timestamp?: string | Date
}): Promise<boolean> {
  const pg = getPlatformDb()
  if (!pg) return false

  const now = new Date()
  await pg
    .insert(platformAuditLogs)
    .values({
      id: input.id || randomUUID(),
      eventType: input.eventType,
      userId: input.userId,
      email: input.email ?? null,
      personaInquiryId: input.personaInquiryId ?? null,
      source: input.source ?? null,
      actorSub: input.actorSub ?? null,
      action: input.action ?? input.eventType,
      idempotencyKey: input.idempotencyKey ?? null,
      metadata: input.metadata ?? null,
      timestamp: input.timestamp ? new Date(input.timestamp) : now,
      createdAt: now,
    })
    .onConflictDoNothing()

  return true
}
