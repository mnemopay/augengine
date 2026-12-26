/**
 * Paid cases: which case needs which one-time unlock, and who owns what.
 * The store behind it is swappable (`PurchaseBackend`): StoreKit 2 in the
 * iPhone app (`purchases.ts`), a stub that simply unlocks on the web and in
 * development. The first case is always free.
 */
import type { KV } from "./review.js";

/** Non-consumable App Store product ids, by case id. Cases not listed are free. */
export const CASE_PRODUCTS: Readonly<Record<string, string>> = {
  deadair: "com.augengine.detective.case.deadair",
};

/**
 * Shown only where the store can't give a price (the web preview). The app
 * must show StoreKit's own localized price, never this.
 */
export const PRICE_PLACEHOLDER = "$2.99";

export type BuyResult = "bought" | "cancelled" | "failed";

export interface PurchaseBackend {
  /** "storekit" in the iPhone app; "web-stub" unlocks for free (web preview, development). */
  readonly kind: "storekit" | "web-stub";
  /** Localized price from the store, or null when the store can't say. */
  price(productId: string): Promise<string | null>;
  buy(productId: string): Promise<BuyResult>;
  /** Product ids the player owns right now. */
  owned(): Promise<string[]>;
  /** Ask the store to restore earlier purchases, then report what is owned. */
  restore(): Promise<string[]>;
}

export const OWNED_KEY = "midnight-casebook:owned-products";

function readOwned(kv: KV): string[] {
  try {
    const v = JSON.parse(kv.get(OWNED_KEY) ?? "[]") as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** Web / development: buying unlocks at once and is remembered on this device. */
export function webStubBackend(kv: KV): PurchaseBackend {
  return {
    kind: "web-stub",
    price: async () => null,
    buy: async (productId) => {
      const owned = new Set(readOwned(kv));
      owned.add(productId);
      kv.set(OWNED_KEY, JSON.stringify([...owned]));
      return "bought";
    },
    owned: async () => readOwned(kv),
    restore: async () => readOwned(kv),
  };
}

/**
 * What the game asks: is this case unlocked, unlock it, restore. Ownership is
 * cached on the device so the case-select screen can answer at once; the
 * store's answer replaces the cache whenever it can be reached.
 */
export class Entitlements {
  private ownedIds: Set<string>;

  constructor(
    readonly backend: PurchaseBackend,
    private readonly cache: KV,
  ) {
    this.ownedIds = new Set(readOwned(cache));
  }

  productFor(caseId: string): string | null {
    return CASE_PRODUCTS[caseId] ?? null;
  }

  isUnlocked(caseId: string): boolean {
    const p = this.productFor(caseId);
    return !p || this.ownedIds.has(p);
  }

  private remember(ids: string[]): void {
    this.ownedIds = new Set(ids);
    this.cache.set(OWNED_KEY, JSON.stringify(ids));
  }

  /** Ask the store what is owned (call at start-up). Keeps the cache if the store can't be reached. */
  async refresh(): Promise<void> {
    try {
      this.remember(await this.backend.owned());
    } catch {
      /* offline: the cache stands */
    }
  }

  /** The price label for a locked case. */
  async priceLabel(caseId: string): Promise<string> {
    const p = this.productFor(caseId);
    if (!p) return "";
    try {
      const fromStore = await this.backend.price(p);
      if (fromStore) return fromStore;
    } catch {
      /* fall through */
    }
    return this.backend.kind === "web-stub" ? PRICE_PLACEHOLDER : "";
  }

  async unlock(caseId: string): Promise<BuyResult> {
    const p = this.productFor(caseId);
    if (!p || this.ownedIds.has(p)) return "bought";
    let r: BuyResult;
    try {
      r = await this.backend.buy(p);
    } catch {
      r = "failed";
    }
    if (r === "bought") this.remember([...this.ownedIds, p]);
    return r;
  }

  /** Restore purchases. Returns the case ids that are unlocked afterwards and were locked before. */
  async restore(): Promise<string[]> {
    const before = new Set(this.ownedIds);
    this.remember(await this.backend.restore());
    return Object.entries(CASE_PRODUCTS)
      .filter(([, p]) => this.ownedIds.has(p) && !before.has(p))
      .map(([caseId]) => caseId);
  }
}
