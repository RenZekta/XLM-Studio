// Verifies the engine card skill: what is written, that the checker in the
// repository is current and works, and that the examples are valid.
//
//   node scripts/card-skill-verify.js

const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawnSync } = require('child_process')
const esbuild = require('esbuild')

const root = path.join(__dirname, '..')
let failed = 0
function check(name, ok, extra) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra ? '  -> ' + extra : ''}`)
  if (!ok) failed++
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'card-skill-'))
function bundle(entry, name) {
  const out = path.join(tmp, name + '.js')
  esbuild.buildSync({ entryPoints: [path.join(root, entry)], bundle: true, platform: 'node', outfile: out, logLevel: 'error', external: ['electron'] })
  return require(out)
}
const Skill = bundle('src/main/cardSkill.ts', 'skill')
const Card = bundle('src/shared/engineCard.ts', 'card')
const Report = bundle('src/shared/cardReport.ts', 'report')

const skillSrc = path.join(root, 'docs', 'engine-card-skill')
const guide = path.join(root, 'docs', 'engine-cards.md')
const node = process.execPath
const checker = (args, cwd) => spawnSync(node, [path.join(skillSrc, 'check-card.cjs'), ...args], { encoding: 'utf-8', cwd })

// ----- repository files -----
const drift = spawnSync(node, [path.join(root, 'scripts', 'build-card-check.js'), '--check'], { encoding: 'utf-8' })
check('the committed checker is up to date with src/tools/checkCard.ts', drift.status === 0, drift.stderr)
const cardsDir = path.join(root, 'resources', 'engine-cards')
for (const f of ['example-engine.json', 'example-fork.json']) {
  const v = Card.validateEngineCard(JSON.parse(fs.readFileSync(path.join(cardsDir, 'examples', f), 'utf-8')))
  check(`${f} is valid and clean`, (v.card || v.fork) && v.errors.length === 0 && Report.cardWarnings(v).length === 0, [...v.errors, ...Report.cardWarnings(v)].join('; '))
}
const instr = fs.readFileSync(path.join(skillSrc, 'INSTRUCTIONS.md'), 'utf-8')
check('INSTRUCTIONS.md is plain instructions: there is one skill and its SKILL.md is not here', !instr.startsWith('---') && !fs.existsSync(path.join(skillSrc, 'SKILL.md')))
check('INSTRUCTIONS.md points at the repository and the checker', /RenZekta\/XLM-Studio/.test(instr) && /engine-cards\.md/.test(instr) && /check-card\.cjs/.test(instr))
const guideText = fs.readFileSync(guide, 'utf-8')
check('the guide documents what the validator knows', ['widget', 'rules', 'blocks', 'presets', 'overrides', 'checkpoints', 'memory', 'install', 'check-card'].every(w => guideText.includes(w)))

// ----- the generated skill -----
const home = path.join(tmp, 'home')
const machine = { cardsDir: '/data/engine-cards', enginesDir: '/data/engines', platform: 'linux' }
const sources = { skillSourceDir: skillSrc, guidePath: guide, cardsDir }
const skillFolder = path.join(home, '.agents', 'skills', 'xlm-studio')
const dir = path.join(skillFolder, 'engine-cards')
let r = Skill.writeCardMaterial(skillFolder, sources, machine)
check('writes the card material into the engine-cards folder of the one skill', r.success && fs.existsSync(dir), r.error)
check('writes the instructions, guide, checker and examples', ['INSTRUCTIONS.md', 'guide.md', 'check-card.cjs', 'examples/example-engine.json', 'examples/example-fork.json'].every(f => fs.existsSync(path.join(dir, f))))
check('writes no SKILL.md of its own: it is not a second skill', !fs.existsSync(path.join(dir, 'SKILL.md')) && !fs.existsSync(path.join(skillFolder, 'engine-cards', 'SKILL.md')))
const written = fs.readFileSync(path.join(dir, 'INSTRUCTIONS.md'), 'utf-8')
check('keeps the title first', written.startsWith('# Write an XLM Studio engine card'))
check('names this machine\'s cards and engines folders', written.includes('/data/engine-cards') && written.includes('/data/engines'))
check('gives the checker command with its real path', written.includes(path.join(dir, 'check-card.cjs')))
check('keeps the instructions of the repository', written.includes('## Steps') && written.includes('Report back'))
check('the cards of the built-in engines are among the examples', ['native-llama.cpp.json', 'native-strata.json'].every(f => fs.existsSync(path.join(dir, 'examples', f))))
check('the examples are the shipped cards, no other copy', fs.readFileSync(path.join(dir, 'examples', 'native-strata.json'), 'utf-8') === fs.readFileSync(path.join(cardsDir, 'strata.json'), 'utf-8') && fs.readFileSync(path.join(dir, 'examples', 'example-fork.json'), 'utf-8') === fs.readFileSync(path.join(cardsDir, 'examples', 'example-fork.json'), 'utf-8'))
check('the instructions tell the agent about them', /native-llama\.cpp\.json/.test(written))
check('the repository has no second set of examples', !fs.existsSync(path.join(skillSrc, 'examples')))
const gd = Skill.readCardGuide(sources, machine)
check('the guide for MCP clients has instructions, guide, folders and example names', /## Steps/.test(gd.instructions) && gd.guide === guideText && gd.cardsDir === '/data/engine-cards' && gd.examples.includes('example-engine.json') && gd.examples.includes('native-strata.json'))
check('an example can be read by name', JSON.parse(Skill.readCardGuide(sources, machine, 'example-fork').card).id === 'example-fork')
check('an unknown example lists the known ones', /example-engine\.json/.test(Skill.readCardGuide(sources, machine, 'nope').error))
check('the guide is the repository guide', fs.readFileSync(path.join(dir, 'guide.md'), 'utf-8') === guideText)

fs.writeFileSync(path.join(dir, 'stale.txt'), 'x'); fs.writeFileSync(path.join(skillFolder, 'SKILL.md'), 'control skill')
r = Skill.writeCardMaterial(skillFolder, sources, machine)
check('writing again rewrites the folder cleanly and leaves the rest of the skill alone', r.success && !fs.existsSync(path.join(dir, 'stale.txt')) && fs.readFileSync(path.join(skillFolder, 'SKILL.md'), 'utf-8') === 'control skill')
r = Skill.writeCardMaterial(skillFolder, { ...sources, skillSourceDir: path.join(tmp, 'nowhere') }, machine)
check('missing source files are reported, not thrown', !r.success && /not found/.test(r.error))
const legacy = Skill.legacyCardSkillDir(home)
fs.mkdirSync(legacy, { recursive: true }); fs.writeFileSync(path.join(legacy, 'SKILL.md'), 'old')
Skill.removeLegacyCardSkill(home)
check('the separate skill of earlier versions is removed', !fs.existsSync(legacy))
Skill.removeLegacyCardSkill(home)
check('removing it twice is harmless', true)
check('the heading stays first when the source has one', Skill.buildCardInstructions('# Title\n\nbody\n', machine, '/s').startsWith('# Title\n\n## This machine'))
check('the section is added when the source has no heading', Skill.buildCardInstructions('body\n', machine, '/s').startsWith('## This machine'))
check('a Windows machine is named as such', /Windows/.test(Skill.buildCardInstructions(instr, { ...machine, platform: 'win32' }, 'C:\\skill')))

// ----- the checker as an agent runs it -----
const good = path.join(cardsDir, 'examples', 'example-engine.json')
let c = checker([good])
check('checker: a good card exits 0 and shows launchers and command lines', c.status === 0 && /Launcher candidates/.test(c.stdout) && /preset "Fast"/.test(c.stdout), c.stdout + c.stderr)
c = checker([good, '--json'])
let j; try { j = JSON.parse(c.stdout) } catch { j = null }
check('checker: --json is machine readable', !!j && j.valid === true && Array.isArray(j.samples) && j.samples.length === 3)
const badFile = path.join(tmp, 'bad.json')
fs.writeFileSync(badFile, JSON.stringify({ cardVersion: 1, id: 'Bad Id', label: 'x', engine: { detect: { files: ['run'] }, folder: 'X' }, launch: { file: 'a.sh', argv: ['{params}'] } }))
c = checker([badFile])
check('checker: an invalid card exits 1 and lists the error', c.status === 1 && /INVALID/.test(c.stdout) && /id/.test(c.stdout), c.stdout)
fs.writeFileSync(badFile, '{ not json')
c = checker([badFile])
check('checker: unreadable JSON exits 2', c.status === 2 && /Cannot read/.test(c.stderr), c.stderr)
c = checker([])
check('checker: no arguments prints usage', c.status === 2 && /Usage/.test(c.stdout))
c = checker(['--help'])
check('checker: --help exits 0', c.status === 0 && /Usage/.test(c.stdout))
const warnFile = path.join(tmp, 'warn.json')
fs.writeFileSync(warnFile, JSON.stringify({ cardVersion: 1, id: 'warny', label: 'W', engine: { detect: { files: ['run'] }, folder: 'W' }, launch: { file: 'start.bat', argv: ['--model', '{model}', '{params}'] }, params: { categories: [{ name: 'A', commands: [{ arg: '--x', label: 'X', type: 'boolean' }] }] } }))
c = checker([warnFile])
check('checker: lints a card that loads but cannot work', c.status === 0 && /never pass \{port\}/.test(c.stdout) && /only exists on Windows/.test(c.stdout) && /no description/.test(c.stdout), c.stdout)
c = checker([warnFile, '--strict'])
check('checker: --strict fails on warnings', c.status === 1)
const helpFile = path.join(tmp, 'help.txt')
fs.writeFileSync(helpFile, 'usage: engine\n  --x   do x\n')
c = checker([warnFile, '--help-file', helpFile])
check('checker: a flag found in the help text is not reported', !/Not found in/.test(c.stdout), c.stdout)
fs.writeFileSync(helpFile, 'usage: engine\n  --y   do y\n')
c = checker([warnFile, '--help-file', helpFile])
check('checker: a flag missing from the help text is reported', /Not found in .*--x/.test(c.stdout), c.stdout)
const fakeBin = path.join(tmp, 'fake-engine.js')
fs.writeFileSync(fakeBin, `#!${node}\nconsole.error('options:\\n  --x  thing')\nprocess.exit(1)\n`, { mode: 0o755 })
c = checker([warnFile, '--binary', fakeBin])
check('checker: --binary reads help from stderr even when the program exits non-zero', /Checked 1 parameter\(s\) against .*all found/.test(c.stdout), c.stdout)
c = checker([warnFile, '--binary', path.join(tmp, 'no-such-binary')])
check('checker: a program that cannot run is a warning, not a crash', c.status === 0 && /skipped/.test(c.stdout), c.stdout)
check('the standalone checker has no dependencies', !/require\("(?!fs|child_process|path|os)/.test(fs.readFileSync(path.join(skillSrc, 'check-card.cjs'), 'utf-8').replace(/require\("(fs|child_process|path|os)"\)/g, '')))

console.log(failed === 0 ? '\nAll checks passed' : `\n${failed} check(s) failed`)
process.exit(failed === 0 ? 0 : 1)
