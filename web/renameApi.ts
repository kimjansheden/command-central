import type { Request } from '../types';
import { postJson } from './transport';

/** Sends an explicit dashboard action; neither credentials nor native rename requests are retried. */
export async function renameAction<T>(request: Request): Promise<T> {
  const response = await postJson('api/action', request, {
    'X-Command-Central-Client': 'dashboard',
  });
  if (!response.ok) throw new Error('Action failed');
  return (await response.json()) as T;
}
