import type { NextApiRequest, NextApiResponse } from 'next'
import { db } from '../../lib/firebase'
import { doc, getDoc } from 'firebase/firestore'
import { getAdminNotificationSettings } from '../../lib/admin-notification-settings'
import { isAdminSession } from '../../lib/tribal/admin-auth'
import {
  checkPostgresHealth,
  getPlatformDataBackend,
} from '../../lib/db/platform-db'

/**
 * Health check endpoint: /api/health
 * Validates connectivity for:
 * 1. Shopify Storefront API
 * 2. Database (Neon Postgres SELECT 1 when PLATFORM_DATA_BACKEND=postgres/dual, Firestore when firestore)
 * 3. Auth0 (via notification settings/webhook availability)
 *
 * Preserves the exact JSON response keys: timestamp, shopify, firestore, auth0, overall.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD')
    return res.status(405).json({ error: 'Method Not Allowed' })
  }
  // Health is live state; never let a CDN or browser cache it.
  res.setHeader('Cache-Control', 'no-store')

  if (!(await isAdminSession(req))) {
    return res.status(403).json({ error: 'Forbidden: verified owner access required.' })
  }

  const backend = getPlatformDataBackend()
  res.setHeader('X-Platform-Data-Backend', backend)

  const statusReport = {
    timestamp: new Date().toISOString(),
    shopify: { status: 'unknown' },
    firestore: { status: 'unknown' },
    auth0: { status: 'unknown' },
    overall: 'checking',
  }

  // 1. Validate Database Connectivity
  if (backend === 'postgres') {
    statusReport.firestore.status = await checkPostgresHealth()
  } else {
    try {
      if (db) {
        const healthCheckRef = doc(db, 'system', 'health')
        await getDoc(healthCheckRef)
        statusReport.firestore.status = 'connected'
      } else {
        statusReport.firestore.status = 'not_initialized'
      }
    } catch {
      statusReport.firestore.status = 'error'
    }

    if (backend === 'dual') {
      const pgStatus = await checkPostgresHealth()
      if (pgStatus === 'error') {
        statusReport.firestore.status = 'error'
      }
    }
  }

  // 2. Validate Shopify Connectivity
  try {
    const shopifyDomain = process.env.NEXT_PUBLIC_SHOPIFY_STORE_DOMAIN
    if (shopifyDomain) {
      const shopifyRes = await fetch(`https://${shopifyDomain}/api/2024-07/shop.json`, {
        method: 'GET',
        headers: {
          'X-Shopify-Storefront-Access-Token': process.env.NEXT_PUBLIC_SHOPIFY_STOREFRONT_API_TOKEN || '',
        },
      })
      statusReport.shopify.status = shopifyRes.ok ? 'connected' : 'error'
    } else {
      statusReport.shopify.status = 'not_configured'
    }
  } catch {
    statusReport.shopify.status = 'error'
  }

  // 3. Validate Auth0 Connectivity
  try {
    const settings = await getAdminNotificationSettings()
    statusReport.auth0.status = settings.slackWebhookUrl ? 'configured' : 'partial'
  } catch {
    statusReport.auth0.status = 'error'
  }

  const services = [statusReport.shopify.status, statusReport.firestore.status, statusReport.auth0.status]
  statusReport.overall = services.every((s) => s === 'connected' || s === 'configured')
    ? 'healthy'
    : 'degraded'

  return res.status(statusReport.overall === 'healthy' ? 200 : 503).json(statusReport)
}
