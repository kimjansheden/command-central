import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';

const Claim = z.object({
  ticket: z.uuid(),
  target: z.string(),
  digest: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
});
const lifetime = 24 * 60 * 60 * 1000;

/** One-use references bound to a target, text and submitting interface. */
export class OperatorOrders {
  private orders = new Map<
    string,
    {
      target: string;
      message: string;
      userText: string;
      source: 'phone' | 'dashboard';
      expires: number;
    }
  >();

  issue(
    target: string,
    message: string,
    userText: string,
    source: 'phone' | 'dashboard' = 'phone',
  ): string {
    const now = Date.now();
    for (const [key, order] of this.orders) {
      if (order.expires > now) break;
      this.orders.delete(key);
    }
    const ticket = randomUUID();
    this.orders.set(ticket, {
      target,
      message: message.trim(),
      userText,
      source,
      expires: now + lifetime,
    });
    return ticket;
  }

  claim(value: unknown): {
    message: string;
    userText: string;
    source: 'phone' | 'dashboard';
  } | null {
    const parsed = Claim.safeParse(value);
    if (!parsed.success) return null;
    const { ticket, target, digest } = parsed.data;
    const order = this.orders.get(ticket);
    if (!order || order.target !== target || order.expires <= Date.now())
      return null;
    if (
      digest &&
      createHash('sha256').update(order.message).digest('hex') !== digest
    )
      return null;
    this.orders.delete(ticket);
    return {
      message: order.message,
      userText: order.userText,
      source: order.source,
    };
  }
}
