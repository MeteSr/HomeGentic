/**
 * Phase 2, piece 2: HomeGentic proves its requests to contractors' agents
 * are really from HomeGentic.
 *  - Web Bot Auth: each outbound request carries an HTTP Message Signature
 *    (RFC 9421, Ed25519, tag "web-bot-auth") over @authority and the
 *    Signature-Agent header, which points at our key directory.
 *  - The key directory (/.well-known/http-message-signatures-directory) and
 *    a signed A2A Agent Card (/.well-known/agent-card.json) are served by
 *    the Worker.
 */
import { describe, it, expect } from "@jest/globals";
import {
  importSigningKey,
  generateSigningKeyPkcs8,
  jwkThumbprint,
  signRequest,
  verifyRequest,
  signedAgentCard,
  verifyAgentCard,
  handleA2aIdentity,
  canonicalJson,
} from "../src/a2aIdentity";

const NOW = 1_796_000_000; // seconds
const ORIGIN = "https://agent.homegentic.example";

async function key() {
  return importSigningKey(await generateSigningKeyPkcs8());
}

describe("A2AID.1 keys", () => {
  it("computes the RFC 7638 thumbprint (RFC 8037 test vector)", async () => {
    expect(await jwkThumbprint({ kty: "OKP", crv: "Ed25519", x: "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo" })).toBe(
      "kPrK_qmxVWaYVA9wwBF6Iuo3vVzz7TxHCTwXBygrS4k",
    );
  });

  it("imports a PKCS#8 key and exposes only the public half", async () => {
    const k = await key();
    expect(k.jwk).toEqual({ kty: "OKP", crv: "Ed25519", x: expect.any(String) });
    expect(k.kid).toBe(await jwkThumbprint(k.jwk));
    await expect(importSigningKey("not-a-key")).rejects.toThrow();
  });

  it("canonicalises JSON with sorted keys (JCS)", () => {
    expect(canonicalJson({ b: 1, a: [true, null, "x"], c: { z: 1, y: 2 } })).toBe(
      '{"a":[true,null,"x"],"b":1,"c":{"y":2,"z":1}}',
    );
  });
});

describe("A2AID.2 request signatures (Web Bot Auth)", () => {
  it("signs @authority and Signature-Agent, and the signature verifies", async () => {
    const k = await key();
    const h = await signRequest(k, { authority: "a2a.acme.example", signatureAgent: ORIGIN, now: NOW, nonce: "n1" });
    expect(h["Signature-Agent"]).toBe(`"${ORIGIN}"`);
    expect(h["Signature-Input"]).toBe(
      `sig1=("@authority" "signature-agent");created=${NOW};expires=${NOW + 60};keyid="${k.kid}";alg="ed25519";nonce="n1";tag="web-bot-auth"`,
    );
    expect(h.Signature).toMatch(/^sig1=:[A-Za-z0-9+/]+=*:$/);
    expect(await verifyRequest(new Headers(h), "a2a.acme.example", [k.jwk], NOW + 5)).toEqual({
      ok: true,
      keyid: k.kid,
    });
  });

  it("fails for another host, an expired signature, a changed agent header or an unknown key", async () => {
    const k = await key();
    const other = await key();
    const h = await signRequest(k, { authority: "a2a.acme.example", signatureAgent: ORIGIN, now: NOW });
    expect((await verifyRequest(new Headers(h), "evil.example", [k.jwk], NOW)).ok).toBe(false);
    expect((await verifyRequest(new Headers(h), "a2a.acme.example", [k.jwk], NOW + 61)).ok).toBe(false);
    expect((await verifyRequest(new Headers(h), "a2a.acme.example", [other.jwk], NOW)).ok).toBe(false);
    const changed = new Headers(h);
    changed.set("Signature-Agent", '"https://evil.example"');
    expect((await verifyRequest(changed, "a2a.acme.example", [k.jwk], NOW)).ok).toBe(false);
    expect((await verifyRequest(new Headers(), "a2a.acme.example", [k.jwk], NOW)).ok).toBe(false);
  });
});

