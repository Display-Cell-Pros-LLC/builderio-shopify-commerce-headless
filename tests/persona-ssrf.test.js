/**
 * Regression tests for CodeQL alert #43 (js/request-forgery) in services/persona.ts.
 * Untrusted inquiry IDs must never be able to steer the outbound Persona request
 * away from https://api.withpersona.com/api/v1.
 */

const VALID_ID = 'inq_ABC123-xyz_9'

const MALICIOUS_IDS = [
  '../../admin',
  '..',
  'inq_1/../../v2/accounts',
  'inq_1/resume',
  'inq_1?include=verifications&x=y',
  'inq_1#fragment',
  'inq_1%2f..%2f',
  '%2e%2e',
  '//evil.example.com',
  'https://evil.example.com',
  'inq_1@evil.example.com',
  'inq_1\\..\\..',
  'inq 1',
  'inq_1\n',
  '',
  'a'.repeat(129),
]

function jsonResponse(body = { data: {} }) {
  return {
    ok: true,
    status: 200,
    statusText: 'OK',
    json: async () => body,
    text: async () => JSON.stringify(body),
  }
}

async function loadPersona() {
  jest.resetModules()
  process.env.PERSONA_API_KEY = 'persona-test-key-not-real'
  return import('../services/persona')
}

describe('Persona inquiry ID validation', () => {
  it('accepts well-formed inquiry IDs', async () => {
    const { isValidPersonaId } = await loadPersona()
    for (const id of [VALID_ID, 'inq_sandbox_1700000000', 'a', 'A-b_C-9']) {
      expect(isValidPersonaId(id)).toBe(true)
    }
  })

  it('rejects SSRF, traversal, and injection payloads', async () => {
    const { isValidPersonaId } = await loadPersona()
    for (const id of MALICIOUS_IDS) {
      expect(isValidPersonaId(id)).toBe(false)
    }
    for (const id of [undefined, null, 42, ['inq_1'], { id: 'inq_1' }]) {
      expect(isValidPersonaId(id)).toBe(false)
    }
  })
})

describe('buildPersonaApiUrl', () => {
  it('builds URLs on the fixed Persona origin', async () => {
    const { buildPersonaApiUrl, PERSONA_API_ORIGIN } = await loadPersona()
    expect(PERSONA_API_ORIGIN).toBe('https://api.withpersona.com')
    expect(
      buildPersonaApiUrl(`/inquiries/${VALID_ID}?include=verifications`)
    ).toBe(
      `https://api.withpersona.com/api/v1/inquiries/${VALID_ID}?include=verifications`
    )
    expect(buildPersonaApiUrl('/inquiries')).toBe(
      'https://api.withpersona.com/api/v1/inquiries'
    )
    expect(
      buildPersonaApiUrl(
        '/inquiries?filter%5Breference-id%5D=usr_1&page%5Bsize%5D=1'
      )
    ).toBe(
      'https://api.withpersona.com/api/v1/inquiries?filter%5Breference-id%5D=usr_1&page%5Bsize%5D=1'
    )
  })

  it('rejects paths that could escape the Persona origin or API base', async () => {
    const { buildPersonaApiUrl } = await loadPersona()
    const bad = [
      '//evil.example.com/inquiries',
      'https://evil.example.com/inquiries',
      'http://evil.example.com',
      '@evil.example.com',
      '/../../admin',
      '/inquiries/../../..',
      '/inquiries/./x',
      '/inquiries//x',
      '/inquiries/%2e%2e/%2e%2e',
      '/inquiries\\..\\..',
      '/inquiries/inq_1#@evil.example.com',
      '/inquiries/inq 1',
      '/inquiries/inq_1\r\nX-Header: y',
      'inquiries',
      '',
    ]
    for (const p of bad) {
      expect(() => buildPersonaApiUrl(p)).toThrow(/Invalid Persona API path/)
    }
    for (const p of [undefined, null, 7, {}]) {
      expect(() => buildPersonaApiUrl(p)).toThrow(/Invalid Persona API path/)
    }
  })
})

