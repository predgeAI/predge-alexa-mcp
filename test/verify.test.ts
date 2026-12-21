import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { canonicalize, verifyAttestation } from "../src/verify.js";
import { signedRecord } from "./helpers.js";

describe("canonicalize", () => {
  it("sorts keys at every level without whitespace", () => {
    expect(canonicalize({ b: 1, a: { d: [3, { z: 1, y: 2 }], c: null } })).toBe('{"a":{"c":null,"d":[3,{"y":2,"z":1}]},"b":1}');
  });
});

describe("verifyAttestation", () => {
  const { public_key, att } = signedRecord();
  const active = [{ kid: "testkid", public_key, status: "active", active: true }];

  it("accepts a genuine record under an active key", () => {
    const r = verifyAttestation(att, active);
    expect(r.verdict).toBe("authentic");
    expect(r.payload_matches_canonical).toBe(true);
  });
  it("accepts a record under a retired key", () => {
    expect(verifyAttestation(att, [{ kid: "testkid", public_key, status: "retired", active: false }]).verdict).toBe("authentic");
  });
  it("rejects a record with one changed character", () => {
    const bad = { ...att, canonical: att.canonical.replace("caution", "cautiom") };
    expect(verifyAttestation(bad, active).verdict).toBe("invalid_signature");
  });
  it("rejects when the readable payload was edited but the canonical text was not", () => {
    const bad = { ...att, payload: { market: "m1", risk_level: "ok" } };
    const r = verifyAttestation(bad, active);
    expect(r.verdict).toBe("invalid_signature");
    expect(r.signature_valid).toBe(true);
    expect(r.payload_matches_canonical).toBe(false);
  });
  it("flags a revoked key even though the signature is valid", () => {
    const r = verifyAttestation(att, [{ kid: "testkid", public_key, status: "revoked", active: false, revoked_at: "2026-10-21T00:00:00.000Z", reason: "leak" }]);
    expect(r.verdict).toBe("key_revoked");
    expect(r.signature_valid).toBe(true);
    expect(r.detail).toContain("2026-10-21");
  });
  it("flags a valid signature from a key that is not published", () => {
    expect(verifyAttestation(att, []).verdict).toBe("unknown_key");
  });
  it("handles malformed input", () => {
    expect(verifyAttestation({ canonical: "x" }, active).verdict).toBe("malformed");
    expect(verifyAttestation({ canonical: "x", signature: "zz", public_key: "yy" }, active).verdict).toBe("invalid_signature");
  });
});

describe("live records and the published key list", () => {
  const fx = (f: string) => JSON.parse(readFileSync(new URL(`./fixtures/${f}`, import.meta.url), "utf8"));
  const v2 = fx("settlement-risk-v2.json").attestation; // GET /v1/settlement-risk/2169995, 2026-12-21
  const v1 = fx("settlement-risk-v1-retired-key.json").attestation; // signed 2026-10-22 by kid 3b6551a6439b9bda
  const keys = fx("predge-keys.json").keys;

  it("accepts a predge-attest-v2 record under the current key", () => {
    expect(v2.version).toBe("predge-attest-v2");
    expect(verifyAttestation(v2, keys)).toMatchObject({ verdict: "authentic", kid: "998912866a4361a5", key_status: "active", payload_matches_canonical: true });
  });
  it("still accepts a predge-attest-v1 record under the retired key", () => {
    expect(verifyAttestation(v1, keys)).toMatchObject({ verdict: "authentic", kid: "3b6551a6439b9bda", key_status: "retired" });
  });
  it("never lets one version pass as the other", () => {
    expect(verifyAttestation({ ...v2, version: "predge-attest-v1" }, keys).verdict).toBe("invalid_signature");
    expect(verifyAttestation({ ...v2, version: undefined }, keys).verdict).toBe("invalid_signature");
    expect(verifyAttestation({ ...v1, version: "predge-attest-v2" }, keys).verdict).toBe("invalid_signature");
  });
  it("does not guess an unknown version", () => {
    for (const version of ["predge-attest-v3", "", null]) expect(verifyAttestation({ ...v2, version }, keys).verdict).toBe("malformed");
  });
  it("rejects a tampered v2 record", () => {
    const payload = { ...v2.payload, dispute_count: "0" };
    expect(verifyAttestation({ ...v2, payload }, keys).verdict).toBe("invalid_signature");
    expect(verifyAttestation({ ...v2, payload, canonical: canonicalize(payload) }, keys).verdict).toBe("invalid_signature");
  });
  it("rejects the current key once it is revoked, and a key that is not listed", () => {
    const revoked = keys.map((k: { kid: string }) => (k.kid === "998912866a4361a5" ? { ...k, status: "revoked", active: false } : k));
    expect(verifyAttestation(v2, revoked).verdict).toBe("key_revoked");
    expect(verifyAttestation(v2, keys.filter((k: { kid: string }) => k.kid !== "998912866a4361a5")).verdict).toBe("unknown_key");
  });
});
