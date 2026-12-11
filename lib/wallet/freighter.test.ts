import { Account, Keypair } from "@stellar/stellar-sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { buildClaimTransaction } from "@/lib/stellar/settlement";

// A stand-in for @creit.tech/stellar-wallets-kit 2.7.1 with its Freighter
// module selected. Before every call the kit's FreighterModule runs
// runChecks(), which throws "Freighter is not connected" when freighter-api's
// isConnected() says no, and rejects with parseError(e): { code: -1, message }.
// Other refusals reach the kit as freighter-api's `error` and are rejected as they are.
const varial = vi.hoisted(() => ({ connected: true, signTransaction: vi.fn(), signMessage: vi.fn() }));
vi.mock("@creit.tech/stellar-wallets-kit/sdk", () => {
  const checked =
    <A extends unknown[], R>(fn: (...args: A) => Promise<R>) =>
    async (...args: A) => {
      if (!varial.connected) throw { code: -1, message: "Freighter is not connected" };
      return fn(...args);
    };
  return {
    StellarWalletsKit: {
      init: () => {},
      signTransaction: checked((...args: unknown[]) => varial.signTransaction(...args)),
      signMessage: checked((...args: unknown[]) => varial.signMessage(...args)),
    },
  };
});
vi.mock("@creit.tech/stellar-wallets-kit/modules/freighter", () => ({ FreighterModule: class {}, FREIGHTER_ID: "freighter" }));
vi.mock("@creit.tech/stellar-wallets-kit/types", () => ({ Networks: { TESTNET: "Test SDF Network ; September 2015" } }));

import { signMessageWithFreighter, signTransactionWithFreighter } from "./freighter";

const kp = Keypair.random();
const xdr = buildClaimTransaction(new Account(kp.publicKey(), "1"), `00000000${"ab".repeat(32)}`).toXDR();

beforeEach(() => {
  vi.clearAllMocks();
  varial.connected = true;
});

describe("Varial (formerly Freighter) through the kit", () => {
  // 2026-12-11, /arbiter: Varial was open and unlocked, isConnected() still said no, and the
  // signer saw the kit's own "Freighter is not connected". Refreshing the page fixed it.
  it("tells the signer to refresh the page when Varial doesn't answer it", async () => {
    varial.connected = false;
    await expect(signTransactionWithFreighter(kp.publicKey(), xdr)).rejects.toThrow(
      /^Varial \(formerly Freighter\) didn't answer\. Refresh this page and try again\.$/,
    );
    expect(varial.signTransaction).not.toHaveBeenCalled();
  });

  it("says the same at sign-in, which signs a message", async () => {
    varial.connected = false;
    await expect(signMessageWithFreighter(kp.publicKey(), "pairy.org wants you to sign in")).rejects.toThrow(
      /^Varial \(formerly Freighter\) didn't answer\. Refresh this page and try again\.$/,
    );
    expect(varial.signMessage).not.toHaveBeenCalled();
  });

  it("passes any other refusal through as it is", async () => {
    varial.signTransaction.mockRejectedValue({ code: -4, message: "The user rejected this request." });
    await expect(signTransactionWithFreighter(kp.publicKey(), xdr)).rejects.toThrow(/^The user rejected this request\.$/);
  });

  it("returns what Varial signed once it answers", async () => {
    varial.signTransaction.mockResolvedValue({ signedTxXdr: xdr, signerAddress: kp.publicKey() });
    await expect(signTransactionWithFreighter(kp.publicKey(), xdr)).resolves.toBe(xdr);
  });
});
