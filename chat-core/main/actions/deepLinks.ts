import type {
  ChatSourceId,
  DeepLinkBuilder,
  DeepLinkResult,
  ValidatedDeepLink,
} from '../../shared/contracts';

/**
 * Constructs validated provider protocol URLs.
 *
 * Why an allowlist of templates instead of "validate whatever string arrives":
 * the renderer can only send ids and keys, and every link is rebuilt here from
 * a fixed template. A built URL is then re-parsed and compared part by part
 * (scheme, host, path, exact parameter-name set, each value), so a template
 * bug or a parser difference cannot smuggle in another target. The templates
 * below are the single definition of "valid": building and validating share
 * them (DRY), so a link can never be built that validation would refuse.
 */

/** Codex thread ids are lower-case UUIDs. */
const CODEX_THREAD_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Claude Code session ids as they appear in `claude-code-sessions`. */
const CLAUDE_SESSION_ID = /^local_[A-Za-z0-9-]{1,64}$/;
/** Hard cap on any id, independent of the per-source regex. */
const MAX_ID_LENGTH = 64;
/** Drive-letter absolute path; UNC paths are deliberately not accepted. */
const WINDOWS_DRIVE_PATH = /^[A-Za-z]:[\\/]/;
const MAX_FOLDER_LENGTH = 1024;

/** Returns why a parameter value is not allowed, or null when it is. */
type ParamCheck = (value: string) => string | null;

interface LinkTemplate {
  readonly protocol: string;
  readonly host: string;
  readonly pathMatches: (pathname: string) => boolean;
  /** The complete set of allowed query parameters and a check per value. */
  readonly params: Readonly<Record<string, ParamCheck>>;
}

export interface DeepLinkBuilderDeps {
  /** Synchronous so `newClaudeChat` keeps the contract's synchronous shape; checked at click time. */
  readonly isExistingDirectory: (path: string) => boolean;
  /** `openFolder` of every known project; read per call because projects change. */
  readonly knownProjectFolders: () => Iterable<string>;
}

/** The contract's builder plus a validator for complete link strings. */
export interface ValidatingDeepLinkBuilder extends DeepLinkBuilder {
  /** Accepts a link only if it is exactly one of the three allowed forms. */
  validate(href: string): DeepLinkResult;
}

function isPlainId(id: string, pattern: RegExp): boolean {
  return id.length <= MAX_ID_LENGTH && pattern.test(id);
}

/** Control characters never belong in a path that ends up in a URL. */
function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    if (value.charCodeAt(index) < 0x20) return true;
  }
  return false;
}

/** Lower-case, forward-slash, no trailing slash: only used to compare folders. */
function folderKey(folder: string): string {
  return folder.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function folderProblem(folder: string): string | null {
  if (
    folder.length === 0 ||
    folder.length > MAX_FOLDER_LENGTH ||
    hasControlCharacter(folder)
  ) {
    return 'folder is empty, too long or contains control characters';
  }
  if (!WINDOWS_DRIVE_PATH.test(folder)) {
    return 'folder must be an absolute Windows path';
  }
  if (folder.split(/[\\/]/).includes('..')) {
    return 'folder must not contain a .. segment';
  }
  return null;
}

function knownFolderFor(
  folder: string,
  deps: DeepLinkBuilderDeps,
): string | undefined {
  const wanted = folderKey(folder);
  return [...deps.knownProjectFolders()].find(
    (candidate) => folderKey(candidate) === wanted,
  );
}

/** `claude://code/new?folder=` is valid only for a known, existing project folder. */
function checkFolder(deps: DeepLinkBuilderDeps): ParamCheck {
  return (folder) =>
    folderProblem(folder) ??
    (knownFolderFor(folder, deps) === undefined
      ? 'folder is not a known project folder'
      : !deps.isExistingDirectory(folder)
        ? 'folder is not an existing directory'
        : null);
}

function templates(deps: DeepLinkBuilderDeps): readonly LinkTemplate[] {
  return [
    {
      protocol: 'codex:',
      host: 'threads',
      pathMatches: (pathname) =>
        pathname.startsWith('/') &&
        isPlainId(pathname.slice(1), CODEX_THREAD_ID),
      params: {},
    },
    {
      protocol: 'claude:',
      host: 'code',
      pathMatches: (pathname) => pathname === '/continue',
      params: {
        session: (id) =>
          isPlainId(id, CLAUDE_SESSION_ID)
            ? null
            : 'not a valid Claude session id',
      },
    },
    {
      protocol: 'claude:',
      host: 'code',
      pathMatches: (pathname) => pathname === '/new',
      params: { folder: checkFolder(deps) },
    },
  ];
}

/** Why `url` is not an exact instance of `template`, or null when it is. */
function violationOf(url: URL, template: LinkTemplate): string | null {
  if (url.username !== '' || url.password !== '' || url.hash !== '') {
    return 'credentials or fragment are not allowed';
  }
  const expectedNames = Object.keys(template.params).sort();
  const actualNames = [...url.searchParams.keys()].sort();
  if (
    expectedNames.length !== actualNames.length ||
    expectedNames.some((name, index) => name !== actualNames[index])
  ) {
    return 'query parameters differ from the template';
  }
  for (const [name, check] of Object.entries(template.params)) {
    const values = url.searchParams.getAll(name);
    const [value] = values;
    if (values.length !== 1 || value === undefined) {
      return `parameter ${name} must appear exactly once`;
    }
    const problem = check(value);
    if (problem !== null) return problem;
  }
  return null;
}

/** Re-parses `href` and matches it against the allowlist. */
function validateLink(href: string, deps: DeepLinkBuilderDeps): DeepLinkResult {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return { ok: false, reason: 'link does not parse' };
  }
  const template = templates(deps).find(
    (candidate) =>
      candidate.protocol === url.protocol &&
      candidate.host === url.host &&
      candidate.pathMatches(url.pathname),
  );
  if (template === undefined) {
    return { ok: false, reason: 'link is not one of the allowed forms' };
  }
  const violation = violationOf(url, template);
  if (violation !== null) return { ok: false, reason: violation };
  return { ok: true, link: href as ValidatedDeepLink };
}

export function createDeepLinkBuilder(
  deps: DeepLinkBuilderDeps,
): ValidatingDeepLinkBuilder {
  return {
    validate: (href) => validateLink(href, deps),

    openChat(source: ChatSourceId, nativeId: string): DeepLinkResult {
      switch (source) {
        case 'codex':
          if (!isPlainId(nativeId, CODEX_THREAD_ID)) {
            return { ok: false, reason: 'not a valid Codex thread id' };
          }
          // Safe to interpolate: the id was just matched against a strict regex.
          return validateLink(`codex://threads/${nativeId}`, deps);
        case 'claude': {
          if (!isPlainId(nativeId, CLAUDE_SESSION_ID)) {
            return { ok: false, reason: 'not a valid Claude session id' };
          }
          const url = new URL('claude://code/continue');
          url.searchParams.set('session', nativeId);
          return validateLink(url.href, deps);
        }
        default:
          return { ok: false, reason: 'unknown chat source' };
      }
    },

    newClaudeChat(folder: string): DeepLinkResult {
      const problem = folderProblem(folder);
      if (problem !== null) return { ok: false, reason: problem };
      // The known project's own spelling leaves the app, never the caller's.
      const known = knownFolderFor(folder, deps);
      if (known === undefined) {
        return { ok: false, reason: 'folder is not a known project folder' };
      }
      const url = new URL('claude://code/new');
      url.searchParams.set('folder', known);
      return validateLink(url.href, deps);
    },
  };
}
