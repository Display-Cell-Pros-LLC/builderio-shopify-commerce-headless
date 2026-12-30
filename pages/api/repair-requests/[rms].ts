import type { NextApiRequest, NextApiResponse } from 'next'
import { doc, getDoc, setDoc, serverTimestamp } from 'firebase/firestore'
import { createRateLimiter } from '../../../lib/api-security'
import { db } from '../../../lib/firebase'
import { toSafeSummary } from '../../../lib/repair-lookup'
import { isAdminSession } from '../../../lib/tribal/admin-auth'
import {
  shouldUsePostgres,
  shouldUseFirestore,
  shouldFallbackToFirestore,
} from '../../../lib/db/platform-db'
import {
  getRepairRequestPg,
  updateRepairRequestStatusPg,
} from '../../../lib/db/platform-store'
import { sendRepairStatusUpdateEmail } from '../../../lib/repair-status-email'

// Status by RMS number only. Returns the customer-safe summary (no passcode,
// IMEI, address, phone or email) and never any demo data.
const rateLimiter = createRateLimiter({ maxRequests: 10, windowMs: 60_000 })
const RMS_PATTERN = /^[A-Z0-9-]{4,40}$/
const NOT_FOUND = { success: false, error: 'No repair matched that Repair Request ID.' }
const ALLOWED_STATUSES = new Set([
  'kit_requested',
  'kit_dispatched',
  'inbound_transit',
  'bench_triage',
  'qc_calibration',
  'outbound_delivery',
  'completed',
  'cancelled',
])

function getClientKey(req: NextApiRequest): string {
  const forwarded = req.headers['x-forwarded-for']
  const address = Array.isArray(forwarded) ? forwarded[0] : forwarded
  return address?.split(',')[0]?.trim() || req.socket.remoteAddress || 'unknown'
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'no-store')

  if (req.method === 'PATCH') {
    if (!(await isAdminSession(req))) {
      return res.status(403).json({ success: false, error: 'Forbidden: verified owner access required.' })
    }

    const rms = typeof req.query.rms === 'string' ? req.query.rms.trim().toUpperCase() : ''
    if (!RMS_PATTERN.test(rms)) return res.status(404).json(NOT_FOUND)

    const { status, estimatedCompletionDate } = req.body || {}
    if (typeof status !== 'string' || !ALLOWED_STATUSES.has(status)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid repair status.',
      })
    }

    const cleanEstimated =
      typeof estimatedCompletionDate === 'string'
        ? estimatedCompletionDate.trim().slice(0, 64)
        : estimatedCompletionDate === null
          ? null
          : undefined

    let savedPg = false
    let savedFs = false
    let pgErrored = false
    let fsErrored = false
    let oldStatus: string | undefined
    let customerEmail: string | undefined
    let deviceModel: string | undefined

    if (shouldUsePostgres()) {
      try {
        const pgResult = await updateRepairRequestStatusPg(rms, status, cleanEstimated)
        if (pgResult.found) {
          savedPg = true
          oldStatus = pgResult.oldStatus
          customerEmail = pgResult.customerEmail
          deviceModel = pgResult.deviceModel
        }
      } catch (err: any) {
        pgErrored = true
        console.warn('[api/repair-requests/[rms]] Postgres PATCH warning:', err?.message)
        if (!shouldUseFirestore()) {
          return res.status(503).json({ success: false, error: 'Failed to update repair status.' })
        }
      }
    }

    if (shouldUseFirestore() && db) {
      try {
        const ref = doc(db, 'repair_requests', rms)
        const snap = await getDoc(ref)
        if (snap.exists()) {
          const prev = snap.data() as Record<string, any>
          await setDoc(
            ref,
            {
              status,
              ...(cleanEstimated !== undefined ? { estimatedCompletionDate: cleanEstimated } : {}),
              updatedAt: serverTimestamp(),
            },
            { merge: true }
          )
          // Mark saved ONLY after setDoc actually succeeds.
          savedFs = true
          oldStatus = oldStatus ?? prev.status
          customerEmail = customerEmail ?? prev.shippingKit?.email ?? prev.customerEmail ?? prev.email
          deviceModel =
            deviceModel ??
            [prev.itemDetails?.deviceBrand, prev.itemDetails?.deviceModel].filter(Boolean).join(' ')
        }
      } catch (err: any) {
        fsErrored = true
        if (!savedPg) {
          console.warn('[api/repair-requests/[rms]] Firestore PATCH warning:', err?.message)
        }
      }
    }

    // Never report success or send email if neither store actually saved the status update.
    if (!savedPg && !savedFs) {
      if (pgErrored || fsErrored) {
        return res.status(503).json({ success: false, error: 'Failed to persist repair status update.' })
      }
      return res.status(404).json(NOT_FOUND)
    }

    const emailResult = customerEmail
      ? await sendRepairStatusUpdateEmail({
          rmsNumber: rms,
          customerEmail,
          deviceModel,
          oldStatus,
          newStatus: status,
          estimatedCompletionDate: cleanEstimated ?? undefined,
        })
      : { sent: false, skippedReason: 'missing_customer_email' }

    return res.status(200).json({
      success: true,
      rmsNumber: rms,
      status,
      emailNotification: emailResult,
    })
  }

  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET, PATCH')
    return res.status(405).json({ success: false, error: 'Method Not Allowed' })
  }

  const limit = rateLimiter.check(getClientKey(req))
  if (!limit.allowed) {
    res.setHeader('Retry-After', String(limit.retryAfterSeconds))
    return res.status(429).json({ success: false, error: 'Too many requests' })
  }

  const rms = typeof req.query.rms === 'string' ? req.query.rms.trim().toUpperCase() : ''
  if (!RMS_PATTERN.test(rms)) return res.status(404).json(NOT_FOUND)

  if (shouldUsePostgres()) {
    try {
      const pgRecord = await getRepairRequestPg(rms)
      if (pgRecord) {
        return res.status(200).json({ success: true, record: toSafeSummary(rms, pgRecord) })
      }
    } catch {
      // fall through to Firestore fallback when enabled
    }
  }

  if (shouldFallbackToFirestore() && db) {
    try {
      const snap = await getDoc(doc(db, 'repair_requests', rms))
      if (snap.exists()) {
        return res.status(200).json({ success: true, record: toSafeSummary(rms, snap.data() as Record<string, unknown>) })
      }
    } catch {
      // fall through to not-found
    }
  }
  return res.status(404).json(NOT_FOUND)
}
