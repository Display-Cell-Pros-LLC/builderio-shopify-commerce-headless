/**
 * @jest-environment jsdom
 */
const React = require('react')
const { createRoot } = require('react-dom/client')
const { act } = require('react-dom/test-utils')

const mockStorefrontFetch = jest.fn()
let mockUI = {}

jest.mock('../lib/shopify/client', () => ({
  storefrontFetch: (...args) => mockStorefrontFetch(...args),
}))
jest.mock('../lib/get-layout-props', () => ({
  getLayoutProps: jest.fn(async () => ({ theme: null })),
}))
jest.mock('next/head', () => ({
  __esModule: true,
  default: ({ children }) => children,
}))
jest.mock('next/link', () => {
  const React = require('react')
  return {
    __esModule: true,
    default: ({ children, ...props }) =>
      React.createElement('a', props, children),
  }
})
jest.mock('@builder.io/react', () => ({
  BuilderComponent: () => null,
  builder: { get: jest.fn() },
}))
jest.mock('@config/builder', () => ({ __esModule: true, default: {} }))
jest.mock('../context/CartContext', () => ({
  useCart: () => ({ totalQuantity: 0, items: [] }),
}))
jest.mock('../context', () => ({
  useWishlist: () => ({ totalItems: 0, isLoaded: true }),
}))
jest.mock('@components/common/context', () => ({
  useUI: () => mockUI,
}))
jest.mock('../components/common/Searchbar', () => ({
  __esModule: true,
  default: () => null,
}))
jest.mock('@components/common/Link', () => {
  const React = require('react')
  return {
    __esModule: true,
    default: ({ children, ...props }) =>
      React.createElement('a', props, children),
  }
})
jest.mock('@components/icons', () => ({ Bag: () => null }))

const { default: ShopPage, getStaticProps } = require('../pages/shop')
const Navbar = require('../components/common/Navbar').default

global.IS_REACT_ACT_ENVIRONMENT = true

const originalHandle = process.env.SHOP_COLLECTION_HANDLE
let container
let root

beforeEach(() => {
  delete process.env.SHOP_COLLECTION_HANDLE
  mockStorefrontFetch.mockReset()
  mockUI = {}
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  if (originalHandle === undefined) delete process.env.SHOP_COLLECTION_HANDLE
  else process.env.SHOP_COLLECTION_HANDLE = originalHandle
  jest.restoreAllMocks()
})

function product(id, overrides = {}) {
  return {
    id,
    handle: 'item-' + id,
    title: 'Test item ' + id,
    availableForSale: true,
    tags: [],
    featuredImage: {
      url: 'https://cdn.shopify.com/s/files/item-' + id + '.png',
      altText: null,
    },
    priceRange: {
      minVariantPrice: { amount: '24.99', currencyCode: 'USD' },
      maxVariantPrice: { amount: '24.99', currencyCode: 'USD' },
    },
    ...overrides,
  }
}

function collection(nodes, pageInfo = { hasNextPage: false, endCursor: null }) {
  return {
    ok: true,
    status: 200,
    data: {
      collection: {
        products: { edges: nodes.map((node) => ({ node })), pageInfo },
      },
    },
  }
}

async function render(element) {
  await act(async () => root.render(element))
}

async function renderShop() {
  const result = await getStaticProps({})
  expect(result.revalidate).toBe(60)
  expect(result.notFound).toBeUndefined()
  expect(JSON.parse(JSON.stringify(result.props))).toEqual(result.props)
  await render(React.createElement(ShopPage, result.props))
  return result
}

const disclaimer =
  'Display & Cell Pros LLC is an independent repair business and is not affiliated with, endorsed by, or sponsored by Apple Inc. or iFixit.'

