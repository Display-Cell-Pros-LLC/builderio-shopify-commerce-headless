const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { pathToFileURL } = require('node:url')

const repoRoot = path.resolve(__dirname, '..')

function runRoute(routeRel, reqInit, opts = {}) {
  const {
    backend = 'firestore',
    fsMode = 'denied', // 'ok' | 'denied' | 'read-ok-write-denied' | 'empty'
    pgMode = 'none',   // 'none' | 'ok' | 'empty' | 'throw' | 'collision-then-ok'
    adminSession = false,
    storedUserEmail = null,
    fallbackToFs = undefined,
  } = opts

  const hookCode = [
    "import { existsSync } from 'node:fs'",
    "import { fileURLToPath, pathToFileURL } from 'node:url'",
    "import path from 'node:path'",
    'const fsMode = ' + JSON.stringify(fsMode),
    'const pgMode = ' + JSON.stringify(pgMode),
    'const adminSession = ' + JSON.stringify(adminSession),
    'const storedUserEmail = ' + JSON.stringify(storedUserEmail),
    'const fsStub = [',
    "  'export const collection = (_db, name) => ({ name })',",
    "  'export const query = (c) => c',",
    "  'export const orderBy = () => ({})',",
    "  'export const limit = () => ({})',",
    "  'export const doc = (_db, col, id) => ({ col, id })',",
    "  'export const serverTimestamp = () => \"__ts__\"',",
    "  'export const deleteDoc = async () => { if (' + JSON.stringify(fsMode) + '.includes(\"denied\")) throw new Error(\"permission-denied\") }',",
    "  'export const getDocs = async () => { if (' + JSON.stringify(fsMode) + ' === \"denied\") throw new Error(\"permission-denied\"); return { docs: [] } }',",
    "  'export const getDoc = async (ref) => {',",
    "  '  if (' + JSON.stringify(fsMode) + ' === \"denied\") throw new Error(\"permission-denied\")',",
    "  '  if (' + JSON.stringify(fsMode) + ' === \"empty\") return { exists: () => false, data: () => undefined }',",
    "  '  if (ref.col === \"users\") return { exists: () => Boolean(' + JSON.stringify(storedUserEmail) + '), data: () => ({ email: ' + JSON.stringify(storedUserEmail) + ', role: \"User\" }) }',",
    "  '  return { exists: () => true, data: () => ({ rmsNumber: ref.id, status: \"kit_requested\", shippingKit: { email: \"cust@example.com\" }, itemDetails: { deviceBrand: \"Apple\", deviceModel: \"iPhone 15\" } }) }',",
    "  '}',",
    "  'export const setDoc = async (ref, data) => {',",
    "  '  if (' + JSON.stringify(fsMode) + ' === \"denied\" || ' + JSON.stringify(fsMode) + ' === \"read-ok-write-denied\") throw Object.assign(new Error(\"permission-denied\"), { code: \"permission-denied\" })',",
    "  '  ;(globalThis.__fsWrites ||= []).push({ ref, data })',",
    "  '}',",
    "].join('\\n')",
    "const fbStub = 'export const db = { stub: true }'",
    'const emailStub = "export async function sendRepairStatusUpdateEmail(args) { (globalThis.__emails ||= []).push(args); return { sent: true } }"',
    'const adminStub = [',
    "  'const OWNERS = new Set([\"cheyoung1983@gmail.com\", \"ryan@displaycellpros.com\"])',",
    "  'export const isAdminEmail = (e) => typeof e === \"string\" && OWNERS.has(e.trim().toLowerCase())',",
    "  'export const isAdminSession = async () => ' + JSON.stringify(adminSession),",
    "  'export const auth0SessionResolver = async () => ' + (adminSession ? '({ email: \"ryan@displaycellpros.com\", email_verified: true, sub: \"auth0|owner1\" })' : 'null'),",
    "  'export const firebaseBearerResolver = async () => null',",
    "  'export const getAdminEmailFromRequest = async () => ' + (adminSession ? '\"ryan@displaycellpros.com\"' : 'null'),",
    "].join('\\n')",
    'const pgStoreStub = [',
    "  'export function generateRmsNumber() { return \"DCP-RMS-AABBCC112233\" }',",
    "  'export async function createRepairRequestPg(rec) {',",
    "  '  if (' + JSON.stringify(pgMode) + ' === \"throw\") throw new Error(\"pg connection failed\")',",
    "  '  if (' + JSON.stringify(pgMode) + ' === \"none\") return { saved: false }',",
    "  '  const rms = \"DCP-RMS-AABBCC112233\"',",
    "  '  ;(globalThis.__pgWrites ||= []).push({ ...rec, rmsNumber: rms })',",
    "  '  return { saved: true, rmsNumber: rms }',",
    "  '}',",
    "  'export async function saveRepairRequestPg(rec) {',",
    "  '  if (' + JSON.stringify(pgMode) + ' === \"throw\") throw new Error(\"pg connection failed\")',",
    "  '  if (' + JSON.stringify(pgMode) + ' === \"none\") return false',",
    "  '  ;(globalThis.__pgWrites ||= []).push(rec)',",
    "  '  return true',",
    "  '}',",
    "  'export async function getRepairRequestPg() { return null }',",
    "  'export async function updateRepairRequestStatusPg(rms, status) {',",
    "  '  if (' + JSON.stringify(pgMode) + ' === \"throw\") throw new Error(\"pg connection failed\")',",
    "  '  if (' + JSON.stringify(pgMode) + ' !== \"ok\") return { found: false }',",
    "  '  return { found: true, oldStatus: \"kit_requested\", customerEmail: \"cust@example.com\", deviceModel: \"Apple iPhone 15\" }',",
    "  '}',",
    "  'export async function getAppUserPg(sub) {',",
    "  '  if (' + JSON.stringify(pgMode) + ' === \"none\") return null',",
    "  '  if (!' + JSON.stringify(storedUserEmail) + ') return null',",
    "  '  return { auth0Sub: sub, uid: sub, email: ' + JSON.stringify(storedUserEmail) + ', role: \"User\" }',",
    "  '}',",
    "  'export async function listAppUsersPg() { if (' + JSON.stringify(pgMode) + ' === \"none\") return null; if (' + JSON.stringify(pgMode) + ' === \"throw\") throw new Error(\"pg err\"); return [] }',",
    "  'export async function updateAppUserRolePg(sub, role) { if (' + JSON.stringify(pgMode) + ' === \"none\") return false; if (' + JSON.stringify(pgMode) + ' === \"throw\") throw new Error(\"pg err\"); (globalThis.__pgRoleUpdates ||= []).push({ sub, role }); return true }',",
    "  'export async function upsertAppUserPg(u) { if (' + JSON.stringify(pgMode) + ' === \"none\") return false; if (' + JSON.stringify(pgMode) + ' === \"throw\") throw new Error(\"pg err\"); (globalThis.__pgUserUpserts ||= []).push(u); return true }',",
    "  'export async function listSecurityEventsPg() { if (' + JSON.stringify(pgMode) + ' === \"none\") return null; if (' + JSON.stringify(pgMode) + ' === \"throw\") throw new Error(\"pg err\"); return [] }',",
    "].join('\\n')",
    'export async function resolve(specifier, context, nextResolve) {',
    "  if (specifier === 'firebase/firestore') return { url: 'data:text/javascript,' + encodeURIComponent(fsStub), shortCircuit: true }",
    "  if (specifier.endsWith('/lib/firebase') || specifier === 'lib/firebase') return { url: 'data:text/javascript,' + encodeURIComponent(fbStub), shortCircuit: true }",
    "  if (specifier.endsWith('/lib/repair-status-email')) return { url: 'data:text/javascript,' + encodeURIComponent(emailStub), shortCircuit: true }",
    "  if (specifier.endsWith('/lib/tribal/admin-auth') || specifier.endsWith('/lib/tribal/admin-auth.ts')) return { url: 'data:text/javascript,' + encodeURIComponent(adminStub), shortCircuit: true }",
    "  if (specifier.endsWith('/lib/db/platform-store') || specifier.endsWith('/lib/db/platform-store.ts')) return { url: 'data:text/javascript,' + encodeURIComponent(pgStoreStub), shortCircuit: true }",
    "  if (specifier.startsWith('.') && !path.extname(specifier) && context.parentURL && context.parentURL.startsWith('file:')) {",
    "    const candidate = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier + '.ts')",
    '    if (existsSync(candidate)) return { url: pathToFileURL(candidate).href, shortCircuit: true }',
    "    const idxCandidate = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier, 'index.ts')",
    '    if (existsSync(idxCandidate)) return { url: pathToFileURL(idxCandidate).href, shortCircuit: true }',
    '  }',
    '  return nextResolve(specifier, context)',
    '}',
  ].join('\n')

  const runner = [
    "import { register } from 'node:module'",
    "register('data:text/javascript,' + encodeURIComponent(process.env.TEST_HOOK_CODE))",
    'const { default: handler } = await import(' + JSON.stringify(pathToFileURL(path.join(repoRoot, routeRel)).href) + ')',
    'const req = JSON.parse(process.env.TEST_REQ)',
    'req.headers = req.headers || {}; req.socket = { remoteAddress: "127.0.0.1" }',
    'let statusCode = 200; let json = null',
    'const res = { setHeader() {}, status(c) { statusCode = c; return res }, json(p) { json = p; return res } }',
    'console.info = () => {}; console.warn = () => {}; console.error = () => {}',
    'await handler(req, res)',
    'console.log(JSON.stringify({ statusCode, json, fsWrites: globalThis.__fsWrites || [], pgWrites: globalThis.__pgWrites || [], emails: globalThis.__emails || [], pgRoleUpdates: globalThis.__pgRoleUpdates || [] }))',
  ].join('\n')

  const env = {
    ...process.env,
    PLATFORM_DATA_BACKEND: backend,
    DATABASE_URL: pgMode === 'none' ? '' : 'postgres://stub',
    TEST_HOOK_CODE: hookCode,
    TEST_REQ: JSON.stringify(reqInit),
  }
  if (fallbackToFs !== undefined) env.PLATFORM_POSTGRES_FALLBACK_TO_FIRESTORE = String(fallbackToFs)

  const out = execFileSync(
    process.execPath,
    ['--experimental-strip-types', '--no-warnings', '--input-type=module', '-e', runner],
    { cwd: repoRoot, env, encoding: 'utf8' }
  )
  return JSON.parse(out.trim().split('\n').pop())
}

