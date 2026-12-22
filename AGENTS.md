# Instructions for agents working on XLM-Studio

Text, code and comments should read
as if a single careful engineer wrote them, not as a transcript of a chat
session.
## Comments

Keep comments concise. A comment should tell a future reader something the
code itself doesn't already say — a non-obvious invariant, a constraint
imposed by an external system (llama.cpp's CLI, the GGUF format, Electron),
or the reason behind a choice that isn't the obvious one. If the code is
self-explanatory, don't add a comment just to narrate it.

Do not reference the conversation that produced the change. No "Task 3",
"Item 2", "Bug fix (this round)", "per the user's request", "as discussed
above". None of that means anything to someone reading the file later — it
only means something in the chat transcript that isn't part of the
repository. Write the comment as if it's always been there.

If a comment is explaining a bug fix, describe the invariant or failure mode
itself, not the fact that a bug existed and was fixed. "X must happen before
Y because Z" is useful forever. "Fixed a bug where X happened before Y" stops
being useful the moment the surrounding code changes again.

```
// GOOD (explains a non-obvious constraint)
// mlock requires the file to already be memory-mapped; llama.cpp asserts on
// this internally, so --load-mode enforces it as one combined option.

// BAD (narrates the fix, references "the user")
// Bug fix: previously this caused a crash when the user turned off mmap
// while mlock was on. Now we combine them into one flag as requested.
```

```
// GOOD (code is self-explanatory, no comment needed)
const port = override.enabled ? override.port : template.serverPort ?? 8080

// BAD (restates what the code already says)
// Get the port: if override is enabled use the override port, otherwise
// use the template's port, falling back to 8080
const port = override.enabled ? override.port : template.serverPort ?? 8080
```

When editing existing code, don't leave the old comment in place alongside a
new one explaining the same thing differently — replace it. A function
should have one coherent explanation of what it does, not a changelog of
every pass someone made over it.


## Text and writing

- Do not write developer's personal information anywhere.
- Do not write the descriptions as if explaining them to developer. 
(e.g. full-detail descriptions in README of every added feature or change during the pass)
- Comments rules apply to all writing, strings, menus.
- Avoid obvious and self-explanatory descriptions (BAD: "DFlash2 uses Dflash2,
Off starts with no drafter").
- Write concisely. Nobody wants to read gigantic blocks of text.


## Code style

- Match the surrounding code's conventions rather than introducing a new
  pattern for the same problem.
- Prefer extending an existing helper over adding a parallel one that does
  almost the same thing.
- No em dashes, curly quotes, or other non-ASCII punctuation in code or
  comments — plain ASCII only.

## Before large changes

For anything that touches how args/settings flow between the renderer, the
main process, and llama-server (this repo's most bug-prone seam), trace the
full path — schema definition, default application, live editing, command
preview, and actual process launch — before changing any one piece of it.
Several bugs in this codebase came from those five places drifting out of
sync with each other.

## Versioning and releases

`.github/VERSION` is the only place a release version is edited. Do not change
the `version` field in `package.json` or `package-lock.json` by hand:
`scripts/sync-version.js` copies that version into both automatically, before
`npm run dev` and `npm run package`, via the `predev`/`prepackage` hooks. If the
build tools are invoked directly rather than through `npm run`, run
`npm run prepackage` first. Pushing to `main` releases it through
`.github/workflows/build.yml`: a new version creates the release and tag, and
a push on the same version rebuilds the installers (or only moves the tag when
just docs changed) so the release's source archive stays current. Platforms
publish independently: one that fails or never gets a runner (macOS) is listed
in the release notes and filled in by a later run, without blocking the others.
The logic is in `.github/scripts/release.sh`, the per-OS build in
`.github/workflows/package.yml`. Tags are the bare version (`2.2.0`).

`scripts/write-build-info.js` records the commit a build is made from in
`resources/build-info.json` (ignored by git); the app compares it with its
branch to offer updates within one version.

## Typechecking

Never run `tsc -b` (or `tsc --build`) in this repo to typecheck. This project
uses TypeScript project references with `composite: true` and no `outDir`
override, so build mode emits compiled `.js`/`.d.ts`/`.js.map` files directly
next to every `.ts`/`.tsx` source file in `src/` — dozens of stray build
artifacts scattered through the tree on every single run, which then get
committed or zipped by accident if you're not watching for it.

Typecheck each project without emitting instead:

```
npx tsc --noEmit -p tsconfig.node.json
npx tsc --noEmit -p tsconfig.web.json
```

If `src/` ever does end up with stray `.js`/`.jsx`/`.d.ts` files (e.g. from
someone running `tsc -b` before reading this), every one of them will have a
matching `.ts`/`.tsx` source file next to it — that's how to tell an
artifact from a real file before deleting anything. The one exception is
`src/renderer/src/env.d.ts`, which is a real hand-authored source file (the
`window.api` IPC type declarations) despite matching the `.d.ts` pattern.
