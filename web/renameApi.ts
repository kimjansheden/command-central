import type { Request } from '../types';

/** Sends an explicit dashboard action; neither credentials nor native rename requests are retried. */
export async function renameAction<T>(request: Request): Promise<T> {
  const response = await fetch('/api/action', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Command-Central-Client': 'dashboard',
    },
    body: JSON.stringify(request),
  });
  if (!response.ok) throw new Error('Action failed');
  return (await response.json()) as T;
}
