/**
 * The agent's half of HomeGentic's licence check (PT-2, security review
 * 2026-12-27). A DBPR lookup shows a licence exists, not who holds it, so
 * HomeGentic sends a one-time code to the email or phone Florida's DBPR lists
 * for the licence, and the agent enters it here. Only then can HomeGentic
 * verify them (agent.verifyAgent).
 */

import { useEffect, useState } from "react";
import toast from "react-hot-toast";
import { Button } from "@/components/Button";
import { agentService, type LicenceCheck } from "@/services/agent";
import { errorMessage } from "@/services/candid";
import { V2_COLORS, V2_FONTS, V2_RADIUS } from "@/theme";

const UI = V2_COLORS;

const noteStyle: React.CSSProperties = {
  fontFamily: V2_FONTS.body,
  fontSize: "0.8125rem",
  color: UI.muted2,
  lineHeight: 1.55,
  margin: 0,
};

export function LicenceCheckForm() {
  const [check, setCheck] = useState<LicenceCheck | null>(null);
  const [code, setCode] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let live = true;
    agentService
      .getMyLicenceCheck()
      .then((c) => live && setCheck(c))
      .catch((e) => console.error("[LicenceCheck] read failed:", e));
    return () => {
      live = false;
    };
  }, []);

  if (check?.confirmed) {
    return <p style={noteStyle}>Code confirmed. HomeGentic finishes the review of your licence.</p>;
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      await agentService.confirmLicenceCheck(code);
      setCheck(await agentService.getMyLicenceCheck());
      setCode("");
      toast.success("Code confirmed.");
    } catch (err) {
      toast.error(errorMessage(err, "Could not confirm the code"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={submit} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <p style={noteStyle}>
        To check that the licence is yours, HomeGentic sends a one-time code to the email or phone Florida's DBPR lists
        for your licence, not the contact you typed here. Enter it when it arrives.
      </p>
      <label style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <span style={{ fontFamily: V2_FONTS.body, fontSize: "0.8125rem", color: UI.ink }}>Code from HomeGentic</span>
        <input
          value={code}
          onChange={(e) => setCode(e.target.value)}
          autoComplete="one-time-code"
          maxLength={16}
          style={{
            border: `1.5px solid ${UI.border}`,
            borderRadius: V2_RADIUS.input,
            padding: "8px 12px",
            fontFamily: V2_FONTS.mono,
            fontSize: "0.875rem",
            width: 140,
          }}
        />
      </label>
      <div>
        <Button type="submit" variant="outline" loading={saving} disabled={code.trim().length === 0}>
          Confirm code
        </Button>
      </div>
    </form>
  );
}
