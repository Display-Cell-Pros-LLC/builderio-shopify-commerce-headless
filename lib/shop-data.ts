import { storefrontFetch } from './shopify/client'
import {
  getShopCollectionHandle,
  shipsFromIFixit,
  type ShopMoney,
  type ShopProduct,
} from './shop'

const PAGE_SIZE = 50
const ALLOWED_IMAGE_HOSTS = [
  'cdn.shopify.com',
  'cdn.builder.io',
  'res.cloudinary.com',
]

export const SHOP_COLLECTION_QUERY = /* GraphQL */ `
  query getShopCollection($handle: String!, $first: Int!, $after: String) {
    collection(handle: $handle) {
      id
      handle
      products(first: $first, after: $after) {
        edges {
          node {
            id
            handle
            title
            availableForSale
            tags
            featuredImage {
              url
              altText
            }
            priceRange {
              minVariantPrice {
                amount
                currencyCode
              }
              maxVariantPrice {
                amount
                currencyCode
              }
            }
          }
        }
        pageInfo {
          hasNextPage
          endCursor
        }
      }
    }
  }
`

interface ShopResponse {
  collection: {
    products: {
      edges: Array<{
        node: {
          id: string
          handle: string
          title: string
          availableForSale: boolean
          tags?: string[]
          featuredImage?: { url: string; altText?: string | null } | null
          priceRange?: {
            minVariantPrice?: ShopMoney | null
            maxVariantPrice?: ShopMoney | null
          } | null
        } | null
      }>
      pageInfo: { hasNextPage: boolean; endCursor: string | null }
    }
  } | null
}

export interface ShopData {
  products: ShopProduct[]
  unavailable: boolean
}

function safeImage(
  image: { url: string; altText?: string | null } | null | undefined,
  title: string
): ShopProduct['image'] {
  if (!image?.url) return null
  try {
    const url = new URL(image.url)
    if (
      url.protocol !== 'https:' ||
      !ALLOWED_IMAGE_HOSTS.includes(url.hostname) ||
      url.port
    ) {
      return null
    }
    return { url: image.url, altText: image.altText || title }
  } catch {
    return null
  }
}

function money(value?: ShopMoney | null): ShopMoney | null {
  if (!value || typeof value.amount !== 'string') return null
  return { amount: value.amount, currencyCode: value.currencyCode || 'USD' }
}

export async function getShopData(): Promise<ShopData> {
  try {
    const handle = getShopCollectionHandle()
    const products: ShopProduct[] = []
    const seenProducts = new Set<string>()
    const seenCursors = new Set<string>()
    let after: string | null = null

    for (;;) {
      const res: Awaited<ReturnType<typeof storefrontFetch<ShopResponse>>> =
        await storefrontFetch<ShopResponse>({
          query: SHOP_COLLECTION_QUERY,
          variables: { handle, first: PAGE_SIZE, after },
        })

      if (!res.ok || !res.data) {
        throw new Error('Storefront collection request failed')
      }
      const collection = res.data.collection
      if (!collection) return { products: [], unavailable: false }

      for (const edge of collection.products.edges || []) {
        const node = edge?.node
        if (!node?.id || !node.handle || seenProducts.has(node.id)) continue
        seenProducts.add(node.id)
        products.push({
          id: node.id,
          handle: node.handle,
          title: node.title,
          image: safeImage(node.featuredImage, node.title),
          price: money(node.priceRange?.minVariantPrice),
          maxPrice: money(node.priceRange?.maxVariantPrice),
          availableForSale: node.availableForSale !== false,
          shipsFromIFixit: shipsFromIFixit(node.tags),
        })
      }

      const info = collection.products.pageInfo
      if (!info?.hasNextPage) break
      if (!info.endCursor || seenCursors.has(info.endCursor)) {
        throw new Error('Storefront collection pagination did not advance')
      }
      seenCursors.add(info.endCursor)
      after = info.endCursor
    }

    return { products, unavailable: false }
  } catch {
    console.warn(
      '[shop] Unable to load the Shop collection; showing an empty state.'
    )
    return { products: [], unavailable: true }
  }
}
