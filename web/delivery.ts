const DELIVERY: Record<string, string> = {
  delivered: 'Levererat',
  pending: 'Inväntar kvitto',
  accepted: 'Inväntar kvitto',
  undeliverable: 'Kunde inte levereras',
  indeterminate: 'Osäkert utfall',
  sending: 'Skickar',
  blocked: 'Mottagaren är inte tillgänglig',
};

/** The operator-facing name of a recorded delivery outcome; a recorded reason says why nothing was sent. */
export function deliveryLabel(status: string, reason?: string): string {
  if (reason) return `Inget skickades. ${reason}`;
  return DELIVERY[status] ?? 'Okänt utfall';
}
