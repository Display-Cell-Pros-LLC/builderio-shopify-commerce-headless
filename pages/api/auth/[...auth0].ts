import type { NextApiRequest, NextApiResponse } from 'next'

const LEGACY_AUTH_ROUTES = new Set(['login', 'logout', 'callback', 'profile'])

/**
 * Legacy Auth0 entry points. The SDK v4 handles these under /auth/*, from proxy.ts.
 * Old links such as /api/auth/login?returnTo=... are redirected there with the query kept.
 */
export default function handler(req: NextApiRequest, res: NextApiResponse) {
  const segments = req.query.auth0
  const route = Array.isArray(segments) && segments.length === 1 ? segments[0] : ''
  if (!LEGACY_AUTH_ROUTES.has(route)) {
    res.status(404).json({ error: 'Not found' })
    return
  }

  const queryIndex = (req.url || '').indexOf('?')
  const query = queryIndex >= 0 ? (req.url || '').slice(queryIndex) : ''
  res.setHeader('Cache-Control', 'no-store')
  res.redirect(307, '/auth/' + route + query)
}
