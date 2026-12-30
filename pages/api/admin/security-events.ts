import type { NextApiRequest, NextApiResponse } from 'next'
import { collection, query, orderBy, limit as fsLimit, getDocs } from 'firebase/firestore'
import { db as firestoreDb } from '../../../lib/firebase'
import { isAdminSession } from '../../../lib/tribal/admin-auth'
import {
  shouldUsePostgres,
  shouldFallbackToFirestore,
} from '../../../lib/db/platform-db'
import { listSecurityEventsPg } from '../../../lib/db/platform-store'

/**
 * Admin Security Events API: GET /api/admin/security-events
 * Strictly gated to verified owner accounts via isAdminSession(req).
 * Returns the latest 50 security events ordered newest first.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'no-store')

  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET')
    return res.status(405).json({ success: false, error: 'Method Not Allowed' })
  }

  if (!(await isAdminSession(req))) {
    return res.status(403).json({
      success: false,
      error: 'Forbidden: verified owner access required.',
    })
  }

  const rawLimit = Number(req.query?.limit)
  const maxEvents = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.floor(rawLimit), 100) : 50

  let pgEmptySuccess = false
  if (shouldUsePostgres()) {
    try {
      const pgEvents = await listSecurityEventsPg(maxEvents)
      if (pgEvents !== null) {
        if (pgEvents.length > 0 || !shouldFallbackToFirestore()) {
          return res.status(200).json({ success: true, events: pgEvents })
        }
        pgEmptySuccess = true
      } else if (!shouldFallbackToFirestore()) {
        return res.status(503).json({ success: false, error: 'Database not configured.' })
      }
    } catch (err: any) {
      console.warn('[api/admin/security-events] Postgres read fallback:', err?.message)
      if (!shouldFallbackToFirestore()) {
        return res.status(500).json({ success: false, error: 'Failed to load security events.' })
      }
    }
  }

  if (shouldFallbackToFirestore() && firestoreDb) {
    try {
      const q = query(
        collection(firestoreDb, 'security_events'),
        orderBy('timestamp', 'desc'),
        fsLimit(maxEvents)
      )
      const snap = await getDocs(q)
      const events = snap.docs.map((d) => ({
        id: d.id,
        ...d.data(),
      }))
      return res.status(200).json({ success: true, events })
    } catch (err: any) {
      if (pgEmptySuccess) {
        return res.status(200).json({ success: true, events: [] })
      }
      console.error('[api/admin/security-events] Firestore read error:', err?.message)
      return res.status(500).json({ success: false, error: 'Failed to load security events.' })
    }
  }

  if (pgEmptySuccess) {
    return res.status(200).json({ success: true, events: [] })
  }
  return res.status(503).json({ success: false, error: 'No security events store is available.' })
}
