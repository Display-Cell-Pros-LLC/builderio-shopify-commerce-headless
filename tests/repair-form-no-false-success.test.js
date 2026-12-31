const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { pathToFileURL } = require('node:url')

const repoRoot = path.resolve(__dirname, '..')

function runApiWithFirestoreMode(body, mode) {
  const hookCode = [
    "import { existsSync } from 'node:fs'",
    "import { fileURLToPath, pathToFileURL } from 'node:url'",
    "import path from 'node:path'",
    'const mode = ' + JSON.stringify(mode),
    'const fsStub = [',
    "  'export const doc = (_db, col, id) => ({ col, id })',",
    "  'export const serverTimestamp = () => \"__ts__\"',",
    "  'export const setDoc = async (ref, data) => {',",
    "  '  if (' + JSON.stringify(mode) + ' === \"denied\") throw Object.assign(new Error(\"Missing or insufficient permissions.\"), { code: \"permission-denied\" })',",
    "  '  ;(globalThis.__setDocCalls ||= []).push({ ref, data })',",
    "  '}',",
    "].join('\\n')",
    "const fbStub = mode === 'no-db' ? 'export const db = null' : 'export const db = { stub: true }'",
    'export async function resolve(specifier, context, nextResolve) {',
    "  if (specifier === 'firebase/firestore') return { url: 'data:text/javascript,' + encodeURIComponent(fsStub), shortCircuit: true }",
    "  if (specifier.endsWith('/lib/firebase') || specifier === 'lib/firebase') return { url: 'data:text/javascript,' + encodeURIComponent(fbStub), shortCircuit: true }",
    "  if (specifier.startsWith('.') && !path.extname(specifier) && context.parentURL && context.parentURL.startsWith('file:')) {",
    "    const candidate = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier + '.ts')",
    '    if (existsSync(candidate)) return { url: pathToFileURL(candidate).href, shortCircuit: true }',
    '  }',
    '  return nextResolve(specifier, context)',
    '}',
  ].join('\n')

  const runner = [
    "import { register } from 'node:module'",
    "register('data:text/javascript,' + encodeURIComponent(process.env.TEST_HOOK_CODE))",
    'const { default: handler } = await import(' + JSON.stringify(pathToFileURL(path.join(repoRoot, 'pages/api/repair-requests/index.ts')).href) + ')',
    'const body = JSON.parse(process.env.TEST_BODY)',
    'let statusCode = 200',
    'let json = null',
    'const res = { setHeader() {}, status(c) { statusCode = c; return res }, json(p) { json = p; return res } }',
    'console.info = () => {}; console.warn = () => {}; console.error = () => {}',
    "await handler({ method: 'POST', body, headers: {}, socket: { remoteAddress: '127.0.0.1' } }, res)",
    'console.log(JSON.stringify({ statusCode, json, setDocCalls: globalThis.__setDocCalls || [] }))',
  ].join('\n')

  const out = execFileSync(
    process.execPath,
    ['--experimental-strip-types', '--no-warnings', '--input-type=module', '-e', runner],
    {
      cwd: repoRoot,
      env: { ...process.env, TEST_HOOK_CODE: hookCode, TEST_BODY: JSON.stringify(body) },
      encoding: 'utf8',
    }
  )
  return JSON.parse(out.trim().split('\n').pop())
}

const VALID_BODY = {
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

describe('Standalone fix: repair form and API never claim success when nothing was saved', () => {
  test('POST /api/repair-requests returns 503 error when Firestore write is denied', () => {
    const out = runApiWithFirestoreMode(VALID_BODY, 'denied')
    expect(out.statusCode).toBeGreaterThanOrEqual(500)
    expect(out.json.success).toBe(false)
    expect(typeof out.json.error).toBe('string')
  })

  test('POST /api/repair-requests returns 503 error when Firestore db is uninitialized', () => {
    const out = runApiWithFirestoreMode(VALID_BODY, 'no-db')
    expect(out.statusCode).toBeGreaterThanOrEqual(500)
    expect(out.json.success).toBe(false)
  })

  test('POST /api/repair-requests succeeds when Firestore write succeeds', () => {
    const out = runApiWithFirestoreMode(VALID_BODY, 'ok')
    expect(out.statusCode).toBe(200)
    expect(out.json.success).toBe(true)
    expect(out.setDocCalls).toHaveLength(1)
  })

  test('MailInRepairRequestForm does not fake success on error or in catch, and shows BUSINESS_INFO contact details', () => {
    const src = fs.readFileSync(path.join(repoRoot, 'components/services/MailInRepairRequestForm.tsx'), 'utf8')
    expect(src).toContain('BUSINESS_INFO')
    expect(src).toContain('BUSINESS_INFO.phoneDisplay')
    expect(src).toContain('BUSINESS_INFO.email')
    expect(src).not.toContain('recorded locally')
    expect(src).toMatch(/!apiResponse\.ok/)
    expect(src).not.toContain('firebase/firestore')
    const catchIdx = src.indexOf('} catch (err: any) {')
    expect(catchIdx).toBeGreaterThan(-1)
    const catchBlock = src.slice(catchIdx, catchIdx + 500)
    expect(catchBlock).not.toContain('success: true')
  })

  test('MailInRepairRequest does not fake success on error or in catch, and shows BUSINESS_INFO contact details', () => {
    const src = fs.readFileSync(path.join(repoRoot, 'components/MailInRepairRequest.tsx'), 'utf8')
    expect(src).toContain('BUSINESS_INFO')
    expect(src).toContain('BUSINESS_INFO.phoneDisplay')
    expect(src).toContain('BUSINESS_INFO.email')
    expect(src).toMatch(/!apiResponse\.ok/)
    expect(src).not.toContain('firebase/firestore')
    const catchIdx = src.indexOf('} catch (err: any) {')
    expect(catchIdx).toBeGreaterThan(-1)
    const catchBlock = src.slice(catchIdx, catchIdx + 500)
    expect(catchBlock).not.toContain('success: true')
  })
})

describe('Both mail-in forms render a visible save error with contact details', () => {
  test.each([
    'components/MailInRepairRequest.tsx',
    'components/services/MailInRepairRequestForm.tsx',
  ])('%s renders the submission error', (file) => {
    const src = fs.readFileSync(path.join(repoRoot, file), 'utf8')
    const ts = require('typescript')
    const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    let alertText = ''
    function visit(node) {
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
        node.left.getText(sf) === 'submitError'
      ) {
        alertText = node.right.getText(sf)
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
    expect(alertText).toContain('role="alert"')
    expect(alertText).toContain('{submitError}')
    expect(alertText).toContain('BUSINESS_INFO.phoneDisplay')
    expect(alertText).toContain('BUSINESS_INFO.email')
  })
})
