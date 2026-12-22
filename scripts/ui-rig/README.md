# UI rig

Drives a build of the app under Xvfb with fake models and a fake llama.cpp engine, through the DevTools
protocol, to compare two builds on the same interactions (widget text, whole card text, saved arguments).

Needs `Xvfb`, `xdotool`, Node 22, `pip install gguf numpy`, and the Electron binary in the tree
(`node node_modules/electron/install.js`). Build each tree first (`npx electron-vite build`); a build of
the earlier source can be built in a copy that links the same `node_modules`.

```
node scripts/ui-rig/mmproj.js <tree> before.json 9222 A
node scripts/ui-rig/mmproj.js <other-tree> after.json 9222 A
node scripts/ui-rig/compare.js before.json after.json
```

Scenarios: `mmproj.js`, `spec.js`, `rows.js` (slider rows), `overrides.js`, `moe.js`, `server.js`, `sampling.js` (preset menu), `ple.js` (n-gram table in the VRAM banner), `strata.js` (the Strata editor), `card-args.js` (Custom Arguments of a custom card), `rowdom.js` + `rowdom-compare.py` (the DOM structure of every row, text snapshots cannot see layout), `ctx.js` (it also compares the row HTML). Each snapshot holds the
widget text, the text of the whole Template card and the saved arguments; memory figures and the order of the
flags in the command preview are masked, because they are not behaviour.

`mmproj.js` and `spec.js` take a variant: `A` a fresh Template, `B` one with a hand-set value. A scenario is
a list of `snap(...)` calls after clicks and typing; a new one copies `mmproj.js` with another widget
selector. The fake data lands in the temp folder once; each run starts from a copy of it, because the app
writes Templates back. Start and use the app inside one shell call (background jobs end with it), and do
not `pkill -f electron` from a command line that contains that text.
