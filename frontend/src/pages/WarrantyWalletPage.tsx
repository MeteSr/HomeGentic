import React, { useEffect, useRef, useState } from "react";
import { AddToCalendarButton } from "@/components/AddToCalendarButton";
import { warrantyEndEvent } from "@/services/calendarEvents";
import { useNavigate } from "react-router-dom";
import { ArrowLeft, ShieldCheck, AlertTriangle, Clock, ScanLine } from "lucide-react";
import { Layout } from "@/components/Layout";
import { jobService, Job } from "@/services/job";
import { propertyService, Property } from "@/services/property";
import { warrantyStatus, warrantyExpiry, daysRemaining, type WarrantyStatus } from "@/services/warranty";
import { extractDocument, fileToBase64, type DocumentExtraction } from "@/services/documentOcr";
import { roomService, type Room } from "@/services/room";
import { homeWarrantyService, type HomeWarrantyPlan } from "@/services/homeWarranty";
import { renewalStatus } from "@/services/insurancePolicy";
import { V2_COLORS, V2_FONTS } from "@/theme";
import { errorMessage } from "@/services/candid";

const UI = {
  ink:      V2_COLORS.ink,
  paper:    V2_COLORS.paper,
  rule:     V2_COLORS.border,
  rust:     V2_COLORS.blue,
  inkLight: V2_COLORS.muted,
  sage:     V2_COLORS.blue,
  serif:    V2_FONTS.display,
  mono:     V2_FONTS.body,
};

const amber = V2_COLORS.muted;

interface WarrantyJob {
  job:      Job;
  property: Property | undefined;
  status:   WarrantyStatus;
  expiry:   Date;
  daysLeft: number;
}

function StatusBadge({ status }: { status: WarrantyStatus }) {
  const cfg = {
    active:   { label: "Active",        color: UI.sage,           bg: V2_COLORS.lblue,       border: `${UI.sage}40` },
    expiring: { label: "Expiring Soon", color: amber,             bg: V2_COLORS.attentionBg, border: `${amber}40`  },
    expired:  { label: "Expired",       color: UI.inkLight, bg: UI.paper,          border: UI.rule        },
  }[status];
  return (
    <span style={{
      fontFamily: UI.mono, fontSize: "0.55rem", letterSpacing: "0.1em",
      textTransform: "uppercase", color: cfg.color,
      background: cfg.bg, border: `1px solid ${cfg.border}`,
      padding: "0.15rem 0.5rem",
    }}>
      {cfg.label}
    </span>
  );
}

