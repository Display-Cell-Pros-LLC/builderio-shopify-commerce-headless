/**
 * @jest-environment node
 *
 * Auth0 SDK v4 serves /auth/login, /auth/callback, /auth/logout and /auth/profile
 * from proxy.ts. pages/auth/* used to shadow those paths and forward to /api/auth/*,
 * which the SDK ignores, so sign-in returned an empty 200.
 *
 * The SDK is ESM-only and Jest cannot require it, so these checks run proxy.ts in a
 * child Node process with authorization-server discovery mocked.
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const repoRoot = path.resolve(__dirname, '..')
const FAKE_DOMAIN = 'fake-tenant.example.auth0.com'

describe('Auth0 v4 routes in proxy.ts', () => {
  let dir

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-auth0-'))

    const tsPath = path.join(repoRoot, 'node_modules/typescript/lib/typescript.js')
    fs.writeFileSync(path.join(dir, 'ts-loader.mjs'), [
      "import { readFileSync } from 'node:fs'",
      "import { fileURLToPath } from 'node:url'",
      'import ts from ' + JSON.stringify(tsPath),
      'export async function resolve(specifier, context, nextResolve) {',
      '  try { return await nextResolve(specifier, context) }',
      '  catch (err) {',
      "    for (const ext of ['.js', '.ts', '.tsx']) {",
      '      try { return await nextResolve(specifier + ext, context) } catch {}',
      '    }',
      '    throw err',
      '  }',
      '}',
      'export async function load(url, context, nextLoad) {',
      "  if (url.startsWith('file:') && /\.tsx?$/.test(url)) {",
      '    const source = readFileSync(fileURLToPath(url), "utf8")',
      '    const out = ts.transpileModule(source, {',
      '      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, esModuleInterop: true },',
      '      fileName: fileURLToPath(url),',
      '    })',
      "    return { format: 'module', shortCircuit: true, source: out.outputText }",
      '  }',
      '  return nextLoad(url, context)',
      '}',
      '',
    ].join('\n'))
    fs.writeFileSync(path.join(dir, 'register.mjs'), "import { register } from 'node:module'\nregister('./ts-loader.mjs', import.meta.url)\n")
  })

  afterAll(() => {
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  })

  function runProxy(pathname, options = {}) {
    const origin = options.origin || 'http://localhost:3000'
    const env = {
      ...process.env,
      NODE_ENV: 'test',
      AUTH0_DOMAIN: FAKE_DOMAIN,
      AUTH0_CLIENT_ID: 'fake-client-id',
      AUTH0_CLIENT_SECRET: 'fake-client-secret',
      AUTH0_SECRET: 'a'.repeat(64),
    }
    delete env.AUTH0_BASE_URL
    delete env.APP_BASE_URL
    delete env.NODE_EXTRA_CA_CERTS
    delete env.NODE_TLS_REJECT_UNAUTHORIZED
    Object.assign(env, options.env || { AUTH0_BASE_URL: 'http://localhost:3000' })

    const script = [
      'const issuer = ' + JSON.stringify('https://' + FAKE_DOMAIN + '/') + ';',
      'let discoveryCalls = 0;',
      'globalThis.fetch = async (input) => {',
      "  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;",
      "  if (url === issuer + '.well-known/openid-configuration') {",
      '    discoveryCalls += 1;',
      '    return Response.json({',
      '      issuer,',
      "      authorization_endpoint: issuer + 'authorize',",
      "      token_endpoint: issuer + 'oauth/token',",
      "      jwks_uri: issuer + '.well-known/jwks.json',",
      "      ...(process.env.TEST_V2_LOGOUT ? {} : { end_session_endpoint: issuer + 'oidc/logout' }),",
      "      response_types_supported: ['code'],",
      "      subject_types_supported: ['public'],",
      "      id_token_signing_alg_values_supported: ['RS256'],",
      '    });',
      '  }',
      "  throw new Error('Unexpected fetch in Auth0 test: ' + url);",
      '};',
      'const { proxy } = await import(' + JSON.stringify(path.join(repoRoot, 'proxy.ts')) + ');',
      "const { NextRequest } = await import('next/server');",
      'const requestUrl = new URL(' + JSON.stringify(origin + pathname) + ');',
      "const res = await proxy(new NextRequest(requestUrl, { headers: { accept: 'text/html', host: requestUrl.host, cookie: __COOKIE__ } }));".replace('__COOKIE__', JSON.stringify(options.cookie || '')),
      "console.log(JSON.stringify({ status: res.status, location: res.headers.get('location'), discoveryCalls }));",
    ].join('\n')

    const out = execFileSync(process.execPath, [
      '--no-warnings', '--import', path.join(dir, 'register.mjs'), '--input-type=module', '-e', script,
    ], { cwd: repoRoot, encoding: 'utf8', env })
    return JSON.parse(out.trim().split('\n').pop())
  }

  function expectLogin(res, callback) {
    expect([302, 307]).toContain(res.status)
    const location = new URL(res.location)
    expect(location.origin).toBe('https://' + FAKE_DOMAIN)
    expect(location.pathname).toBe('/authorize')
    expect(location.searchParams.get('redirect_uri')).toBe(callback)
    expect(location.searchParams.get('client_id')).toBe('fake-client-id')
    expect(res.discoveryCalls).toBeGreaterThan(0)
  }

  test('GET /auth/login redirects to the Auth0 authorize URL with callback /auth/callback', () => {
    expectLogin(runProxy('/auth/login?returnTo=%2Ftrack-repair'), 'http://localhost:3000/auth/callback')
  })

  test('login uses APP_BASE_URL when AUTH0_BASE_URL is unset', () => {
    const res = runProxy('/auth/login?returnTo=%2Ftrack-repair', {
      origin: 'https://www.displaycellpros.com',
      env: { NODE_ENV: 'production', APP_BASE_URL: 'https://www.displaycellpros.com' },
    })
    expectLogin(res, 'https://www.displaycellpros.com/auth/callback')
  })

  test.each(['https://displaycellpros.com', 'https://www.displaycellpros.com'])(
    'login supports a comma-separated APP_BASE_URL for %s',
    (origin) => {
      const res = runProxy('/auth/login', {
        origin,
        env: { NODE_ENV: 'production', AUTH0_BASE_URL: '', APP_BASE_URL: 'https://displaycellpros.com, https://www.displaycellpros.com' },
      })
      expectLogin(res, origin + '/auth/callback')
    },
  )

  test('AUTH0_BASE_URL takes precedence over APP_BASE_URL', () => {
    const res = runProxy('/auth/login', {
      env: { AUTH0_BASE_URL: 'https://displaycellpros.com', APP_BASE_URL: 'https://www.displaycellpros.com' },
    })
    expectLogin(res, 'https://displaycellpros.com/auth/callback')
  })

  test('login falls back to localhost outside production when neither base URL is set', () => {
    expectLogin(runProxy('/auth/login', { env: { APP_BASE_URL: '' } }), 'http://localhost:3000/auth/callback')
  })

  test('production login does not fall back to localhost when neither base URL is set', () => {
    const res = runProxy('/auth/login', {
      origin: 'https://www.displaycellpros.com',
      env: { NODE_ENV: 'production' },
    })
    expectLogin(res, 'https://www.displaycellpros.com/auth/callback')
  })

  test.each([
    ['/auth/logout?returnTo=%2F', false],
    ['/auth/logout?returnTo=%2Ftrack-repair', false],
    ['/auth/logout', false],
    ['/auth/logout?returnTo=https%3A%2F%2Fevil.example', false],
    ['/auth/logout?returnTo=%2Ftrack-repair', true],
  ])('GET %s returns to the absolute app base (v2 logout: %s)', (pathname, v2) => {
    const res = runProxy(pathname, {
      origin: 'https://www.displaycellpros.com',
      env: {
        NODE_ENV: 'production',
        APP_BASE_URL: 'https://displaycellpros.com,https://www.displaycellpros.com',
        ...(v2 ? { TEST_V2_LOGOUT: '1' } : {}),
      },
    })
    expect([302, 307]).toContain(res.status)
    const location = new URL(res.location)
    expect(location.origin).toBe('https://' + FAKE_DOMAIN)
    expect(location.pathname).toBe(v2 ? '/v2/logout' : '/oidc/logout')
    expect(location.searchParams.get(v2 ? 'returnTo' : 'post_logout_redirect_uri')).toBe('https://www.displaycellpros.com')
  })

  test('GET /auth/profile returns 204 or 401 when signed out', () => {
    const res = runProxy('/auth/profile')
    expect([204, 401]).toContain(res.status)
  })

  test('matcher runs the proxy on /auth routes', () => {
    const { config } = require('../proxy')
    expect(config.matcher).toContain('/auth')
    expect(config.matcher).toContain('/auth/:path*')
  })

  test('no page file shadows the Auth0 routes', () => {
    for (const file of ['login', 'callback', 'logout', 'profile']) {
      for (const ext of ['tsx', 'ts', 'jsx', 'js']) {
        expect(fs.existsSync(path.join(repoRoot, 'pages', 'auth', file + '.' + ext))).toBe(false)
      }
    }
  })
})

describe('legacy /api/auth/* redirects', () => {
  const handler = require('../pages/api/auth/[...auth0]').default

  function call(url, auth0) {
    const headers = {}
    const res = {
      statusCode: 200,
      setHeader(name, value) { headers[name] = value },
      redirect(status, location) { this.statusCode = status; headers.location = location },
      status(code) { this.statusCode = code; return this },
      json(body) { this.body = body },
    }
    handler({ url, query: { auth0 } }, res)
    return { status: res.statusCode, headers, body: res.body }
  }

  test('GET /api/auth/login redirects to /auth/login and keeps returnTo', () => {
    const res = call('/api/auth/login?returnTo=%2Ftrack-repair', ['login'])
    expect(res.status).toBe(307)
    expect(res.headers.location).toBe('/auth/login?returnTo=%2Ftrack-repair')
  })

  test.each(['logout', 'callback', 'profile'])('GET /api/auth/%s redirects to /auth/%s', (route) => {
    const res = call('/api/auth/' + route, [route])
    expect(res.status).toBe(307)
    expect(res.headers.location).toBe('/auth/' + route)
  })
})
