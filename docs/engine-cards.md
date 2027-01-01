# Writing an engine card for XLM Studio

An engine card (and a fork card) is one JSON file that lets XLM Studio list,
configure, launch and stop an engine it does not support natively. A card is data only; it cannot run
code. XLM Studio validates it when the file appears and again on every change.

## Which card to write

Write only the card. XLM Studio builds and starts the engine itself, so do not
create launcher scripts, build scripts, READMEs or archives.

- **The engine is a llama.cpp fork** (it ships `llama-server` and takes
  llama.cpp's flags): write a **fork card**. XLM Studio already clones, builds
  from source (CUDA, Vulkan, ROCm, Metal or CPU), launches and configures
  llama.cpp, with its full parameter list, memory estimate, presets and
  checkpoints. The card names the fork and lists only the parameters the fork
  adds.
- **Any other engine** that serves HTTP: write an **engine card**, described
  from "Engine cards" on.

Before writing parameters, check every one against the engine itself: its
`--help` output or the source of its argument parser. Copy value formats and
option lists from there, not from memory or a README.

When you are done, run the checker (see "Checking a card" at the end). It is the
same validation XLM Studio applies, and it prints the command lines the card
produces.

## Fork cards

```json
{
  "cardVersion": 1,
  "id": "my-fork",
  "label": "My llama.cpp fork",
  "extends": "llama.cpp",
  "source": { "repo": "owner/llama.cpp", "branch": "main" },
  "params": {
    "categories": [
      {
        "name": "Prompt cache",
        "icon": "Database",
        "commands": [
          { "arg": "--cache-disk", "label": "Disk cache folder", "description": "Folder for the on-disk prompt cache.", "type": "text", "placeholder": "D:/llama-cache" }
        ]
      }
    ]
  },
  "defaultOptions": { "--cache-type-k": ["f16", "q8_0", "q4_0", "iq4_nl"] }
}
```

- `extends` must be `"llama.cpp"`. `source.repo` is `owner/repo` on GitHub;
  `source.branch` is optional (the default branch when left out). There is no
  `engine` and no `launch`: using either is an error.
- After the card appears, the fork is listed in Settings > Engine Tracker, where
  it is built from source. No releases are needed. Templates pick it as their
  backend, and its parameters show in the normal llama.cpp editor.
- `params` uses the same parameter fields as an engine card (below). List only
  what the fork adds. A parameter XLM Studio already has is shown once, from its
  own list, and the card's copy is ignored with a warning. If an option is
  already there under another spelling (`--gpu-layers` for `--n-gpu-layers`),
  leave it out.
- A category with the same name as a built-in group joins it; any other name
  becomes a new group.
- `defaultOptions` replaces the option list of a built-in select, by its arg.
- A tracker entry that comes from a card follows the card and cannot be removed
  by hand: remove the card instead. Builds already installed stay on disk.

## The cards of the built-in engines

llama.cpp and Strata are engines XLM Studio installs, updates and starts itself, and each has a card in
`resources/engine-cards/` (`llama.cpp.json`, `strata.json`; copied into the skill's `examples/` as
`native-*.json`, next to `resources/engine-cards/examples/`). The card is the same format as yours, with one
extra key, `native`, which says what the app does itself for that engine (installing, updating, picking a
build, starting it) because no card describes that for them, so they have no `install` or `launch`. Everything
the Template editor shows comes from the card: the parameter list, `sections`, `hidden`, widgets, `rules`,
`blocks`, `presets` and the Common view (see "Sections and hidden rows" and "App-drawn editors"). A fork card
extends the llama.cpp card: it adds parameters to that list, and one the list already has is ignored. Only the
cards shipped with the app may use `native` or a built-in id; a card of yours with either is refused.

The two built-in llama.cpp forks, TurboQuant and BeeLlama, are fork cards in the same folder
(`turboquant.json`, `beellama.json`). Their built-in Engine Tracker entries keep their folders and take
the parameters and KV cache type lists from these cards, so `beellama.json` is the reference for a
fork card with parameters of its own.

[Ares](https://github.com/prometheion/ares) ships as a built-in engine card of the plain kind (`ares.json`, no
`native` key): the app does nothing special for it, so it is the reference for an engine built from
source with a launcher of its own (`install.steps` with `cargo build --release`, `engine.platforms`,
`launch.ready`). Its parameters were taken from the options table in Ares's own source. A card of yours
with the id `ares` replaces it.

[Basalt](https://github.com/jesdga95/basalt) (CUDA) and [Caldera](https://github.com/yassinsolim/caldera) (its
HIP fork for AMD GPUs) ship as built-in cards of the same plain kind (`basalt.json`, `caldera.json`), and are the
reference for an engine with a model format of its own: `engine.modelExtensions` is `[".basalt"]`, and
`launch.metrics.format` is `basalt`. Their parameters were taken from Basalt's `data/flags.toml` and from Caldera's
own argument parser and sources. A card of yours with the id `basalt` or `caldera` replaces it.

Use them as the reference for how a good card reads: groups with icons, short
labels, descriptions that say what the value does and which values are valid,
placeholders for text fields, `aliases` and `env` where the engine has them.
They are large; read one group, not the file.

## Engine cards

### What an engine must be

- A program that starts an HTTP server (OpenAI-compatible, so the chat window
  and harnesses work) on the port XLM Studio gives it.
- Started by one launcher file (`.exe`, `.bat`, `.cmd`, `.ps1`, `.sh`, `.py` or
  any executable), with settings passed as command-line arguments.
- Models are GGUF files chosen in the Template; the engine gets the path.

## Where files go

- The card: `<data folder>/engine-cards/<id>.json` (Settings > Engines > Engine Cards >
  Open cards folder).
- The engine itself: `<engines folder>/<engine.folder>/`. Either the launcher is
  directly in that folder, or each subfolder holding the launcher is one
  version (`<engine.folder>/v1/`, `<engine.folder>/v2/`). A card with `source`
  or `install` (below) lets XLM Studio put the engine there itself.
- A branch or a fork of a card's engine is added in Settings > Engine Tracker
  with a link (`https://github.com/owner/repo/tree/branch`). A link to the
  card's repository, or to a GitHub fork of it, is recognised as the card's
  engine; for any other repository pick the engine in the Add dialog. Each
  branch and fork is installed and updated on its own, in its own folder.
- If a card is invalid or has warnings, `<id>.errors.txt` appears beside it
  (errors, warnings, the launcher candidates and the command lines the card
  produces for a sample model). Read it, fix the card, save; it is removed once
  there is nothing left to report.

## Minimal card

```json
{
  "cardVersion": 1,
  "id": "my-engine",
  "label": "My Engine",
  "engine": {
    "folder": "MyEngine",
    "detect": { "files": [["start.bat", "start.sh"]], "repo": ["start.sh", "my_engine/server.py"] }
  },
  "launch": {
    "file": { "windows": "start.bat", "default": "start.sh" },
    "argv": ["--model", "{model}", "--port", "{port}", ["--host", "{host}"], ["--api-key", "{apiKey}"], "{params}"]
  }
}
```

## Fields

| Field | Meaning |
|---|---|
| `cardVersion` | Always `1`. |
| `id` | Lowercase letters, digits, `.`, `_`, `-`. Not `llama.cpp` or `strata`. Templates store it, so do not rename it later. |
| `label` | Name shown in the app. |
| `priority` | Optional number. When several installed engines run a model, a new Template takes the highest. An engine above 0 is picked ahead of llama.cpp for the models it says it runs: the architectures its installed build reports (`launch.probe`), else `engine.architectures`, else its `modelExtensions`. Strata has 20, Ares 10, Radiance 100. With both GPU vendors present, GPU fit is compared before priority; NVIDIA wins an equal fit. |
| `engine.architectures` | Optional. GGUF `general.architecture` names the engine runs (`["qwen35"]`), used with `priority` when the installed build cannot be asked. Also marks the engine as model-specific. |
| `description` | Optional. |
| `engine.folder` | Folder name inside the engines folder. |
| `engine.detect` | Required. Which files say a folder or a GitHub repository is this engine; the app places an engine by them and refuses one no card recognises. `files`: files that must be found in an installed engine's folder (a clone or a build), at any depth, `*` matching within one name. `repo`: files that must exist at those paths in the repository when it is added to the Engine Tracker (exact paths, no `*`); `files` is used when left out, so give `repo` when the launcher is something a build makes and the repository does not hold. `roots`: folders besides the repository's root where the `repo` files may sit (`["terminal"]`). Every entry must be found; an entry that is itself a list is met by any one of its files, so `["start.bat", "start.sh"]` inside `files` is one requirement with two ways to meet it. Pick files that belong to this engine alone, not names like `README.md`. A fork of an engine that has a card needs none: it is recognised as a fork of it. |
| `engine.platforms` | Optional. The systems the engine runs on, a list of `windows`, `macos`, `linux`; left out, all of them. State it for an engine that does not run everywhere (a Linux-only server, an Apple-only framework): on any other system the card stays listed and is marked ("Linux only"), but it cannot be installed, listed as runnable or launched there, and the tracker shows what is installed. Every listed system needs a launcher in `launch.file` (or a `default`), and the checker warns when a download or launcher names a system that is not listed. |
| `source` | Optional. `{ "repo": "owner/repo", "branch": "main" }`. The engine gets an entry in Settings > Engine Tracker, where Install clones it into `<engines>/<engine.folder>/<repo>` and runs `install.steps`, and Update pulls and runs them again. Output goes to the Logs tab. `"perOs": true` gives each operating system a clone of its own (`<repo>`, `<repo>-windows`, ...) for an engine whose build output belongs to one OS while the engines folder is shared between systems (dual boot): the first install on another OS copies the existing clone locally, without fetching it, and the install steps build it again there. |
| `install.steps` | Optional. A list of `{ "run": ["program", "arg", ...], "platform": ["windows", "linux", "macos"] }`, run in order inside the clone with no shell. `{engineDir}` is the clone. `platform` limits a step to those systems. A failing step stops the install. |
| `install.tools` | Optional. Build tools the install needs, such as `["ffmpeg"]`. A user-initiated install installs missing entries through the platform package manager; background updates do not request elevation. |
| `release` | Optional, needs `source`. Prebuilt downloads from the releases of `source.repo`: `{ "assets": { "windows": "ares-.*-windows.*\\.zip", "linux": ["ares-.*-linux.*\\.tar\\.gz"] } }`. Each platform (`windows`, `macos`, `linux`, `default`) has a regular expression (case insensitive) or a list of them, tested against the asset names of the latest release; the first pattern that matches picks the asset (`.zip`, `.tar.gz` and `.tgz` are unpacked). With it the Engine Tracker offers Download and Build from Source, like a llama.cpp fork, and Download is the default; without it the engine is only built. A downloaded release goes to `<engines>/<engine.folder>/release/<tag>/` and must contain a launcher from `launch.file`, so list the path inside the release archive as well as the one a build makes (`["target/release/ares", "ares"]`). Releases are not per branch: a branch added by hand can only be built. |
| `launch.file` | The launcher, relative to the engine folder. A string; a list of candidates, of which the first that exists is used (`*` matches within one name: `.venv/*/python.exe`); or an object keyed by `windows`, `macos`, `linux`, `default` whose values are either of those. |
| `launch.argv` | Arguments in order. A string is one argument. An array is a group that is left out when any placeholder in it is empty. |
| `launch.env` | Optional environment variables; values may use placeholders. |
| `launch.ready` | Optional. `log`: a regular expression tested against each output line. `http`: a path polled on the port. Any answer below 500 counts as ready. With neither, `/v1/models` is polled. |
| `launch.stop.graceMs` | Optional. How long the engine gets to exit on its own before it is killed (0 to 120000). It is asked to stop first: SIGTERM on Linux and macOS, Ctrl+C on Windows. |
| `chatPath` | Optional. The path of the engine's own chat page on its server (`"/"`). The Template then has a switch, "Use engine UI for Open Chat". With the switch off, and for an engine without a `chatPath`, Open Chat shows llama.cpp's chat UI connected to the engine's `/v1` API. |
| `launch.configFile` | Optional, for an engine that reads its settings from a YAML file. `{ "format": "yaml", "flag": "--config", "serverKeys": ["host", "port"], "defaults": { "host": "127.0.0.1" } }`: the `--name value` words built from `launch.argv` are written to a file (`server:` for the names in `serverKeys`, `models:` for the rest) and the launcher is run with `flag FILE`. A flag without a value is written as `true`. |
| `source.repo` | A GitHub repository as `owner/repo`, or one on Codeberg as `codeberg.org/owner/repo` (no `release` downloads there). |
| `engine.modelExtensions` | Optional. A hard list of the file extensions, each with its dot, that the engine accepts (`[".basalt"]`). Without `.gguf`, the engine is model-specific and auto-selected for those files. With `.gguf`, it also accepts GGUF; priority and any architecture rule then decide whether it is auto-selected. Left out, no format limit is declared. |
| `engine.sdk` | Optional. `"rocm"`, `"cuda"`, or a list such as `["cuda", "rocm"]` when one build needs both: the SDKs the engine is built and run with. The app then puts those SDKs in front of the PATH for the install steps, with `HIP_PATH`/`ROCM_PATH` or `CUDA_PATH`/`CUDA_HOME`, and gives the engine their libraries when it runs: the SDKs it keeps in the engines folder, else ones on the system (`/opt/rocm`, `HIP_PATH`, `CUDA_PATH`, `/usr/local/cuda`). Without it an install script finds only what the app's own PATH has, which leaves out the app's SDKs and system SDKs that are not on the PATH. When none is found, the install log says so. On Linux, a `cuda` card whose install finds no toolkit that fits has the app install one first, from NVIDIA's redistributable archives into `<engines folder>/.sdk/cuda/` (no root, about 1 GB, each archive checked against NVIDIA's manifest); a failed install stops the card's install with the reason. |
| `engine.sdkMin` | Optional, with `engine.sdk`. For one SDK, the oldest release it builds with as a version (`"13.0"`); for several SDKs, a map such as `{"cuda": "13.0"}`. A toolkit older than it is as good as none: it is not used, and the app installs a fitting one where it can (see `engine.sdk`). |
| `launch.probe` | Optional. `{ "argv": ["--help-json"], "architectures": "architectures" }`: something the app asks the installed build, to tell the card what it can do. The launcher is run with `argv` (no model, port or placeholders: it prints and exits within 15 seconds) and its output is read as JSON; `architectures` names the key (or keys joined by dots) that holds the list of `general.architecture` names. The answer is the `engine.architectures` of rules, for the build the Template uses, and is asked again when the build's file changes. Anything else (no such key, output that is not JSON, a build that fails) is "not known", never an error. A probe also marks the engine as model-specific. The Ares card uses it to warn about a model its build does not run, which a branch that adds an architecture then answers by itself. |
| `launch.metrics` | Optional. `{ "path": "/metrics", "format": "prometheus" }` charts the Performance view from Prometheus text that uses llama.cpp's metric names. `"format": "ares"` reads the names Ares serves instead: speeds are charted once per finished request, when the server is idle, from its token counters and latency histograms (parallel requests are charted together as an average; a cancelled request is skipped). `"format": "basalt"` reads the counters Basalt and Caldera serve (`/metrics?format=prometheus`): tokens read and generated and the seconds they took, with the tokens taken from the prefix cache left out of the prompt speed. Default is none. |
| `params` | Optional: `categories`, `rules`, `blocks`, `presets`, below. |
| `overrides` | Optional global override sections, below. |
| `checkpoints` | Optional KV cache checkpoints, below. |
| `memory` | Optional memory estimate, below. |

