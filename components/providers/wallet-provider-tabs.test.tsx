import { Keypair } from "@stellar/stellar-sdk";
import { useContext, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { walletProblem } from "@/components/trade/step-feedback";
import { createDeviceWallet } from "@/lib/wallet/device-wallet";
import { PrivyAdapterContext, type PrivyAdapter, type PrivyAdapterSlot } from "@/lib/wallet/privy-adapter";
import { useWalletContext, type WalletContextValue } from "@/lib/wallet/use-wallet";

// WP-51: the owner's R1 take on pairy.org (21 Dec). Varial (formerly
// Freighter) had been selected in this Chrome profile before; tabs 2 and 3
// were opened before the owner signed in with Privy in tab 1, and kept the old
// Varial selection: their trade rooms said "The connected wallet is GDRJ…LD5Q,
// but this step must be signed by GBZJ…3OJR". Here each tab is a real
// WalletProvider with its own state, sessionStorage and window; localStorage is
// the browser's, shared, and tells the other tabs of a change with a `storage`
// event as a browser does. Privy and Varial are stand-ins; the device key is real.
vi.hoisted(() => vi.stubEnv("NEXT_PUBLIC_PRIVY_APP_ID", "test-app-id"));

// React's commit loop in small, as in app/(app)/onboard/google-return.test.tsx:
// each mounted component keeps its state and refs across renders, a state
// change asks for a render, and the effects whose dependencies changed run
// after it, with their cleanups.
type Instance = { store: unknown[]; effects: Map<number, { deps?: unknown[]; cleanup?: () => void }>; queue: (() => void)[]; i: number };
const hooks = vi.hoisted(() => ({ current: null as Instance | null, dirty: false }));
vi.mock("react", async (importOriginal) => {
  const React = await importOriginal<typeof import("react")>();
  const reactState = React.useState;
  const reactRef = React.useRef;
  const reactEffect = React.useEffect;
  const same = (a?: unknown[], b?: unknown[]) => !!a && !!b && a.length === b.length && a.every((x, k) => Object.is(x, b[k]));
  return {
    ...React,
    useState: (init: unknown) => {
      const h = hooks.current;
      if (!h) return reactState(init);
      const i = h.i++;
      if (!(i in h.store)) h.store[i] = typeof init === "function" ? (init as () => unknown)() : init;
      const set = (v: unknown) => {
        const next = typeof v === "function" ? (v as (old: unknown) => unknown)(h.store[i]) : v;
        if (Object.is(next, h.store[i])) return;
        h.store[i] = next;
        hooks.dirty = true;
      };
      return [h.store[i], set];
    },
    useRef: (init: unknown) => {
      const h = hooks.current;
      if (!h) return reactRef(init);
      const i = h.i++;
      if (!(i in h.store)) h.store[i] = { current: init };
      return h.store[i];
    },
    useEffect: (fn: () => unknown, deps?: unknown[]) => {
      const h = hooks.current;
      if (!h) return reactEffect(fn as () => void, deps);
      const i = h.i++;
      if (h.effects.has(i) && same(h.effects.get(i)!.deps, deps)) return;
      h.queue.push(() => {
        h.effects.get(i)?.cleanup?.();
        const cleanup = fn();
        h.effects.set(i, { deps, cleanup: typeof cleanup === "function" ? (cleanup as () => void) : undefined });
      });
    },
  };
});

vi.mock("@/components/wallet/pincode-dialog", () => ({ PincodeDialog: () => null }));
vi.mock("@/components/wallet/sign-confirm-dialog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/wallet/sign-confirm-dialog")>()),
  SignConfirmDialog: () => null,
}));
const kp = Keypair.random();
const VARIAL = vi.hoisted(() => ({ account: "" }));
vi.mock("@/lib/wallet/freighter", () => ({
  connectFreighter: async () => VARIAL.account,
  disconnectFreighter: async () => {},
  signMessageWithFreighter: async () => "c2lnbmF0dXJl",
  signTransactionWithFreighter: async (_address: string, xdr: string) => xdr,
}));
vi.mock("@/lib/stellar/horizon", () => ({ loadAccount: async () => ({}), fundWithFriendbot: async () => {}, explorerTxUrl: () => "" }));
// Pairy's session cookie: one per browser, so every tab sees the same account. A tab can
// also hold its own cached auth.me (staleTime 60 s), set on its window, which lags behind.
const session = vi.hoisted(() => ({ publicKey: null as string | null }));
vi.mock("@/lib/auth/use-session", () => ({
  useSession: () => {
    const cached = (globalThis as { window?: { session?: string | null } }).window?.session;
    return { publicKey: cached === undefined ? session.publicKey : cached, loading: false };
  },
}));

