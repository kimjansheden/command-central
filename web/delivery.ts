const DELIVERY: Record<string, string> = {
  delivered: 'Levererat',
  pending: 'Inväntar kvitto',
  accepted: 'Inväntar kvitto',
  undeliverable: 'Kunde inte levereras',
  indeterminate: 'Osäkert utfall',
  sending: 'Skickar',
  blocked: 'Mottagaren är inte tillgänglig',
};

/** The operator-facing name of a recorded delivery outcome, with why nothing was sent or what a sent message did not get. */
export function deliveryLabel({
  status,
  reason,
  note,
}: {
  status: string;
  reason?: string;
  note?: string;
}): string {
  if (reason) return `Inget skickades. ${reason}`;
  const label = DELIVERY[status] ?? 'Okänt utfall';
  return note ? `${label}. ${note}` : label;
}
