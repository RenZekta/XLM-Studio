# Write an XLM Studio engine card

XLM Studio (https://github.com/RenZekta/XLM-Studio) is a launcher for llama.cpp
and other inference engines. An **engine card** is one JSON file that tells it
how to install, configure, start and stop an engine it does not support
natively. A card is data: it cannot run code. XLM Studio validates it when the
file appears.

Your task is to produce that one JSON file for the engine you were given, and
to prove it is correct with the checker. Nothing else: do not write launcher
scripts, build scripts, READMEs or archives. XLM Studio installs, builds and
starts the engine itself.

## What is in this folder

This is the `engine-cards/` folder of the `xlm-studio` skill. Paths below are relative to it.

- `guide.md`: the full reference for the card format. Read all of it first.
- `check-card.cjs`: the checker. Needs only Node.
- `examples/`: `example-engine.json` (a complete engine card) and
  `example-fork.json` (a fork card) to copy the shape from, and
  `native-llama.cpp.json` and `native-strata.json`, the cards of the two engines
  built into the app: real parameter lists (about 200 and 44 parameters) as the
  app itself shows them, and the editor layout as card data:
  slider and segmented widgets, internal switches, `rules` (YaRN scaling, automatic
  context) and the composite `blocks` (`context`, `mmproj`, `speculation`,
  `sampling`). When the engine has a context size, a vision projector, speculative
  decoding or sampling parameters, use those blocks as they do. Match their style (group names and icons, labels,
  descriptions, placeholders, types) so your card looks like the rest of the app.
  Read one group of them, not the whole file, and do not copy parameters from
  them into your card: only what your engine has. Their `native` key says what
  the app does itself (installing and starting the engine); a card of yours has no `native`.

The same files live in the XLM Studio repository, which is the source of truth
if these copies look old: `docs/engine-cards.md` (the guide),
`docs/engine-card-skill/` (these instructions and the checker) and
`resources/engine-cards/` (the cards of the built-in engines, and `examples/`).
Raw files: `https://raw.githubusercontent.com/RenZekta/XLM-Studio/main/docs/engine-cards.md`,
`.../docs/engine-card-skill/check-card.cjs`, `.../resources/engine-cards/examples/example-engine.json`.

## Steps

1. **Read `guide.md` completely**, then `examples/`.
2. **Get the engine's source** (clone the repository you were given, or read it
   on GitHub). Find out how it is installed, how it is started, which flag takes
   the model, the port and the API key, and how it answers HTTP.
3. **Decide the card type** ("Which card to write" in the guide). A llama.cpp
   fork that ships `llama-server` gets a *fork card* (`"extends": "llama.cpp"`).
   Anything else that serves HTTP gets an *engine card*. If the engine cannot
   serve HTTP, or cannot take a GGUF path, say so instead of writing a card.
4. **Collect the parameters from the engine itself**: its `--help` output or the
   source of its argument parser. Copy flag spellings, value formats, ranges and
   option lists exactly. Never take them from memory or the README. Skip flags
   that XLM Studio sets itself (model, port, host, API key). For a fork card list
   only what the fork adds to llama.cpp.
5. **Write the card**: `engine.detect` (always: files that only this engine has, from the
   repository you read, one list for its folder and one for the repository), `engine.platforms` when the engine does not run on every
   system (check the project's README for the systems it supports), `source` and `install.steps` when XLM Studio should fetch
   and set up the engine (add `release` only when the repository publishes
   prebuilt archives you have seen on its Releases page), `launch` (a launcher per platform when it runs on
   several), then parameters (mark the 10 to 20 a user changes most `"common": true`:
   they make the Common view and the short list an agent reads first). Copy the look of the built-in cards for every parameter (see Rules of thumb). Use widgets, `rules`, `presets`, `overrides`,
   `checkpoints`, `memory` and `sections` (to regroup categories in the editor) only where the engine really supports what they
   describe. A smaller correct card beats a large guessed one.
   An engine that saves and reloads its cache by itself takes `"checkpoints": { "automatic": true, "enable": { "arg":
   ..., "value": "{checkpointDir}/{checkpointName}.bin" }, "also": { ... } }`; `also` holds values saving depends on.
6. **Check it**: `node check-card.cjs <card.json>`. Fix every error and every
   warning you can, and run it again until it exits with 0. Read the command
   lines it prints and compare them with how the engine is really started. If you
   have the engine built or installed, add `--binary <program>` (and
   `--engine-dir <folder>`) so parameters the program does not know are listed.
7. **Install the card**: save it as `<id>.json` in the cards folder (see below).
   XLM Studio validates it at once; a `<id>.errors.txt` next to it lists what is
   still wrong, and disappears when the card is clean.
8. **Report back** briefly: the card file, which parameters you verified against
   which source, and anything you could not verify.

## Rules of thumb

- `id`: lowercase letters, digits, `.`, `_`, `-`. Templates store it, so it must
  not change later.
- Every parameter needs a real `description`.
- Give the card a Quick preset (`"role": "quick"`): a new Template starts on it, and the editor marks every row that
  differs from the preset in use.
- Make the interface like the built-in cards ("Match the built-in cards" in the guide): copy the shape of the
  nearest llama.cpp or Strata parameter, use drop-downs with `optionLabels` and `emptyLabel`, Title Case labels,
  plain path strings, and the shared blocks for context, projector, speculation, sampling and thinking budget.
- Test with the checker's sample command lines: `{port}` must reach the engine,
  and the model path must land on the engine's model flag.
- Do not list `--host` or `--api-key`; use `{host}` and `{apiKey}` in `launch.argv`.
- Put each flag next to its placeholder in `launch.argv` (`"-p", "{port}"`, `"--model", "{model}"`). The
  Template's Custom Arguments box leaves out exactly those flags, so the engine's own flag names matter and
  nothing else needs declaring.
- Do not claim anything the engine does not do (checkpoints, memory estimate,
  metrics). Leave the section out.

## Card tests

Automated tests for cards written by agents are planned. They will be placed in
this folder in the repository next to the guide and the checker.
