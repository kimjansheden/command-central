import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { parseArgs } from 'node:util';
import { installedGemini } from './lib/gemini-cli.mjs';
import { geminiThinkingEnvironment } from './lib/gemini-thinking.mjs';

try {
  const { values, positionals } = parseArgs({
    options: { model: { type: 'string' }, effort: { type: 'string' } },
    allowPositionals: true,
  });
  if (!positionals.length) throw new Error('Gemini command required');
  if (!values.model || !values.effort)
    throw new Error('Explicit Gemini model and effort required');
  const { root, module, library } = await installedGemini();
  const resolved = new library.ModelConfigService(
    library.DEFAULT_MODEL_CONFIGS,
  ).getResolvedConfig({ model: values.model, isChatModel: true });
  if (
    typeof resolved.generateContentConfig.thinkingConfig?.thinkingLevel !==
    'string'
  )
    throw new Error('This CLI model does not accept thinking levels');
  const env = geminiThinkingEnvironment({ ...values, root, module });
  const child = spawn(positionals[0], positionals.slice(1), {
    env,
    stdio: 'inherit',
    windowsHide: true,
  });
  const [code] = await once(child, 'close');
  process.exitCode = code ?? 1;
} catch {
  console.error(
    'Gemini could not apply the requested thinking level. Check its model configuration and installed CLI.',
  );
  process.exitCode = 1;
}
