export interface ShopMoney {
  amount: string
  currencyCode: string
}

export interface ShopProduct {
  id: string
  handle: string
  title: string
  image: { url: string; altText: string } | null
  price: ShopMoney | null
  maxPrice: ShopMoney | null
  availableForSale: boolean
  shipsFromIFixit: boolean
}

// Placeholder until the dedicated Shop collection handle is known.
// Server-side env override: SHOP_COLLECTION_HANDLE.
export const SHOP_COLLECTION_HANDLE = 'shop'
export const SHIPS_FROM_IFIXIT_TAG = 'ships-from-ifixit'

export function getShopCollectionHandle(): string {
  return process.env.SHOP_COLLECTION_HANDLE?.trim() || SHOP_COLLECTION_HANDLE
}

export function shipsFromIFixit(tags?: string[] | null): boolean {
  return (
    Array.isArray(tags) &&
    tags.some(
      (tag) =>
        typeof tag === 'string' &&
        tag.trim().toLowerCase() === SHIPS_FROM_IFIXIT_TAG
    )
  )
}
