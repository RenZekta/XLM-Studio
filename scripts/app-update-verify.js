// Verifies the parts of XLM Studio's own update that need no network: reading the
// build info, the remote lookup's parsing, the shared source folder and the choice
// of installer. The build itself (git clone, npm, electron-builder) runs on the user's machine.
//
//   node scripts/app-update-verify.js

const fs = require('fs')
const os = require('os')
const path = require('path')
const esbuild = require('esbuild')

const root = path.join(__dirname, '..')
let failed = 0
function check(name, ok, extra) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra ? '  -> ' + extra : ''}`)
  if (!ok) failed++
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'app-update-'))
const out = path.join(tmp, 'u.js')
esbuild.buildSync({ entryPoints: [path.join(root, 'src/main/appUpdate.ts')], bundle: true, platform: 'node', outfile: out, logLevel: 'error', external: ['electron'] })
const U = require(out)
const outNode = path.join(tmp, 'n.js')
esbuild.buildSync({ entryPoints: [path.join(root, 'src/main/nodeToolchain.ts')], bundle: true, platform: 'node', outfile: outNode, logLevel: 'error', external: ['electron'] })
const N = require(outNode)

const sha = 'a'.repeat(40), sha2 = 'b'.repeat(40)
check('ls-remote: the line of the branch', U.parseLsRemote(`${sha2}\trefs/heads/dev\n${sha}\trefs/heads/main\n`, 'refs/heads/main') === sha)
check('ls-remote: another branch is not mistaken for it', U.parseLsRemote(`${sha}\trefs/heads/main-old\n`, 'refs/heads/main') === null)
check('ls-remote: nothing printed is null', U.parseLsRemote('', 'refs/heads/main') === null)
check('ls-remote: a short or malformed hash is refused', U.parseLsRemote('abc\trefs/heads/main', 'refs/heads/main') === null)

const f = path.join(tmp, 'build-info.json')
fs.writeFileSync(f, JSON.stringify({ commit: sha.toUpperCase(), branch: 'dev', repo: 'me/fork' }))
let info = U.readBuildInfo(f, '2.4.0')
check('build info: commit lower-cased, branch and repo as written', info.commit === sha && info.branch === 'dev' && info.repo === 'me/fork' && info.version === '2.4.0', JSON.stringify(info))
info = U.readBuildInfo(path.join(tmp, 'missing.json'), '2.4.0')
check('build info: a build without the file has no commit and the default repo and branch', info.commit === null && info.repo === 'RenZekta/XLM-Studio' && info.branch === 'main')
fs.writeFileSync(f, JSON.stringify({ commit: 'not a hash; rm -rf', branch: 5 }))
info = U.readBuildInfo(f, '1.0.0')
check('build info: a malformed commit is dropped', info.commit === null && info.branch === 'main')
fs.writeFileSync(f, '{broken')
check('build info: unreadable JSON is the same as no file', U.readBuildInfo(f, '1.0.0').commit === null)

check('source folder: one clone shared by every system', U.sourceDir('/b') === path.join('/b', 'source') && U.sourceDirFor === undefined, JSON.stringify(U.sourceDir('/b')))

const files = ['builder-debug.yml', 'XLM Studio Setup 2.4.0.exe', 'XLM Studio-2.4.0-win.zip', 'XLM Studio-2.4.0.AppImage', 'XLM Studio-2.4.0-arm64.dmg', 'win-unpacked']
check('installer: the setup program on Windows', U.pickInstaller('win32', files) === 'XLM Studio Setup 2.4.0.exe')
check('installer: the AppImage on Linux', U.pickInstaller('linux', files) === 'XLM Studio-2.4.0.AppImage')
check('installer: the dmg on macOS', U.pickInstaller('darwin', files) === 'XLM Studio-2.4.0-arm64.dmg')
check('installer: none when the build made nothing for this system', U.pickInstaller('linux', ['win-unpacked']) === null)

// ----- Node.js for the build -----
check('node: 22.12 and later meet the build tools', N.nodeVersionOk('v22.12.0') && N.nodeVersionOk('v24.1.0') && N.nodeVersionOk('22.13.1'))
check('node: 20.19 meets them, older does not', N.nodeVersionOk('v20.19.0') && !N.nodeVersionOk('v20.18.9') && !N.nodeVersionOk('v18.20.4') && !N.nodeVersionOk('v22.11.0'))
check('node: unreadable output is not a version', !N.nodeVersionOk('') && !N.nodeVersionOk('command not found'))
const index = [
  { version: 'v25.1.0', lts: false, files: ['linux-x64', 'win-x64-zip', 'osx-arm64-tar'] },
  { version: 'v24.11.0', lts: 'Krypton', files: ['linux-x64', 'linux-arm64', 'win-x64-zip', 'osx-arm64-tar'] },
  { version: 'v24.9.2', lts: 'Krypton', files: ['linux-x64', 'win-x64-zip', 'osx-arm64-tar'] },
  { version: 'v22.21.0', lts: 'Jod', files: ['linux-x64', 'win-x64-zip', 'osx-arm64-tar'] },
  { version: 'v20.19.5', lts: 'Iron', files: ['linux-x64', 'win-x64-zip', 'osx-arm64-tar'] }
]
let pick = N.pickNodeRelease(index, 'linux', 'x64')
check('node: the newest LTS, not the current line', pick && pick.version === 'v24.11.0' && pick.archive === 'node-v24.11.0-linux-x64.tar.xz', JSON.stringify(pick))
pick = N.pickNodeRelease(index, 'win32', 'x64')
check('node: a zip on Windows', pick && pick.archive === 'node-v24.11.0-win-x64.zip')
pick = N.pickNodeRelease(index, 'darwin', 'arm64')
check('node: a tar.gz on macOS, named darwin', pick && pick.archive === 'node-v24.11.0-darwin-arm64.tar.gz')
check('node: a system with no build gets none', N.pickNodeRelease(index, 'linux', 'ia32') === null && N.pickNodeRelease(index, 'win32', 'arm64') === null && N.pickNodeRelease(index, 'freebsd', 'x64') === null)
const sums = `${'a'.repeat(64)}  node-v24.11.0-linux-x64.tar.xz\n${'b'.repeat(64)}  node-v24.11.0-win-x64.zip\n`
check('node: the checksum of a file in SHASUMS256.txt', N.parseShasums(sums, 'node-v24.11.0-win-x64.zip') === 'b'.repeat(64) && N.parseShasums(sums, 'node-v24.11.0-linux-x64.tar') === null)
check('node: bin folder', N.nodeBinDir('/x/node-v24', 'linux') === path.join('/x/node-v24', 'bin') && N.nodeBinDir('C:/x/node-v24', 'win32') === 'C:/x/node-v24')
check('node: PATH gets the folders in front', N.withPathFront(['/a', '/b'], '/usr/bin') === ['/a', '/b', '/usr/bin'].join(path.delimiter))

// ----- starting the installer without a window -----
const where = { appImage: '/home/u/XLM.AppImage', execPath: '/Applications/XLM Studio.app/Contents/MacOS/XLM Studio', pid: 4242 }
let plan = U.silentInstallPlan('win32', 'C:\\b\\Setup.exe', where)
check('install: Windows runs the NSIS installer silently and has it reopen the app', plan.kind === 'spawn' && plan.args.includes('/S') && plan.args.includes('--force-run') && plan.cmd === 'C:\\b\\Setup.exe', JSON.stringify(plan))
plan = U.silentInstallPlan('linux', '/b/new.AppImage', where)
check('install: Linux replaces the AppImage and starts it again after a moment', plan.kind === 'replace-file' && plan.to === where.appImage && plan.from === '/b/new.AppImage' && plan.then.cmd === 'sh' && plan.then.args.includes(where.appImage), JSON.stringify(plan))
check('install: Linux without an AppImage cannot replace itself', !!U.silentInstallPlan('linux', '/b/new.AppImage', { ...where, appImage: undefined }).error)
plan = U.silentInstallPlan('darwin', '/b/X.dmg', where)
check('install: macOS swaps the bundle after this process exits, values passed as arguments', plan.kind === 'spawn' && plan.cmd === 'sh' && plan.args.slice(2).join('|') === 'sh|4242|/b/X.dmg|/Applications/XLM Studio.app' && /hdiutil attach/.test(plan.args[1]) && /open "\$3"/.test(plan.args[1]), JSON.stringify(plan))
check('install: macOS outside a bundle is refused', !!U.silentInstallPlan('darwin', '/b/X.dmg', { ...where, execPath: '/usr/local/bin/electron' }).error)
check('install: other systems are refused', !!U.silentInstallPlan('freebsd', '/x', where).error)

fs.rmSync(tmp, { recursive: true, force: true })
console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed')
process.exit(failed ? 1 : 0)