function WarrantyRow({ item, isLast }: { item: WarrantyJob; isLast: boolean }) {
  const navigate = useNavigate();
  const icon = item.status === "active"
    ? <ShieldCheck size={16} color={UI.sage} />
    : item.status === "expiring"
    ? <AlertTriangle size={16} color={amber} />
    : <Clock size={16} color={UI.inkLight} />;

  return (
    <div style={{
      display: "flex", alignItems: "flex-start", gap: "1rem",
      padding: "1rem 1.25rem",
      borderBottom: isLast ? "none" : `1px solid ${UI.rule}`,
      background: V2_COLORS.paper,
    }}>
      <div style={{ marginTop: "0.1rem", flexShrink: 0 }}>{icon}</div>

      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", flexWrap: "wrap", marginBottom: "0.25rem" }}>
          <span style={{ fontFamily: UI.serif, fontWeight: 700, fontSize: "0.875rem", color: item.status === "expired" ? UI.inkLight : UI.ink }}>
            {item.job.serviceType}
          </span>
          <StatusBadge status={item.status} />
        </div>

        <div style={{ display: "flex", flexWrap: "wrap", gap: "0.75rem 1.5rem" }}>
          {item.property && (
            <span style={{ fontFamily: UI.mono, fontSize: "0.6rem", color: UI.inkLight }}>
              {item.property.address}, {item.property.city}
            </span>
          )}
          <span style={{ fontFamily: UI.mono, fontSize: "0.6rem", color: UI.inkLight }}>
            {item.job.isDiy ? "DIY" : item.job.contractorName ?? "—"}
          </span>
          <span style={{ fontFamily: UI.mono, fontSize: "0.6rem", color: UI.inkLight }}>
            Job date: {item.job.date}
          </span>
        </div>
      </div>

      <div style={{ textAlign: "right", flexShrink: 0 }}>
        <div style={{ fontFamily: UI.serif, fontWeight: 900, fontSize: "1rem", color: item.status === "expiring" ? amber : item.status === "expired" ? UI.inkLight : UI.sage, lineHeight: 1, marginBottom: "0.2rem" }}>
          {item.status === "expired"
            ? `Exp. ${item.expiry.toLocaleDateString()}`
            : item.daysLeft === 0
            ? "Expires today"
            : `${item.daysLeft} day${item.daysLeft !== 1 ? "s" : ""}`}
        </div>
        {item.status !== "expired" && (
          <div style={{ fontFamily: UI.mono, fontSize: "0.55rem", color: UI.inkLight }}>
            until {item.expiry.toLocaleDateString()}
          </div>
        )}
        {item.status !== "expired" && (
          <AddToCalendarButton
            event={warrantyEndEvent(item.job, item.property ? `${item.property.address}, ${item.property.city}` : "")}
            filename={`warranty-${item.job.serviceType.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`}
            label={`${item.job.serviceType} warranty end`}
            style={{ marginTop: "0.5rem", marginRight: "0.5rem", padding: "0.2rem 0.6rem", fontSize: "0.7rem" }}
          />
        )}
        <button
          onClick={() => navigate(`/properties/${item.job.propertyId}`)}
          style={{ marginTop: "0.5rem", fontFamily: UI.mono, fontSize: "0.55rem", letterSpacing: "0.08em", textTransform: "uppercase", color: UI.inkLight, background: "none", border: `1px solid ${UI.rule}`, padding: "0.2rem 0.5rem", cursor: "pointer" }}
        >
          View
        </button>
      </div>
    </div>
  );
}

function Section({ title, items, emptyText }: { title: string; items: WarrantyJob[]; emptyText: string }) {
  return (
    <div style={{ marginBottom: "2rem" }}>
      <div style={{ fontFamily: UI.mono, fontSize: "0.6rem", letterSpacing: "0.18em", textTransform: "uppercase", color: UI.inkLight, marginBottom: "0.75rem" }}>
        {title} <span style={{ color: UI.rust }}>({items.length})</span>
      </div>
      {items.length === 0 ? (
        <div style={{ padding: "1.25rem", border: `1px solid ${UI.rule}`, background: V2_COLORS.paper, fontFamily: UI.mono, fontSize: "0.65rem", color: UI.inkLight }}>
          {emptyText}
        </div>
      ) : (
        <div style={{ border: `1px solid ${UI.rule}` }}>
          {items.map((item, i) => (
            <WarrantyRow key={item.job.id} item={item} isLast={i === items.length - 1} />
          ))}
        </div>
      )}
    </div>
  );
}

// ─── Scan Document panel ──────────────────────────────────────────────────────

type ScanStep = "idle" | "extracting" | "confirm";

interface ScanForm {
  brand:         string;
  modelNumber:   string;
  serialNumber:  string;
  warrantyMonths: string;
  serviceType:   string;
  purchaseDate:  string;
  description:   string;
}

/** YYYY-MM-DD plus whole months, or "" when either is missing. */
export function addMonthsIso(iso: string, months: number): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso) || !(months > 0)) return "";
  const [y, m, d] = iso.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1 + months, d));
  return t.toISOString().slice(0, 10);
}

const NEW_ROOM = "__new";

