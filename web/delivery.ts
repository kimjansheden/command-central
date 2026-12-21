const DELIVERY: Record<string, string> = {
  delivered: 'Levererat',
  pending: 'Inväntar kvitto',
  accepted: 'Inväntar kvitto',
  undeliverable: 'Kunde inte levereras',
  indeterminate: 'Osäkert utfall',
  sending: 'Skickar',
  blocked: 'Mottagaren är inte tillgänglig',
};

/** The operator-facing name of a recorded delivery outcome. */
export function deliveryLabel(status: string): string {
  return DELIVERY[status] ?? 'Okänt utfall';
}
