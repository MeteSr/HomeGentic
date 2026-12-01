/**
 * ContractorVerifyPage — /verify/:token
 *
 * Public page. A contractor arrives here by scanning the homeowner's QR code
 * or clicking the invite link. The preview needs no sign-in; signing does,
 * because the job canister rejects anonymous callers and ties the guest
 * contractor profile it creates to the signer's principal. A contractor who
 * isn't signed in signs in from the Confirm & Sign click (Internet Identity,
 * or the local key in dev) without leaving the page.
 *
 * Flow:
 *   1. Fetch job preview from the invite token (public canister query).
 *   2. Show job details so the contractor recognises the work.
 *   3. "Confirm & Sign" (signing in first if needed) redeems the token and
 *      sets contractorSigned = true.
 *   4. Success state offers to attach the job's final lien waiver (#716; the
 *      same offer shows on an already-signed job to a signed-in visitor, and
 *      the photo canister checks it's the contractor who signed), then nudges
 *      toward free account creation.
 */

import { useEffect, useState } from "react";
import { useParams, Link } from "react-router-dom";
import { CheckCircle, AlertTriangle, Loader2, ExternalLink } from "lucide-react";
import { V2_COLORS, V2_FONTS, V2_RADIUS, V2_SHADOWS } from "@/theme";
import { jobService, type InvitePreview } from "@/services/job";
import { login as iiLogin, getPrincipal, loginWithLocalIdentity } from "@/services/actor";
import { useAuthStore } from "@/store/authStore";
import { LienWaiverUpload } from "@/components/LienWaiverUpload";
import { errorMessage } from "@/services/candid";

const UI = {
  ink:   V2_COLORS.ink,
  muted: V2_COLORS.muted,
  rule:  V2_COLORS.border,
  sage:  V2_COLORS.blue,
  serif: V2_FONTS.display,
  sans:  V2_FONTS.body,
  mono:  V2_FONTS.body,
};

type Stage = "loading" | "preview" | "signing" | "success" | "error";

function formatAmount(cents: number): string {
  return `$${(cents / 100).toLocaleString()}`;
}

function formatDate(ms: number): string {
  return new Date(ms).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });
}

function timeLeft(expiresAt: number): string {
  const ms = expiresAt - Date.now();
  if (ms <= 0) return "Expired";
  const hrs = Math.floor(ms / 3_600_000);
  const mins = Math.floor((ms % 3_600_000) / 60_000);
  if (hrs > 0) return `Expires in ${hrs}h ${mins}m`;
  return `Expires in ${mins}m`;
}

