const fs = require('fs')
const path = require('path')
const vm = require('vm')
const ts = require('typescript')

// Execute the persistence portion of each form's submit handler with mocked storage and network.
async function runSubmission(file, apiMode, directMode = 'ok') {
  const src = fs.readFileSync(path.join(__dirname, '..', file), 'utf8')
  const start = src.indexOf('    let directSaved = false')
  const end = src.indexOf('      const finalRms =', start)
  if (start < 0 || end < 0) throw new Error('Could not locate submission persistence code')
  const body = src.slice(start, end) + '\n return { finalRms: (apiSaved && apiJson?.rmsNumber) || rmsNumber || generatedRms, apiSaved, directSaved }\n } catch (e) { throw e }'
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
  const js = ts.transpileModule('(async () => {\n' + body + '\n})()', {
    compilerOptions: { target: ts.ScriptTarget.ES2020 },
  }).outputText
  const result = await vm.runInNewContext(js, context)
  return { result, writes, calls, state }
}

describe.each([
  'components/MailInRepairRequest.tsx',
  'components/services/MailInRepairRequestForm.tsx',
])('%s creates one repair request', (file) => {
  test('uses only the server record when the API saves', async () => {
    const out = await runSubmission(file, 'ok')
    expect(out.calls).toEqual(['api'])
    expect(out.writes).toEqual(['DCP-RMS-AABBCC112233'])
    expect(out.result.finalRms).toBe('DCP-RMS-AABBCC112233')
  })

  test('falls back to direct Firestore when the API cannot save', async () => {
    const out = await runSubmission(file, 'unavailable')
    expect(out.calls).toEqual(['api', 'direct'])
    expect(out.writes).toEqual(['DCP-RMS-111111'])
    expect(out.result.finalRms).toBe('DCP-RMS-111111')
  })

  test.each(['unavailable', 'network'])('shows an error when %s API and direct writes both fail', async (mode) => {
    const out = await runSubmission(file, mode, 'denied')
    expect(out.writes).toEqual([])
    expect(out.state.error).toBeTruthy()
  })
})
