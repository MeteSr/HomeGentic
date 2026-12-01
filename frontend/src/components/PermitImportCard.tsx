/**
 * Public permits found for a home the owner just added. Every permit starts
 * ticked; the owner unticks any that aren't theirs and adds the rest to the
 * home's history as jobs (services/permitImport.ts).
 */
import { useState } from "react";
import toast from "react-hot-toast";
import { createJobsFromPermits, type ImportedPermit } from "@/services/permitImport";
import { errorMessage } from "@/services/candid";
import { formatIsoDate } from "@/utils/format";
import { V2_COLORS, V2_FONTS } from "@/theme";
import { Button } from "@/components/Button";

interface Props {
  propertyId: string;
  permits: ImportedPermit[];
  onDone: () => void;
}

export function PermitImportCard({ propertyId, permits, onDone }: Props) {
  const [picked, setPicked] = useState<Set<string>>(() => new Set(permits.map((p) => p.permit.permitNumber)));
  const [saving, setSaving] = useState(false);
  const chosen = permits.filter((p) => picked.has(p.permit.permitNumber));

  const toggle = (n: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(n)) next.delete(n);
      else next.add(n);
      return next;
    });

  const add = async () => {
    setSaving(true);
    try {
      await createJobsFromPermits(propertyId, chosen);
      toast.success(`${chosen.length} permit${chosen.length === 1 ? "" : "s"} added to your home's history.`);
      onDone();
    } catch (e) {
      toast.error(errorMessage(e, "Couldn't add those permits. Please try again."));
    } finally {
      setSaving(false);
    }
  };

  const headingId = `permits-found-${propertyId}`;
  return (
    <section
      aria-labelledby={headingId}
      style={{
        border: `1px solid ${V2_COLORS.border}`,
        borderRadius: 12,
        padding: "16px 18px",
        marginBottom: 24,
        background: V2_COLORS.paper,
      }}
    >
      <h3 id={headingId} style={{ font: `700 16px/1.3 ${V2_FONTS.display}`, margin: "0 0 4px" }}>
        Public permits found
      </h3>
      <p style={{ font: `400 13px/1.5 ${V2_FONTS.body}`, color: V2_COLORS.muted, margin: "0 0 12px" }}>
        We found {permits.length} permit{permits.length === 1 ? "" : "s"} on file for this address. Untick any that
        aren't yours.
      </p>
      <ul style={{ listStyle: "none", margin: "0 0 14px", padding: 0, display: "grid", gap: 8 }}>
        {permits.map(({ permit }) => (
          <li key={permit.permitNumber}>
            <label style={{ display: "flex", gap: 10, alignItems: "flex-start", cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={picked.has(permit.permitNumber)}
                onChange={() => toggle(permit.permitNumber)}
                style={{ marginTop: 3 }}
              />
              <span style={{ font: `400 13px/1.45 ${V2_FONTS.body}` }}>
                <strong>{permit.permitType}</strong> · {formatIsoDate(permit.issuedDate)}
                <br />
                {permit.description}
              </span>
            </label>
          </li>
        ))}
      </ul>
      <div style={{ display: "flex", gap: 10 }}>
        <Button size="sm" loading={saving} disabled={chosen.length === 0} onClick={add}>
          Add {chosen.length} permit{chosen.length === 1 ? "" : "s"}
        </Button>
        <Button size="sm" variant="ghost" disabled={saving} onClick={onDone}>
          Not now
        </Button>
      </div>
    </section>
  );
}
