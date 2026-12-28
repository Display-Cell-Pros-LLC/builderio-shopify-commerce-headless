/**
 * services/persona.ts
 * Central service for Persona API interactions.
 */

export const PERSONA_API_KEY = process.env.PERSONA_API_KEY

export class PersonaError extends Error {
  constructor(
    public message: string,
    public statusCode: number,
    public detail?: any
  ) {
    super(message)
    this.name = 'PersonaError'
  }
}

/**
 * Fixed, trusted Persona API origin. Every outbound Persona request is built
 * from this constant and verified against it before fetch is called.
 */
export const PERSONA_API_ORIGIN = 'https://api.withpersona.com'
const PERSONA_API_BASE_PATH = '/api/v1'

/**
 * Persona object IDs (e.g. inquiry IDs like `inq_abc123`) only ever contain
 * letters, digits, underscores and hyphens. Anything else (slashes, dots,
 * `?`, `#`, `@`, backslashes, encoded sequences, whitespace) is rejected.
 */
const PERSONA_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/

/** Allowed characters in a Persona API path (query string checked separately). */
const PERSONA_PATH_PATTERN = /^\/[a-zA-Z0-9_\-/]*$/

const PERSONA_ID_SEGMENT = '[a-zA-Z0-9_-]{1,128}'
const PERSONA_ALLOWED_PATHS = [
  /^\/inquiries$/,
  new RegExp(`^/inquiries/${PERSONA_ID_SEGMENT}$`),
  new RegExp(
    `^/inquiries/${PERSONA_ID_SEGMENT}/(resume|simulate|generate-one-time-link)$`
  ),
  /^\/events$/,
  /^\/transactions$/,
]

export function isValidPersonaId(value: unknown): value is string {
  return typeof value === 'string' && PERSONA_ID_PATTERN.test(value)
}

/**
 * Builds a Persona API URL from a relative path and guarantees the result
 * stays on the trusted Persona origin under /api/v1. Throws PersonaError(400)
 * for anything that could redirect the request elsewhere or traverse paths.
 *
 * This breaks the user-input-to-request-URL flow flagged by CodeQL
 * js/request-forgery (alert #43).
 */
export function buildPersonaApiUrl(path: string): string {
  if (typeof path !== 'string' || path.length === 0 || path.length > 2048) {
    throw new PersonaError('Invalid Persona API path.', 400)
  }

  // Must be a relative path on the Persona API, never an absolute or
  // protocol-relative URL.
  if (!path.startsWith('/') || path.startsWith('//')) {
    throw new PersonaError('Invalid Persona API path.', 400)
  }

  const queryIndex = path.indexOf('?')
  const pathname = queryIndex === -1 ? path : path.slice(0, queryIndex)
  const search = queryIndex === -1 ? '' : path.slice(queryIndex)

  if (
    !PERSONA_PATH_PATTERN.test(pathname) ||
    pathname.includes('//') ||
    pathname
      .split('/')
      .some((segment) => segment === '.' || segment === '..') ||
    /[\\#\s]/.test(search) ||
    search.includes('#') ||
    // A second `?` means a `?` was injected into a path segment or value.
    search.indexOf('?', 1) !== -1
  ) {
    throw new PersonaError('Invalid Persona API path.', 400)
  }

  // Only the Persona endpoints this app actually calls are allowed, and any
  // ID segment must be a plain Persona ID. This stops an injected inquiry ID
  // such as `inq_1/resume` or `inq_1?x=y` from reaching a different endpoint.
  if (!PERSONA_ALLOWED_PATHS.some((pattern) => pattern.test(pathname))) {
    throw new PersonaError('Invalid Persona API path.', 400)
  }

  const url = new URL(
    `${PERSONA_API_BASE_PATH}${pathname}${search}`,
    PERSONA_API_ORIGIN
  )

  // Defense in depth: confirm the parsed URL did not leave the trusted origin
  // or escape the versioned API base path.
  if (
    url.origin !== PERSONA_API_ORIGIN ||
    url.protocol !== 'https:' ||
    !(
      url.pathname === PERSONA_API_BASE_PATH ||
      url.pathname.startsWith(`${PERSONA_API_BASE_PATH}/`)
    ) ||
    url.username ||
    url.password
  ) {
    throw new PersonaError('Invalid Persona API path.', 400)
  }

  return url.toString()
}

export async function personaRequest(path: string, options: RequestInit = {}) {
  // Validate the path before anything else so untrusted input can never
  // influence the request URL, even when the API key is not configured.
  const url = buildPersonaApiUrl(path)

  if (!PERSONA_API_KEY) {
    throw new Error('Persona API key not configured.')
  }

  const response = await fetch(url, {
    ...options,
    redirect: 'error',
    headers: {
      Authorization: `Bearer ${PERSONA_API_KEY}`,
      'Content-Type': 'application/json',
      'Persona-Version': '2023-01-05',
      ...options.headers,
    },
  })

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}))
    throw new PersonaError(
      errorData.detail?.message || response.statusText,
      response.status,
      errorData.detail
    )
  }

  return response
}

