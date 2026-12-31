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


describe('Empty Neon tables and Firestore-only records', () => {
  test('GET /api/auth/role returns owner for the allowlisted owner when app_users is empty and Firestore is denied', () => {
    const out = runRoute(
      'pages/api/auth/role.ts',
      { method: 'GET' },
      { backend: 'dual', pgMode: 'ok', fsMode: 'denied', adminSession: true }
    )
    expect(out.statusCode).toBe(200)
    expect(out.json.authenticated).toBe(true)
    expect(out.json.role).toBe('owner')
  })

  test('GET /api/repair-requests/[rms] returns a clear not-found response for an ID missing from Neon when Firestore is denied', () => {
    const out = runRoute(
      'pages/api/repair-requests/[rms].ts',
      { method: 'GET', query: { rms: 'DCP-RMS-BD107202D46C' } },
      { backend: 'dual', pgMode: 'ok', fsMode: 'denied' }
    )
    expect(out.statusCode).toBe(404)
    expect(out.json.success).toBe(false)
    expect(out.json.error).toBe('No repair matched that Repair Request ID.')
  })
})
