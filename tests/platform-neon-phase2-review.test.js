const fs = require('node:fs')
const path = require('node:path')

const repoRoot = path.resolve(__dirname, '..')
const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8')

describe('Phase 2 review fixes', () => {
  test('legacy mail-in component requires an explicit terms checkbox and sends that value', () => {
    const src = read('components/MailInRepairRequest.tsx')
    expect(src).toContain('data-testid="mail-in-terms-checkbox"')
    expect(src).toContain('termsAcceptance: { accepted: termsAccepted }')
    expect(src).not.toContain('termsAcceptance: { accepted: true }')
    expect(src).toContain('useState<boolean>(false)')
  })

  test('live mail-in form sends the checkbox value instead of hard-coded consent', () => {
    const src = read('components/services/MailInRepairRequestForm.tsx')
    expect(src).toContain('termsAcceptance: { accepted: termsAccepted }')
    expect(src).not.toContain('termsAcceptance: { accepted: true }')
  })

  test('security dashboard sends the Firebase owner ID token on the dedicated header', () => {
    const src = read('components/security/SecurityDashboard.tsx')
    expect(src).toContain("fetch('/api/admin/security-events'")
    expect(src).toContain('adminIdTokenHeaders(idToken)')
    expect(src).toContain('getIdToken()')
  })

  test('repair tracker renders the customer-safe summary and not private record fields', () => {
    const src = read('components/services/RepairStatusTracker.tsx')
    expect(src).toContain("record.deviceModel || 'Device'")
    expect(src).toContain('record.updatedAt')
    expect(src).not.toContain('record.itemDetails')
    expect(src).not.toContain('record.shippingKit')
    expect(src).not.toContain('record.technicianLog')
    expect(src).not.toContain('Not Provided')
  })

  test('repair tracker clears a previous error after a successful lookup', () => {
    const src = read('components/services/RepairStatusTracker.tsx')
    const success = src.indexOf('if (res.ok && json.success && json.record)')
    expect(success).toBeGreaterThan(-1)
    expect(src.slice(success, success + 220)).toContain("setErrorMessage('')")
  })

  test('repair tracker ignores stale responses and aborts in-flight requests', () => {
    const src = read('components/services/RepairStatusTracker.tsx')
    expect(src).toContain('new AbortController()')
    expect(src).toContain('if (!isCurrent()) return')
    expect(src).toContain('activeController.current?.abort()')
  })

  test('repair tracker keeps the last good record when a refresh is rate-limited or fails', () => {
    const src = read('components/services/RepairStatusTracker.tsx')
    expect(src).toContain('res.status === 404')
    expect(src).toContain('Keep the last good record')
  })

  test('admin user list ignores a poll that finishes after a role change', () => {
    const src = read('components/AdminDashboard.tsx')
    expect(src).toContain('usersRequestSeq')
    expect(src).toContain('seq !== usersRequestSeq.current')
  })

  test('repair tracker drops the previous repair when a different RMS lookup fails', () => {
    const src = read('components/services/RepairStatusTracker.tsx')
    expect(src).toContain('Drop a record that belongs to a different RMS')
    expect(src).toContain('prevRms === cleanRms ? prev : null')
    expect(src).toContain('res.status === 404')
  })

  test('security dashboard does not keep sample events when the API returns an empty list', () => {
    const src = read('components/security/SecurityDashboard.tsx')
    expect(src).not.toContain('INITIAL_EVENTS')
    expect(src).not.toContain('evt-101')
    expect(src).not.toContain('99.8%')
    expect(src).toContain('useState<SecurityEventLog[]>([])')
    expect(src).toContain('No security events recorded yet.')
    expect(src).toContain('An empty list is a real result')
  })

  test('admin team table explains an empty user list without removing owner access', () => {
    const src = read('components/AdminDashboard.tsx')
    expect(src).toContain('No users are stored yet. Owner access still comes from the verified owner email allowlist.')
  })

  test('repair tracker shows the API not-found message', () => {
    const src = read('components/services/RepairStatusTracker.tsx')
    expect(src).toContain('res.status === 404')
    expect(src).toContain('json.error')
  })
})