Launchers run through the interpreter their extension implies: `.bat` and
`.cmd` through `cmd.exe` (arguments may not contain `"` or `%`), `.ps1` through
PowerShell, `.py` through Python, `.sh` through bash, anything else directly.
A launcher that exists on one system only (`.exe`, `.bat`, `.sh`) cannot start
the engine on the others; give one per platform when the engine runs there.

## Placeholders

`{model}` model file path, `{modelDir}` its folder, `{port}`, `{host}`,
`{apiKey}`, `{name}` the Template's name (a model id the engine can serve it
under, so harnesses and MCP tools find it), `{engineDir}` the folder of the
engine version in use, and `{params}` (must be an argument on its own) which
expands to every parameter the user set, in card order, followed by the
Template's Custom Arguments text.

`{port}` is the Template's port, or the global Base URL Override port when that
is on. `{host}` is `0.0.0.0` when the override serves on the local network, else
the Template's Host field. `{apiKey}` follows the same rule.

## Parameters

```json
"params": {
  "categories": [
    {
      "name": "Generation",
      "icon": "Zap",
      "commands": [
        { "arg": "--context", "label": "Context", "description": "Tokens kept in context.", "type": "number", "min": 256, "max": 1048576, "default": 8192 },
        { "arg": "--flash-attn", "label": "Flash attention", "description": "Faster attention.", "type": "boolean", "offArg": "--no-flash-attn" },
        { "arg": "--kv", "label": "KV precision", "description": "Cache type.", "type": "select", "options": ["f16", "q8_0", "q4_0"], "format": "equals" }
      ]
    }
  ]
}
```

