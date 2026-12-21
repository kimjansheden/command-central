/**
 * Detects values that must never be copied out of the register as plain text:
 * private keys, credentials in `name=value` form, bearer tokens, well-known
 * token shapes and passwords embedded in URLs. The rules are structural (a
 * secret-like name followed by a value, or a recognisable token shape), not a
 * list of known secrets, so unseen credentials of the same shape are caught.
 * False positives only shorten the copy, and the caller reports every omission.
 */

export const OMITTED_MARKER = '[utelämnad: hemlighet]';

export type SecretRedaction = {
  text: string;
  /** One entry per omitted value, naming its kind (never its content). */
  omitted: string[];
};

type Rule = { kind: string; pattern: RegExp; replace: string };

const NAME = String.raw`[A-Za-z0-9_.-]*(?:password|passwd|pwd|passphrase|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credential|authorization)[A-Za-z0-9_.-]*`;

/** Ordered: block-shaped secrets first so inner `name=value` rules do not split them. */
const RULES: Rule[] = [
  {
    kind: 'privat nyckel',
    pattern:
      /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
    replace: OMITTED_MARKER,
  },
  {
    kind: 'inloggning i adress',
    pattern: /(\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:)[^\s/@]+(@)/gi,
    replace: `$1${OMITTED_MARKER}$2`,
  },
  {
    kind: 'bärartoken',
    pattern: /(\bBearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi,
    replace: `$1${OMITTED_MARKER}`,
  },
  {
    kind: 'känd tokenform',
    pattern:
      /\b(?:(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|xox[abprs]-[A-Za-z0-9-]{10,}|eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})/g,
    replace: OMITTED_MARKER,
  },
  {
    kind: 'värde för lösenord, token eller nyckel',
    pattern: new RegExp(
      String.raw`(\b${NAME}["']?\s*[:=]\s*["']?)(?!\[utelämnad)[^\s"',;]+`,
      'gi',
    ),
    replace: `$1${OMITTED_MARKER}`,
  },
];

/** Replaces each secret-like value with a marker and lists what was omitted. */
export function redactSecrets(input: string): SecretRedaction {
  const omitted: string[] = [];
  let output = input;
  for (const rule of RULES) {
    omitted.push(...Array.from(output.matchAll(rule.pattern), () => rule.kind));
    output = output.replace(rule.pattern, rule.replace);
  }
  return { text: output, omitted };
}