const VALID_REPAIR = {
  rmsNumber: 'DCP-RMS-000001', // attacker-chosen existing ID
  claimedBySub: 'auth0|spoofed-owner',
  claimedByUid: 'spoofed-uid',
  itemDetails: { deviceBrand: 'Apple', deviceModel: 'iPhone 15', symptoms: ['screen_cracked'] },
  shippingKit: {
    recipientName: 'Jane Doe',
    email: 'jane@example.com',
    phone: '509-555-0100',
    address: { street: '123 Main St', city: 'Spokane', state: 'WA', zip: '99201' },
    courierPreference: 'USPS_PRIORITY',
    kitType: 'electrostatic_foam_mailer',
  },
  sopChecklist: { backedUp: true, locksDisabled: true, batteryUnder30: true, accessoriesRemoved: true },
  termsAcceptance: { accepted: true },
}

describe('Phase 1 Hardening: all 3 modes with Firestore denied, overwrite prevention, session claimant, PATCH & role checks', () => {
  test('POST /api/repair-requests fails with 503 in firestore mode when Firestore is denied', () => {
    const out = runRoute('pages/api/repair-requests/index.ts', { method: 'POST', body: VALID_REPAIR }, { backend: 'firestore', fsMode: 'denied' })
    expect(out.statusCode).toBeGreaterThanOrEqual(500)
    expect(out.json.success).toBe(false)
  })

  test('POST /api/repair-requests fails with 503 in postgres mode when DATABASE_URL is missing (store returns false)', () => {
    const out = runRoute('pages/api/repair-requests/index.ts', { method: 'POST', body: VALID_REPAIR }, { backend: 'postgres', pgMode: 'none', fsMode: 'denied' })
    expect(out.statusCode).toBeGreaterThanOrEqual(500)
    expect(out.json.success).toBe(false)
  })

  test('POST /api/repair-requests fails with 503 in dual mode when both Postgres and Firestore fail', () => {
    const out = runRoute('pages/api/repair-requests/index.ts', { method: 'POST', body: VALID_REPAIR }, { backend: 'dual', pgMode: 'throw', fsMode: 'denied' })
    expect(out.statusCode).toBeGreaterThanOrEqual(500)
    expect(out.json.success).toBe(false)
  })

  test('POST /api/repair-requests succeeds in dual mode when Postgres saves even if Firestore is denied; ignores client rmsNumber & claimedBySub', () => {
    const out = runRoute('pages/api/repair-requests/index.ts', { method: 'POST', body: VALID_REPAIR }, { backend: 'dual', pgMode: 'ok', fsMode: 'denied', adminSession: false })
    expect(out.statusCode).toBe(200)
    expect(out.json.success).toBe(true)
    expect(out.json.rmsNumber).not.toBe('DCP-RMS-000001')
    expect(out.json.rmsNumber).toMatch(/^[A-Z0-9-]{4,40}$/)
    expect(out.json.record.claimedByUid).toBe('guest')
    expect(out.pgWrites).toHaveLength(1)
    expect(out.pgWrites[0].claimedBySub).toBe('guest')
  })

  test('POST /api/repair-requests uses verified Auth0 session sub when signed in', () => {
    const out = runRoute('pages/api/repair-requests/index.ts', { method: 'POST', body: VALID_REPAIR }, { backend: 'postgres', pgMode: 'ok', fsMode: 'denied', adminSession: true })
    expect(out.statusCode).toBe(200)
    expect(out.json.record.claimedByUid).toBe('auth0|owner1')
    expect(out.pgWrites[0].claimedBySub).toBe('auth0|owner1')
  })

  test('PATCH /api/repair-requests/[rms] in dual mode does NOT return 200 or send email if status was not saved', () => {
    const out = runRoute(
      'pages/api/repair-requests/[rms].ts',
      { method: 'PATCH', query: { rms: 'DCP-RMS-123456' }, body: { status: 'bench_triage' } },
      { backend: 'dual', pgMode: 'none', fsMode: 'read-ok-write-denied', adminSession: true }
    )
    expect(out.statusCode).toBeGreaterThanOrEqual(500)
    expect(out.json.success).toBe(false)
    expect(out.emails).toHaveLength(0)
  })

  test('PATCH /api/admin/users rejects granting owner when body targetEmail is allowlisted but stored user email is NOT allowlisted', () => {
    const out = runRoute(
      'pages/api/admin/users.ts',
      { method: 'PATCH', body: { targetUserId: 'auth0|attacker', targetEmail: 'ryan@displaycellpros.com', targetRole: 'owner' } },
      { backend: 'postgres', pgMode: 'ok', fsMode: 'denied', adminSession: true, storedUserEmail: 'attacker@evil.com' }
    )
    expect(out.statusCode).toBe(403)
    expect(out.json.success).toBe(false)
    expect(out.pgRoleUpdates).toHaveLength(0)
  })

  test('POST /api/auth/role rejects granting owner when body targetEmail is allowlisted but stored user email is NOT allowlisted', () => {
    const out = runRoute(
      'pages/api/auth/role.ts',
      { method: 'POST', body: { targetUserId: 'auth0|attacker', targetEmail: 'ryan@displaycellpros.com', targetRole: 'owner' } },
      { backend: 'postgres', pgMode: 'ok', fsMode: 'denied', adminSession: true, storedUserEmail: 'attacker@evil.com' }
    )
    expect(out.statusCode).toBe(403)
    expect(out.pgRoleUpdates).toHaveLength(0)
  })

  test('GET /api/admin/users and /api/admin/security-events succeed with [] in dual mode when Postgres is empty and Firestore is denied', () => {
    const u = runRoute('pages/api/admin/users.ts', { method: 'GET' }, { backend: 'dual', pgMode: 'ok', fsMode: 'denied', adminSession: true })
    expect(u.statusCode).toBe(200)
    expect(u.json.users).toEqual([])
    const s = runRoute('pages/api/admin/security-events.ts', { method: 'GET' }, { backend: 'dual', pgMode: 'ok', fsMode: 'denied', adminSession: true })
    expect(s.statusCode).toBe(200)
    expect(s.json.events).toEqual([])
  })

  test('GET /api/admin/users returns 503 in postgres mode when DATABASE_URL is missing and Firestore fallback is disabled', () => {
    const u = runRoute('pages/api/admin/users.ts', { method: 'GET' }, { backend: 'postgres', pgMode: 'none', fsMode: 'denied', adminSession: true, fallbackToFs: false })
    expect(u.statusCode).toBe(503)
    expect(u.json.success).toBe(false)
  })

  test('platform-store.ts separates insert-only createRepairRequestPg from backfill-only upsertRepairRequestBackfillPg', () => {
    const src = fs.readFileSync(path.join(repoRoot, 'lib/db/platform-store.ts'), 'utf8')
    expect(src).toContain('export async function createRepairRequestPg')
    expect(src).toContain('onConflictDoNothing')
    expect(src).toContain('export async function upsertRepairRequestBackfillPg')
    expect(src).toContain('EXCLUDED.updated_at')
  })
  test.each(['firestore', 'dual'])('POST /api/repair-requests writes only Firestore-allowed fields in %s mode', (backend) => {
    const out = runRoute('pages/api/repair-requests/index.ts', { method: 'POST', body: VALID_REPAIR }, {
      backend,
      fsMode: 'ok',
      pgMode: backend === 'dual' ? 'ok' : 'none',
      adminSession: true,
    })
    expect(out.statusCode).toBe(200)
    expect(out.fsWrites).toHaveLength(1)
    const rules = fs.readFileSync(path.join(repoRoot, 'firestore.rules'), 'utf8')
    const validation = rules.slice(rules.indexOf('function isValidRepairRequest'))
    const allowed = [...validation.slice(validation.indexOf('data.keys().hasOnly([')).split('])')[0].matchAll(/'([^']+)'/g)].map((m) => m[1])
    expect(allowed.length).toBeGreaterThan(0)
    const written = out.fsWrites[0].data
    expect(Object.keys(written).filter((key) => !allowed.includes(key))).toEqual([])
    expect(written.claimedByUid).toBe('auth0|owner1')
    expect(out.fsWrites[0].ref.id).not.toBe(VALID_REPAIR.rmsNumber)
    if (backend === 'dual') {
      expect(out.pgWrites[0].claimedBySub).toBe('auth0|owner1')
      expect(out.pgWrites[0].rmsNumber).toBe(written.rmsNumber)
    }
  })

})