- `arg`: the flag, and the key the value is stored under. Must be unique and
  must not start with `__`. `--host` and `--api-key` belong to the Server block
  and are used through `{host}` and `{apiKey}`; do not list them.
- `type`: `boolean`, `number`, `string`, `text` or `select`.
- `label`, `description`: shown in the app.
- `default`: shown when the user has not set a value. It is not sent.
- `min`, `max`, `placeholder`: for numbers and text.
- `options`, `optionLabels`, `emptyLabel`, `requireValue`: for selects.
  `optionLabels` maps an option to display text; `requireValue` removes the
  empty "engine default" choice.
- `offArg`: booleans only. Adds an On, Off and Engine default choice; Off sends
  this flag instead of nothing.
- `format`: `"space"` (`--flag value`, default) or `"equals"` (`--flag=value`).
- `icon` (of a category): one of `Box`, `Cpu`, `Zap`, `Database`, `Wind`,
  `Server`, `GitBranch`, `Image`, `Wrench`, `Sliders`.

A boolean set to on sends its flag alone. A value the user never set is not
sent. Every Template also has a Custom Arguments box for flags the card does not
list; they follow the listed parameters. A typed flag the card does list is
highlighted, and Import detected tags moves it into its control. The flags that
`launch.argv` gives a value from the Template (`--model {model}`, `-p {port}`,
`--host={host}`, ...) are set by the app: the box marks them and leaves them out of
the command. They are read from `launch.argv`, so each card names its own and there
is nothing more to write; a fork card keeps llama.cpp's (`-m`, `--model`, `--port`).

