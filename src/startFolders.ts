import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import type { SourceReadResult } from '../chat-core/shared/contracts.ts';
import { normalizePath } from '../chat-core/main/sources/paths.ts';
import type { Chat, ProjectFolder } from '../types';
import { centralLabel } from './model';

/** Where a new chat can start: what is offered, what is refused and how the folder is spelled. */

/** A start refused before anything was created. The message is written for the operator. */
export class StartRefused extends Error {}

/** Codex's private copies of ChatGPT projects; it starts no local chat in them. */
const CHATGPT_PROJECTS = '/.chatgpt-projects/';

/** Codex's saved projects, each with the folder its chats start in: its first. */
function savedProjects(results: readonly SourceReadResult[]): ProjectFolder[] {
  return results
    .flatMap((result) => (result.ok ? result.codexProjects : []))
    .flatMap(({ name, roots: [folder] }): ProjectFolder[] =>
      folder && !folder.includes(CHATGPT_PROJECTS)
        ? [{ name: centralLabel(name), folder, codex: true }]
        : [],
    );
}

function isFolder(folder: string): Promise<boolean> {
  return stat(folder).then(
    (found) => found.isDirectory(),
    () => false,
  );
}

/**
 * The folders to offer, each once and only while it exists: Codex's saved projects under their names,
 * then the other folders the listed chats work in.
 */
export async function projectFolders(
  results: readonly SourceReadResult[],
  chats: readonly Pick<Chat, 'project'>[],
): Promise<ProjectFolder[]> {
  const used = chats.flatMap(({ project }): ProjectFolder[] => {
    const folder = normalizePath(project);
    return folder ? [{ name: project, folder }] : [];
  });
  const offered = new Map<string, ProjectFolder>();
  for (const project of [...savedProjects(results), ...used])
    // A WSL or network folder has no path here that a chat could be started with.
    if (path.isAbsolute(project.folder) && !offered.has(project.folder))
      offered.set(project.folder, project);
  const existing = await Promise.all(
    [...offered.values()].map(async (project) =>
      (await isFolder(project.folder)) ? [project] : [],
    ),
  );
  return existing
    .flat()
    .sort(
      (a, b) =>
        Number(!!b.codex) - Number(!!a.codex) ||
        a.name.localeCompare(b.name, 'sv'),
    );
}

/** Refuses a Codex chat outside Codex's saved projects, the only folders it starts chats in. */
export async function requireCodexProject(
  request: { provider: string; folder: string },
  results: readonly SourceReadResult[],
): Promise<void> {
  if (request.provider !== 'codex') return;
  const saved = new Set<string | null>(
    savedProjects(results).map((project) => project.folder),
  );
  // Codex's launcher follows a link, so one that leads to a project is as good as the project.
  const target = await realpath(request.folder).catch(() => request.folder);
  const asked = [request.folder, target].map((folder) => normalizePath(folder));
  // Without any project Codex's list was not read, so only its launcher can tell.
  if (saved.size && !asked.some((folder) => saved.has(folder)))
    throw new StartRefused(
      'Codex startar bara chattar i projekt som är sparade i Codex. Välj ett av projekten, eller lägg först till mappen som projekt i Codex.',
    );
}

/**
 * The folder as a chat is started in it. An offered folder is written in lower case, while Claude Code
 * trusts a folder only as the disk spells it, so it gets that spelling; any other is used as written.
 */
export async function startFolder(folder: string): Promise<string> {
  if (!(await isFolder(folder)))
    throw new StartRefused(`Projektmappen finns inte på datorn: ${folder}`);
  if (normalizePath(folder) !== folder) return folder;
  const spelled = await realpath(folder);
  // A link leads to another folder, which is not the one that was chosen.
  return normalizePath(spelled) === folder ? spelled : folder;
}
