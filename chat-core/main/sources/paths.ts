import path from 'node:path';

import type { NormalizedPath } from '../../shared/contracts';

/**
 * Canonical path normalization. Every comparison of
 * working directories, project roots and registry aliases goes through this
 * file, so a path form handled here is handled everywhere.
 */

export interface PathOptions {
  /** Distro assumed for a bare POSIX path such as `/home/user/x` (Codex stores those). */
  readonly defaultDistro: string;
}

export const DEFAULT_PATH_OPTIONS: PathOptions = { defaultDistro: 'ubuntu' };

/** The one place a plain string becomes a NormalizedPath. */
function brand(value: string): NormalizedPath {
  return value as NormalizedPath;
}

/** Lower-cases, collapses repeated slashes and drops a trailing slash (rule 4). */
function finish(value: string): NormalizedPath {
  const collapsed = value.replace(/\/{2,}/g, '/').toLowerCase();
  return brand(
    collapsed.length > 1 ? collapsed.replace(/\/+$/, '') : collapsed,
  );
}

// `//host/share/rest` after backslashes were turned into slashes.
const UNC_PATTERN = /^\/\/([^/]+)\/([^/]+)(\/.*)?$/;
// Codex sometimes writes a WSL path as if it lived on a Windows drive:
// `C:\mnt\c\x` or `C:\home\u\x`. Keyed on the reserved first segment, not on
// any particular project, so every such path is repaired the same way.
const WINDOWSIFIED_WSL_PATTERN =
  /^[a-z]:(\/mnt\/[a-z](?:\/.*)?|\/home(?:\/.*)?)$/i;
const WSL_MOUNT_PATTERN = /^\/mnt\/([a-z])(\/.*)?$/i;
const DRIVE_PATTERN = /^([a-z]):(\/.*)?$/i;
const WSL_UNC_HOSTS = new Set(['wsl.localhost', 'wsl$']);

/**
 * Returns the canonical comparable form of a path, or null for empty and for
 * relative input (the caller decides how to resolve a relative path).
 *
 * Forms: Windows drives as `c:/x`, WSL paths as `wsl/<distro>/x`, other UNC
 * shares as `unc/<host>/<share>/x`.
 */
export function normalizePath(
  raw: string,
  options: PathOptions = DEFAULT_PATH_OPTIONS,
): NormalizedPath | null {
  let value = raw.trim().replaceAll('\\', '/');
  if (value === '') return null;

  // Rule 1: extended-length prefix.
  if (value.startsWith('//?/')) {
    value = value.slice(4);
    if (/^unc\//i.test(value)) value = `//${value.slice(4)}`;
  }

  // Rule 2: Windows-ified WSL paths.
  const windowsified = WINDOWSIFIED_WSL_PATTERN.exec(value);
  if (windowsified?.[1] !== undefined) value = windowsified[1];

  // Rule 3: UNC, WSL mount, drive, bare POSIX.
  if (value.startsWith('//')) return normalizeUncPath(value);
  const drive = WSL_MOUNT_PATTERN.exec(value) ?? DRIVE_PATTERN.exec(value);
  if (drive?.[1] !== undefined) return finish(`${drive[1]}:${drive[2] ?? ''}`);
  if (value.startsWith('/')) {
    return finish(`wsl/${options.defaultDistro}${value}`);
  }
  return null;
}

/** Parses a UNC host/share pair and preserves the WSL distro identity when applicable. */
function normalizeUncPath(value: string): NormalizedPath | null {
  const unc = UNC_PATTERN.exec(value);
  if (unc?.[1] === undefined || unc[2] === undefined) return null;
  const rest = unc[3] ?? '';
  return WSL_UNC_HOSTS.has(unc[1].toLowerCase())
    ? finish(`wsl/${unc[2]}${rest}`)
    : finish(`unc/${unc[1]}/${unc[2]}${rest}`);
}

/**
 * Expands a registry `repo_path` into every normalized root it answers to. An
 * absolute path gives one alias; a relative path gives one alias per anchor
 * (an alias that does not exist on disk is harmless for prefix matching).
 */
export function registryAliases(
  repoPath: string,
  anchors: readonly NormalizedPath[],
  options: PathOptions = DEFAULT_PATH_OPTIONS,
): NormalizedPath[] {
  const absolute = normalizePath(repoPath, options);
  if (absolute !== null) return [absolute];
  const relative = repoPath
    .trim()
    .replaceAll('\\', '/')
    .replace(/^(?:\.\/)+/, '')
    .replace(/^\/+|\/+$/g, '')
    .replace(/\/{2,}/g, '/')
    .toLowerCase();
  if (relative === '') return [];
  return [...new Set(anchors.map((anchor) => brand(`${anchor}/${relative}`)))];
}

const NORMALIZED_DRIVE = /^([a-z]):(\/.*)?$/;
const NORMALIZED_WSL = /^wsl\/([^/]+)(\/.*)?$/;
const NORMALIZED_UNC = /^unc\/([^/]+)\/([^/]+)(\/.*)?$/;

function toBackslashes(value: string): string {
  return value.replaceAll('/', path.win32.sep);
}

/** Converts a normalized path back into a Windows path usable with the filesystem. */
export function toWindowsPath(normalized: NormalizedPath): string {
  const drive = NORMALIZED_DRIVE.exec(normalized);
  if (drive?.[1] !== undefined) {
    return `${drive[1].toUpperCase()}:${toBackslashes(drive[2] ?? '/')}`;
  }
  const wsl = NORMALIZED_WSL.exec(normalized);
  if (wsl?.[1] !== undefined) {
    return `\\\\wsl.localhost\\${wsl[1]}${toBackslashes(wsl[2] ?? '')}`;
  }
  const unc = NORMALIZED_UNC.exec(normalized);
  if (unc?.[1] !== undefined && unc[2] !== undefined) {
    return `\\\\${unc[1]}\\${unc[2]}${toBackslashes(unc[3] ?? '')}`;
  }
  // Unreachable for values produced by normalizePath; fail loudly otherwise.
  throw new Error(`Not a normalized path: ${normalized}`);
}