### Widgets

`widget` picks how a value is edited. It must fit the `type`.

| `widget` | For `type` | Notes |
|---|---|---|
| `slider` | `number`, or `string` for a parameter that also takes words such as `auto` | Needs `slider.min` and `slider.max` (numbers or `{ "expr": ... }`). Also `slider.step`, `slider.scale` (`linear`, or `ladder` for powers of two), `slider.allowAuto`, `slider.recommended`, `slider.recommendedLabel`. |
| `segmented` | `select` | Up to 4 options shown as buttons. |
| `tristate` | `boolean` | Engine default / On / Off. Needs `offArg`. |
| `password` | `string`, `text` | Hidden text. |
| `textarea` | `text`, `string` | Several lines. |
| `file`, `folder` | `string`, `text` | Text box with a picker. |
| `list` | `string`, `text` | A list of items, stored as a list. Sent as one flag per item (`--lora a --lora b`), or with `"join": ","` as one flag with the items joined. `"repeat": true` forces one flag per item. |
| `keyvalue` | `text`, `string` | Name and value pairs, stored as `name=value` items and sent like a list. |

### Match the built-in cards

When a card draws an interface, copy how `resources/engine-cards/llama.cpp.json` and `strata.json` do it for the
same kind of parameter. Do not invent a look: every engine's editor should feel like the same app, and the generic
widgets exist to express what those two cards express.

- Find the llama.cpp or Strata parameter closest to yours and copy its shape: type, label, `min`, `max`,
  `default`, `placeholder`, `short` (a short flag such as `-b` goes in `short`, not in `aliases`).
- Labels are Title Case (`Batch Size`, `Reasoning Budget (tokens)`), descriptions one or two plain sentences.
- A choice is a `select`, a drop-down. Give it `optionLabels` for readable text and `emptyLabel` for what an unset
  value means (`Automatic`). A flag that can be forced on or off is a `boolean` with `offArg`. A path is a `string`
  with a placeholder such as `/path/to/file`. The built-in cards use none of `segmented`, `tristate`, `file` or
  `folder`; use one only for something they have no example of.
- `slider` is for what llama.cpp and Strata make a slider: context size, threads, GPU layers, temperature, top-k,
  top-p, min-p, and a memory limit that is a share of the machine. A slider that may be left unset has its first
  notch for auto (no flag is sent); the values start right after it, at `min`.
- What a built-in card draws as one block is a block in yours, not rows rebuilt from widgets: the context size is a
  `context` block, the multimodal projector an `mmproj` block, speculative decoding a `speculation` block, the
  sampling presets a `sampling` block, the thinking budget a `reasoning` block. Leave `auto` out: it is the
  llama.cpp engine's own handling.
- Group the parameters under the names the llama.cpp editor shows, in its order (Model, Context Window, GPU,
  Performance, Sampling, Server, Logging), and add a group only for something the engine has of its own.
- Quick is the preset a new Template starts on. Give the card one with `"role": "quick"`. It sets the context from
  the global Overrides > Default Context setting, which every engine shares (32768 for a dense model, the model's
  own context for a mixture of experts, both changeable, 0 to leave it to the engine), the way the built-in cards
  do. Do not give the engine a context setting of its own for this:
  `coalesce(arg('--context'), overrides.defaultContext == 0 ? null : min(coalesce(model.contextLength, coalesce(overrides.defaultContext, 32768)), coalesce(overrides.defaultContext, 32768)))`
  keeps a context already set, leaves it unset at 0, and falls back to 32768 where the app does not supply the
  setting. Where the app plans the engine's memory, put `fitContext(cap)` before the model's context.
