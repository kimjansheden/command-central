import { pathToFileURL } from 'node:url';
import {
  applyGeminiThinking,
  isGeminiProcess,
} from './lib/gemini-thinking.mjs';

// Node also inherits preload options in tool subprocesses; those must remain unaffected.
const encoded = process.env.COMMAND_CENTRAL_GEMINI_THINKING;
if (encoded) {
  const choice = JSON.parse(encoded);
  if (isGeminiProcess(process.argv[1], choice.root)) {
    applyGeminiThinking(
      await import(pathToFileURL(choice.module).href),
      choice,
    );
  }
}
