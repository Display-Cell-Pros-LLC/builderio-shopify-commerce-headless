const fs = require('fs')
const path = require('path')
const vm = require('vm')
const ts = require('typescript')

// Execute the persistence portion of each form's submit handler with mocked storage and network.
async function runSubmission(file, apiMode, directMode = 'ok') {
  const src = fs.readFileSync(path.join(__dirname, '..', file), 'utf8')
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  let submission = null
  function visit(node) {
    if (
      ts.isTryStatement(node) &&
      node.tryBlock.getText(sf).includes("fetch('/api/repair-requests'") &&
      node.finallyBlock
    ) {
      // Capture the enclosing try statement; nested try statements are visited later.
      if (!submission) submission = node
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  if (!submission) throw new Error('Could not locate submission persistence code')

  const writes = []
  const calls = []
  const state = { error: null }
  const context = {
    db: {},
    rmsNumber: 'DCP-RMS-111111',
    generatedRms: 'DCP-RMS-111111',
    repairRecord: {},
    payload: {},
    deviceModel: 'iPhone',
    serialNumber: '',
    issueDescription: 'screen',
    imageUrls: [],
    passcode: '',
    recipientName: 'Test',
    email: 'test@example.com',
    street: 'Main',
    city: 'Spokane',
    state: 'WA',
    zip: '99201',
    setSubmissionResult(value) { state.success = value },
    setIsSubmitting() {},
    onSubmitted: undefined,
    sessionStorage: { removeItem() {} },
    deviceBrand: 'Apple',
    termsAccepted: true,
    BUSINESS_INFO: { phoneDisplay: 'phone', email: 'support@example.com' },
    console: { warn() {}, error() {} },
    alert() {},
    setSubmitError(value) { state.error = value },
    doc(_db, col, id) { return { col, id } },
    serverTimestamp() { return 'now' },
    async setDoc(ref) {
      calls.push('direct')
      if (directMode === 'denied') throw new Error('permission-denied')
      writes.push(ref.id)
    },
    async fetch() {
      calls.push('api')
      if (apiMode === 'network') throw new Error('network')
      const status = apiMode === 'ok' ? 200 : apiMode === 'invalid' ? 400 : 503
      if (status === 200) writes.push('DCP-RMS-AABBCC112233')
      return {
        ok: status === 200,
        status,
        async json() {
          return status === 200
            ? { success: true, rmsNumber: 'DCP-RMS-AABBCC112233' }
            : { success: false, error: 'Request failed' }
        },
      }
    },
  }
  const js = ts.transpileModule('(async () => {\n' + submission.getText(sf) + '\n})()', {
    compilerOptions: { target: ts.ScriptTarget.ES2020 },
  }).outputText
  const result = await vm.runInNewContext(js, context)
  return { result, writes, calls, state }
}

describe.each([
  'components/MailInRepairRequest.tsx',
  'components/services/MailInRepairRequestForm.tsx',
])('%s persists repairs only through the server', (file) => {
  test('shows success with the server-generated ID when the API saves', async () => {
    const out = await runSubmission(file, 'ok')
    expect(out.calls).toEqual(['api'])
    expect(out.writes).toEqual(['DCP-RMS-AABBCC112233'])
    expect(out.state.success).toMatchObject({ success: true, rmsNumber: 'DCP-RMS-AABBCC112233' })
    expect(out.writes).toHaveLength(1)
  })

  test.each(['unavailable', 'network', 'invalid'])('shows an error and does not save directly when API is %s', async (mode) => {
    const out = await runSubmission(file, mode)
    expect(out.calls).toEqual(['api'])
    expect(out.writes).toEqual([])
    expect(out.state.success).toBeUndefined()
    expect(out.state.error).toBeTruthy()
  })
})
