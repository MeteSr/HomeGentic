/**
 * The home value an owner typed into the old estimated-value box, kept in
 * localStorage per property. Nothing writes it any more; the property page and
 * the mortgage form still start from a value saved earlier.
 */
export function getStoredEstimatedValue(propertyId: string): number | null {
  try {
    const raw = localStorage.getItem(`hf_est_val_${propertyId}`);
    if (!raw) return null;
    const num = parseInt(raw, 10);
    return isNaN(num) ? null : num;
  } catch {
    return null;
  }
}
