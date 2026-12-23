/**
 * /mobile-auth/return — the link a finished mobile sign-in goes back to. The
 * app opens it (services/mobileAuth.ts), so people only see this page when the
 * phone opened the browser instead: an app from before the link existed, or a
 * phone that hasn't verified it yet.
 */
import { useEffect } from "react";
import { PageHead } from "@/components/PageHead";
import { Main } from "@/components/MainLandmark";
import { MOBILE_RETURN_LINK } from "@/services/mobileAuth";
import { mobileAuthUI as UI } from "@/pages/mobileAuthUI";

export default function MobileAuthReturnPage() {
  // The sign-in is only of use to the app that asked for it; don't leave it in the history.
  useEffect(() => {
    window.history.replaceState(null, "", new URL(MOBILE_RETURN_LINK).pathname);
  }, []);

  return (
    <>
      <PageHead>
        <title>Go back to the app — HomeGentic</title>
      </PageHead>
      <Main style={UI.page}>
        <div style={UI.card}>
          <h1 style={UI.h1}>Go back to the app</h1>
          <p style={{ ...UI.body, margin: 0 }}>
            Your phone opened this page instead of the app, so you aren't signed in yet. Install the latest version of
            the HomeGentic app, open it and tap Sign in again.
          </p>
        </div>
      </Main>
    </>
  );
}
