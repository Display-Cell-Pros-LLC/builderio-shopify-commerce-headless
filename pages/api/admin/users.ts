import type { NextApiRequest, NextApiResponse } from 'next'
import { collection, getDocs, getDoc, doc, setDoc, deleteDoc, serverTimestamp } from 'firebase/firestore'
import { db as firestoreDb } from '../../../lib/firebase'
import { isAdminEmail, isAdminSession } from '../../../lib/tribal/admin-auth'
import {
  shouldUsePostgres,
  shouldUseFirestore,
  shouldFallbackToFirestore,
} from '../../../lib/db/platform-db'
import {
  getAppUserPg,
  listAppUsersPg,
  updateAppUserRolePg,
  upsertAppUserPg,
} from '../../../lib/db/platform-store'

const ALLOWED_ROLES = ['owner', 'User'] as const

/**
 * Admin User Management API: GET & PATCH/POST /api/admin/users
 * Strictly gated to verified owner accounts via isAdminSession(req).
 * Reproduces firestore.rules server-side: only an existing user whose STORED email
 * is in the owner allowlist may be granted the 'owner' role (never trusts body targetEmail).
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'no-store')

  if (!(await isAdminSession(req))) {
    return res.status(403).json({
      success: false,
      error: 'Forbidden: verified owner access required.',
    })
  }

  if (req.method === 'GET') {
    let pgEmptySuccess = false
    if (shouldUsePostgres()) {
      try {
        const pgUsers = await listAppUsersPg(200)
        if (pgUsers !== null) {
          if (pgUsers.length > 0 || !shouldFallbackToFirestore()) {
            return res.status(200).json({ success: true, users: pgUsers })
          }
          pgEmptySuccess = true
        } else if (!shouldFallbackToFirestore()) {
          return res.status(503).json({ success: false, error: 'Database not configured.' })
        }
      } catch (err: any) {
        console.warn('[api/admin/users] Postgres read fallback:', err?.message)
        if (!shouldFallbackToFirestore()) {
          return res.status(500).json({ success: false, error: 'Failed to load users.' })
        }
      }
    }

    if (shouldFallbackToFirestore() && firestoreDb) {
      try {
        const snap = await getDocs(collection(firestoreDb, 'users'))
        const users = snap.docs.map((d) => {
          const data = d.data() || {}
          const createdAt =
            data.createdAt && typeof data.createdAt.toDate === 'function'
              ? data.createdAt.toDate().toISOString()
              : data.createdAt || null
          return {
            uid: d.id,
            auth0Sub: data.auth0Sub || d.id,
            email: data.email || '',
            role: data.role || 'User',
            createdAt,
          }
        })
        return res.status(200).json({ success: true, users })
      } catch (err: any) {
        if (pgEmptySuccess) {
          return res.status(200).json({ success: true, users: [] })
        }
        console.error('[api/admin/users] Firestore list error:', err?.message)
        return res.status(500).json({ success: false, error: 'Failed to load users.' })
      }
    }

    if (pgEmptySuccess) {
      return res.status(200).json({ success: true, users: [] })
    }
    return res.status(503).json({ success: false, error: 'No user store is available.' })
  }

  if (req.method === 'PATCH' || req.method === 'POST') {
    const { targetUserId, targetEmail, targetRole } = req.body || {}

    if (typeof targetUserId !== 'string' || !targetUserId.trim() || typeof targetRole !== 'string') {
      return res.status(400).json({
        success: false,
        error: 'targetUserId and targetRole are required.',
      })
    }

    if (!ALLOWED_ROLES.includes(targetRole as (typeof ALLOWED_ROLES)[number])) {
      return res.status(400).json({
        success: false,
        error: `Invalid role. Allowed values: ${ALLOWED_ROLES.join(', ')}`,
      })
    }

    const cleanTargetId = targetUserId.trim()
    const targetDocId = cleanTargetId.replace(/[^a-zA-Z0-9_-]/g, '_')

    // Look up the target user's STORED email; never trust targetEmail from req.body for owner promotion.
    let storedEmail: string | null = null
    if (shouldUsePostgres()) {
      try {
        const pgUser = await getAppUserPg(cleanTargetId)
        if (pgUser?.email) storedEmail = pgUser.email.trim().toLowerCase()
      } catch {
        // continue to Firestore lookup if enabled
      }
    }
    if (!storedEmail && shouldUseFirestore() && firestoreDb) {
      try {
        const snap = await getDoc(doc(firestoreDb, 'users', targetDocId))
        if (snap.exists()) {
          const data = snap.data() as Record<string, unknown>
          if (typeof data.email === 'string' && data.email.trim()) {
            storedEmail = data.email.trim().toLowerCase()
          }
        }
      } catch {
        // ignore lookup failure here; owner check fails closed below
      }
    }

    if (targetRole === 'owner' && (!storedEmail || !isAdminEmail(storedEmail))) {
      return res.status(403).json({
        success: false,
        error: 'Forbidden: Owner role can only be assigned to an existing user with an allowlisted owner email.',
      })
    }

    let persistedPg = false
    if (shouldUsePostgres()) {
      try {
        const updated = await updateAppUserRolePg(cleanTargetId, targetRole)
        if (updated) {
          persistedPg = true
        } else if (targetRole !== 'owner' && typeof targetEmail === 'string' && targetEmail.trim()) {
          persistedPg = await upsertAppUserPg({
            auth0Sub: cleanTargetId,
            email: targetEmail.trim().toLowerCase(),
            role: targetRole,
          })
        }
      } catch (err: any) {
        console.warn('[api/admin/users] Postgres role update error:', err?.message)
        if (!shouldUseFirestore()) {
          return res.status(503).json({ success: false, error: 'Failed to update user role.' })
        }
      }
    }

    let persistedFs = false
    if (shouldUseFirestore() && firestoreDb) {
      try {
        await setDoc(
          doc(firestoreDb, 'users', targetDocId),
          {
            role: targetRole,
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        )
        if (targetRole === 'owner' && storedEmail) {
          await setDoc(
            doc(firestoreDb, 'admins', targetDocId),
            {
              uid: targetDocId,
              email: storedEmail,
              createdAt: serverTimestamp(),
            },
            { merge: true }
          )
        } else {
          try {
            await deleteDoc(doc(firestoreDb, 'admins', targetDocId))
          } catch {
            // ignore if doc does not exist
          }
        }
        persistedFs = true
      } catch (err: any) {
        if (!persistedPg) {
          console.error('[api/admin/users] Firestore role update error:', err?.message)
          return res.status(503).json({ success: false, error: 'Failed to update user role.' })
        }
      }
    }

    if (!persistedPg && !persistedFs) {
      return res.status(503).json({ success: false, error: 'Failed to persist user role update.' })
    }

    return res.status(200).json({
      success: true,
      message: `User ${cleanTargetId} role updated to ${targetRole}.`,
    })
  }

  res.setHeader('Allow', 'GET, PATCH, POST')
  return res.status(405).json({ success: false, error: 'Method Not Allowed' })
}