describe('/shop', () => {
  test('renders the collection grid with Shopify prices and existing product links', async () => {
    mockStorefrontFetch.mockResolvedValue(
      collection([
        product('a', { tags: ['ships-from-ifixit'] }),
        product('b', {
          availableForSale: false,
          featuredImage: null,
          priceRange: {
            minVariantPrice: { amount: '108.0', currencyCode: 'USD' },
            maxVariantPrice: { amount: '120.5', currencyCode: 'USD' },
          },
          compareAtPriceRange: {
            minVariantPrice: { amount: '200.0', currencyCode: 'USD' },
          },
        }),
      ])
    )
    await renderShop()

    expect(mockStorefrontFetch.mock.calls[0][0].variables).toEqual({
      handle: 'shop',
      first: 50,
      after: null,
    })
    const grid = container.querySelector('ul[aria-label="Shop products"]')
    const items = Array.from(grid.querySelectorAll('li'))
    expect(items).toHaveLength(2)
    expect(items[0].querySelector('a').getAttribute('href')).toBe(
      '/product/item-a'
    )
    expect(
      decodeURIComponent(items[0].querySelector('img').getAttribute('src'))
    ).toContain('item-a.png')
    expect(items[0].querySelector('img').getAttribute('alt')).toBe(
      'Test item a'
    )
    expect(items[0].textContent).toContain('Test item a')
    expect(items[0].textContent).toContain('$24.99')
    expect(items[1].querySelector('a').getAttribute('href')).toBe(
      '/product/item-b'
    )
    expect(items[1].textContent).toContain('$108.00 – $120.50')
    expect(items[1].textContent).toContain('Image unavailable')
    expect(items[1].textContent).toContain('Currently unavailable')
    expect(container.textContent).not.toContain('$200.00')
    expect(container.querySelector('[role="note"]').textContent).toBe(
      disclaimer
    )
  })

  test('shows Ships from iFixit only for products with the ships-from-ifixit tag', async () => {
    mockStorefrontFetch.mockResolvedValue(
      collection([
        product('tagged', { tags: ['tool', 'ships-from-ifixit'] }),
        product('case', { tags: [' Ships-From-iFixit '] }),
        product('plain', { tags: [], vendor: 'iFixit' }),
        product('missing', { tags: undefined }),
        product('similar', { tags: ['not-ships-from-ifixit'] }),
      ])
    )
    await renderShop()
    const notes = Array.from(
      container.querySelectorAll('ul[aria-label="Shop products"] li')
    ).map((li) => li.textContent.includes('Ships from iFixit'))
    expect(notes).toEqual([true, true, false, false, false])
    expect(mockStorefrontFetch.mock.calls[0][0].query).toMatch(/\btags\b/)
  })

  test('uses the SHOP_COLLECTION_HANDLE override and loads every page', async () => {
    process.env.SHOP_COLLECTION_HANDLE = '  collective-shop  '
    mockStorefrontFetch
      .mockResolvedValueOnce(
        collection([product('a')], { hasNextPage: true, endCursor: 'cursor-1' })
      )
      .mockResolvedValueOnce(collection([product('b')]))
    await renderShop()
    expect(
      mockStorefrontFetch.mock.calls.map(([options]) => options.variables)
    ).toEqual([
      { handle: 'collective-shop', first: 50, after: null },
      { handle: 'collective-shop', first: 50, after: 'cursor-1' },
    ])
    expect(
      container.querySelectorAll('ul[aria-label="Shop products"] li')
    ).toHaveLength(2)
  })

  test.each([
    [
      'missing',
      () =>
        Promise.resolve({ ok: true, status: 200, data: { collection: null } }),
      'No products to show just yet',
    ],
    [
      'empty',
      () => Promise.resolve(collection([])),
      'No products to show just yet',
    ],
    [
      'API error',
      () => Promise.resolve({ ok: false, status: 500 }),
      'The shop is temporarily unavailable',
    ],
    [
      'thrown error',
      () => Promise.reject(new Error('offline')),
      'The shop is temporarily unavailable',
    ],
  ])(
    'renders a friendly empty state and disclaimer when the collection is %s',
    async (_name, response, message) => {
      jest.spyOn(console, 'warn').mockImplementation(() => {})
      process.env.SHOP_COLLECTION_HANDLE = '   '
      mockStorefrontFetch.mockImplementation(response)
      await renderShop()
      expect(mockStorefrontFetch.mock.calls[0][0].variables.handle).toBe('shop')
      expect(
        container.querySelector('ul[aria-label="Shop products"]')
      ).toBeNull()
      expect(container.textContent).toContain(message)
      expect(container.querySelector('[role="note"]').textContent).toBe(
        disclaimer
      )
    }
  )

  test('still renders when layout data fails', async () => {
    const { getLayoutProps } = require('../lib/get-layout-props')
    getLayoutProps.mockRejectedValueOnce(new Error('layout offline'))
    mockStorefrontFetch.mockResolvedValue(collection([]))
    await renderShop()
    expect(container.textContent).toContain('No products to show just yet')
  })

  test('sets its own SEO title and description', () => {
    const fs = require('node:fs')
    const path = require('node:path')
    const source = fs.readFileSync(
      path.join(__dirname, '../pages/shop.tsx'),
      'utf8'
    )
    expect(source).toContain("import Head from 'next/head'")
    expect(source).toContain('<title>{title}</title>')
    expect(source).toContain(
      '<meta key="description" name="description" content={description} />'
    )
  })
})

describe('Shop navigation', () => {
  test.each([
    ['default', undefined],
    ['custom', [{ link: '/services-faq', title: 'Services & FAQ' }]],
  ])(
    'shows a separate Shop link on desktop and mobile with %s navigation',
    async (_name, links) => {
      mockUI = { navigationLinks: links }
      await render(React.createElement(Navbar))

      const assertSeparate = (containerEl) => {
        const shop = Array.from(containerEl.querySelectorAll('a[href="/shop"]'))
        const services = containerEl.querySelector('a[href="/services-faq"]')
        expect(shop).toHaveLength(1)
        expect(shop[0].textContent).toBe('Shop')
        expect(services).not.toBeNull()
        expect(services.contains(shop[0])).toBe(false)
        expect(shop[0].parentElement).toBe(services.parentElement)
      }

      assertSeparate(
        container.querySelector('nav[aria-label="Main Navigation"]')
      )
      expect(container.querySelector('#mobile-navigation-drawer')).toBeNull()

      const toggle = container.querySelector('#mobile-menu-toggle-btn')
      await act(async () =>
        toggle.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      )
      const drawer = container.querySelector('#mobile-navigation-drawer')
      document.body.addEventListener(
        'click',
        (event) => event.preventDefault(),
        { once: true }
      )
      assertSeparate(drawer)

      await act(async () =>
        drawer
          .querySelector('a[href="/shop"]')
          .dispatchEvent(
            new window.MouseEvent('click', { bubbles: true, cancelable: true })
          )
      )
      expect(container.querySelector('#mobile-navigation-drawer')).toBeNull()
    }
  )

  test('does not duplicate a custom Shop link', async () => {
    mockUI = { navigationLinks: [{ link: '/shop', title: 'Shop' }] }
    await render(React.createElement(Navbar))
    expect(
      container.querySelectorAll(
        'nav[aria-label="Main Navigation"] a[href="/shop"]'
      )
    ).toHaveLength(1)
  })
})
