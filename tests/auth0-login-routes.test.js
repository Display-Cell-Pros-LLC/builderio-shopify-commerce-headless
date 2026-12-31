/**
 * @jest-environment node
 *
 * Auth0 SDK v4 serves /auth/login, /auth/callback, /auth/logout and /auth/profile
 * from proxy.ts. pages/auth/* used to shadow those paths and forward to /api/auth/*,
 * which the SDK ignores, so sign-in returned an empty 200.
 *
 * The SDK is ESM-only and Jest cannot require it, so login and profile checks run
 * proxy.ts in a child Node process. Login needs OIDC discovery, so that process
 * uses a local HTTPS discovery document for the fake tenant.
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const https = require('node:https')
const { execFileSync } = require('node:child_process')

const repoRoot = path.resolve(__dirname, '..')
const FAKE_DOMAIN = 'fake-tenant.example.auth0.com'

describe('Auth0 v4 routes in proxy.ts', () => {
  let discovery

  beforeAll(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-auth0-'))
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
      '-keyout', path.join(dir, 'key.pem'),
      '-out', path.join(dir, 'cert.pem'),
      '-days', '2',
      '-subj', '/CN=' + FAKE_DOMAIN,
      '-addext', 'subjectAltName=DNS:' + FAKE_DOMAIN,
    ], { stdio: 'ignore' })

    const server = https.createServer({
      key: fs.readFileSync(path.join(dir, 'key.pem')),
      cert: fs.readFileSync(path.join(dir, 'cert.pem')),
    }, (req, res) => {
      const issuer = 'https://' + FAKE_DOMAIN + '/'
      if (req.url && req.url.startsWith('/.well-known/openid-configuration')) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({
          issuer,
          authorization_endpoint: issuer + 'authorize',
          token_endpoint: issuer + 'oauth/token',
          jwks_uri: issuer + '.well-known/jwks.json',
          response_types_supported: ['code'],
          subject_types_supported: ['public'],
          id_token_signing_alg_values_supported: ['RS256'],
        }))
        return
      }
      res.writeHead(404)
      res.end()
    })
    const started = await new Promise((resolve) => {
      server.once('error', () => resolve(false))
      server.listen(443, '127.0.0.1', () => resolve(true))
    })
    discovery = { server: started ? server : null, dir }

    if (!fs.readFileSync('/etc/hosts', 'utf8').includes(FAKE_DOMAIN)) {
      execFileSync('sudo', ['sh', '-c', 'echo "127.0.0.1 ' + FAKE_DOMAIN + '" >> /etc/hosts'])
    }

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
    if (discovery && discovery.server) discovery.server.close()
  })

  function runProxy(pathname) {
    const script = [
      'const { proxy } = await import(' + JSON.stringify(path.join(repoRoot, 'proxy.ts')) + ')',
      "const { NextRequest } = await import('next/server')",
      'const res = await proxy(new NextRequest(' + JSON.stringify('http://localhost:3000' + pathname) + ", { headers: { accept: 'text/html' } }))",
      "console.log(JSON.stringify({ status: res.status, location: res.headers.get('location') }))",
    ].join('\n')
    const out = execFileSync(process.execPath, [
      '--no-warnings', '--import', path.join(discovery.dir, 'register.mjs'), '--input-type=module', '-e', script,
    ], {
      cwd: repoRoot,
      encoding: 'utf8',
      env: {
        ...process.env,
        NODE_ENV: 'test',
        AUTH0_DOMAIN: FAKE_DOMAIN,
        AUTH0_CLIENT_ID: 'fake-client-id',
        AUTH0_CLIENT_SECRET: 'fake-client-secret',
        AUTH0_SECRET: 'a'.repeat(64),
        AUTH0_BASE_URL: 'http://localhost:3000',
        NODE_TLS_REJECT_UNAUTHORIZED: '0',
      },
    })
    return JSON.parse(out.trim().split('\n').pop())
  }

  test('GET /auth/login redirects to the Auth0 authorize URL with callback /auth/callback', () => {
    const res = runProxy('/auth/login?returnTo=%2Ftrack-repair')
    expect([302, 307]).toContain(res.status)
    const location = new URL(res.location)
    expect(location.protocol).toBe('https:')
    expect(location.hostname).toBe(FAKE_DOMAIN)
    expect(location.pathname).toBe('/authorize')
    expect(location.searchParams.get('redirect_uri')).toBe('http://localhost:3000/auth/callback')
    expect(location.searchParams.get('client_id')).toBe('fake-client-id')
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