- When the built-in cards do something the generic widgets cannot express, that is a gap to report, not a reason
  to pick a different widget.

### Common and Full

`common: true` puts a parameter in the **Common view**: the short list most
Templates touch, which the editor shows by default (the user can switch to Full)
and which `display-parameters-common` and `list-engine-parameters` with view
`common` return. Mark the parameters a user changes most (about 10 to 20: context
size, parallel requests, sampling, GPU and memory choices), and leave the rest
unmarked, so they appear in Full only. With none marked an engine has no Common
view: the editor shows everything and Common is the same list as Full (a card with
15 or more parameters and none marked gets a warning). Internal switches are never
part of it. A composite block (below) is in the Common view when the parameter it
mainly edits is common; `"common": true` or `false` on the block overrides that.

More emission fields:

- `internal: true`: the value is stored and shown but never sent. Use it for a
  switch that rules and groups react to. It cannot have `offArg`, `format` or `emit`.
- `valueMap` (selects): maps what is stored to what is sent: `{ "q8_0": "q8" }`.
- `emit`: `{ "expr": "..." }` computes what is sent from other values.
- `optionsBy` (selects): `{ "arg": "--family", "map": { "qwen": ["a", "b"] } }`
  changes the options with the value of another select.

`label`, `description`, `default`, `min` and `max` can be computed:
`{ "expr": "min(model.contextLength, 65536)" }`. `options` cannot; use
`optionsBy`.

## Expressions

An expression is a small formula with no side effects. A missing value is
`null`, `null` spreads through arithmetic, and an ordering comparison
(`<`, `<=`, `>`, `>=`) with `null` is false, so a rule never fails on a missing
value; it just does not fire. Division by zero is `null`.

- Operators: `+ - * / %`, `< <= > >= == !=`, `&& || !`, `a ? b : c`, parentheses.
  `+` joins text when either side is text.
- Literals: numbers, `"text"` or `'text'`, `true`, `false`, `null`.
- Functions: `min max round(x, digits) floor ceil abs clamp(x, lo, hi) len has(obj, key)
  isSet("--flag") arg("--flag") contains startsWith endsWith lower upper coalesce join(list, ", ")`.
  `contains(list, x)` is true when a list has `x`; `join` makes a list one text (`null` for anything that is not a list).
  `arg("--x")` and `args["--x"]` are the value of a parameter now (after rules so far);
  `isSet` is true when it has a value.
- Text with `${expr}` parts (banner `text`, `warn`) fills them in; `$$` is a dollar sign.

What an expression can see:

| Name | Holds |
|---|---|
| `args` | Parameter values by flag. |
| `system.os` | `"windows"`, `"macos"`, `"linux"`. |
| `system.ram.totalMB`, `.freeMB` | Memory. |
| `system.vram.totalMB`, `.freeMB`, `.gpus[i].name/.totalMB/.freeMB` | GPU memory (one pool is read). |
| `system.cpu.physicalCores`, `.logicalCores`, `.name` | Processor. |
| `model.fileName`, `.sizeMB`, `.arch`, `.contextLength`, `.layers`, `.expertCount`, `.expertUsedCount`, `.hiddenSize`, `.headCount`, `.kvHeads`, `.isMoe`, `.hasMtp` (the file has its own multi-token-prediction head) | The GGUF model of the Template (`null` when none or unreadable). |
| `overrides.port`, `.host`, `.apiKeySet`, `.engine` | Global overrides in effect. |
| `overrides.defaultContext` | The context the global Overrides > Default Context setting gives this model: 0 to leave it to the engine, otherwise a number already capped at the model's own context. Null where the app does not supply it (the checker). |
| `template.name`, `.port` | The Template. |
| `engine.architectures` | What the installed build of the engine says about itself, from `launch.probe`: a list of the `general.architecture` names it loads, or `null` where it is not known (no build yet, no probe, a build too old to answer). Write the rule so that `null` means no warning: `engine.architectures != null && !contains(engine.architectures, lower(model.arch))`. |

## Rules

Rules react to values and hardware. They are evaluated in order, and a later
rule sees what an earlier one did.

```json
"rules": [
  { "id": "low-vram", "when": "system.vram.freeMB < 6000",
    "then": [
      { "clamp": { "arg": "--context", "max": 16384 } },
      { "warn": "Only ${round(system.vram.freeMB / 1024, 1)} GB of VRAM is free.", "tone": "warning", "at": "--context" }
    ],
    "else": [] }
]
```

`when` is an expression. `then` runs when it is true, `else` when it is not.
Each effect has exactly one action:

| Action | Effect |
|---|---|
| `show`, `hide`: `["--arg"]` | Hidden parameters are not shown and not sent. |
| `enable`, `disable`: `["--arg"]` | A disabled parameter is shown, greyed out. |
| `force`: `{ "--arg": value }` | Sets the value and locks it. Values may be `{ "expr": ... }`. |
| `default`: `{ "--arg": value }` | The value when the user has not set one. |
| `clamp`: `{ "arg", "min", "max" }` | Limits a number. `min` and `max` may be `{ "expr": ... }`. |
| `require`: `["--arg"]`, `message` | The Template cannot start while these are empty. |
| `warn`: text, `tone`, `at` | A banner. `at` is a parameter (under its row) or a category. Without it, it is shown at the top. |

