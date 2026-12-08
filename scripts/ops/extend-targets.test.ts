import fs from "node:fs";
import path from "node:path";

import { Address, StrKey, scValToNative, xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";

import { docLinks } from "../evidence/archive-collect";
import { EVIDENCE_ESCROWS, TARGET, approvedWasmHashOf, escrowEntries, instanceOf, twSharedEntries } from "./extend-targets";

const ROOT = path.join(__dirname, "../..");
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), "utf8");

describe("TARGET", () => {
  it("is after day 30 (2026-12-23, O-46), not the cancelled reset", () => {
    expect(TARGET.getTime()).toBeGreaterThan(Date.parse("2026-12-24T00:00:00Z"));
  });
});

describe("escrowEntries", () => {
  it("are the escrow's instance, its [\"Escrow\"] entry and its USDC balance entry, the keys Soroban RPC answered for the Gate D2 escrow", () => {
    const recorded = JSON.parse(read("tests/fixtures/soroban-rpc/gate-d2.json"));
    const asked: string[] = recorded.calls[0].request.params.keys;
    const answered = recorded.calls[0].response.result.entries.map((e: { key: string }) => e.key);
    expect(answered).toEqual(asked);
    expect(escrowEntries(recorded.contractId).map((k) => k.toXDR("base64"))).toEqual(asked);
  });
});

describe("twSharedEntries", () => {
  // WP-48: escrows made before 2026-11-26 keep running the earlier code; new ones run the new code through the new factory.
  it("are Trustless Work's current and earlier escrow code, and what a deploy reads of the factory it uses now", () => {
    const code = (hash: string) => xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.from(hash, "hex") })).toXDR("base64");
    const factory = "CADN2NT4FJ6JSFBFLCRJ7KMXNLQFHLZE2KED2DXUOPO5L5ZSSH42XD3H";
    expect(twSharedEntries().map((k) => k.toXDR("base64"))).toEqual([
      code("06c502e3821749576526013f479a202e03a0f4f827e30db91e6c3b4d0d8e66ae"),
      code("1231807d01111bee78a846ddacdd0a6cf88b762115e70f5bce16ffabd660e47f"),
      instanceOf(factory).toXDR("base64"),
      approvedWasmHashOf(factory).toXDR("base64"),
    ]);
  });

  // WP-48's deploy through the new factory, as Trustless Work prepared it.
  it("cover every entry of the new factory that its deploy reads", () => {
    const { unsignedXdr } = JSON.parse(read("tests/fixtures/tw/wp48-deploy.json")).response.body;
    const env = xdr.TransactionEnvelope.fromXDR(unsignedXdr, "base64");
    if (env.type !== "envelopeTypeTx" || env.v1.tx.ext.type !== "sorobanData") throw new Error("not a Soroban transaction");
    const shared = twSharedEntries().map((k) => k.toXDR("base64"));
    // Its ["Escrow"] key is read but never written, so there is no entry to keep alive.
    const live = env.v1.tx.ext.sorobanData.resources.footprint.readOnly.filter(
      (k) =>
        k.type === "contractData" &&
        Address.fromScAddress(k.contractData.contract).toString() === "CADN2NT4FJ6JSFBFLCRJ7KMXNLQFHLZE2KED2DXUOPO5L5ZSSH42XD3H" &&
        JSON.stringify(scValToNative(k.contractData.key)) !== '["Escrow"]',
    );
    expect(live.length).toBe(2);
    expect(live.map((k) => k.toXDR("base64")).filter((k) => !shared.includes(k))).toEqual([]);
  });
});

describe("EVIDENCE_ESCROWS", () => {
  it("has every escrow that EVIDENCE.md and docs/phase2-gates.md link on Trustless Work's viewer", () => {
    const linked = ["EVIDENCE.md", "docs/phase2-gates.md"].flatMap((f) => docLinks(read(f)).escrows);
    expect(linked.length).toBeGreaterThan(0);
    expect(linked.filter((id) => !EVIDENCE_ESCROWS.includes(id))).toEqual([]);
  });

  it("names each escrow once, as a contract address", () => {
    expect(new Set(EVIDENCE_ESCROWS).size).toBe(EVIDENCE_ESCROWS.length);
    expect(EVIDENCE_ESCROWS.filter((id) => !StrKey.isValidContract(id))).toEqual([]);
  });
});
