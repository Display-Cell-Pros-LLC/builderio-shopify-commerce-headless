const fs = require('node:fs')
const path = require('node:path')

const repoRoot = path.resolve(__dirname, '..')

describe('Phase 2: Client Components decoupled from firebase/firestore', () => {
  const migratedComponents = [
    'components/MailInRepairRequest.tsx',
    'components/services/MailInRepairRequestForm.tsx',
    'components/services/RepairStatusTracker.tsx',
    'components/AdminDashboard.tsx',
    'components/security/SecurityDashboard.tsx',
  ]

  test.each(migratedComponents)('%s does not import firebase/firestore or lib/firebase', (relPath) => {
    const content = fs.readFileSync(path.join(repoRoot, relPath), 'utf8')
    expect(content).not.toContain('firebase/firestore')
    expect(content).not.toMatch(/from\s+['"][^'"]*lib\/firebase['"]/)
  })

  test('AdminDashboard calls /api/admin/users for listing and updating roles', () => {
    const content = fs.readFileSync(path.join(repoRoot, 'components/AdminDashboard.tsx'), 'utf8')
    expect(content).toContain("fetch('/api/admin/users'")
    expect(content).toContain("method: 'PATCH'")
    expect(content).toContain('visibilityState')
  })

  test('SecurityDashboard calls /api/admin/security-events', () => {
    const content = fs.readFileSync(path.join(repoRoot, 'components/security/SecurityDashboard.tsx'), 'utf8')
    expect(content).toContain("fetch('/api/admin/security-events'")
  })

  test('Mail-in forms use server-generated rmsNumber, never fake success, and show BUSINESS_INFO on failure', () => {
    for (const rel of [
      'components/MailInRepairRequest.tsx',
      'components/services/MailInRepairRequestForm.tsx',
    ]) {
      const content = fs.readFileSync(path.join(repoRoot, rel), 'utf8')
      expect(content).not.toContain('DCP-RMS-')
      expect(content).toContain('apiJson?.rmsNumber')
      expect(content).toContain('BUSINESS_INFO.phoneDisplay')
      expect(content).toContain('BUSINESS_INFO.email')
      expect(content).toContain('!apiResponse.ok')
      const catchIdx = content.indexOf('} catch (err: any) {')
      expect(catchIdx).toBeGreaterThan(-1)
      expect(content.slice(catchIdx, catchIdx + 400)).not.toContain('success: true')
    }
  })

  test('Mail-in forms submit exclusively through /api/repair-requests', () => {
    for (const f of [
      'components/MailInRepairRequest.tsx',
      'components/services/MailInRepairRequestForm.tsx',
    ]) {
      const content = fs.readFileSync(path.join(repoRoot, f), 'utf8')
      expect(content).toContain("fetch('/api/repair-requests'")
      expect(content).not.toContain('setDoc(')
    }
  })
})