const { WalletProvider } = await import("./wallet-provider");

/** The Web Storage API in memory. */
class MemoryStorage implements Storage {
  private items = new Map<string, string>();
  get length() {
    return this.items.size;
  }
  key(i: number) {
    return [...this.items.keys()][i] ?? null;
  }
  getItem(k: string) {
    return this.items.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.items.set(k, String(v));
  }
  removeItem(k: string) {
    this.items.delete(k);
  }
  clear() {
    this.items.clear();
  }
}

/** The browser's localStorage: a change made in one tab fires `storage` in every other open tab of the origin, not in its own. */
class BrowserStorage extends MemoryStorage {
  readonly tabs = new Set<EventTarget>();
  setItem(k: string, v: string) {
    const old = this.getItem(k);
    super.setItem(k, v);
    this.tell(k, old, String(v));
  }
  removeItem(k: string) {
    const old = this.getItem(k);
    super.removeItem(k);
    this.tell(k, old, null);
  }
  private tell(key: string, oldValue: string | null, newValue: string | null) {
    const writer = (globalThis as { window?: unknown }).window;
    for (const tab of this.tabs) {
      if (tab !== writer) tab.dispatchEvent(Object.assign(new Event("storage"), { key, oldValue, newValue }));
    }
  }
}

const SELECTION = "pairy:wallet";
const PIN = "correct horse";
// Stand-ins for the owner's two accounts: the Varial one selected long ago (GDRJ…LD5Q) and the Privy one (GBZJ…3OJR).
const OLD_VARIAL = Keypair.random().publicKey();
const PRIVY = kp.publicKey();

/** Privy as PrivyLayer hands it to a tab's provider. */
function privy(state: { ready: boolean; authenticated: boolean; address?: string }): PrivyAdapter {
  return {
    ready: state.ready,
    authenticated: state.authenticated,
    loginLabel: state.authenticated ? "k…@gmail.com" : null,
    login: async () => {},
    logout: async () => {},
    stellarAddress: () => state.address ?? null,
    createStellarWallet: async () => PRIVY,
    signRawHash: async (_address, hash32) => new Uint8Array(kp.sign(Buffer.from(hash32))),
    exportKey: async () => {},
  };
}

let browser: BrowserStorage;

/** One page load in one tab: the (app) layout's WalletProvider, and a page under it that reads the wallet. */
function openTab() {
  const instance = (): Instance => ({ store: [], effects: new Map(), queue: [], i: 0 });
  const tab = {
    provider: instance(),
    win: new EventTarget(),
    session: new MemoryStorage(),
    slot: null as PrivyAdapterSlot | null,
    ctx: null as WalletContextValue | null,
  };
  browser.tabs.add(tab.win);
  const ProviderHost = ({ children }: { children: ReactNode }) => {
    hooks.current = tab.provider;
    tab.provider.i = 0;
    try {
      return WalletProvider({ children });
    } finally {
      hooks.current = null;
    }
  };
  const Page = () => {
    tab.slot = useContext(PrivyAdapterContext);
    tab.ctx = useWalletContext();
    return null;
  };
  /** This tab's page is the one running: its window and sessionStorage, so its writes reach the other tabs only. */
  const enter = () => {
    vi.stubGlobal("window", tab.win);
    vi.stubGlobal("sessionStorage", tab.session);
  };
  const render = () => {
    enter();
    hooks.dirty = false;
    renderToStaticMarkup(
      <ProviderHost>
        <Page />
      </ProviderHost>,
    );
    for (const run of tab.provider.queue.splice(0)) run();
  };
  const flush = () => {
    render();
    for (let n = 0; hooks.dirty && n < 50; n++) render();
  };
  render();
  return {
    win: tab.win,
    ctx: () => tab.ctx!,
    /** This tab's own cached auth.me, until React Query fetches it again. */
    cacheSession: (publicKey: string | null) => Object.assign(tab.win, { session: publicKey }),
    /** Something the user does in this tab. */
    act: <T,>(fn: (ctx: WalletContextValue) => T): T => {
      enter();
      return fn(tab.ctx!);
    },
    /** PrivyLayer's effect: hands the provider Privy's state in this tab. */
    setPrivy: (adapter: PrivyAdapter) => {
      tab.slot!.setAdapter(adapter);
      flush();
    },
    /** The claim button's check in the trade room (components/trade/step-feedback.tsx): null when this tab can sign for `account`. */
    problemFor: (account: string) => walletProblem(tab.ctx!.wallet, tab.ctx!.ready, account),
    until: (check: () => void, timeout = 10_000) =>
      vi.waitFor(
        () => {
          flush();
          check();
        },
        { timeout, interval: 5 },
      ),
    quiet: async () => {
      for (let n = 0; n < 10; n++) {
        flush();
        await new Promise((r) => setTimeout(r, 5));
      }
      flush();
    },
    /** The page goes away (F5, or the tab is closed): effects are cleaned up; the storages stay. */
    unload: () => {
      for (const e of tab.provider.effects.values()) e.cleanup?.();
      browser.tabs.delete(tab.win);
    },
  };
}
type Tab = ReturnType<typeof openTab>;
const saved = () => JSON.parse(browser.getItem(SELECTION) ?? "null") as unknown;
const selected = (tab: Tab) => (tab.ctx().wallet ? { kind: tab.ctx().wallet!.kind, publicKey: tab.ctx().wallet!.publicKey } : null);

