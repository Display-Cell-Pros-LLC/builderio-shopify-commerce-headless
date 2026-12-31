/**
 * @jest-environment jsdom
 */
const React = require('react')
const { createRoot } = require('react-dom/client')
const { act } = require('react-dom/test-utils')

let mockUser = null
jest.mock('@auth0/nextjs-auth0/client', () => ({
  useUser: () => ({ user: mockUser, error: null, isLoading: false }),
}))
jest.mock('next/link', () => {
  const React = require('react')
  return { __esModule: true, default: ({ children, ...props }) => React.createElement('a', props, children) }
})

const AdminProtectedRoute = require('../components/AdminProtectedRoute').default
const { AdminGuard } = require('../components/auth/AdminGuard')

global.IS_REACT_ACT_ENVIRONMENT = true

const guards = [
  ['AdminProtectedRoute', AdminProtectedRoute],
  ['AdminGuard', AdminGuard],
]

let container
let root

beforeEach(() => {
  mockUser = null
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  delete global.fetch
})

async function render(Guard) {
  await act(async () => {
    root.render(React.createElement(Guard, null, React.createElement('div', null, 'OWNER CONTENT')))
  })
  await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
  return container.textContent
}

describe.each(guards)('%s with Auth0 only', (_name, Guard) => {
  beforeEach(() => {
    global.fetch = jest.fn(async () => ({
      ok: true,
      json: async () => {
        const allowed = mockUser && ['cheyoung1983@gmail.com', 'ryan@displaycellpros.com'].includes(mockUser.email)
        const verified = mockUser && mockUser.email_verified === true
        return { authenticated: Boolean(verified), role: verified ? (allowed ? 'owner' : 'User') : null }
      },
    }))
  })

  test('signed out shows only Auth0 sign-in', async () => {
    const text = await render(Guard)
    expect(text).toMatch(/Sign in with Auth0/i)
    expect(text).not.toMatch(/Google/i)
    expect(text).not.toContain('OWNER CONTENT')
  })

  test.each(['cheyoung1983@gmail.com', 'ryan@displaycellpros.com'])('allows verified owner %s returned by the role API', async (email) => {
    mockUser = { sub: 'auth0|owner', email, email_verified: true }
    expect(await render(Guard)).toContain('OWNER CONTENT')
  })

  test('denies an unverified owner email', async () => {
    mockUser = { sub: 'auth0|owner', email: 'ryan@displaycellpros.com', email_verified: false }
    expect(await render(Guard)).not.toContain('OWNER CONTENT')
  })

  test('denies a verified user outside the owner allowlist', async () => {
    mockUser = { sub: 'auth0|other', email: 'someone@example.com', email_verified: true }
    expect(await render(Guard)).not.toContain('OWNER CONTENT')
  })

  test('denies an owner when the role API does not return an owner role', async () => {
    mockUser = { sub: 'auth0|owner', email: 'ryan@displaycellpros.com', email_verified: true }
    global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ authenticated: true, role: 'User' }) }))
    expect(await render(Guard)).not.toContain('OWNER CONTENT')
  })
})
