# Project

Command Central is a local Node 24 server with a web dashboard, a Windows desktop client and an Android client for Claude, Codex and Gemini conversations. Read [README.md](README.md) before changing behavior. It describes the features, the configuration, where data is stored and how each part is tested.

# Context contract

`AGENTS.md`, `CLAUDE.md` and `GEMINI.md` are identical and only link to the context files. Shared rules for every contributor and coding agent belong in this file. `PROJECT-USER-CONTEXT.md` holds one contributor's own preferences and local paths, is ignored by Git and takes precedence when the two conflict. A rule that exists only in one agent's memory must be added to one of the two files.

# Origin of code and data

- Write changes from the code in this repository, or bring in code that you have the right to publish under the MIT license.
- Keep private configurations, chat histories, names and measured values out of the repository. Tests use invented data.

# Working rules

- Follow SOLID, SRP, DRY and KISS. Reuse existing functions before adding new ones, and add an abstraction only when something needs it.
- Write code comments in English. The interface is in Swedish and uses å, ä and ö.
- Changes reach `main` through a pull request. Stage named files and leave other people's work alone.
- Describe changed behavior in README.md in the same change.
- Give every behavior change a test that fails without it.

# Commands

| Command | Checks |
| --- | --- |
| `npm run check` | Types, lint, formatting, unit tests and the server's integration tests |
| `npm run test:web` | The dashboard in a browser. A single file runs with `npm run build:web` followed by `node --test tests/<file>`. |
| `npm run test:standalone` | A fresh installation in a separate folder |
| `npm run test:desktop`, `npm run test:maintenance` | The Windows client and the server restart |
