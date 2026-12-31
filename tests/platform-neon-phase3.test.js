const fs = require('node:fs')
const path = require('node:path')

const repoRoot = path.resolve(__dirname, '..')

describe('Phase 3: Auth0-only authentication (legacy Firebase Auth removed)', () => {
  test('hooks/useAuth.tsx and hooks/useUserRole.ts have zero Firebase imports', () => {
    for (const f of ['hooks/useAuth.tsx', 'hooks/useUserRole.ts']) {
      const content = fs.readFileSync(path.join(repoRoot, f), 'utf8')
      expect(content).not.toContain('firebase/auth')
      expect(content).not.toContain('firebase/firestore')
      expect(content).not.toMatch(/from\s+['"][^'"]*lib\/firebase['"]/)
    }
  })

  test('pages/_app.tsx wraps with Auth0Provider only and removes Firebase AuthProvider', () => {
    const content = fs.readFileSync(path.join(repoRoot, 'pages/_app.tsx'), 'utf8')
    expect(content).toContain('Auth0Provider')
    expect(content).not.toContain('<AuthProvider>')
    expect(content).not.toContain("from '../hooks/useAuth'")
  })

  test('lib/firebase.ts strips firebase/auth exports', () => {
    const content = fs.readFileSync(path.join(repoRoot, 'lib/firebase.ts'), 'utf8')
    expect(content).not.toContain('firebase/auth')
    expect(content).not.toContain('signInWithGoogle')
    expect(content).not.toContain('GoogleAuthProvider')
  })

  test('pages/account/index.tsx and MailInRepairRequestForm.tsx use Auth0 user.sub', () => {
    const account = fs.readFileSync(path.join(repoRoot, 'pages/account/index.tsx'), 'utf8')
    const form = fs.readFileSync(path.join(repoRoot, 'components/services/MailInRepairRequestForm.tsx'), 'utf8')
    expect(account).toContain('user?.sub')
    expect(form).not.toContain('claimedByUid:')
    expect(form).not.toContain('claimedBySub:')
  })
})
