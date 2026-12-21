import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';

/**
 * Adapts the installed CLI's resolved main-chat configuration in one process. Native model
 * resolution, access checks and other generation settings run normally. Only the explicitly
 * selected model's thinking level is replaced; helper models and fallbacks retain their config.
 * The installed CLI and its persistent settings are never written.
 */
export function applyGeminiThinking(library, choice) {
  if (
    typeof choice.model !== 'string' ||
    !choice.model ||
    typeof choice.effort !== 'string' ||
    !/^[a-z][a-z0-9_-]{0,31}$/.test(choice.effort)
  )
    throw new Error('Explicit Gemini model and effort required');
  const prototype = library.ModelConfigService.prototype;
  const resolve = prototype.getResolvedConfig;
  if (typeof resolve !== 'function')
    throw new Error('Gemini configuration API unavailable');
  prototype.getResolvedConfig = function (context) {
    const resolved = resolve.call(this, context);
    if (!context.isChatModel || resolved.model !== choice.model)
      return resolved;
    const thinking = resolved.generateContentConfig?.thinkingConfig;
    if (typeof thinking?.thinkingLevel !== 'string')
      throw new Error('This Gemini CLI model does not accept thinking levels');
    return {
      ...resolved,
      generateContentConfig: {
        ...resolved.generateContentConfig,
        thinkingConfig: {
          ...thinking,
          thinkingLevel: choice.effort.toUpperCase(),
        },
      },
    };
  };
}

/** Builds a child-only preload specification while preserving existing Node options. */
export function geminiThinkingEnvironment(choice) {
  const preload = pathToFileURL(
    path.resolve(import.meta.dirname, '../gemini-session.mjs'),
  ).href;
  return {
    ...process.env,
    NODE_OPTIONS: [process.env.NODE_OPTIONS, `--import=${preload}`]
      .filter(Boolean)
      .join(' '),
    COMMAND_CENTRAL_GEMINI_THINKING: JSON.stringify(choice),
  };
}

/** Restricts preload activation to the selected installation, including the CLI's own relaunches. */
export function isGeminiProcess(file, root) {
  if (!file) return false;
  let relative;
  try {
    relative = path.relative(
      realpathSync.native(root),
      realpathSync.native(file),
    );
  } catch {
    return false;
  }
  return (
    relative !== '' &&
    !relative.startsWith(`..${path.sep}`) &&
    relative !== '..' &&
    !path.isAbsolute(relative)
  );
}
