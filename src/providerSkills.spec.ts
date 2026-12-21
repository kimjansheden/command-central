import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import type { CentralConfig } from './config';
import { readProviderSkills, skillRoots } from './providerSkills';

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

/** A synthetic machine: provider homes with invented skills. */
async function machine(): Promise<CentralConfig> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'central-skills-'));
  directories.push(root);
  const skill = async (folder: string, content: string) => {
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, 'SKILL.md'), content);
  };
  const claude = path.join(root, 'claude', 'skills');
  await skill(
    path.join(claude, 'zeta'),
    '---\nname: zeta-skill\ndescription: "Quoted: synthetic description"\n---\n# Body\ndescription: not front matter',
  );
  await skill(path.join(claude, 'alpha'), '# No front matter');
  await mkdir(path.join(claude, 'not-a-skill'));
  const codex = path.join(root, 'codex', 'skills');
  await skill(
    path.join(codex, '.system', 'nested'),
    `---\nname: nested\ndescription: ${'x'.repeat(400)}\n---`,
  );
  return {
    codexHome: path.join(root, 'codex'),
    claudeTranscriptRoot: path.join(root, 'claude', 'projects'),
    claudeSessionRoots: [root],
    dataDir: root,
    orderRegisterDir: root,
    geminiHomes: [path.join(root, 'gemini')],
    relations: [],
  };
}

it("lists each provider's skills by name from their front matter", async () => {
  const config = await machine();
  expect(await readProviderSkills(config, 'claude', 1)).toEqual({
    skills: [
      { name: 'alpha', description: '' },
      { name: 'zeta-skill', description: 'Quoted: synthetic description' },
    ],
  });
  const { skills } = await readProviderSkills(config, 'codex', 1);
  expect(skills.map((skill) => skill.name)).toEqual(['nested']);
  expect(skills[0]?.description).toHaveLength(301);
  // A provider without a skill folder has no skills.
  expect(await readProviderSkills(config, 'gemini', 1)).toEqual({ skills: [] });
  expect(skillRoots(config, 'gemini')).toEqual([
    path.join(config.geminiHomes![0]!, 'skills'),
  ]);
});
