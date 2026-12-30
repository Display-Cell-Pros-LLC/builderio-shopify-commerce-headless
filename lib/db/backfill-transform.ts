import { isAdminEmail } from '../tribal/owner-allowlist.ts'
import type { RepairRequestRecord } from './platform-store.ts'

export interface FirestoreExportSnapshot {
  repair_requests?: Record<string, Record<string, unknown>>
  users?: Record<string, Record<string, unknown>>
  auth0_users?: Record<string, Record<string, unknown>>
  admin_settings?: Record<string, Record<string, unknown>>
  security_events?: Record<string, Record<string, unknown>>
  webhook_events?: Record<string, Record<string, unknown>>
  audit_logs?: Record<string, Record<string, unknown>>
}

export interface BackfillPlan {
  repairRequests: RepairRequestRecord[]
  appUsers: Array<{
    auth0Sub: string
    email: string
    role: string
    name: string | null
    phoneNumber: string | null
    emailVerified: boolean
    loginsCount: number
    metadata: Record<string, unknown> | null
    personaInquiryId: string | null
    personaStatus: string | null
    tribalVerified: boolean | null
    tribalNation: string | null
    tribalMaskedId: string | null
    tribalVerifiedAt: string | null
  }>
  adminSettings: Array<{ key: string; value: Record<string, unknown> }>
  securityEvents: Array<{
    externalId: string
    type: string
    severity: string
    path: string
    clientIp: string | null
    userAgent: string | null
  }>
  webhookEvents: Array<{ eventKey: string; source: string; userId: string | null }>
  auditLogs: Array<{
    id: string
    eventType: string
    userId: string
    email: string | null
    personaInquiryId: string | null
    source: string | null
    actorSub: string | null
    action: string | null
    idempotencyKey: string | null
    metadata: Record<string, unknown> | null
    timestamp: string
  }>
  skipped: Array<{ collection: string; docId: string; reason: string }>
}

export function coerceTimestampToIso(value: unknown): string {
  if (typeof value === 'string' && !Number.isNaN(Date.parse(value))) {
    return new Date(value).toISOString()
  }
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>
    const secs =
      typeof obj._seconds === 'number'
        ? obj._seconds
        : typeof obj.seconds === 'number'
          ? obj.seconds
          : null
    if (secs !== null) {
      return new Date(secs * 1000).toISOString()
    }
  }
  return new Date().toISOString()
}

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

/**
 * Pure, deterministic, idempotent transform from a Firestore JSON export snapshot
 * to normalized Neon Postgres rows. Reproduces firestore.rules owner-allowlist
 * protections so no non-allowlisted email can be promoted to 'owner'.
 */
