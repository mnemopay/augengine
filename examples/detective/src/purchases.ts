/**
 * The store behind paid cases. In the iPhone app: StoreKit 2 through
 * @capgo/native-purchases (v9, built for Capacitor 9). Everywhere else: the
 * web stub, which unlocks for free. See MOBILE.md for the App Store Connect
 * product to create.
 *
 * Ownership is read from StoreKit's current entitlements on the device
 * (StoreKit 2 verifies the signed transactions itself). There is no server
 * receipt check: this unlocks a single-player case, nothing more.
 */
import { NativePurchases, PURCHASE_TYPE } from "@capgo/native-purchases";
import { CASE_PRODUCTS, Entitlements, webStubBackend, type BuyResult, type PurchaseBackend } from "./purchases-core.js";
import { localKV } from "./review.js";
import { isNative, platform } from "./native.js";

const ALL_PRODUCTS = Object.values(CASE_PRODUCTS);

function storeKitBackend(): PurchaseBackend {
  const owned = async (): Promise<string[]> => {
    const { purchases } = await NativePurchases.getPurchases({ productType: PURCHASE_TYPE.INAPP, onlyCurrentEntitlements: true });
    return [...new Set(purchases.map((p) => p.productIdentifier).filter((id) => ALL_PRODUCTS.includes(id)))];
  };
  return {
    kind: "storekit",
    async price(productId) {
      const { products } = await NativePurchases.getProducts({ productIdentifiers: [productId], productType: PURCHASE_TYPE.INAPP });
      return products.find((p) => p.identifier === productId)?.priceString ?? products[0]?.priceString ?? null;
    },
    async buy(productId): Promise<BuyResult> {
      try {
        const t = await NativePurchases.purchaseProduct({ productIdentifier: productId, productType: PURCHASE_TYPE.INAPP, quantity: 1 });
        return t.productIdentifier === productId ? "bought" : "failed";
      } catch (err) {
        return /cancel/i.test(String((err as Error)?.message ?? err)) ? "cancelled" : "failed";
      }
    },
    owned,
    async restore() {
      await NativePurchases.restorePurchases();
      return owned();
    },
  };
}

/** StoreKit in the iOS app; the free-unlock stub on the web and in development. */
export const entitlements = new Entitlements(isNative && platform === "ios" ? storeKitBackend() : webStubBackend(localKV), localKV);