Forced and default values exist only for a launch and for the display; the
Template keeps what the user typed. Precedence, strongest first: an engine
override (below), a `force` rule, the user's value, a `default` rule, the
engine's own default. Tones: `info`, `success`, `warning`, `danger`, `muted`.

## Blocks

Extra pieces of interface, in `params.blocks`:

```json
"blocks": [
  { "id": "gpu", "kind": "stat", "label": "GPU", "value": "system.vram.gpus[0].name", "section": "Generation" },
  { "id": "note", "kind": "banner", "tone": "info", "when": "model.isMoe", "text": "Mixture of experts: ${model.expertCount} experts." },
  { "id": "spec-group", "kind": "group", "label": "Speculative decoding", "enabledBy": "--spec", "commands": ["--draft"], "at": { "after": "--spec" } },
  { "id": "estimate", "kind": "estimate", "label": "Estimated memory" }
]
```

`kind`: `banner` (`text`, `tone`), `stat` (`label`, `value` expression), `divider`
(`label`), `group` (`label`, `enabledBy` a boolean parameter, `commands`: those
are disabled while the switch is off), `estimate` (needs `memory`) and the composite
kinds `context`, `mmproj`, `speculation` and `sampling`, below.
Every block may have `when` (shown only while true), `section` (a category name;
default the first) and `at`: `"start"` (default), `"end"`, or `{ "after": "--arg" }`
to sit under that parameter.

### Composite blocks

Six more kinds are the same pieces of interface the llama.cpp and Strata editors
have. A composite block edits the parameters it names and shows them itself, so
the list does not show them a second time, and it sits at the start of its
`section` (or at `"end"`; `after` a parameter has no meaning for it); what the switches mean for the engine
is written as `rules` (the built-in cards, `resources/engine-cards/llama.cpp.json`
and `strata.json`, are complete examples).

```json
"blocks": [
  { "id": "context", "kind": "context", "section": "Model", "arg": "--ctx-size",
    "ladder": "--ctx-2x", "checks": [{ "arg": "--ctx-fill" }, { "arg": "--yarn-auto" }],
    "note": "Native context: ${coalesce(model.contextLength, \"unknown\")}." },
  { "id": "vision", "kind": "mmproj", "arg": "--mmproj", "fields": ["--mmproj-device"] },
  { "id": "speculation", "kind": "speculation", "label": "Speculative decoding", "methods": [
    { "id": "mtp", "label": "Native MTP", "when": "model.hasMtp",
      "args": { "--spec-type": "draft-mtp", "--spec-draft-n-max": 3 } },
    { "id": "draft", "label": "Draft model",
      "args": { "--spec-type": "draft-simple", "--spec-draft-n-max": 5 },
      "fields": ["--spec-draft-model", "--spec-draft-n-max"] }
  ] },
  { "id": "sampling", "kind": "sampling",
    "map": { "temperature": "--temperature", "topP": "--top-p", "topK": "--top-k" } }
]
```

- `context`: `arg` is a number parameter, shown as a slider (give it a `slider` widget
  to set its range; `max` can be `{ "expr": "model.contextLength" }`). `ladder` is an
  internal boolean that moves the slider along 2k, 4k, 8k, ...; `checks` are booleans
  shown as checkboxes under it; `note` is a line of text with `${}` parts. Make the
  switches `"internal": true` and let rules react to them, for example a rule that
  forces `--rope-scaling yarn` and `--rope-scale` when the context passes
  `model.contextLength`, or one that disables the size while "fill free memory" is on.
  `auto` gives the block the app's own handling of the llama.cpp engine instead, and it then
  draws the whole row (so the parameter is in `params.hidden`): the 2x ladder and automatic
  YaRN scaling are kept in the Template's own settings (`__ctxUse2xIncrements`,
  `__yarnAutoScale`), the slider ends at the model's native context (2 097 152 while YaRN
  scaling is on, also through the global "upscale to AutoFit" switch), and it is switched off
  while Automatic Context Fill (`__autoCtxFill`) decides the size. `ladder`, `checks` and
  `note` are then not used.
- `mmproj`: `arg` is the text parameter that takes the projector file. The block has
  an on/off switch, offers the projector files found next to the model (a path can be
  typed when there are none) and shows its `fields` (other parameters about the
  projector) inside it. Three options give it the app's own handling, as the llama.cpp
  engine's editor has it: `auto` switches the projector on by itself when a file is found
  (unless Overrides say otherwise) and adds Automatic (the best file) or Manual (a path, a
  browse button) selection with a status line; `offload` is the flag that keeps the
  projector in RAM (`--no-mmproj-offload`) and adds the Follow global / Disabled / Enabled
  choice, which only the llama.cpp engine acts on; `device` is the text parameter that names
  the GPU for the projector, offered with several GPUs and the projector on a GPU.
- `speculation`: `methods` are the ways to speculate, shown as one choice with Off (`offLabel` renames it, e.g.
  "Automatic" for an engine that speculates by itself when nothing is set, and `offDescription` says what
  it then does, under the choice).
  Choosing a method sets its `args` (values or `{ "expr": ... }`) and clears what the
  other methods set; the `fields` of the chosen method are shown under it. What a
  method lists in `fields` is the user's to tune: it is set when the method is chosen
  and does not decide whether the method counts as chosen. A method with `when`
  is offered only while it holds, for example `model.hasMtp`. For an engine that takes a
  comma-separated list of drafters, name that parameter in `arg` and list in `files` the drafters
  that can also come from a file: `id` (the word the list takes), `label`, `placeholder`, and
  `detect` (`draft-model` or `dflash2`), which fills the path from a sidecar file beside the model
  whose name contains `id`. Each drafter of the chosen method gets a path field; a filled path is
  sent in place of the id. `auto` gives the block the
  app's own handling of the llama.cpp engine instead: the method is found from the model's
  files (and its own multi-token-prediction head) and applied once, the methods are the
  engine's tiers T1 to T6 with their own draft settings, the n-gram modifiers stack on
  `--spec-type`, and the draft model's KV types follow the build's. It uses that engine's
  parameter names (`--spec-type`, `--spec-draft-model`, `--spec-draft-n-max`, `--spec-draft-n-min`,
  `--spec-draft-p-min`, `--spec-draft-type-k`, `--spec-draft-type-v`), which the card must have;
  the block's `methods` are then not used.
