import { vi } from 'vitest';

// Side-effect import for tests that create many small files or SQLite
// databases. On a workstation with an endpoint-security driver (and parallel
// agents) one file operation can take seconds, so the 5 s default would turn
// disk latency into false failures. The tests assert behaviour, not speed.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
