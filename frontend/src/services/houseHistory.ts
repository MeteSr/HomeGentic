/**
 * Readable copies of a home's record for the data export (services/dataExport.ts):
 * a spreadsheet of its jobs and a printable house-history page. Both work with
 * no HomeGentic account, app or server, so the record stays usable if the owner
 * leaves, sells, or HomeGentic stops running. Neither file is signed: the
 * export's signed-copies folder holds HomeGentic's signed statements.
 */
import type { Job } from "./job";
import { csvCell } from "@/utils/csv";

/** The fields the history needs; the export passes whatever propertyService returned. */
export interface HistoryHome {
  address?: string;
  city?: string;
  state?: string;
  zipCode?: string;
  yearBuilt?: bigint | number;
}

const yesNo = (b: unknown) => (b ? "yes" : "no");
const dollars = (cents: unknown) => (Number(cents ?? 0) / 100).toFixed(2);
const doneBy = (j: Job) => (j.isDiy ? "DIY" : j.contractorName || "Contractor");
const byDate = (a: Job, b: Job) => String(a.date ?? "").localeCompare(String(b.date ?? ""));

/** Jobs the owner turned down never became part of the home's history. */
const inHistory = (j: Job) => j.status !== "rejected_by_homeowner";

export function jobsCsv(jobs: Job[]): string {
  const header = [
    "Date",
    "Service",
    "Description",
    "Done by",
    "Cost (USD)",
    "Status",
    "Homeowner signed",
    "Contractor signed",
    "Locked",
    "Permit",
    "Warranty (months)",
    "Job ID",
  ];
  const rows = [...jobs]
    .sort(byDate)
    .map((j) =>
      [
        String(j.date ?? ""),
        String(j.serviceType ?? ""),
        String(j.description ?? ""),
        doneBy(j),
        dollars(j.amount),
        String(j.status ?? ""),
        yesNo(j.homeownerSigned),
        yesNo(j.contractorSigned),
        yesNo(j.verified),
        String(j.permitNumber ?? ""),
        j.warrantyMonths == null ? "" : String(j.warrantyMonths),
        String(j.id ?? ""),
      ]
        .map(csvCell)
        .join(","),
    );
  return [header.join(","), ...rows].join("\n") + "\n";
}

function esc(s: unknown): string {
  return String(s ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );
}

function signedBy(j: Job): string {
  if (j.homeownerSigned && j.contractorSigned) return "Signed by owner and contractor";
  if (j.isDiy && j.homeownerSigned) return "Owner's own record (DIY)";
  if (j.homeownerSigned) return "Signed by owner";
  return "Not signed yet";
}

export function houseHistoryHtml(home: HistoryHome, jobs: Job[], exportedAt: string): string {
  const place = [home.address, home.city, [home.state, home.zipCode].filter(Boolean).join(" ")]
    .filter(Boolean)
    .join(", ");
  const built = home.yearBuilt ? `Built ${String(home.yearBuilt)}` : "";
  const list = jobs.filter(inHistory).sort(byDate);
  const total = list.reduce((sum, j) => sum + Number(j.amount ?? 0), 0);
  const money = (cents: number) =>
    (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
  const rows = list
    .map(
      (j) =>
        `<tr><td>${esc(j.date)}</td><td>${esc(j.serviceType)}</td><td>${esc(j.description)}</td>` +
        `<td>${esc(doneBy(j))}</td><td class="n">${esc(money(Number(j.amount ?? 0)))}</td><td>${esc(signedBy(j))}</td>` +
        `<td>${esc(j.permitNumber ?? "")}</td></tr>`,
    )
    .join("\n");
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>House history: ${esc(place)}</title>
<style>
body{font:14px/1.5 system-ui,sans-serif;color:#0B0D1A;max-width:960px;margin:2rem auto;padding:0 1rem}
h1{font-size:1.5rem;margin:0}p.meta{color:#555;margin:.25rem 0 1.5rem}
table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:.4rem .5rem;border-bottom:1px solid #ddd;vertical-align:top}
th{font-size:12px;text-transform:uppercase;letter-spacing:.04em;color:#555}td.n{text-align:right;white-space:nowrap}
footer{margin-top:2rem;font-size:12px;color:#555}@media print{body{margin:0}}
</style></head><body>
<h1>House history</h1>
<p class="meta">${esc(place)}${built ? ` · ${esc(built)}` : ""} · Exported from HomeGentic ${esc(exportedAt.slice(0, 10))}</p>
${
  list.length
    ? `<table><thead><tr><th>Date</th><th>Service</th><th>What was done</th><th>Done by</th><th>Cost</th><th>Signed</th><th>Permit</th></tr></thead>
<tbody>
${rows}
</tbody></table>
<p>${list.length} job${list.length === 1 ? "" : "s"}, ${esc(money(total))} in total.</p>`
    : "<p>No jobs recorded yet.</p>"
}
<footer>
<p>"Signed by owner and contractor" means both signed the job from their own HomeGentic accounts, after which it was locked and could not be edited.</p>
<p>This page is not signed: it is a readable copy made when you exported your data. The signed statements HomeGentic issued for your shared reports are in the signed-copies folder of this export, and signed-copies/HOW-TO-CHECK.txt explains how anyone can check them, with or without HomeGentic.</p>
</footer>
</body></html>
`;
}
