/** The longest message the server takes, first message or reply (src/config.ts). */
export const MAX_MESSAGE_LENGTH = 20_000;

/** What to do about a message the server would refuse for its length; empty when it fits. */
export function messageTooLong(message: string): string {
  const { length } = message.trim();
  return length > MAX_MESSAGE_LENGTH
    ? `Meddelandet har ${length.toLocaleString('sv-SE')} tecken. Korta det till högst ${MAX_MESSAGE_LENGTH.toLocaleString('sv-SE')}.`
    : '';
}
