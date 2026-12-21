import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ usePathname: () => "/trades/5f0c1f8e-0000-4000-8000-000000000000" }));

const { WalletHint, walletProblem } = await import("./step-feedback");

const VARIAL = "GDRJ7JMJPBAGHKLP5JZJ6S6CP3OZ2ZURM23RBHR2N56MDOFSOOLQLD5Q";
const PRIVY = "GBZJTKUJ7CT7CBNS4MN7QWNZQABIFISVVNTIZWMGFDMSGIUKKWLY3OJR";
const wallet = { kind: "freighter" as const, publicKey: VARIAL, signTransaction: async (xdr: string) => xdr };

describe("WalletHint (WP-51)", () => {
  it("does not leave a wallet that cannot sign as a dead end: it links to the wallet picker and back to this page", () => {
    const problem = walletProblem(wallet, true, PRIVY);
    expect(problem).toBe("The connected wallet is GDRJ…LD5Q, but this step must be signed by GBZJ…3OJR.");
    const html = renderToStaticMarkup(<WalletHint problem={problem} />);
    expect(html).toMatch(/<a[^>]*href="\/onboard\?next=%2Ftrades%2F5f0c1f8e-0000-4000-8000-000000000000"[^>]*>Switch wallet<\/a>/);
  });

  it("keeps Open wallet for no wallet, and adds nothing while the wallet loads or when it can sign", () => {
    expect(renderToStaticMarkup(<WalletHint problem={walletProblem(null, true, PRIVY)} />)).toMatch(/<a[^>]*href="\/wallet"[^>]*>Open wallet<\/a>/);
    expect(renderToStaticMarkup(<WalletHint problem={walletProblem(null, false, PRIVY)} />)).not.toContain("<a");
    expect(renderToStaticMarkup(<WalletHint problem={walletProblem({ ...wallet, publicKey: PRIVY }, true, PRIVY)} />)).toBe("");
  });
});