export default function ContractorVerifyPage() {
  const { token } = useParams<{ token: string }>();

  const [stage,   setStage]   = useState<Stage>("loading");
  const [preview, setPreview] = useState<InvitePreview | null>(null);
  const [error,   setError]   = useState<string | null>(null);
  // #518 — identity captured at signature time, cross-checked (format only,
  // not a live registry lookup) and gated behind admin approval on the
  // contractor canister before it counts toward trustScore/quote matching.
  const [form, setForm] = useState({ contractorName: "", phone: "", email: "", licenseNumber: "" });

  useEffect(() => {
    if (!token) { setError("Invalid link."); setStage("error"); return; }
    jobService.getJobByInviteToken(token)
      .then((p) => {
        setPreview(p);
        setStage("preview");
        if (p.contractorName) setForm((f) => ({ ...f, contractorName: p.contractorName ?? "" }));
      })
      .catch((e: unknown) => { setError(errorMessage(e, "This link isn't valid any more.")); setStage("error"); });
  }, [token]);

  const signedIn = useAuthStore((s) => s.isAuthenticated);
  const setAuthenticated = useAuthStore((s) => s.setAuthenticated);

  const canSign = form.contractorName.trim().length > 0 && form.phone.trim().length > 0 && form.email.trim().length > 0;

  async function handleSign() {
    if (!token || !canSign) return;
    if (!signedIn) {
      // Called straight from the click: the II popup needs its user activation.
      try {
        if (import.meta.env.DEV) {
          setAuthenticated(await loginWithLocalIdentity());
        } else {
          await iiLogin();
          setAuthenticated(await getPrincipal());
        }
      } catch {
        setError("Sign-in didn't finish. Sign in to add your signature.");
        return;
      }
    }
    setError(null);
    setStage("signing");
    try {
      await jobService.redeemInviteToken(token, {
        contractorName: form.contractorName.trim(),
        phone: form.phone.trim(),
        email: form.email.trim(),
        licenseNumber: form.licenseNumber.trim() || undefined,
      });
      setStage("success");
    } catch (e) {
      setError(errorMessage(e, "Something went wrong."));
      setStage("error");
    }
  }

  return (
    <div style={{
      minHeight: "100vh",
      background: V2_COLORS.paper,
      display: "flex",
      flexDirection: "column",
      alignItems: "center",
      justifyContent: "center",
      padding: "1.5rem",
      fontFamily: UI.sans,
    }}>
      {/* Logo */}
      <div style={{ marginBottom: "2rem", textAlign: "center" }}>
        <Link to="/" style={{ textDecoration: "none" }}>
          <span style={{ fontFamily: UI.serif, fontWeight: 900, fontSize: "1.5rem", color: UI.ink }}>
            Home<span style={{ color: UI.sage, fontStyle: "italic", fontWeight: 300 }}>Gentic</span>
          </span>
        </Link>
        <p style={{ fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.12em", textTransform: "uppercase", color: UI.muted, marginTop: "0.25rem" }}>
          Verified Home History · Internet Computer
        </p>
      </div>

      <div style={{
        width: "100%", maxWidth: 440,
        background: V2_COLORS.paper,
        borderRadius: V2_RADIUS.card,
        boxShadow: V2_SHADOWS.card,
        border: `1px solid ${UI.rule}`,
        padding: "2rem",
      }}>

        {/* ── Loading ─────────────────────────────────────────────────────────── */}
        {stage === "loading" && (
          <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "1rem", padding: "2rem 0" }}>
            <Loader2 size={28} color={UI.sage} data-motion="essential" style={{ animation: "spin 1s linear infinite" }} />
            <p style={{ color: UI.muted, fontSize: "0.875rem" }}>Loading job details…</p>
          </div>
        )}

        {/* ── Preview ─────────────────────────────────────────────────────────── */}
        {(stage === "preview" || stage === "signing") && preview && (
          <>
            <h1 style={{ fontFamily: UI.serif, fontWeight: 700, fontSize: "1.375rem", color: UI.ink, marginBottom: "0.25rem" }}>
              Confirm your work
            </h1>
            <p style={{ fontSize: "0.85rem", color: UI.muted, marginBottom: "1.5rem" }}>
              Review the job details below and tap <strong>Confirm & Sign</strong> to add your signature to the verified record.
            </p>

            {/* Job details */}
            <div style={{
              border: `1px solid ${UI.rule}`,
              borderRadius: V2_RADIUS.sm,
              overflow: "hidden",
              marginBottom: "1.5rem",
            }}>
              {[
                { label: "Property",    value: preview.propertyAddress },
                { label: "Service",     value: preview.serviceType },
                { label: "Description", value: preview.description },
                { label: "Amount",      value: formatAmount(preview.amount) },
                { label: "Date",        value: formatDate(preview.completedDate) },
                ...(preview.contractorName ? [{ label: "Contractor", value: preview.contractorName }] : []),
              ].map(({ label, value }, i) => (
                <div key={label} style={{
                  display: "flex", gap: "1rem",
                  padding: "0.625rem 1rem",
                  background: i % 2 === 0 ? V2_COLORS.lblue : V2_COLORS.paper,
                  borderBottom: i < 5 ? `1px solid ${UI.rule}` : "none",
                }}>
                  <span style={{
                    fontFamily: UI.mono, fontSize: "0.62rem", letterSpacing: "0.08em",
                    textTransform: "uppercase", color: UI.muted,
                    width: "5.5rem", flexShrink: 0, paddingTop: "0.15rem",
                  }}>
                    {label}
                  </span>
                  <span style={{ fontSize: "0.85rem", color: UI.ink }}>{value}</span>
                </div>
              ))}
            </div>

            {/* Identity capture — #518. Required before the signature counts;
                license number is optional and format-checked only (no live
                registry lookup yet — see issue #518). */}
            {!preview.alreadySigned && (
              <div style={{ marginBottom: "1.5rem", display: "flex", flexDirection: "column", gap: "0.75rem" }}>
                <div>
                  <label htmlFor="contractorName" style={{
                    display: "block", fontFamily: UI.mono, fontSize: "0.62rem", letterSpacing: "0.08em",
                    textTransform: "uppercase", color: UI.muted, marginBottom: "0.3rem",
                  }}>
                    Your name
                  </label>
                  <input
                    id="contractorName"
                    className="form-input"
                    value={form.contractorName}
                    onChange={(e) => setForm((f) => ({ ...f, contractorName: e.target.value }))}
                    placeholder="Jane Contractor"
                  />
                </div>
                <div>
                  <label htmlFor="phone" style={{
                    display: "block", fontFamily: UI.mono, fontSize: "0.62rem", letterSpacing: "0.08em",
                    textTransform: "uppercase", color: UI.muted, marginBottom: "0.3rem",
                  }}>
                    Phone
                  </label>
                  <input
                    id="phone"
                    className="form-input"
                    value={form.phone}
                    onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))}
                    placeholder="+12125551234"
                  />
                </div>
                <div>
                  <label htmlFor="email" style={{
                    display: "block", fontFamily: UI.mono, fontSize: "0.62rem", letterSpacing: "0.08em",
                    textTransform: "uppercase", color: UI.muted, marginBottom: "0.3rem",
                  }}>
                    Email
                  </label>
                  <input
                    id="email"
                    type="email"
                    className="form-input"
                    value={form.email}
                    onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
                    placeholder="jane@example.com"
                  />
                </div>
                <div>
                  <label htmlFor="licenseNumber" style={{
                    display: "block", fontFamily: UI.mono, fontSize: "0.62rem", letterSpacing: "0.08em",
                    textTransform: "uppercase", color: UI.muted, marginBottom: "0.3rem",
                  }}>
                    License number <span style={{ textTransform: "none", letterSpacing: 0 }}>(optional)</span>
                  </label>
                  <input
                    id="licenseNumber"
                    className="form-input"
                    value={form.licenseNumber}
                    onChange={(e) => setForm((f) => ({ ...f, licenseNumber: e.target.value }))}
                    placeholder="FL-LIC-99001"
                  />
                </div>
              </div>
            )}

            {/* Already signed */}
            {preview.alreadySigned ? (
              <div style={{
                display: "flex", alignItems: "center", gap: "0.75rem",
                padding: "1rem", background: V2_COLORS.lblue,
                borderRadius: V2_RADIUS.sm, border: `1px solid ${V2_COLORS.cobalTint}`,
              }}>
                <CheckCircle size={20} color={UI.sage} />
                <p style={{ fontSize: "0.875rem", color: UI.ink }}>
                  You've already signed this job.
                </p>
              </div>
            ) : null}
            {preview.alreadySigned && signedIn && (
              <div style={{ marginTop: "1.25rem" }}>
                <LienWaiverUpload jobId={preview.jobId} />
              </div>
            )}
            {preview.alreadySigned ? null : (
              <>
                <button
                  onClick={() => void handleSign()}
                  disabled={stage === "signing" || !canSign}
                  style={{
                    width: "100%",
                    padding: "0.875rem",
                    background: UI.ink,
                    color: "#fff",
                    border: "none",
                    borderRadius: V2_RADIUS.pill,
                    fontFamily: UI.mono,
                    fontSize: "0.8rem",
                    letterSpacing: "0.08em",
                    textTransform: "uppercase",
                    cursor: stage === "signing" || !canSign ? "not-allowed" : "pointer",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: "0.5rem",
                    opacity: stage === "signing" || !canSign ? 0.7 : 1,
                    transition: "opacity 0.2s",
                  }}
                >
                  {stage === "signing"
                    ? <><Loader2 size={14} data-motion="essential" style={{ animation: "spin 1s linear infinite" }} /> Signing…</>
                    : signedIn ? "Confirm & Sign →" : "Sign in & Confirm →"}
                </button>
                {!signedIn && (
                  <p style={{ textAlign: "center", fontSize: "0.75rem", color: UI.muted, marginTop: "0.75rem", lineHeight: 1.5 }}>
                    You&apos;ll sign in with Internet Identity first (Google, Apple or a passkey), so the signature is tied to you.
                  </p>
                )}
                {error && stage === "preview" && (
                  <p role="alert" style={{ textAlign: "center", fontSize: "0.75rem", color: "#C94C2E", marginTop: "0.75rem" }}>{error}</p>
                )}
                <p style={{ textAlign: "center", fontSize: "0.7rem", color: UI.muted, marginTop: "0.75rem" }}>
                  {timeLeft(preview.expiresAt)} · single use
                </p>
              </>
            )}
          </>
        )}

        {/* ── Success ──────────────────────────────────────────────────────────── */}
        {stage === "success" && (
          <div style={{ textAlign: "center" }}>
            <div style={{
              width: 64, height: 64,
              background: V2_COLORS.lblue,
              borderRadius: "50%",
              display: "flex", alignItems: "center", justifyContent: "center",
              margin: "0 auto 1.25rem",
            }}>
              <CheckCircle size={32} color={UI.sage} />
            </div>
            <h1 style={{ fontFamily: UI.serif, fontWeight: 700, fontSize: "1.375rem", color: UI.ink, marginBottom: "0.5rem" }}>
              Signature recorded
            </h1>
            <p style={{ fontSize: "0.875rem", color: UI.muted, marginBottom: "1.75rem", lineHeight: 1.6 }}>
              Your sign-off has been added to the job record on the Internet
              Computer, and the job can no longer be edited. The homeowner can share a verified
              report with buyers, insurers, and inspectors.
            </p>
            <p style={{ fontSize: "0.75rem", color: UI.muted, marginBottom: "1.75rem", marginTop: "-1rem", lineHeight: 1.6 }}>
              Until HomeGentic verifies your contractor profile, this signature is
              on record but doesn&apos;t count toward the home&apos;s verified-job
              score or certificate. It starts counting automatically once your
              profile is verified.
            </p>

            {preview && <LienWaiverUpload jobId={preview.jobId} />}

            {/* Upsell — soft, no pressure */}
            <div style={{
              border: `1px solid ${UI.rule}`,
              borderRadius: V2_RADIUS.sm,
              padding: "1.25rem",
              marginBottom: "1.25rem",
              textAlign: "left",
            }}>
              <p style={{ fontFamily: UI.mono, fontSize: "0.62rem", letterSpacing: "0.1em", textTransform: "uppercase", color: UI.sage, marginBottom: "0.5rem" }}>
                Build your verified portfolio
              </p>
              <p style={{ fontSize: "0.8rem", color: UI.ink, marginBottom: "0.875rem", lineHeight: 1.6 }}>
                Create a free HomeGentic account to collect all your verified jobs in one place — a portfolio you can show future clients.
              </p>
              <Link
                to="/register?role=Contractor"
                style={{
                  display: "inline-flex", alignItems: "center", gap: "0.375rem",
                  padding: "0.625rem 1.25rem",
                  background: UI.ink, color: "#fff",
                  borderRadius: V2_RADIUS.pill,
                  textDecoration: "none",
                  fontFamily: UI.mono, fontSize: "0.72rem",
                  letterSpacing: "0.06em", textTransform: "uppercase",
                }}
              >
                Create free account <ExternalLink size={12} />
              </Link>
            </div>
            <p style={{ fontSize: "0.75rem", color: UI.muted }}>
              No credit card required · free forever for service providers
            </p>
          </div>
        )}

        {/* ── Error ────────────────────────────────────────────────────────────── */}
        {stage === "error" && (
          <div style={{ textAlign: "center" }}>
            <div style={{
              width: 64, height: 64,
              background: "#FEF2F2",
              borderRadius: "50%",
              display: "flex", alignItems: "center", justifyContent: "center",
              margin: "0 auto 1.25rem",
            }}>
              <AlertTriangle size={32} color="#C94C2E" />
            </div>
            <h1 style={{ fontFamily: UI.serif, fontWeight: 700, fontSize: "1.25rem", color: UI.ink, marginBottom: "0.5rem" }}>
              Link unavailable
            </h1>
            <p style={{ fontSize: "0.875rem", color: UI.muted, marginBottom: "0.5rem" }}>
              {error ?? "This invite link is invalid, expired, or has already been used."}
            </p>
            <p style={{ fontSize: "0.8rem", color: UI.muted }}>
              Ask the homeowner to generate a new invite link.
            </p>
          </div>
        )}
      </div>

      <style>{`@keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }`}</style>
    </div>
  );
}
