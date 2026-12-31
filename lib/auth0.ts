import { Auth0Client } from '@auth0/nextjs-auth0/server'
import { NextRequest } from 'next/server'

export const AUTH0_DOMAIN = process.env.AUTH0_DOMAIN
export const AUTH0_CLIENT_ID = process.env.AUTH0_CLIENT_ID

export const isAuth0Enabled = Boolean(AUTH0_DOMAIN && AUTH0_CLIENT_ID)

// SDK 4.33 only splits comma-separated APP_BASE_URL values when it reads the env
// itself (appBaseUrl undefined), so leave it unset when only APP_BASE_URL is set.
function configuredAppBaseUrl(): string | undefined {
  if (process.env.AUTH0_BASE_URL) return process.env.AUTH0_BASE_URL
  if (process.env.APP_BASE_URL) return undefined
  return process.env.NODE_ENV === 'production' ? undefined : 'http://localhost:3000'
}

const appBaseUrl = configuredAppBaseUrl()

export const auth0 = new Auth0Client({
  domain: AUTH0_DOMAIN || 'AUTH0_DOMAIN_MISSING',
  clientId: AUTH0_CLIENT_ID || 'AUTH0_CLIENT_ID_MISSING',
  clientSecret: process.env.AUTH0_CLIENT_SECRET,
  secret: process.env.AUTH0_SECRET,
  appBaseUrl,
  routes: {
    callback: '/auth/callback',
    login: '/auth/login',
    logout: '/auth/logout',
  },
})

// The SDK forwards returnTo unchanged to Auth0. Auth0 requires an absolute URL
// listed under Allowed Logout URLs; the documented allow-list contains app origins.
export function withAbsoluteLogoutReturn(request: NextRequest): NextRequest {
  if (request.method !== 'GET') return request

  const configured = appBaseUrl || process.env.APP_BASE_URL || ''
  const first = (name: string) => request.headers.get(name)?.split(',')[0] || ''
  const host = first('x-forwarded-host') || first('host') || request.nextUrl.host
  const proto = first('x-forwarded-proto') || request.nextUrl.protocol.replace(':', '')
  const requestOrigin = `${proto}://${host}`

  let base = configured
  if (!base) {
    base = requestOrigin
  } else if (configured.includes(',')) {
    const allowed = configured.split(',').map((value) => value.trim()).filter(Boolean)
    let origin = ''
    try {
      origin = new URL(requestOrigin).origin
    } catch {
      // Use the first configured base below.
    }
    base = allowed.find((value) => new URL(value).origin === origin) || allowed[0] || ''
  }
  if (!base) return request

  const url = request.nextUrl.clone()
  url.searchParams.set('returnTo', base)
  return new NextRequest(url, request)
}
