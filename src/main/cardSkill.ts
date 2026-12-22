// What teaches an agent to write an engine card for XLM Studio. It is part of the one
// XLM Studio skill (skillGenerator.ts), written to its engine-cards/ folder:
//   <home>/.agents/skills/xlm-studio/engine-cards/
// as INSTRUCTIONS.md (the repository's instructions plus this machine's folders),
// guide.md, check-card.cjs and examples/. SKILL.md only points there, so the skill
// stays short and the card material is read only when a card is being written.
// The files come from the repository, so what an agent reads installed is what the
// repository holds. Plain Node, so it can be tested without Electron.

import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'

// The separate skill earlier versions wrote; removed when the one skill is written.
export function legacyCardSkillDir(home: string = homedir()): string {
  return join(home, '.agents', 'skills', 'xlm-studio-engine-card')
}

export interface CardSkillSources {
  // docs/engine-card-skill (INSTRUCTIONS.md, check-card.cjs)
  skillSourceDir: string
  // docs/engine-cards.md
  guidePath: string
  // resources/engine-cards: the cards of the app's own engines, and examples/
  // with cards that show what those do not use. Both are the skill's examples.
  cardsDir: string
}

export interface CardSkillMachine {
  cardsDir: string
  enginesDir: string
  platform: string
}

// The example cards of the skill, as named in its examples/ folder: the cards
// of the built-in engines as native-<file>, the others as they are.
export function cardExamples(cardsDir: string): Array<{ name: string; file: string }> {
  const out: Array<{ name: string; file: string }> = []
  const jsonIn = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter(f => f.toLowerCase().endsWith('.json')).sort() : [])
  for (const f of jsonIn(cardsDir)) out.push({ name: `native-${f}`, file: join(cardsDir, f) })
  for (const f of jsonIn(join(cardsDir, 'examples'))) out.push({ name: f, file: join(cardsDir, 'examples', f) })
  return out
}

// INSTRUCTIONS.md of the repository with a section naming this machine's folders at the
// top, so an agent does not have to ask where things go.
export function buildCardInstructions(source: string, machine: CardSkillMachine, folder: string): string {
  const os = machine.platform === 'win32' ? 'Windows' : machine.platform === 'darwin' ? 'macOS' : 'Linux'
  const section = [
    '## This machine',
    '',
    `- System: ${os}. Run the checker with Node: \`node "${join(folder, 'check-card.cjs')}" <card.json>\`.`,
    `- Save finished cards in: \`${machine.cardsDir}\` (as \`<id>.json\`).`,
    `- Engines live in: \`${machine.enginesDir}\` (\`<engine.folder>/\`). A card with \`source\`/\`install\` lets XLM Studio create the engine's folder itself (Settings > Engine Tracker > Install).`,
    `- Cards already there are the best examples of what works: list that folder before writing yours, and do not reuse an id.`,
    ''
  ].join('\n')
  const m = /^(# [^\n]*\n)/.exec(source)
  if (!m) return `${section}\n${source}`
  return `${m[1]}\n${section}${source.slice(m[1].length)}`
}

// Writes the card material into <skill folder>/engine-cards/.
export function writeCardMaterial(skillFolder: string, sources: CardSkillSources, machine: CardSkillMachine): { success: boolean; error?: string } {
  const dir = join(skillFolder, 'engine-cards')
  try {
    const instructions = join(sources.skillSourceDir, 'INSTRUCTIONS.md')
    const checker = join(sources.skillSourceDir, 'check-card.cjs')
    for (const f of [instructions, checker, sources.guidePath]) {
      if (!existsSync(f)) return { success: false, error: `${f} was not found in this install.` }
    }
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(join(dir, 'examples'), { recursive: true })
    writeFileSync(join(dir, 'INSTRUCTIONS.md'), buildCardInstructions(readFileSync(instructions, 'utf-8'), machine, dir))
    copyFileSync(sources.guidePath, join(dir, 'guide.md'))
    copyFileSync(checker, join(dir, 'check-card.cjs'))
    for (const e of cardExamples(sources.cardsDir)) copyFileSync(e.file, join(dir, 'examples', e.name))
    return { success: true }
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export function removeLegacyCardSkill(home?: string): void {
  try { rmSync(legacyCardSkillDir(home), { recursive: true, force: true }) } catch { /* nothing to remove */ }
}

// What an agent needs to write a card without the skill files: the skill's
// instructions and the guide, this machine's folders and the example names,
// or with `example` the text of one example.
export function readCardGuide(sources: CardSkillSources, machine: CardSkillMachine, example?: string): Record<string, unknown> {
  const examples = cardExamples(sources.cardsDir)
  if (example !== undefined) {
    const hit = examples.find(e => e.name === example || e.name === `${example}.json`)
    if (!hit) return { error: `No example named "${example}". Examples: ${examples.map(e => e.name).join(', ')}.` }
    return { example: hit.name, card: readFileSync(hit.file, 'utf-8') }
  }
  const source = readFileSync(join(sources.skillSourceDir, 'INSTRUCTIONS.md'), 'utf-8')
  return {
    instructions: buildCardInstructions(source, machine, '<skill folder>/engine-cards'),
    guide: readFileSync(sources.guidePath, 'utf-8'),
    cardsDir: machine.cardsDir,
    enginesDir: machine.enginesDir,
    examples: examples.map(e => e.name)
  }
}
