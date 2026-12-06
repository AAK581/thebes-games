/**
 * The bug this pins: since substrate V150 an update that names a sender must
 * be Ed25519-signed, or the gateway refuses it with UNSIGNED_NAMED_SENDER —
 * which silently broke every publish, report and username change. The signed
 * bytes must match egypt-state `IngressMessage::signing_payload` exactly, or
 * the chain rejects the call at execution with "invalid Ed25519 signature".
 */
import { describe, it, expect } from "vitest";
import { callSigningPayload } from "./thebes";

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

describe("callSigningPayload", () => {
  it("lays out the Call variant byte-for-byte (big-endian, u32 length prefixes)", () => {
    const p = callSigningPayload(
      24874376952694,
      "m",
      Uint8Array.of(0xaa),
      Uint8Array.of(0xbb, 0xcc),
      7
    );
    expect(hex(p)).toBe(
      "65677970742d6c312d696e67726573732d7631" + // "egypt-l1-ingress-v1"
        "02" + // Call variant
        "0000169f8466fb76" + // canister id, u64
        "00000001" + "6d" + // method "m"
        "00000001" + "aa" + // arg
        "00000002" + "bbcc" + // sender
        "0000000000000007" // nonce, u64
    );
  });

  it("binds the nonce and sender, so a signature can't be replayed under another", () => {
    const base = callSigningPayload(1, "put_chunk", Uint8Array.of(1), new Uint8Array(32), 5);
    expect(hex(callSigningPayload(1, "put_chunk", Uint8Array.of(1), new Uint8Array(32), 6))).not.toBe(hex(base));
    expect(hex(callSigningPayload(1, "put_chunk", Uint8Array.of(1), new Uint8Array(32).fill(1), 5))).not.toBe(hex(base));
  });

  it("produces a signature that verifies under the 32-byte sender key", async () => {
    const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const pub = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
    expect(pub.length).toBe(32);
    const p = callSigningPayload(24874376952694, "begin_publish", Uint8Array.of(0x44, 0x49), pub, 0);
    const sig = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, p));
    expect(sig.length).toBe(64);
    expect(await crypto.subtle.verify({ name: "Ed25519" }, pair.publicKey, sig, p)).toBe(true);
    p[p.length - 1] ^= 1; // a different nonce
    expect(await crypto.subtle.verify({ name: "Ed25519" }, pair.publicKey, sig, p)).toBe(false);
  });
});
