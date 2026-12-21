import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import {
  ChatKey,
  TagNameSchema,
  TagColorSchema,
  type CentralConfig,
  type CentralRequest,
} from './config';
import { tagId } from '../shared/tags';
import { writeCentralJson } from './storage';

const TagStore = z.object({
  version: z.literal(1),
  tags: z.array(TagNameSchema),
  chatTags: z.record(ChatKey, z.array(z.string().min(1).max(120))),
  tagColors: z.record(z.string().min(1).max(120), TagColorSchema).default({}),
});

/** Tags and many-to-many assignments live in tags.json; missing storage starts empty, corrupt storage is preserved. */
export async function readTags(config: Pick<CentralConfig, 'dataDir'>) {
  try {
    return TagStore.parse(
      JSON.parse(
        await readFile(path.join(config.dataDir, 'tags.json'), 'utf8'),
      ),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return {
        version: 1 as const,
        tags: [] as string[],
        chatTags: {} as Record<string, string[]>,
        tagColors: {} as Record<string, string>,
      };
    throw error;
  }
}

/** Caller holds the central lock. Add registers new names; remove changes assignments without deleting the catalog. */
export async function changeTags(
  config: Pick<CentralConfig, 'dataDir'>,
  request: Extract<
    CentralRequest,
    { action: 'create-tag' | 'tag-chats' | 'set-tag-color' }
  >,
) {
  const stored = await readTags(config);
  const catalog = new Map(stored.tags.map((name) => [tagId(name), name]));
  if (request.action === 'set-tag-color') {
    const id = tagId(request.name);
    if (!catalog.has(id)) throw new Error('Tag not found');
    if (request.color === null) delete stored.tagColors[id];
    else stored.tagColors[id] = TagColorSchema.parse(request.color);
    await writeCentralJson(config, 'tags.json', stored);
    return { ok: true as const };
  }
  const names = request.action === 'create-tag' ? [request.name] : request.tags;
  const ids = [...new Set(names.map(tagId))];
  if (request.action === 'create-tag' || request.mode === 'add') {
    for (const name of names)
      if (!catalog.has(tagId(name))) catalog.set(tagId(name), name);
  }
  if (request.action === 'tag-chats') {
    for (const key of new Set(request.chatKeys)) {
      const existing = stored.chatTags[key] ?? [];
      stored.chatTags[key] =
        request.mode === 'add'
          ? [...new Set([...existing, ...ids])]
          : existing.filter((id) => !ids.includes(id));
    }
  }
  await writeCentralJson(config, 'tags.json', {
    ...stored,
    tags: [...catalog.values()],
  });
  return { ok: true as const };
}