- `server`: the Template's server settings in a collapsible block: the port (the Template's own, so
  only the app's Template editor draws the block), whether to serve on the local network, and an API
  key. `host` and `apiKey` are the text parameters it writes (`--host`, `--api-key`); it shows what
  the global Base URL Override changes and warns when another Template uses the same port.
- `moe`: for a mixture-of-experts model (the block is empty for any other), the number of active experts
  and the experts' weights kept on the CPU. `active` is the name of the active-experts parameter (it need not
  be a listed parameter; the slider starts at `model.expertUsedCount`), `cpu` the number parameter that moves
  expert weights onto the CPU layers (up to `model.layers`) and `gpuLayers` the parameter that has to be set by
  hand (anything but empty or `auto`) before `cpu` can be.
- `override`: a setting of the Template that the app itself reads, so `key` starts with `__`. `control` is
  `switch` (stores `on`, or `off`; true and false unless given) or `choice` (stores the `value` of one of
  `choices`, a list of `{ value, label }`). `label` is the heading, `note` the line under it and `row` the
  row's label. `initial` is what the setting reads as while unset (the first choice for a choice). `texts`
  maps a value, written as text, to a line shown while the setting holds it; `${}` works in it. `drops`
  lists parameters that a change removes, under every name they can be stored by. Only the app's own
  engines act on the keys they know.
- `sampling`: the app's sampling presets (temperature, top-k and so on). `map` says
  which number parameter each preset value goes to; the keys are `temperature`,
  `topK`, `topP`, `minP`, `repeatPenalty` and `presencePenalty`. The parameters stay
  in the list for fine tuning.

### Chat template and reasoning blocks

