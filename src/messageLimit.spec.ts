import { expect, it } from 'vitest';
import { MAX_MESSAGE_LENGTH, messageTooLong } from '../web/messageLimit';

it('accepts what the server takes and says by how much a longer message must shrink', () => {
  const longest = 'x'.repeat(MAX_MESSAGE_LENGTH);
  expect(messageTooLong('')).toBe('');
  // The server counts without the blanks around the message.
  expect(messageTooLong(`  ${longest}\n`)).toBe('');
  expect(messageTooLong(`${longest}x`)).toMatch(
    /^Meddelandet har 20\s001 tecken\. Korta det till högst 20\s000\.$/,
  );
});