describe("A2AID.3 signed Agent Card", () => {
  it("is signed over its canonical JSON, and tampering breaks it", async () => {
    const k = await key();
    const card = await signedAgentCard(k, ORIGIN);
    expect(card.name).toBe("HomeGentic");
    expect(card.provider.organization).toBe("HomeGentic, Inc.");
    expect(card.signatures).toHaveLength(1);
    expect(JSON.parse(Buffer.from(card.signatures[0].protected, "base64url").toString())).toEqual({
      alg: "EdDSA",
      kid: k.kid,
      typ: "JOSE",
      jku: `${ORIGIN}/.well-known/http-message-signatures-directory`,
    });
    expect(await verifyAgentCard(card, k.jwk)).toBe(true);
    expect(await verifyAgentCard({ ...card, description: "changed" }, k.jwk)).toBe(false);
  });
});

describe("A2AID.4 public routes", () => {
  it("serves the key directory, signed, and the Agent Card", async () => {
    const pkcs8 = await generateSigningKeyPkcs8();
    const k = await importSigningKey(pkcs8);
    const env = { A2A_SIGNING_KEY: pkcs8 };
    const dir = await handleA2aIdentity(
      new Request(`${ORIGIN}/.well-known/http-message-signatures-directory`),
      env,
      NOW,
    );
    expect(dir!.status).toBe(200);
    expect(dir!.headers.get("content-type")).toBe("application/http-message-signatures-directory+json");
    expect(await dir!.json()).toEqual({ keys: [k.jwk] });
    expect(dir!.headers.get("Signature-Input")).toMatch(/tag="http-message-signatures-directory"/);

    const card = await handleA2aIdentity(new Request(`${ORIGIN}/.well-known/agent-card.json`), env, NOW);
    expect(card!.status).toBe(200);
    expect(await verifyAgentCard(await card!.json(), k.jwk)).toBe(true);

    expect(await handleA2aIdentity(new Request(`${ORIGIN}/other`), env, NOW)).toBeNull();
    const off = await handleA2aIdentity(new Request(`${ORIGIN}/.well-known/agent-card.json`), {}, NOW);
    expect(off!.status).toBe(503);
  });
});

describe("A2AID.4 S-4 (security audit 2026-11-30): the signature covers what was sent", () => {
  const BODY = JSON.stringify({ jsonrpc: "2.0", id: "1", method: "message/send" });
  const REQ = { method: "POST", path: "/a2a", body: BODY };

  it("signs @method, @path and a Content-Digest of the body too", async () => {
    const k = await key();
    const h = await signRequest(k, { authority: "a2a.acme.example", signatureAgent: ORIGIN, now: NOW, nonce: "n2", request: REQ });
    expect(h["Content-Digest"]).toMatch(/^sha-256=:[A-Za-z0-9+/]+=*:$/);
    expect(h["Signature-Input"]).toMatch(
      /^sig1=\("@method" "@authority" "@path" "content-digest" "signature-agent"\);created=/,
    );
    expect(await verifyRequest(new Headers(h), "a2a.acme.example", [k.jwk], NOW, REQ)).toEqual({ ok: true, keyid: k.kid });
  });

  it("fails for a changed body, path or method, and when the content isn't covered but is required", async () => {
    const k = await key();
    const h = await signRequest(k, { authority: "a2a.acme.example", signatureAgent: ORIGIN, now: NOW, request: REQ });
    const v = (req: typeof REQ) => verifyRequest(new Headers(h), "a2a.acme.example", [k.jwk], NOW, req);
    expect((await v({ ...REQ, body: BODY + " " })).ok).toBe(false);
    expect((await v({ ...REQ, path: "/other" })).ok).toBe(false);
    expect((await v({ ...REQ, method: "PUT" })).ok).toBe(false);
    // A host-only signature doesn't vouch for a request's content.
    const hostOnly = await signRequest(k, { authority: "a2a.acme.example", signatureAgent: ORIGIN, now: NOW });
    expect((await verifyRequest(new Headers(hostOnly), "a2a.acme.example", [k.jwk], NOW, REQ)).ok).toBe(false);
  });
});
