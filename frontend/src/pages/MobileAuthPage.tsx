/**
 * /mobile-auth — Internet Identity sign-in for the HomeGentic mobile app.
 * See services/mobileAuth.ts for how the delegation gets back to the app.
 */
import { useMemo, useState } from "react";
import { Ed25519PublicKey } from "@icp-sdk/core/identity";
import type { DerEncodedPublicKey } from "@icp-sdk/core/agent";
import { Signer } from "@icp-sdk/signer";
import { PostMessageTransport } from "@icp-sdk/signer/web";
import { PageHead } from "@/components/PageHead";
import { II_URL, iiDerivationOrigin } from "@/services/actor";
import { mobileRedirectUrl, mobileReturnUri, parseMobileAuthRequest } from "@/services/mobileAuth";
import { mobileAuthUI as UI } from "@/pages/mobileAuthUI";
import { Main } from "@/components/MainLandmark";

type Phase = { kind: "ready" } | { kind: "working" } | { kind: "done"; url: string } | { kind: "error"; message: string };

export default function MobileAuthPage() {
  const request = useMemo(() => parseMobileAuthRequest(window.location.search), []);
  const [phase, setPhase] = useState<Phase>({ kind: "ready" });

  async function signIn() {
    if (!request) return;
    setPhase({ kind: "working" });
    // The Internet Identity window has to open straight from the click.
    const derivationOrigin = iiDerivationOrigin();
    const signer = new Signer({ transport: new PostMessageTransport({ url: II_URL }), derivationOrigin });
    try {
      await signer.openChannel();
      const chain = await signer.requestDelegation({
        publicKey:     Ed25519PublicKey.fromDer(request.publicKeyDer as DerEncodedPublicKey),
        maxTimeToLive: request.maxTimeToLive,
      });
      const returnUri = mobileReturnUri(derivationOrigin ?? window.location.origin, window.navigator.userAgent);
      const url = mobileRedirectUrl(chain, returnUri);
      setPhase({ kind: "done", url });
      window.location.href = url;
    } catch (err) {
      console.error("[mobile-auth] sign-in failed:", err);
      setPhase({ kind: "error", message: "Sign-in didn't finish. Try again, or go back to the app and tap Sign in." });
    } finally {
      signer.closeChannel().catch(() => {});
    }
  }

  return (
    <>
      <PageHead><title>Sign in to the app — HomeGentic</title></PageHead>
      <Main style={UI.page}>
        <div style={UI.card}>
          {!request ? (
            <>
              <h1 style={UI.h1}>This link doesn't work</h1>
              <p style={{ ...UI.body, margin: 0 }}>Open the HomeGentic app and tap Sign in to start again.</p>
            </>
          ) : phase.kind === "done" ? (
            <>
              <h1 style={UI.h1}>You're signed in</h1>
              <p style={UI.body}>Returning you to the HomeGentic app.</p>
              <a href={phase.url} style={UI.cta}>Open HomeGentic</a>
            </>
          ) : (
            <>
              <h1 style={UI.h1}>Sign in to the HomeGentic app</h1>
              <p style={UI.body}>
                Internet Identity opens in a new window. When you're done you'll go straight back to the app, signed in to the same account you use on the web.
              </p>
              <button type="button" onClick={signIn} disabled={phase.kind === "working"} style={{ ...UI.cta, opacity: phase.kind === "working" ? 0.6 : 1 }}>
                {phase.kind === "working" ? "Waiting for Internet Identity…" : "Continue with Internet Identity"}
              </button>
              {phase.kind === "error" && <p role="alert" style={UI.error}>{phase.message}</p>}
            </>
          )}
        </div>
      </Main>
    </>
  );
}
