import type { NextApiRequest, NextApiResponse } from 'next'
import { db } from '../../../lib/firebase'
import { doc, getDoc, setDoc, serverTimestamp } from 'firebase/firestore'
import {
  isAdminEmail,
  auth0SessionResolver,
  firebaseBearerResolver,
} from '../../../lib/tribal/admin-auth'
import {
  shouldUsePostgres,
  shouldUseFirestore,
} from '../../../lib/db/platform-db'
import {
  getAppUserPg,
  upsertAppUserPg,
  updateAppUserRolePg,
} from '../../../lib/db/platform-store'

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'no-store')

  try {
    // 1. Cryptographically resolve session (never trust x-user-email / x-admin-email headers)
    const auth0User = await auth0SessionResolver(req)
    const currentUser = auth0User || (await firebaseBearerResolver(req))

    if (!currentUser || !currentUser.email || currentUser.email_verified !== true) {
      return res.status(200).json({
        authenticated: false,
        role: null,
        user: null,
      })
    }

    const email = currentUser.email.trim().toLowerCase()
    const sub = currentUser.sub || `auth0|${email}`
    const docId = sub.replace(/[^a-zA-Z0-9_-]/g, '_')
    const ownerAllowed = isAdminEmail(email)

    // Handle GET: Retrieve or bootstrap role strictly against allowlist
    if (req.method === 'GET') {
      const resolvedRole = ownerAllowed ? 'owner' : 'User'

      if (shouldUsePostgres()) {
        try {
          const existing = await getAppUserPg(sub)
          if (!existing || existing.role !== resolvedRole || existing.email !== email) {
            await upsertAppUserPg({
              auth0Sub: sub,
              email,
              role: resolvedRole,
              emailVerified: true,
            })
          }
        } catch (pgErr: any) {
          console.warn('[api/auth/role] Postgres sync warning:', pgErr?.message)
        }
      }

      if (shouldUseFirestore() && db) {
        try {
          const userDocRef = doc(db, 'users', docId)
          const snap = await getDoc(userDocRef)

          if (snap.exists()) {
            if (ownerAllowed) {
              try {
                await setDoc(doc(db, 'admins', docId), { uid: docId, email, syncedAt: serverTimestamp() }, { merge: true })
              } catch {
                // Ignore if client SDK rule restricts server write
              }
            }
          } else {
            await setDoc(userDocRef, {
              uid: docId,
              auth0Sub: sub,
              email,
              role: resolvedRole,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            })

            if (ownerAllowed) {
              try {
                await setDoc(doc(db, 'admins', docId), { uid: docId, email, bootstrappedAt: serverTimestamp() }, { merge: true })
              } catch {
                // Ignore if client SDK rule restricts server write
              }
            }
          }
        } catch (dbErr: any) {
          console.error('[api/auth/role] Firestore error:', dbErr)
        }
      }

      return res.status(200).json({
        authenticated: true,
        role: resolvedRole,
        docId,
        user: {
          sub,
          email,
          email_verified: true,
        },
      })
    }

    // Handle POST: Update user role (Strictly requires verified allowlisted owner)
    if (req.method === 'POST') {
      if (!ownerAllowed) {
        return res.status(403).json({ error: 'Forbidden: Verified owner access required to modify roles.' })
      }

      const { targetUserId, targetRole, targetEmail } = req.body || {}

      if (!targetUserId || !targetRole) {
        return res.status(400).json({ error: 'targetUserId and targetRole are required.' })
      }

      const ALLOWED_ROLES = ['owner', 'User']
      if (!ALLOWED_ROLES.includes(targetRole)) {
        return res.status(400).json({ error: `Invalid role. Allowed values: ${ALLOWED_ROLES.join(', ')}` })
      }

      const cleanTargetId = String(targetUserId).trim()
      const targetDocId = cleanTargetId.replace(/[^a-zA-Z0-9_-]/g, '_')

      // Verify stored email from DB; never trust body targetEmail for owner elevation.
      let storedEmail: string | null = null
      if (shouldUsePostgres()) {
        try {
          const pgUser = await getAppUserPg(cleanTargetId)
          if (pgUser?.email) storedEmail = pgUser.email.trim().toLowerCase()
        } catch {
          // continue to Firestore lookup if enabled
        }
      }
      if (!storedEmail && shouldUseFirestore() && db) {
        try {
          const snap = await getDoc(doc(db, 'users', targetDocId))
          if (snap.exists()) {
            const data = snap.data() as Record<string, unknown>
            if (typeof data.email === 'string' && data.email.trim()) {
              storedEmail = data.email.trim().toLowerCase()
            }
          }
        } catch {
          // fail closed below
        }
      }

      if (targetRole === 'owner' && (!storedEmail || !isAdminEmail(storedEmail))) {
        return res.status(403).json({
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
        } catch (pgErr: any) {
          console.warn('[api/auth/role] Postgres POST warning:', pgErr?.message)
          if (!shouldUseFirestore()) {
            return res.status(503).json({ error: 'Failed to update user role.' })
          }
        }
      }

      let persistedFs = false
      if (shouldUseFirestore() && db) {
        try {
          const targetDocRef = doc(db, 'users', targetDocId)

          await setDoc(
            targetDocRef,
            {
              role: targetRole,
              updatedAt: serverTimestamp(),
            },
            { merge: true }
          )
          persistedFs = true
        } catch (fsErr: any) {
          if (!persistedPg) {
            return res.status(503).json({ error: 'Failed to update user role.' })
          }
        }
      }

      if (!persistedPg && !persistedFs) {
        return res.status(503).json({ error: 'Failed to persist user role update.' })
      }

      return res.status(200).json({
        success: true,
        message: `User ${cleanTargetId} role updated to ${targetRole}.`,
      })
    }

    res.setHeader('Allow', ['GET', 'POST'])
    return res.status(405).json({ error: `Method ${req.method} not allowed` })
  } catch (err: any) {
    console.error('[api/auth/role] Unhandled exception:', err)
    return res.status(500).json({ error: err?.message || 'Internal server error' })
  }
}