function ScanDocumentPanel({ properties }: { properties: Property[] }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [step,       setStep]       = useState<ScanStep>("idle");
  const [extraction, setExtraction] = useState<DocumentExtraction | null>(null);
  const [form,       setForm]       = useState<ScanForm>({ brand: "", modelNumber: "", serialNumber: "", warrantyMonths: "", serviceType: "", purchaseDate: "", description: "" });
  const [error,      setError]      = useState<string | null>(null);
  const [submitted,  setSubmitted]  = useState<string | null>(null);
  const [saving,     setSaving]     = useState(false);
  const [propertyId, setPropertyId] = useState("");
  const [rooms,      setRooms]      = useState<Room[]>([]);
  const [roomId,     setRoomId]     = useState(NEW_ROOM);
  const [newRoom,    setNewRoom]    = useState("Utility");

  useEffect(() => {
    if (!propertyId && properties.length > 0) setPropertyId(String(properties[0].id));
  }, [properties, propertyId]);

  useEffect(() => {
    if (!propertyId) return;
    roomService.getRoomsByProperty(propertyId)
      .then((rs) => { setRooms(rs); setRoomId(rs[0]?.id ?? NEW_ROOM); })
      .catch(() => { setRooms([]); setRoomId(NEW_ROOM); });
  }, [propertyId]);

  async function handleFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    setSubmitted(null);
    setStep("extracting");
    try {
      const b64 = await fileToBase64(file);
      const result = await extractDocument(file.name, file.type, b64);
      setExtraction(result);
      setForm({
        brand:         result.brand         ?? "",
        modelNumber:   result.modelNumber   ?? "",
        serialNumber:  result.serialNumber  ?? "",
        warrantyMonths: result.warrantyMonths != null ? String(result.warrantyMonths) : "",
        serviceType:   result.serviceType   ?? "",
        purchaseDate:  result.purchaseDate  ?? "",
        description:   result.description,
      });
      setStep("confirm");
    } catch (err: unknown) {
      setError(errorMessage(err, "Extraction failed"));
      setStep("idle");
    }
  }

  function handleChange(field: keyof ScanForm, value: string) {
    setForm((f) => ({ ...f, [field]: value }));
  }

  // Saved as an appliance (fixture) in one of the property's rooms, so it
  // lives on the home's record and is checked for recalls.
  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!propertyId) { setError("Add a property first."); return; }
    if (roomId === NEW_ROOM && !newRoom.trim()) { setError("Name the room."); return; }
    setSaving(true);
    setError(null);
    try {
      const room = roomId === NEW_ROOM
        ? await roomService.createRoom({ propertyId, name: newRoom.trim(), floorName: "", floorType: "", paintColor: "", paintBrand: "", paintCode: "", notes: "" })
        : rooms.find((r) => r.id === roomId)!;
      const months = parseInt(form.warrantyMonths, 10);
      await roomService.addFixture(room.id, {
        brand:          form.brand.trim(),
        model:          form.modelNumber.trim(),
        serialNumber:   form.serialNumber.trim(),
        installedDate:  /^\d{4}-\d{2}-\d{2}$/.test(form.purchaseDate) ? form.purchaseDate : "",
        warrantyExpiry: addMonthsIso(form.purchaseDate, months),
        notes:          [form.serviceType, form.description].filter(Boolean).join(" · ").slice(0, 500),
      });
      setSubmitted(room.name);
      setStep("idle");
      setExtraction(null);
    } catch (err: unknown) {
      setError(errorMessage(err, "Couldn't save"));
    } finally {
      setSaving(false);
    }
  }

  const isLowConfidence = extraction?.confidence === "low";

  return (
    <div style={{ border: `1px solid ${UI.rule}`, padding: "1.25rem 1.5rem", marginBottom: "2rem" }}>
      <div style={{ fontFamily: UI.mono, fontSize: "0.6rem", letterSpacing: "0.18em", textTransform: "uppercase", color: UI.inkLight, marginBottom: "0.75rem" }}>
        Scan Document
      </div>

      {submitted && (
        <p style={{ fontFamily: UI.mono, fontSize: "0.65rem", color: UI.sage, marginBottom: "0.75rem" }}>
          ✓ Saved as an appliance in {submitted}. It's on the property's Rooms tab.
        </p>
      )}

      {error && (
        <p style={{ fontFamily: UI.mono, fontSize: "0.65rem", color: "#C94C2E", marginBottom: "0.75rem" }}>
          {error}
        </p>
      )}

      {step === "idle" && (
        <>
          <p style={{ fontFamily: UI.mono, fontSize: "0.65rem", color: UI.inkLight, marginBottom: "1rem" }}>
            Upload a photo of an appliance label, manual, or warranty card. We read the brand, model, serial number, and warranty term for you to check, then save it as an appliance on your home's record.
          </p>
          <button
            onClick={() => fileRef.current?.click()}
            style={{ display: "inline-flex", alignItems: "center", gap: "0.4rem", fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.1em", textTransform: "uppercase", padding: "0.5rem 1.25rem", border: `1px solid ${UI.ink}`, background: "none", color: UI.ink, cursor: "pointer" }}
          >
            <ScanLine size={13} /> Scan Document
          </button>
          <input ref={fileRef} type="file" accept="image/*,application/pdf" style={{ display: "none" }} onChange={handleFile} />
        </>
      )}

      {step === "extracting" && (
        <p style={{ fontFamily: UI.mono, fontSize: "0.65rem", color: UI.inkLight }}>Extracting document data…</p>
      )}

      {step === "confirm" && extraction && (
        <form onSubmit={handleSubmit}>
          {isLowConfidence && (
            <p style={{ fontFamily: UI.mono, fontSize: "0.65rem", color: "#B45309", background: "#FEF3C7", padding: "0.5rem 0.75rem", marginBottom: "1rem", border: "1px solid #FCD34D" }}>
              Low confidence — review carefully before saving. Fields may be inaccurate.
            </p>
          )}
          <p style={{ fontFamily: UI.mono, fontSize: "0.6rem", color: UI.inkLight, marginBottom: "1rem" }}>{extraction.description}</p>

          {(["brand", "modelNumber", "serialNumber", "serviceType", "purchaseDate", "warrantyMonths"] as const).map((field) => (
            <div key={field} style={{ marginBottom: "0.75rem" }}>
              <label style={{ display: "block", fontFamily: UI.mono, fontSize: "0.6rem", letterSpacing: "0.06em", color: UI.inkLight, marginBottom: "0.25rem", textTransform: "uppercase" }}>
                {field === "warrantyMonths" ? "Warranty (months)" : field === "modelNumber" ? "Model #" : field === "serialNumber" ? "Serial #" : field === "purchaseDate" ? "Purchase Date" : field === "serviceType" ? "Category" : "Brand"}
              </label>
              <input
                value={form[field]}
                onChange={(e) => handleChange(field, e.target.value)}
                style={{ width: "100%", fontFamily: UI.mono, fontSize: "0.8rem", padding: "0.4rem 0.5rem", border: `1px solid ${UI.rule}`, background: V2_COLORS.paper, color: UI.ink, outline: "none", boxSizing: "border-box" }}
              />
            </div>
          ))}

          <div style={{ marginBottom: "0.75rem" }}>
            <label htmlFor="scan-property" style={{ display: "block", fontFamily: UI.mono, fontSize: "0.6rem", letterSpacing: "0.06em", color: UI.inkLight, marginBottom: "0.25rem", textTransform: "uppercase" }}>Property</label>
            <select id="scan-property" value={propertyId} onChange={(e) => setPropertyId(e.target.value)} style={{ width: "100%", fontFamily: UI.mono, fontSize: "0.8rem", padding: "0.4rem 0.5rem", border: `1px solid ${UI.rule}`, background: V2_COLORS.paper, color: UI.ink }}>
              {properties.map((p) => <option key={String(p.id)} value={String(p.id)}>{p.address}</option>)}
            </select>
          </div>
          <div style={{ marginBottom: "0.75rem" }}>
            <label htmlFor="scan-room" style={{ display: "block", fontFamily: UI.mono, fontSize: "0.6rem", letterSpacing: "0.06em", color: UI.inkLight, marginBottom: "0.25rem", textTransform: "uppercase" }}>Room</label>
            <select id="scan-room" value={roomId} onChange={(e) => setRoomId(e.target.value)} style={{ width: "100%", fontFamily: UI.mono, fontSize: "0.8rem", padding: "0.4rem 0.5rem", border: `1px solid ${UI.rule}`, background: V2_COLORS.paper, color: UI.ink }}>
              {rooms.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
              <option value={NEW_ROOM}>New room…</option>
            </select>
            {roomId === NEW_ROOM && (
              <input aria-label="New room name" value={newRoom} onChange={(e) => setNewRoom(e.target.value)} style={{ width: "100%", marginTop: "0.4rem", fontFamily: UI.mono, fontSize: "0.8rem", padding: "0.4rem 0.5rem", border: `1px solid ${UI.rule}`, background: V2_COLORS.paper, color: UI.ink, boxSizing: "border-box" }} />
            )}
          </div>

          <div style={{ display: "flex", gap: "0.75rem", marginTop: "1rem" }}>
            <button type="submit" disabled={saving || properties.length === 0} style={{ fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.1em", textTransform: "uppercase", padding: "0.5rem 1.25rem", border: `1px solid ${UI.rust}`, background: UI.rust, color: UI.paper, cursor: "pointer" }}>
              {saving ? "Saving…" : "Save as appliance"}
            </button>
            <button type="button" onClick={() => { setStep("idle"); setExtraction(null); }} style={{ fontFamily: UI.mono, fontSize: "0.65rem", color: UI.inkLight, background: "none", border: "none", cursor: "pointer", padding: "0.5rem" }}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

// ─── Home warranty plans (#719) ─────────────────────────────────────────────

function HomePlans({ plans }: { plans: Array<{ property: Property; plan: HomeWarrantyPlan }> }) {
  const navigate = useNavigate();
  if (plans.length === 0) return null;
  return (
    <div style={{ marginBottom: "2rem" }}>
      <div style={{ fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.12em", textTransform: "uppercase", color: UI.inkLight, marginBottom: "0.75rem" }}>
        Home warranty plans
      </div>
      <div style={{ border: `1px solid ${UI.rule}` }}>
        {plans.map(({ property, plan }, i) => {
          const status = renewalStatus(plan.renewalDate, Date.now());
          const name = [plan.provider, plan.planName].filter(Boolean).join(" · ");
          return (
            <div key={String(property.id)} style={{ display: "flex", alignItems: "flex-start", gap: "1rem", padding: "1rem 1.25rem", borderTop: i ? `1px solid ${UI.rule}` : "none", background: V2_COLORS.paper }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontFamily: UI.serif, fontWeight: 700, fontSize: "0.875rem", color: UI.ink }}>{name}</div>
                <div style={{ fontFamily: UI.mono, fontSize: "0.6rem", color: UI.inkLight, marginTop: "0.25rem" }}>
                  {property.address}, {property.city} ·{" "}
                  {!status ? "" : status.tone === "passed" ? "Renewal date passed" : status.days === 0 ? "Renews today" : `Renews in ${status.days} day${status.days === 1 ? "" : "s"}`}
                </div>
              </div>
              <button
                aria-label={`Open ${plan.provider} plan`}
                onClick={() => navigate(`/properties/${property.id}?tab=homeWarranty`)}
                style={{ fontFamily: UI.mono, fontSize: "0.6rem", letterSpacing: "0.1em", textTransform: "uppercase", color: UI.rust, background: "none", border: "none", cursor: "pointer", minHeight: 44 }}
              >
                Claims →
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ─── Main page ────────────────────────────────────────────────────────────────

export default function WarrantyWalletPage() {
  const navigate = useNavigate();
  const [warrantyJobs, setWarrantyJobs] = useState<WarrantyJob[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [properties, setProperties] = useState<Property[]>([]);
  const [homePlans, setHomePlans] = useState<Array<{ property: Property; plan: HomeWarrantyPlan }>>([]);

  useEffect(() => {
    Promise.all([
      jobService.getAll(),
      propertyService.getMyProperties(),
    ]).then(([jobs, properties]) => {
      setProperties(properties);
      // #719: each home's warranty plan; one unreadable home never hides the rest.
      void Promise.all(
        properties.map((p) => homeWarrantyService.getPlan(String(p.id)).then((plan) => (plan ? { property: p, plan } : null)).catch(() => null)),
      ).then((rows) => setHomePlans(rows.filter((r): r is { property: Property; plan: HomeWarrantyPlan } => r !== null)));
      const propMap = Object.fromEntries(properties.map((p) => [String(p.id), p]));
      const withWarranty = jobs
        .filter((j) => j.warrantyMonths && j.warrantyMonths > 0)
        .map((job): WarrantyJob => ({
          job,
          property: propMap[job.propertyId],
          status:   warrantyStatus(job),
          expiry:   new Date(warrantyExpiry(job)),
          daysLeft: Math.max(0, daysRemaining(job)),
        }))
        .sort((a, b) => a.expiry.getTime() - b.expiry.getTime());
      setWarrantyJobs(withWarranty);
    }).catch((e) => console.error("[WarrantyWalletPage] load failed:", e)).finally(() => setLoaded(true));
  }, []);

  const expiring = warrantyJobs.filter((w) => w.status === "expiring");
  const active   = warrantyJobs.filter((w) => w.status === "active");
  const expired  = warrantyJobs.filter((w) => w.status === "expired");

  return (
    <Layout>
      <div style={{ maxWidth: "48rem", margin: "0 auto", padding: "2rem 1.5rem" }}>

        <button
          onClick={() => navigate(-1)}
          style={{ display: "flex", alignItems: "center", gap: "0.375rem", fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.1em", textTransform: "uppercase", color: UI.inkLight, background: "none", border: "none", cursor: "pointer", padding: 0, minHeight: 44, margin: "-15px 0 calc(1.5rem - 15px)" }}
        >
          <ArrowLeft size={14} /> Back
        </button>

        <div style={{ fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.18em", textTransform: "uppercase", color: UI.rust, marginBottom: "0.5rem" }}>
          Warranty Wallet
        </div>
        <h1 style={{ fontFamily: UI.serif, fontWeight: 900, fontSize: "1.75rem", lineHeight: 1, marginBottom: "0.375rem" }}>
          Your Warranties
        </h1>
        <p style={{ fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.06em", color: UI.inkLight, marginBottom: "2rem" }}>
          Warranties logged across all your maintenance jobs.
        </p>

        <ScanDocumentPanel properties={properties} />

        <HomePlans plans={homePlans} />

        {!loaded ? (
          <div style={{ display: "flex", justifyContent: "center", padding: "3rem" }}>
            <div className="spinner-lg" />
          </div>
        ) : warrantyJobs.length === 0 ? (
          <div style={{ padding: "2rem", border: `1px solid ${UI.rule}`, background: V2_COLORS.paper, textAlign: "center" }}>
            <p style={{ fontFamily: UI.serif, fontWeight: 700, fontSize: "1rem", marginBottom: "0.5rem" }}>No warranties logged yet</p>
            <p style={{ fontFamily: UI.mono, fontSize: "0.65rem", color: UI.inkLight, marginBottom: "1.25rem" }}>
              When you log a job with a warranty duration, it will appear here.
            </p>
            <button
              onClick={() => navigate("/jobs/new")}
              style={{ fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.1em", textTransform: "uppercase", padding: "0.5rem 1.25rem", border: `1px solid ${UI.rust}`, background: UI.rust, color: UI.paper, cursor: "pointer" }}
            >
              Log a Job
            </button>
          </div>
        ) : (
          <>
            <Section title="Expiring Soon" items={expiring} emptyText="No warranties expiring in the next 90 days." />
            <Section title="Active"        items={active}   emptyText="No active warranties." />
            <Section title="Expired"       items={expired}  emptyText="No expired warranties." />
          </>
        )}
      </div>
    </Layout>
  );
}
