/**
 * /connect — Internet Identity sign-in for an AI assistant connecting to HomeGentic (Claude, ChatGPT).
 * See services/mcpConnect.ts for where the delegation goes.
 */
import { useMemo, useState } from "react";
import { Ed25519PublicKey } from "@icp-sdk/core/identity";
import type { DerEncodedPublicKey } from "@icp-sdk/core/agent";
import { Signer } from "@icp-sdk/signer";
import { PostMessageTransport } from "@icp-sdk/signer/web";
import { PageHead } from "@/components/PageHead";
import { II_URL, iiDerivationOrigin } from "@/services/actor";
import { CONNECT_TTL_NS, connectCallbackUrl, connectErrorUrl, parseConnectRequest } from "@/services/mcpConnect";
import { V2_COLORS, V2_FONTS } from "@/theme";
import { Main } from "@/components/MainLandmark";

const UI = {
  page: {
    minHeight: "100vh",
    background: V2_COLORS.page,
    display: "flex",
    flexDirection: "column" as const,
    alignItems: "center",
    justifyContent: "center",
    padding: "3rem 1.25rem",
    fontFamily: V2_FONTS.body,
  },
  card: {
    background: V2_COLORS.paper,
    border: `1px solid ${V2_COLORS.border}`,
    maxWidth: 480,
    width: "100%",
    padding: "2.5rem 2rem",
    borderRadius: 16,
  },
  h1: {
    fontFamily: V2_FONTS.display,
    fontSize: "clamp(1.5rem, 5vw, 1.9rem)",
    fontWeight: 700,
    color: V2_COLORS.ink,
    letterSpacing: "-0.5px",
    margin: "0 0 0.75rem",
  },
  body: { fontSize: "1rem", color: V2_COLORS.muted, lineHeight: 1.6, margin: "0 0 1rem" },
  list: { fontSize: "1rem", color: V2_COLORS.ink, lineHeight: 1.6, margin: "0 0 1rem", paddingLeft: "1.25rem" },
  cta: {
    fontFamily: V2_FONTS.body,
    fontWeight: 600,
    fontSize: "1rem",
    color: V2_COLORS.paper,
    background: V2_COLORS.ink,
    border: "none",
    cursor: "pointer",
    padding: "0.85rem 1.75rem",
    borderRadius: 100,
    minHeight: 48,
  },
  secondary: {
    fontFamily: V2_FONTS.body,
    fontWeight: 600,
    fontSize: "1rem",
    color: V2_COLORS.ink,
    background: "transparent",
    border: `1px solid ${V2_COLORS.border}`,
    cursor: "pointer",
    padding: "0.85rem 1.5rem",
    borderRadius: 100,
    minHeight: 48,
  },
  error: { fontSize: "0.9375rem", color: "#C23F1F", lineHeight: 1.5, margin: "1.25rem 0 0" },
};

type Phase = { kind: "ready" } | { kind: "working" } | { kind: "done" } | { kind: "error"; message: string };

export default function McpConnectPage() {
  const request = useMemo(() => parseConnectRequest(window.location.search), []);
  const [phase, setPhase] = useState<Phase>({ kind: "ready" });

  async function connect() {
    if (!request) return;
    setPhase({ kind: "working" });
    // The Internet Identity window has to open straight from the click.
    const signer = new Signer({
      transport: new PostMessageTransport({ url: II_URL }),
      derivationOrigin: iiDerivationOrigin(),
    });
    try {
      await signer.openChannel();
      const chain = await signer.requestDelegation({
        publicKey: Ed25519PublicKey.fromDer(request.publicKeyDer as DerEncodedPublicKey),
        maxTimeToLive: CONNECT_TTL_NS,
      });
      setPhase({ kind: "done" });
      window.location.href = connectCallbackUrl(chain, request.state);
    } catch (err) {
      console.error("[connect] sign-in failed:", err);
      setPhase({ kind: "error", message: "Sign-in didn't finish. Try again, or cancel." });
    } finally {
      signer.closeChannel().catch(() => {});
    }
  }

  function cancel() {
    if (request) window.location.href = connectErrorUrl(request.state);
  }

  return (
    <>
      <PageHead>
        <title>Connect an assistant — HomeGentic</title>
        <meta name="robots" content="noindex" />
      </PageHead>
      <Main style={UI.page}>
        <div style={UI.card}>
          {!request ? (
            <>
              <h1 style={UI.h1}>This link doesn't work</h1>
              <p style={{ ...UI.body, margin: 0 }}>Go back to your assistant and connect HomeGentic again.</p>
            </>
          ) : phase.kind === "done" ? (
            <>
              <h1 style={UI.h1}>Connected</h1>
              <p style={{ ...UI.body, margin: 0 }}>Returning you to {request.client}.</p>
            </>
          ) : (
            <>
              <h1 style={UI.h1}>Connect {request.client} to HomeGentic</h1>
              <p style={UI.body}>
                Sign in with Internet Identity, the same way you sign in here. For up to 30 days, {request.client} can,
                as you:
              </p>
              <ul style={UI.list}>
                <li>read your homes and their records (jobs, bills, systems, plans)</li>
                <li>look up typical price ranges</li>
                <li>open quote requests for your homes, which you can cancel in the app</li>
              </ul>
              <p style={UI.body}>
                It can't accept bids, pay, sign, share reports or transfer anything. You can disconnect it any time in
                Settings → AI assistants.
              </p>
              <div style={{ display: "flex", gap: "0.75rem", flexWrap: "wrap" }}>
                <button
                  type="button"
                  onClick={connect}
                  disabled={phase.kind === "working"}
                  style={{ ...UI.cta, opacity: phase.kind === "working" ? 0.6 : 1 }}
                >
                  {phase.kind === "working" ? "Waiting for Internet Identity…" : "Continue with Internet Identity"}
                </button>
                <button type="button" onClick={cancel} style={UI.secondary}>
                  Cancel
                </button>
              </div>
              {phase.kind === "error" && (
                <p role="alert" style={UI.error}>
                  {phase.message}
                </p>
              )}
            </>
          )}
        </div>
      </Main>
    </>
  );
}
