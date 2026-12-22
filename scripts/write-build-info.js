// Writes resources/build-info.json: the commit this build is made from, so the app
// can tell whether the branch it came from has moved on (a version number alone
// cannot say, it is a milestone). Run before every dev start and package;
// outside a git checkout the commit stays empty.
//
//   node scripts/write-build-info.js

const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')

const root = path.join(__dirname, '..')
const git = args => { try { return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() } catch { return '' } }

const version = fs.readFileSync(path.join(root, '.github', 'VERSION'), 'utf8').trim()
const remote = git(['remote', 'get-url', 'origin'])
const repo = (/github\.com[:/]([A-Za-z0-9._-]+\/[A-Za-z0-9._-]+?)(?:\.git)?\/?$/.exec(remote) || [])[1] || 'RenZekta/XLM-Studio'
const branch = git(['symbolic-ref', '--short', '-q', 'HEAD']) || 'main'
const info = { commit: git(['rev-parse', 'HEAD']) || null, branch, repo, version }

fs.writeFileSync(path.join(root, 'resources', 'build-info.json'), JSON.stringify(info, null, 2) + '\n')
console.log(`Build info: ${info.repo} ${info.branch} ${info.commit ? info.commit.slice(0, 7) : '(no commit)'}`)