/**
 * Creates a server-side Persona inquiry to lock prefill parameters and ensure security.
 * (Per Architectural Implementation Framework, Section 2)
 */
export async function createPersonaInquiry(params: {
  referenceId: string
  inquiryTemplateId?: string
  fields?: Record<string, any>
  isWebView?: boolean
}): Promise<{ id: string; hostedUrl: string }> {
  if (!PERSONA_API_KEY) {
    // Sandbox / Mock session when API keys are pending
    const mockId = `inq_sandbox_${Date.now()}`
    const webViewParam = params.isWebView ? '&is-webview=true' : ''
    return {
      id: mockId,
      hostedUrl: `https://withpersona.com/verify?inquiry-id=${encodeURIComponent(
        mockId
      )}${webViewParam}`,
    }
  }

  const templateId =
    params.inquiryTemplateId ||
    process.env.PERSONA_INQUIRY_TEMPLATE_ID ||
    'itmpl_tribal_id'

  const response = await personaRequest('/inquiries', {
    method: 'POST',
    body: JSON.stringify({
      data: {
        type: 'inquiry',
        attributes: {
          'inquiry-template-id': templateId,
          'reference-id': params.referenceId,
          fields: params.fields,
        },
      },
    }),
  })

  const json = await response.json()
  const inqId = json.data?.id
  const webViewParam = params.isWebView ? '&is-webview=true' : ''
  return {
    id: inqId,
    hostedUrl: `https://withpersona.com/verify?inquiry-id=${encodeURIComponent(
      inqId
    )}${webViewParam}`,
  }
}

/**
 * Searches for an existing incomplete inquiry ('created' or 'pending') by reference ID.
 */
export async function findIncompleteInquiry(
  referenceId: string
): Promise<any | null> {
  if (!PERSONA_API_KEY) {
    return null
  }
  try {
    const params = new URLSearchParams({
      'filter[reference-id]': referenceId,
      'filter[status]': 'created,pending',
      'page[size]': '1',
    })
    const response = await personaRequest(`/inquiries?${params.toString()}`)
    const json = await response.json()
    const inquiries = json?.data || []
    return inquiries.length > 0 ? inquiries[0] : null
  } catch (error) {
    console.warn('[Persona] Error finding incomplete inquiry:', error)
    return null
  }
}

/**
 * Generates a session token for resuming a pending inquiry.
 */
export async function createSessionToken(
  inquiryId: string
): Promise<string | null> {
  if (!isValidPersonaId(inquiryId)) {
    console.warn('[Persona] Refusing to resume inquiry: invalid inquiry ID.')
    return null
  }
  if (!PERSONA_API_KEY) {
    return `sess_sandbox_${Date.now()}`
  }
  try {
    const response = await personaRequest(
      `/inquiries/${encodeURIComponent(inquiryId)}/resume`,
      {
        method: 'POST',
        body: JSON.stringify({ meta: {} }),
      }
    )
    const json = await response.json()
    return json?.meta?.['session-token'] || null
  } catch (error) {
    console.warn('[Persona] Error generating session token:', error)
    return null
  }
}

/**
 * Generates a One-Time Link (OTL) for resuming a browser hosted flow securely.
 */
export async function generateOneTimeLink(
  inquiryId: string
): Promise<string | null> {
  if (!isValidPersonaId(inquiryId)) {
    console.warn(
      '[Persona] Refusing to create one-time link: invalid inquiry ID.'
    )
    return null
  }
  if (!PERSONA_API_KEY) {
    return `https://inquiry.withpersona.com/verify?code=otl_sandbox_${Date.now()}`
  }
  try {
    const response = await personaRequest(
      `/inquiries/${encodeURIComponent(inquiryId)}/generate-one-time-link`,
      {
        method: 'POST',
        body: JSON.stringify({ meta: {} }),
      }
    )
    const json = await response.json()
    return json?.meta?.['one-time-link-code']
      ? `https://inquiry.withpersona.com/verify?code=${json.meta['one-time-link-code']}`
      : null
  } catch (error) {
    console.warn('[Persona] Error generating one-time link:', error)
    return null
  }
}
