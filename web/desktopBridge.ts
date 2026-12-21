/**
 * The Electron preload's bridge on `window`; absent in an ordinary browser.
 * Each file that uses it imports this module, so any program that type-checks one of those
 * files, including the backend project through shared modules, sees the same contract.
 */
declare global {
  interface Window {
    commandCentral?: {
      chooseFolder: (
        purpose?: 'project' | 'register',
      ) => Promise<string | null>;
      openChat?: (href: string) => Promise<void>;
    };
  }
}

export {};