describe("one wallet across the tabs of a browser, and the signed-in account decides (WP-51)", () => {
  const tabs: Tab[] = [];
  const open = () => {
    const tab = openTab();
    tabs.push(tab);
    return tab;
  };
  beforeEach(() => {
    browser = new BrowserStorage();
    vi.stubGlobal("localStorage", browser);
    session.publicKey = null;
    VARIAL.account = OLD_VARIAL;
  });
  afterEach(() => {
    for (const tab of tabs.splice(0)) tab.unload();
    vi.unstubAllGlobals();
    hooks.current = null;
  });
  afterAll(() => vi.unstubAllEnvs());

  it("R1: a tab opened before the Privy sign-in in another tab signs as the new account, with no reload, and F5 keeps it", async () => {
    // The old selection: Varial, chosen in this profile long before; nobody signed in.
    browser.setItem(SELECTION, JSON.stringify({ kind: "freighter", publicKey: OLD_VARIAL }));
    const onboard = open();
    const listing = open();
    for (const tab of [onboard, listing]) {
      tab.setPrivy(privy({ ready: true, authenticated: false }));
      await tab.until(() => expect(tab.ctx().ready).toBe(true));
    }
    expect(selected(listing)).toEqual({ kind: "freighter", publicKey: OLD_VARIAL });

    // Tab 1, /onboard: Continue with email or Google. Privy logs in on GBZJ, the provider selects that
    // wallet, and Pairy's sign-in makes it the session (the cookie every tab sends).
    onboard.setPrivy(privy({ ready: true, authenticated: true, address: PRIVY }));
    await onboard.act((ctx) => ctx.connectPrivy!());
    session.publicKey = PRIVY;
    await onboard.until(() => expect(selected(onboard)).toEqual({ kind: "privy", publicKey: PRIVY }));

    // Tab 2: the buyer's trade opened there under the GBZJ session. Its Privy never heard of that login.
    await listing.until(() => expect(listing.problemFor(PRIVY)).toBeNull());
    expect(selected(listing)).toEqual({ kind: "privy", publicKey: PRIVY });
    // A stale tab never writes the old Varial selection back over the newer one.
    await listing.quiet();
    expect(saved()).toEqual({ kind: "privy", publicKey: PRIVY });

    // F5 in tab 2: the same wallet after the reload.
    listing.unload();
    const reloaded = open();
    reloaded.setPrivy(privy({ ready: true, authenticated: true, address: PRIVY }));
    await reloaded.until(() => expect(reloaded.problemFor(PRIVY)).toBeNull());
    expect(selected(reloaded)).toEqual({ kind: "privy", publicKey: PRIVY });
    expect(saved()).toEqual({ kind: "privy", publicKey: PRIVY });
  });

  it("a wallet forgotten in one tab (Log out) is forgotten in the others", async () => {
    browser.setItem(SELECTION, JSON.stringify({ kind: "freighter", publicKey: OLD_VARIAL }));
    const [wallet, other] = [open(), open()];
    for (const tab of [wallet, other]) {
      tab.setPrivy(privy({ ready: true, authenticated: false }));
      await tab.until(() => expect(selected(tab)).toEqual({ kind: "freighter", publicKey: OLD_VARIAL }));
    }
    await wallet.act((ctx) => ctx.disconnect());
    await other.until(() => expect(other.ctx().wallet).toBeNull());
    expect(saved()).toBeNull();
  });

  it.each([
    ["the key on this device", "device"],
    ["the Privy wallet", "privy"],
  ] as const)("Log out in one tab forgets %s in a tab whose cached session still says signed in", async (_name, kind) => {
    const account = kind === "device" ? await createDeviceWallet(PIN, browser) : PRIVY;
    browser.setItem(SELECTION, JSON.stringify({ kind, publicKey: account }));
    const [wallet, other] = [open(), open()];
    for (const tab of [wallet, other]) {
      tab.cacheSession(account);
      tab.setPrivy(privy(kind === "privy" ? { ready: true, authenticated: true, address: account } : { ready: true, authenticated: false }));
      await tab.until(() => expect(selected(tab)).toEqual({ kind, publicKey: account }));
    }
    // /wallet's Log out in tab 1: the server ends the session and tab 1 drops its cache, then the wallet is forgotten.
    wallet.cacheSession(null);
    await wallet.act((ctx) => ctx.disconnect());
    await wallet.until(() => expect(wallet.ctx().wallet).toBeNull());
    // Tab 2 still has auth.me cached as signed in (fresh for 60 s), and its Privy may not have heard of the logout yet.
    await other.quiet();
    expect(selected(other)).toBeNull();
    expect(saved()).toBeNull();
  });

  it("a page brought back from the back/forward cache, which heard no storage event, reads the selection again", async () => {
    browser.setItem(SELECTION, JSON.stringify({ kind: "freighter", publicKey: OLD_VARIAL }));
    const tab = open();
    tab.setPrivy(privy({ ready: true, authenticated: false }));
    await tab.until(() => expect(selected(tab)).toEqual({ kind: "freighter", publicKey: OLD_VARIAL }));
    // Chosen elsewhere while this page sat in the cache: no event reached it.
    browser.tabs.delete(tab.win);
    browser.setItem(SELECTION, JSON.stringify({ kind: "privy", publicKey: PRIVY }));
    browser.tabs.add(tab.win);
    tab.win.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
    await tab.until(() => expect(selected(tab)).toEqual({ kind: "privy", publicKey: PRIVY }));
  });

  it("a tab whose saved wallet is not the signed-in account uses the Privy wallet logged in on that account, and saves nothing", async () => {
    // However the saved selection fell behind the session, the session wins when this browser can sign for it.
    browser.setItem(SELECTION, JSON.stringify({ kind: "freighter", publicKey: OLD_VARIAL }));
    session.publicKey = PRIVY;
    const tab = open();
    tab.setPrivy(privy({ ready: true, authenticated: true, address: PRIVY }));
    await tab.until(() => expect(tab.problemFor(PRIVY)).toBeNull());
    expect(selected(tab)).toEqual({ kind: "privy", publicKey: PRIVY });
    // Worked out in each tab, never saved: no tab writes over a choice made in another.
    await tab.quiet();
    expect(saved()).toEqual({ kind: "freighter", publicKey: OLD_VARIAL });
  });

  it("a session on the key stored in this browser selects that key; its pincode is still asked at each signature", async () => {
    const device = await createDeviceWallet(PIN, browser);
    browser.setItem(SELECTION, JSON.stringify({ kind: "freighter", publicKey: OLD_VARIAL }));
    session.publicKey = device;
    const tab = open();
    tab.setPrivy(privy({ ready: true, authenticated: false }));
    await tab.until(() => expect(tab.problemFor(device)).toBeNull());
    expect(selected(tab)).toEqual({ kind: "device", publicKey: device });
  });

  it("never picks a wallet this browser cannot sign for the session with: the mismatch stays for the screens to explain", async () => {
    const device = await createDeviceWallet(PIN, browser);
    const otherVarial = Keypair.random().publicKey();
    browser.setItem(SELECTION, JSON.stringify({ kind: "freighter", publicKey: OLD_VARIAL }));
    // Signed in with another Varial account; Privy here is on another address; the key here is another one.
    session.publicKey = otherVarial;
    const tab = open();
    tab.setPrivy(privy({ ready: true, authenticated: true, address: PRIVY }));
    await tab.quiet();
    expect(selected(tab)).toEqual({ kind: "freighter", publicKey: OLD_VARIAL });
    expect(tab.problemFor(otherVarial)).toContain("must be signed by");
    expect(selected(tab)?.publicKey).not.toBe(device);
  });

  it("does not follow a Privy session that is not logged in, or whose logout is owed (R2-1)", async () => {
    browser.setItem(SELECTION, JSON.stringify({ kind: "freighter", publicKey: OLD_VARIAL }));
    session.publicKey = PRIVY;
    const loggedOut = open();
    loggedOut.setPrivy(privy({ ready: true, authenticated: false }));
    await loggedOut.quiet();
    expect(selected(loggedOut)).toEqual({ kind: "freighter", publicKey: OLD_VARIAL });
    loggedOut.unload();

    browser.setItem("pairy:privy-logout", "1");
    const owed = open();
    // The provider pays the debt as soon as Privy is ready; until Privy says it is logged out, the wallet is not taken.
    owed.setPrivy({ ...privy({ ready: true, authenticated: true, address: PRIVY }), logout: () => new Promise<void>(() => {}) });
    await owed.quiet();
    expect(selected(owed)).toEqual({ kind: "freighter", publicKey: OLD_VARIAL });
  });
});