describe('personaRequest', () => {
  const originalFetch = global.fetch
  afterEach(() => {
    global.fetch = originalFetch
  })

  it('sends valid requests only to the Persona API origin without following redirects', async () => {
    const persona = await loadPersona()
    global.fetch = jest.fn(async () => jsonResponse())
    await persona.personaRequest(`/inquiries/${VALID_ID}?include=verifications`)
    expect(global.fetch).toHaveBeenCalledTimes(1)
    const [url, init] = global.fetch.mock.calls[0]
    expect(url).toBe(
      `https://api.withpersona.com/api/v1/inquiries/${VALID_ID}?include=verifications`
    )
    expect(new URL(url).origin).toBe('https://api.withpersona.com')
    expect(init.redirect).toBe('error')
  })

  it('never calls fetch for malicious paths', async () => {
    const persona = await loadPersona()
    global.fetch = jest.fn(async () => jsonResponse())
    for (const id of MALICIOUS_IDS.filter(Boolean)) {
      // An ID of `<valid-id>/resume` names a real Persona endpoint, so the URL
      // builder alone cannot tell it apart; the route-level ID check rejects it
      // (covered in the route tests below).
      if (id === 'inq_1/resume') continue
      await expect(
        persona.personaRequest(`/inquiries/${id}?include=verifications`)
      ).rejects.toThrow(/Invalid Persona API path/)
    }
    await expect(
      persona.personaRequest('/inquiries/inq_1/../../accounts')
    ).rejects.toThrow()
    await expect(persona.personaRequest('/accounts')).rejects.toThrow(
      /Invalid Persona API path/
    )
    await expect(
      persona.personaRequest('//evil.example.com/')
    ).rejects.toThrow()
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it('does not resume or create links for invalid inquiry IDs', async () => {
    const persona = await loadPersona()
    global.fetch = jest.fn(async () => jsonResponse())
    for (const id of MALICIOUS_IDS) {
      await expect(persona.createSessionToken(id)).resolves.toBeNull()
      await expect(persona.generateOneTimeLink(id)).resolves.toBeNull()
    }
    expect(global.fetch).not.toHaveBeenCalled()

    await persona.createSessionToken(VALID_ID)
    expect(global.fetch.mock.calls[0][0]).toBe(
      `https://api.withpersona.com/api/v1/inquiries/${VALID_ID}/resume`
    )
  })
})

describe('Persona API routes reject untrusted inquiry IDs', () => {
  function mockRes() {
    const res = {
      statusCode: 200,
      body: undefined,
      headers: {},
      setHeader(k, v) {
        this.headers[k] = v
      },
      status(code) {
        this.statusCode = code
        return this
      },
      json(payload) {
        this.body = payload
        return this
      },
    }
    return res
  }

  async function loadRoute(routePath) {
    jest.resetModules()
    process.env.PERSONA_API_KEY = 'persona-test-key-not-real'
    jest.doMock('../lib/rate-limit', () => ({ rateLimit: async () => true }))
    jest.doMock('../lib/tribal/admin-auth', () => ({
      isAdminSession: async () => true,
    }))
    return (await import(routePath)).default
  }

  const originalFetch = global.fetch
  afterEach(() => {
    global.fetch = originalFetch
    jest.dontMock('../lib/rate-limit')
    jest.dontMock('../lib/tribal/admin-auth')
  })

  it('verification-status returns 400 and does not call Persona for bad IDs', async () => {
    const handler = await loadRoute('../pages/api/persona/verification-status')
    global.fetch = jest.fn(async () => jsonResponse())
    for (const id of MALICIOUS_IDS.filter((x) => x !== '')) {
      const res = mockRes()
      await handler(
        { method: 'GET', query: { inquiryId: id }, headers: {} },
        res
      )
      expect(res.statusCode).toBe(400)
    }
    const res = mockRes()
    await handler(
      { method: 'GET', query: { inquiryId: ['inq_1', '../x'] }, headers: {} },
      res
    )
    expect(res.statusCode).toBe(400)
    expect(global.fetch).not.toHaveBeenCalled()

    const ok = mockRes()
    await handler(
      { method: 'GET', query: { inquiryId: VALID_ID }, headers: {} },
      ok
    )
    expect(ok.statusCode).toBe(200)
    expect(global.fetch.mock.calls[0][0]).toBe(
      `https://api.withpersona.com/api/v1/inquiries/${VALID_ID}?include=verifications`
    )
  })

  it('simulate returns 400 and does not call Persona for bad IDs', async () => {
    const handler = await loadRoute('../pages/api/persona/simulate')
    global.fetch = jest.fn(async () => jsonResponse())
    for (const id of MALICIOUS_IDS.filter((x) => x !== '')) {
      const res = mockRes()
      await handler(
        {
          method: 'POST',
          query: {},
          headers: {},
          body: { inquiryId: id, simulateAction: 'approve_inquiry' },
        },
        res
      )
      expect(res.statusCode).toBe(400)
    }
    expect(global.fetch).not.toHaveBeenCalled()

    const ok = mockRes()
    await handler(
      {
        method: 'POST',
        query: {},
        headers: {},
        body: { inquiryId: VALID_ID, simulateAction: 'approve_inquiry' },
      },
      ok
    )
    expect(ok.statusCode).toBe(200)
    expect(global.fetch.mock.calls[0][0]).toBe(
      `https://api.withpersona.com/api/v1/inquiries/${VALID_ID}/simulate`
    )
  })

  it('audit-logs returns 400 and does not call Persona for bad IDs', async () => {
    const handler = await loadRoute('../pages/api/persona/audit-logs')
    global.fetch = jest.fn(async () => jsonResponse({ data: [] }))
    for (const id of MALICIOUS_IDS.filter((x) => x !== '')) {
      const res = mockRes()
      await handler(
        { method: 'GET', query: { inquiryId: id }, headers: {} },
        res
      )
      expect(res.statusCode).toBe(400)
    }
    const arr = mockRes()
    await handler(
      { method: 'GET', query: { inquiryId: ['inq_1', '../x'] }, headers: {} },
      arr
    )
    expect(arr.statusCode).toBe(400)
    expect(global.fetch).not.toHaveBeenCalled()

    const ok = mockRes()
    await handler(
      { method: 'GET', query: { inquiryId: VALID_ID }, headers: {} },
      ok
    )
    expect(ok.statusCode).toBe(200)
    expect(global.fetch.mock.calls[0][0]).toBe(
      `https://api.withpersona.com/api/v1/inquiries/${VALID_ID}`
    )
  })
})
