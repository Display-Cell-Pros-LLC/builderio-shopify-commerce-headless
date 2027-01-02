/**
 * /shop — dedicated product page, separate from repair services.
 *
 * Collection: Shopify collection handle from the server-side env var
 * SHOP_COLLECTION_HANDLE, falling back to the constant of the same name
 * ('shop') in lib/shop.ts. The default is a placeholder until the real collection exists.
 *
 * Shipping note: a product shows "Ships from iFixit" only when the Shopify
 * product has the tag "ships-from-ifixit" (case-insensitive). Add that tag to
 * each product that iFixit fulfills directly.
 *
 * Prices are the Shopify Storefront API prices, formatted only for display.
 */
import type { GetStaticProps } from 'next'
import Head from 'next/head'
import Image from 'next/image'
import Link from 'next/link'
import { PackageOpen, ShoppingBag, Truck } from 'lucide-react'
import { getLayoutProps } from '@lib/get-layout-props'
import { formatMoney } from '@lib/format-money'
import { getShopData, type ShopData } from '@lib/shop-data'

export const getStaticProps: GetStaticProps<
  ShopData & { theme: any }
> = async () => {
  const [shop, layoutProps] = await Promise.all([
    getShopData(),
    getLayoutProps().catch(() => ({ theme: null })),
  ])
  return {
    props: {
      ...shop,
      theme: layoutProps?.theme ?? null,
    },
    revalidate: 60,
  }
}

const title = 'Shop Parts, Tools & Accessories | Display & Cell Pros'
const description =
  'Browse parts, tools, and accessories from Display & Cell Pros LLC, an independent repair business in Spokane, Washington.'

export default function ShopPage({
  products = [],
  unavailable = false,
}: Partial<ShopData>) {
  return (
    <>
      <Head>
        <title>{title}</title>
        <meta key="description" name="description" content={description} />
        <link
          key="canonical"
          rel="canonical"
          href="https://www.displaycellpros.com/shop"
        />
        <meta key="og:title" property="og:title" content={title} />
        <meta
          key="og:description"
          property="og:description"
          content={description}
        />
        <meta key="og:type" property="og:type" content="website" />
        <meta
          key="og:url"
          property="og:url"
          content="https://www.displaycellpros.com/shop"
        />
      </Head>

      <div className="min-h-screen bg-canvas py-6 sm:py-10">
        <div className="w-full max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <nav
            aria-label="Breadcrumb"
            className="mb-5 text-sm text-neutral-600"
          >
            <Link href="/" className="hover:text-emerald-700 hover:underline">
              Home
            </Link>
            <span aria-hidden="true" className="mx-2">
              /
            </span>
            <span aria-current="page" className="font-medium text-neutral-900">
              Shop
            </span>
          </nav>

          <div className="mb-6">
            <p className="text-sm font-semibold uppercase tracking-wide text-emerald-700 mb-2">
              Parts, tools &amp; accessories
            </p>
            <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-neutral-900">
              Shop
            </h1>
            <p className="mt-3 max-w-2xl text-base leading-relaxed text-neutral-700">
              Browse products sold by Display &amp; Cell Pros. Looking for a
              repair?{' '}
              <Link
                href="/services"
                className="font-semibold text-emerald-700 underline underline-offset-2"
              >
                View our repair services
              </Link>
              {'.'}
            </p>
          </div>

          <p
            role="note"
            className="mb-8 rounded-xl border border-stone-300 bg-surface-muted px-4 py-3 text-sm leading-relaxed text-neutral-800"
          >
            Display &amp; Cell Pros LLC is an independent repair business and is
            not affiliated with, endorsed by, or sponsored by Apple Inc. or
            iFixit.
          </p>

          {products.length > 0 ? (
            <ul
              aria-label="Shop products"
              className="grid grid-cols-2 gap-3 sm:gap-6 lg:grid-cols-4"
            >
              {products.map((product, index) => {
                const href = `/product/${encodeURIComponent(product.handle)}`
                const price = product.price
                  ? formatMoney(
                      product.price.amount,
                      product.price.currencyCode
                    )
                  : ''
                const maxPrice = product.maxPrice
                  ? formatMoney(
                      product.maxPrice.amount,
                      product.maxPrice.currencyCode
                    )
                  : ''
                return (
                  <li
                    key={product.id}
                    className="overflow-hidden rounded-2xl border border-neutral-200 bg-white shadow-sm transition-shadow hover:shadow-md"
                  >
                    <Link
                      href={href}
                      className="group flex h-full flex-col rounded-2xl focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-emerald-500"
                    >
                      <div className="relative aspect-square w-full overflow-hidden bg-neutral-50">
                        {product.image ? (
                          <Image
                            src={product.image.url}
                            alt={product.image.altText}
                            fill
                            sizes="(min-width: 1280px) 296px, (min-width: 1024px) 25vw, (min-width: 640px) 50vw, 50vw"
                            priority={index === 0}
                            className="object-contain p-3 sm:p-5"
                          />
                        ) : (
                          <div className="flex h-full w-full flex-col items-center justify-center gap-2 text-neutral-500">
                            <PackageOpen
                              aria-hidden="true"
                              className="h-10 w-10"
                            />
                            <span className="text-xs">Image unavailable</span>
                          </div>
                        )}
                      </div>
                      <div className="flex flex-1 flex-col gap-2 p-3 sm:p-5">
                        <h2 className="break-words text-sm sm:text-base font-semibold text-neutral-900 group-hover:text-emerald-700">
                          {product.title}
                        </h2>
                        <p className="text-sm sm:text-lg font-bold text-emerald-700">
                          {price
                            ? maxPrice && maxPrice !== price
                              ? `${price} – ${maxPrice}`
                              : price
                            : 'See product page for price'}
                        </p>
                        {!product.availableForSale && (
                          <p className="text-xs sm:text-sm text-neutral-600">
                            Currently unavailable
                          </p>
                        )}
                        {product.shipsFromIFixit && (
                          <p className="mt-auto inline-flex items-center gap-1.5 pt-1 text-xs sm:text-sm font-medium text-neutral-700">
                            <Truck
                              aria-hidden="true"
                              className="h-4 w-4 shrink-0 text-emerald-700"
                            />
                            Ships from iFixit
                          </p>
                        )}
                      </div>
                    </Link>
                  </li>
                )
              })}
            </ul>
          ) : (
            <section className="rounded-2xl border border-neutral-200 bg-white px-5 py-12 sm:py-16 text-center">
              <ShoppingBag
                aria-hidden="true"
                className="mx-auto mb-4 h-10 w-10 text-emerald-700"
              />
              <h2 className="text-xl font-semibold text-neutral-900">
                {unavailable
                  ? 'The shop is temporarily unavailable'
                  : 'No products to show just yet'}
              </h2>
              <p className="mx-auto mt-2 max-w-md text-sm sm:text-base text-neutral-600">
                Please check back soon, or browse our other products and repair
                services.
              </p>
              <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
                <Link
                  href="/products"
                  className="inline-flex items-center justify-center rounded-lg bg-emerald-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800"
                >
                  Browse all products
                </Link>
                <Link
                  href="/services"
                  className="inline-flex items-center justify-center rounded-lg border border-neutral-300 bg-white px-4 py-2.5 text-sm font-semibold text-neutral-800 hover:bg-neutral-50"
                >
                  Repair services
                </Link>
              </div>
            </section>
          )}
        </div>
      </div>
    </>
  )
}