`chatTemplate` edits a chat template for an engine that takes one: `arg` is the flag that turns it on (boolean),
`template` the flag that carries its text (string), `file` an optional flag that names a template file, and
`preserve` an optional flag that keeps reasoning across turns (boolean; shown only when the template has the logic
for it). The box starts with the model's own template from the GGUF (it is not passed to the engine unless you
change it); a template file replaces the box. `reasoning` edits a budget on the thinking tokens: `arg` (number),
`message` (string, optional), `start` (the value when switched on) and `top` (the slider's end). Neither names an
engine: any card with such flags can use them.

```json
{ "id": "jinja", "kind": "chatTemplate", "label": "Jinja Chat Template", "arg": "--jinja", "template": "--chat-template", "file": "--chat-template-file", "preserve": "--reasoning-preserve" },
{ "id": "reasoning", "kind": "reasoning", "label": "Reasoning Budget", "arg": "--reasoning-budget", "message": "--reasoning-budget-message", "start": 8192, "top": 65536 }
```

## Sections and hidden rows

By default every category is a section of the editor. `params.sections` regroups them: a list of
`{ "key": "Speed", "iconFrom": "<a category>", "from": [{ "category": "...", "only": ["--a"], "skip": ["--b"] }], "lead": ["--c"] }`.
A section takes the rows of its `from` categories in that order (all of them, only the `only` ones, or
all but the `skip` ones), `lead` first. A category no section names follows the sections as its own. A
block's `section` may be a category or a section key. `params.hidden` lists parameters the editor does
not list as rows (a block or the app sets them). The editor also has a search box that filters rows by
label, flag and short flag, and blocks by their title.

## App-drawn editors (built-in cards only)

The editors of llama.cpp and Strata are written in the app, because they are tied to its logic (VRAM
budget, presets computed from the machine, the model's metadata). Their cards say what goes where;
the code supplies the widgets above the list by name (`NATIVE_HOOKS` in `src/shared/cardLogic.ts`).

- `params.chrome` lists the widgets above the sections: `header` (in the Template card's header) and
  `top` (above the list), in order.
- The blocks of kinds `context` (with `auto`), `mmproj`, `speculation`, `sampling`, `override`, `moe`,
  `server`, `chatTemplate` and `reasoning` are drawn with the same component any card's editor uses, at
  the start of their `section` in list order. Such a block may have a `title` (what Edit Layout lists)
  and `keywords` (what a search matches). The other kinds are not drawn by these two editors.
- Only the cards shipped with the app can use `chrome`; a card of yours with it is refused.

## Presets

```json
"presets": [
  { "id": "fast", "name": "Fast", "description": "Short context.", "args": { "--context": 8192 } },
  { "id": "long", "name": "Long context", "mode": "replace", "args": { "--context": { "expr": "min(model.contextLength, 65536)" } } }
]
```

Buttons above the parameters. `mode` is `merge` (default: set the listed values,
keep the rest) or `replace` (clear every parameter except internal switches
first). Values may be `{ "expr": ... }`. MCP clients apply them with
`apply-parameters-preset`.

### FULL AUTO, Quick and Manual

A preset with a `role` goes into the three-way "Settings" toggle instead of a button: `auto`
(FULL AUTO: the engine's own automatic setup), `quick` (a sensible baseline for this machine) and
`manual` (clears what the engine tunes). Each role may be used once; the toggle shows the roles the
card has, in that order, and the presets without a role stay buttons.

```json
{ "id": "quick", "name": "Quick", "role": "quick", "args": { "--threads": { "expr": "recommendedThreads()" }, "--flash-attn": "on" } },
{ "id": "auto", "name": "FULL AUTO", "role": "auto", "extends": "quick", "args": { "--fit": "on" } },
{ "id": "manual", "name": "Manual", "role": "manual", "mode": "replace", "keep": ["--host", "category:Sampling"], "args": {} }
```

`extends` names an earlier preset whose values apply first. `keep` (with `replace`) lists parameters,
or `category:<name>`, that the clearing leaves alone. Arguments the card does not declare are never
cleared.

### Functions the app supplies

Besides the functions in "Expressions", a preset (or a rule) may call functions that read what only
the app knows. Where the app is not running (a checker, a launch built by a tool) they give null, and a
value that is null is left unset.

- `recommendedThreads()`: the CPU threads to use, from the physical cores and the Overrides setting.
- `kvQuantK()`, `kvQuantV()`: the KV cache types the engine's fork handles best.
- `vramOverheadMB()`, `ramOverheadMB()`: the memory the app reserves by default.
- `fitContext(cap)`: the context that fits in memory, at most the model's own: for a MoE model on llama.cpp what is
  left after the weights, on Strata the memory plan of the model's family. Null where the app cannot tell
  (any other model; `cap` is then the flat limit to fall back to).
- `engineFamily()`: the model family the engine placed the file in (Strata).

Names starting with `__` in a preset's `args` are the app's own bookkeeping for the built-in editors;
only the built-in cards may set them.

## Overrides

Settings of the Overrides page for this engine. A field that is on forces its
parameter on every Template of the engine and locks it in the editor.

```json
"overrides": {
  "sections": [
    { "id": "perf", "title": "Performance", "fields": [
      { "id": "batch", "label": "Batch size", "type": "number", "min": 1, "max": 4096, "applyTo": "--batch" }
    ] }
  ],
  "global": { "parallel": "--max-parallel", "threads": "--threads" }
}
```

A field has `id`, `label`, `type` (`boolean`, `number`, `string`, `select` with
`options`), `description`, `applyTo` (a parameter) and optional `value` (an
expression computing what is forced from the field's value).

A field without `applyTo` forces nothing: it is a setting of the card's own expressions, which read it as
`overrides.engine.<id>`. It has no switch (it is always on), needs a `default` of its type, and a `number` with
`min` and `max` can be drawn as a slider (`"widget": "slider"`, `step`). The expression that reads it supplies the
same default, since the value is stored only once the user changes it:

```json
{ "id": "level", "label": "Level", "type": "number", "min": 0, "max": 100, "default": 50, "widget": "slider", "step": 5 }
``` `global` maps the
app's own Parallel Inference and CPU Threads overrides onto parameters of this
engine; leave a key out when the engine has no such setting.

## Checkpoints

Saves the prompt cache when the engine stops and restores it when it starts,
like llama.cpp. The engine can expose HTTP calls or handle persistence itself.

```json
"checkpoints": {
  "enable": { "arg": "--slot-save-path", "value": "{checkpointDir}" },
  "save": { "method": "POST", "path": "/slots/0?action=save", "body": { "filename": "{filename}" } },
  "restore": { "method": "POST", "path": "/slots/0?action=restore", "body": { "filename": "{filename}" } }
}
```

`enable` is the flag that tells the engine where it may keep files (leave it out
when it needs none). `{checkpointDir}` and `{filename}` are the only
placeholders. `save` and `restore` are optional individually (one is enough).
The global setting and the per-Template switch work as for llama.cpp.

With `automatic: true`, the engine saves and restores by itself and XLM only
supplies the location and any companion settings in `also`. Set
`enable.directory: true` for a directory-valued automatic cache such as
Basalt's or Caldera's conversation disk tier. XLM gives these caches a longer
stop grace but does not add them to the file index or rename/delete them during
checkpoint cleanup; the engine manages those files itself.

## Memory estimate

```json
"memory": { "estimator": "llama", "map": { "contextLength": "--context", "cacheTypeK": "--kv", "cacheTypeV": "--kv-v" } }
```

Feeds llama.cpp's memory model with the card's parameters (inputs:
`contextLength`, `cacheTypeK`, `cacheTypeV`, `parallel`, `gpuLayers`). It is
exact for GGUF models of architectures llama.cpp knows, and only an estimate for
anything else; it shows in an `estimate` block and reads GGUF models only. Add
it only when the engine's memory behaves like llama.cpp's.

## Checking a card

`check-card.cjs` is next to this guide (`docs/engine-card-skill/` in the
repository; the installed skill carries a copy). It needs only Node.

```
node check-card.cjs my-engine.json
node check-card.cjs my-engine.json --binary /path/to/engine --engine-dir /path/to/engine/folder
node check-card.cjs my-fork.json --binary /path/to/llama-server
```

It reports errors (the card will not load), warnings (it loads but probably does
not do what was meant), the launcher candidates per platform and the command
lines the card produces for a sample model, with every preset applied.
`--binary` runs `<program> --help` and lists card parameters the program does not
mention. It exits with 1 on errors. Fix everything it reports, then check every
parameter again against the engine's own source.

## Not supported yet

Engines that inherit another engine's parameters, and rules that write into
other values when the user edits one (`force` and `default` cover what a launch
needs). A card that uses unknown keys loads, with a warning, and the keys are
ignored.