export function buildBackfillPlan(snapshot: FirestoreExportSnapshot): BackfillPlan {
  const skipped: BackfillPlan['skipped'] = []

  // 1. repair_requests
  const repairRequests: RepairRequestRecord[] = []
  for (const [docId, raw] of Object.entries(snapshot.repair_requests || {})) {
    const d = asObject(raw)
    const rmsNumber = (asString(d.rmsNumber) || docId).toUpperCase()
    const shippingKit = asObject(d.shippingKit)
    const contact = asObject(d.contact)
    const customerEmail = (
      asString(shippingKit.email) ||
      asString(d.customerEmail) ||
      asString(d.email) ||
      asString(contact.email) ||
      ''
    ).toLowerCase()

    if (!rmsNumber || !customerEmail) {
      skipped.push({
        collection: 'repair_requests',
        docId,
        reason: 'missing rmsNumber or customerEmail',
      })
      continue
    }

    const claimedBySub = asString(d.claimedBySub) || asString(d.claimedByUid) || 'guest'
    repairRequests.push({
      rmsNumber,
      status: asString(d.status) || 'kit_requested',
      claimedBySub,
      claimedByUid: claimedBySub,
      customerEmail,
      itemDetails: asObject(d.itemDetails),
      shippingKit: Object.keys(shippingKit).length > 0 ? shippingKit : { email: customerEmail },
      sopChecklist: asObject(d.sopChecklist),
      termsAcceptance: asObject(d.termsAcceptance),
      estimatedCost: asObject(d.estimatedCost),
      estimatedCompletionDate: asString(d.estimatedCompletionDate) || asString(d.estimatedCompletion),
      createdAt: coerceTimestampToIso(d.createdAt),
      updatedAt: coerceTimestampToIso(d.updatedAt),
    })
  }

  // 2. users + auth0_users folded into app_users (deduped by email/auth0Sub)
  const usersByKey = new Map<string, BackfillPlan['appUsers'][number]>()

  for (const [docId, raw] of Object.entries(snapshot.users || {})) {
    const d = asObject(raw)
    const email = asString(d.email)?.toLowerCase()
    const auth0Sub = asString(d.auth0Sub) || asString(d.uid) || docId
    if (!email || !auth0Sub) {
      skipped.push({ collection: 'users', docId, reason: 'missing email or uid' })
      continue
    }
    const rawRole = asString(d.role) || 'User'
    const safeRole = rawRole === 'owner' && isAdminEmail(email) ? 'owner' : 'User'

    usersByKey.set(email, {
      auth0Sub,
      email,
      role: safeRole,
      name: asString(d.name),
      phoneNumber: asString(d.phoneNumber),
      emailVerified: d.emailVerified === true,
      loginsCount: typeof d.loginsCount === 'number' ? d.loginsCount : 0,
      metadata: d.metadata ? asObject(d.metadata) : null,
      personaInquiryId: asString(d.personaInquiryId),
      personaStatus: asString(d.personaStatus) || asString(d.verificationStatus),
      tribalVerified: typeof d.tribalVerified === 'boolean' ? d.tribalVerified : null,
      tribalNation: asString(d.tribalNation),
      tribalMaskedId: asString(d.tribalMaskedId),
      tribalVerifiedAt: asString(d.tribalVerifiedAt),
    })
  }

  for (const [docId, raw] of Object.entries(snapshot.auth0_users || {})) {
    const d = asObject(raw)
    const email = asString(d.email)?.toLowerCase()
    const auth0Sub = asString(d.userId) || docId
    if (!email || !auth0Sub) {
      skipped.push({ collection: 'auth0_users', docId, reason: 'missing email or userId' })
      continue
    }
    const existing = usersByKey.get(email)
    const safeRole =
      existing?.role === 'owner' && isAdminEmail(email)
        ? 'owner'
        : isAdminEmail(email) && d.emailVerified === true
          ? 'owner'
          : 'User'

    usersByKey.set(email, {
      auth0Sub,
      email,
      role: safeRole,
      name: asString(d.name) ?? existing?.name ?? null,
      phoneNumber: asString(d.phoneNumber) ?? existing?.phoneNumber ?? null,
      emailVerified: d.emailVerified === true || existing?.emailVerified === true,
      loginsCount:
        typeof d.loginsCount === 'number' ? d.loginsCount : (existing?.loginsCount ?? 0),
      metadata: d.metadata ? asObject(d.metadata) : (existing?.metadata ?? null),
      personaInquiryId: asString(d.personaInquiryId) ?? existing?.personaInquiryId ?? null,
      personaStatus:
        asString(d.verificationStatus) ?? asString(d.personaStatus) ?? existing?.personaStatus ?? null,
      tribalVerified: existing?.tribalVerified ?? null,
      tribalNation: existing?.tribalNation ?? null,
      tribalMaskedId: existing?.tribalMaskedId ?? null,
      tribalVerifiedAt: existing?.tribalVerifiedAt ?? null,
    })
  }

  const appUsers = [...usersByKey.values()]

  // 3. admin_settings
  const adminSettings: BackfillPlan['adminSettings'] = []
  for (const [docId, raw] of Object.entries(snapshot.admin_settings || {})) {
    const d = asObject(raw)
    adminSettings.push({ key: docId, value: d })
  }

  // 4. security_events
  const securityEvents: BackfillPlan['securityEvents'] = []
  for (const [docId, raw] of Object.entries(snapshot.security_events || {})) {
    const d = asObject(raw)
    const type = asString(d.type)
    const path = asString(d.path)
    const severity = asString(d.severity)
    if (!type || !path || !severity) {
      skipped.push({ collection: 'security_events', docId, reason: 'missing type, path, or severity' })
      continue
    }
    securityEvents.push({
      externalId: docId,
      type,
      severity,
      path,
      clientIp: asString(d.clientIp),
      userAgent: asString(d.userAgent),
    })
  }

  // 5. webhook_events
  const webhookEvents: BackfillPlan['webhookEvents'] = []
  for (const [docId, raw] of Object.entries(snapshot.webhook_events || {})) {
    const d = asObject(raw)
    const source = asString(d.source) || 'unknown'
    webhookEvents.push({
      eventKey: docId,
      source,
      userId: asString(d.userId),
    })
  }

  // 6. audit_logs
  const auditLogs: BackfillPlan['auditLogs'] = []
  for (const [docId, raw] of Object.entries(snapshot.audit_logs || {})) {
    const d = asObject(raw)
    const eventType = asString(d.eventType)
    const userId = asString(d.userId) || 'system'
    if (!eventType) {
      skipped.push({ collection: 'audit_logs', docId, reason: 'missing eventType' })
      continue
    }
    auditLogs.push({
      id: docId,
      eventType,
      userId,
      email: asString(d.email)?.toLowerCase() ?? null,
      personaInquiryId: asString(d.personaInquiryId),
      source: asString(d.source) || 'firestore-backfill',
      actorSub: asString(d.actorSub) || userId,
      action: asString(d.action) || eventType,
      idempotencyKey: asString(d.idempotencyKey),
      metadata: d.metadata ? asObject(d.metadata) : null,
      timestamp: coerceTimestampToIso(d.timestamp || d.createdAt),
    })
  }

  return {
    repairRequests,
    appUsers,
    adminSettings,
    securityEvents,
    webhookEvents,
    auditLogs,
    skipped,
  }
}
