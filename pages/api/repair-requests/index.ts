import type { NextApiRequest, NextApiResponse } from 'next'
import { doc, setDoc, serverTimestamp } from 'firebase/firestore'
import { db } from '../../../lib/firebase'
import { buildTermsAcceptance, type MailInTermsAcceptance } from '../../../lib/pricing/mail-in-policy'
import { checkRateLimit } from '../../../lib/tribal/ratelimit.ts'
import { auth0SessionResolver } from '../../../lib/tribal/admin-auth'
import { shouldUsePostgres, shouldUseFirestore } from '../../../lib/db/platform-db'
import { createRepairRequestPg, generateRmsNumber } from '../../../lib/db/platform-store'

export interface MailInRepairPayload {
  /** Ignored on public create; the server always generates a fresh RMS ID. */
  rmsNumber?: string
  /** Ignored on public create; derived from verified Auth0 session or 'guest'. */
  claimedByUid?: string
  /** Ignored on public create; derived from verified Auth0 session or 'guest'. */
  claimedBySub?: string
  itemDetails: {
    deviceBrand: string
    deviceModel: string
    serialOrImei?: string
    symptoms: string[]
    imageUrls?: string[]
    passcodeProvided?: string
    notes?: string
    cosmeticCondition?: string
  }
  shippingKit: {
    recipientName: string
    email: string
    phone: string
    address: {
      street: string
      apartment?: string
      city: string
      state: string
      zip: string
    }
    courierPreference: 'UPS_OVERNIGHT' | 'FEDEX_OVERNIGHT' | 'USPS_PRIORITY'
    kitType: 'electrostatic_foam_mailer' | 'prepaid_label_only'
  }
  sopChecklist: {
    backedUp: boolean
    locksDisabled: boolean
    batteryUnder30: boolean
    accessoriesRemoved: boolean
  }
  /** Required: customer agreed to the $40 diagnostic fee and cancellation terms. */
  termsAcceptance: { accepted: boolean }
  estimatedCost?: {
    part: number
    labor: number
    shipping: number
    total: number
  }
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    return res.status(405).json({
      success: false,
      error: 'Method Not Allowed. Use POST.',
    })
  }

  // Shared (Upstash when configured) per-IP limit so this public form can't be scripted.
  {
    const fwd = req.headers?.['x-forwarded-for']
    const ip = (Array.isArray(fwd) ? fwd[0] : fwd)?.split(',')[0]?.trim() || req.socket?.remoteAddress || 'unknown'
    const limit = await checkRateLimit(`repair-request:${ip}`, 5, 3600)
    if (!limit.success) {
      res.setHeader('Retry-After', String(Math.max(1, limit.reset - Math.floor(Date.now() / 1000))))
      return res.status(429).json({ success: false, error: 'Too many requests. Please try again later.' })
    }
  }

  try {
    const payload = req.body as MailInRepairPayload

    if (!payload || !payload.itemDetails || !payload.shippingKit) {
      return res.status(400).json({
        success: false,
        error: 'Missing required item details or shipping kit information.',
      })
    }

    const { itemDetails, shippingKit, sopChecklist, estimatedCost } = payload

    if (!itemDetails.deviceModel || !itemDetails.deviceBrand) {
      return res.status(400).json({
        success: false,
        error: 'Device brand and model are required.',
      })
    }

    if (!shippingKit.recipientName || !shippingKit.email || !shippingKit.address?.street || !shippingKit.address?.zip) {
      return res.status(400).json({
        success: false,
        error: 'Complete shipping address (Name, Email, Street, ZIP) is required for shipping kit dispatch.',
      })
    }

    // Require explicit acceptance of the diagnostic fee and cancellation terms.
    // Only a literal `true` counts; the timestamp is set here, never trusted from the client.
    const termsAcceptance: MailInTermsAcceptance | null = buildTermsAcceptance(payload.termsAcceptance)
    if (!termsAcceptance) {
      return res.status(400).json({
        success: false,
        error: 'You must agree to the diagnostic fee and cancellation terms to request a mail-in kit.',
      })
    }

    // Never trust claimedBySub/claimedByUid from the request body; derive from verified Auth0 session.
    const sessionUser = await auth0SessionResolver(req).catch(() => null)
    const claimant = sessionUser?.sub ? String(sessionUser.sub) : 'guest'

    const baseRecord = {
      status: 'kit_requested',
      claimedByUid: claimant,
      claimedBySub: claimant,
      itemDetails: {
        deviceBrand: itemDetails.deviceBrand.trim(),
        deviceModel: itemDetails.deviceModel.trim(),
        serialOrImei: (itemDetails.serialOrImei || '').trim(),
        symptoms: itemDetails.symptoms || [],
        imageUrls: itemDetails.imageUrls || [],
        passcodeProvided: (itemDetails.passcodeProvided || '').trim(),
        notes: (itemDetails.notes || '').trim(),
        cosmeticCondition: itemDetails.cosmeticCondition || 'good',
      },
      shippingKit: {
        recipientName: shippingKit.recipientName.trim(),
        email: shippingKit.email.trim().toLowerCase(),
        phone: (shippingKit.phone || '').trim(),
        address: {
          street: shippingKit.address.street.trim(),
          apartment: (shippingKit.address.apartment || '').trim(),
          city: shippingKit.address.city.trim(),
          state: shippingKit.address.state.trim().toUpperCase(),
          zip: shippingKit.address.zip.trim(),
        },
        courierPreference: shippingKit.courierPreference || 'USPS_PRIORITY',
        kitType: shippingKit.kitType || 'electrostatic_foam_mailer',
        dispatchedAt: new Date().toISOString(),
      },
      sopChecklist: {
        backedUp: Boolean(sopChecklist?.backedUp),
        locksDisabled: Boolean(sopChecklist?.locksDisabled),
        batteryUnder30: Boolean(sopChecklist?.batteryUnder30),
        accessoriesRemoved: Boolean(sopChecklist?.accessoriesRemoved),
      },
      termsAcceptance,
      estimatedCost: estimatedCost || {
        part: 129.99,
        labor: 35.0,
        shipping: 0.0,
        total: 164.99,
      },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }

    // Write to Neon Postgres (insert-only, server-generated ID with collision retry)
    let persistedToPostgres = false
    let rmsNumber: string | undefined

    if (shouldUsePostgres()) {
      try {
        const pgRes = await createRepairRequestPg({
          ...baseRecord,
          customerEmail: baseRecord.shippingKit.email,
        })
        if (pgRes.saved && pgRes.rmsNumber) {
          persistedToPostgres = true
          rmsNumber = pgRes.rmsNumber
        }
      } catch (pgErr: any) {
        console.warn('[RepairRequests API] Postgres write warning:', pgErr?.message)
        if (!shouldUseFirestore()) {
          return res.status(503).json({
            success: false,
            error: 'We could not save your mail-in repair request right now. Please try again or contact us directly.',
          })
        }
      }
    }

    // Always generate a hard-to-guess server-side RMS ID if Postgres did not assign one.
    if (!rmsNumber) {
      rmsNumber = generateRmsNumber()
    }

    const repairRecord = {
      rmsNumber,
      ...baseRecord,
    }

    // Durable proof of acceptance for disputes (no PII).
    console.info(
      '[RepairRequests API] terms accepted',
      JSON.stringify({ rmsNumber, accepted: termsAcceptance.accepted, acceptedAt: termsAcceptance.acceptedAt, termsVersion: termsAcceptance.termsVersion })
    )

    // Write to Firestore when PLATFORM_DATA_BACKEND is 'firestore' (default) or 'dual'
    let persistedToFirestore = false
    if (shouldUseFirestore() && db) {
      try {
        const docRef = doc(db, 'repair_requests', rmsNumber)
        // firestore.rules allows only the existing fields; claimedByUid carries the verified claimant.
        const { claimedBySub: _claimedBySub, ...firestoreRecord } = repairRecord
        await setDoc(docRef, {
          ...firestoreRecord,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
        persistedToFirestore = true
      } catch (firestoreErr: any) {
        if (!persistedToPostgres) {
          console.error('[RepairRequests API] Firestore write failed:', firestoreErr?.message)
        } else {
          console.warn('[RepairRequests API] Firestore dual-write warning (Postgres succeeded):', firestoreErr?.message)
        }
      }
    }

    // Never return 200 unless at least one backing store actually persisted the request.
    if (!persistedToPostgres && !persistedToFirestore) {
      return res.status(503).json({
        success: false,
        error: 'We could not save your mail-in repair request right now. Please try again or contact us directly.',
      })
    }

    return res.status(200).json({
      success: true,
      rmsNumber,
      status: 'kit_requested',
      message: `Mail-in repair request created. Your shipping kit will be sent to ${shippingKit.recipientName}.`,
      record: repairRecord,
    })
  } catch (err: any) {
    console.error('Error creating repair request:', err)
    return res.status(500).json({
      success: false,
      error: 'Internal server error processing repair request.',
      details: err?.message || 'Unknown error',
    })
  }
}
