/**
 * Availability statuses, as shown to users. Listings keep each retailer's own
 * vocabulary, so both the generic statuses (the synthetic catalog) and short
 * retailer codes are understood; anything else is shown as-is.
 */
export const AVAILABILITY_LABELS: Record<string, string> = {
  in_stock: 'In stock',
  backorder: 'On backorder',
  discontinued: 'No longer available',
  PIA: 'In stock',
  NLA: 'No longer available',
  NLO: 'No longer offered',
  NYA: 'Not yet available',
};

export function availabilityLabel(status: string | null): string | null {
  if (!status) return null;
  return AVAILABILITY_LABELS[status] ?? status;
}
