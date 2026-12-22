// Verifies the real-time CPU limit relaunch decisions (src/shared/rtLimits.ts):
// reading /proc/self/limits, choosing the re-exec target and building the
// systemd-run command line.
//
//   node scripts/rt-limits-verify.js

const fs = require('fs')
const os = require('os')
const path = require('path')
const esbuild = require('esbuild')

const root = path.join(__dirname, '..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-limits-verify-'))
esbuild.buildSync({ entryPoints: [path.join(root, 'src/shared/rtLimits.ts')], bundle: true, platform: 'node', outfile: path.join(tmp, 'r.js'), logLevel: 'error' })
const R = require(path.join(tmp, 'r.js'))

let failed = 0
function check(name, ok, extra) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra ? '  -> ' + extra : ''}`)
  if (!ok) failed++
}

const row = (soft, hard) => `Max realtime priority     0                    0                    \nMax realtime timeout      ${soft.padEnd(20)} ${hard.padEnd(20)} us        \nMax open files            1024                 524288               files     \n`

// ---- /proc/self/limits
{
  const clean = R.parseRtTimeLimits(row('unlimited', 'unlimited'))
  check('limits: unlimited reads as Infinity and is not capped', clean && clean.soft === Infinity && clean.hard === Infinity && !R.rtTimeCapped(clean))
  const hard = R.parseRtTimeLimits(row('200000', '200000'))
  check('limits: a hard cap is read, trailing spaces after the unit included', hard && hard.hard === 200000 && R.rtTimeCapped(hard))
  const soft = R.parseRtTimeLimits(row('200000', 'unlimited'))
  check('limits: a soft cap alone still counts as capped', soft && soft.soft === 200000 && soft.hard === Infinity && R.rtTimeCapped(soft))
  check('limits: a missing row is unknown, not clean', R.parseRtTimeLimits('Max open files 1 1 files\n') === null && R.parseRtTimeLimits('') === null)
  check('limits: a garbled value is unknown', R.parseRtTimeLimits(row('abc', '5')) === null)
}

// ---- Re-exec target
{
  check('target: $APPIMAGE wins over the exec path inside the mount', R.relaunchTarget({ APPIMAGE: '/home/u/XLM.AppImage' }, '/tmp/.mount_XLMabc/xlm-studio') === '/home/u/XLM.AppImage')
  check('target: a mount path without $APPIMAGE cannot be re-exec\'d', R.relaunchTarget({}, '/tmp/.mount_XLMabc/xlm-studio') === null)
  check('target: an installed binary is used as is', R.relaunchTarget({}, '/opt/XLM Studio/xlm-studio') === '/opt/XLM Studio/xlm-studio')
}

// ---- systemd-run command line
{
  const env = {
    DISPLAY: ':0', WAYLAND_DISPLAY: 'wayland-0', XDG_RUNTIME_DIR: '/run/user/1000', CUDA_VISIBLE_DEVICES: '1',
    PATH: '/usr/bin:/tmp/.mount_XLMabc/usr/bin:/home/u/bin', APPDIR: '/tmp/.mount_XLMabc', LD_LIBRARY_PATH: '/tmp/.mount_XLMabc/usr/lib',
    INVOCATION_ID: 'abc', JOURNAL_STREAM: '8:1', 'BAD-NAME': 'x', EMPTY: '', MULTI: 'a\nb', XLM_STUDIO_RT_REEXEC: 'old', MANAGERPID: '5'
  }
  const a = R.systemdRunArgs('/home/u/XLM.AppImage', ['--flag', 'x y'], env)
  const set = a.filter(x => x.startsWith('--setenv=')).map(x => x.slice(9))
  const dd = a.indexOf('--')
  check('args: a user service with unlimited real-time CPU time', a[0] === '--user' && a.includes('--collect') && a.includes('LimitRTTIME=infinity') && !a.includes('--scope'))
  check('args: processes the app leaves behind survive its exit', a[a.indexOf('KillMode=process') - 1] === '-p')
  check('args: the marker is set exactly once, to 1', set.filter(x => x.startsWith('XLM_STUDIO_RT_REEXEC=')).join() === 'XLM_STUDIO_RT_REEXEC=1')
  check('args: the caller\'s environment is forwarded in the long form', set.includes('DISPLAY=:0') && set.includes('WAYLAND_DISPLAY=wayland-0') && set.includes('XDG_RUNTIME_DIR=/run/user/1000') && set.includes('CUDA_VISIBLE_DEVICES=1') && !a.some(x => x.startsWith('-E')))
  check('args: path segments inside the old AppImage mount are dropped', set.includes('PATH=/usr/bin:/home/u/bin') && !set.some(x => x.startsWith('APPDIR=') || x.startsWith('LD_LIBRARY_PATH=')))
  check('args: systemd-owned, invalid, empty and multi-line entries are not forwarded', !set.some(x => /^(INVOCATION_ID|JOURNAL_STREAM|MANAGERPID|BAD-NAME|EMPTY|MULTI)/.test(x)))
  check('args: the command follows -- with its arguments untouched', a.slice(dd).join('|') === '--|/home/u/XLM.AppImage|--flag|x y')
  check('args: no mount filtering without an AppImage', R.systemdRunArgs('/opt/x', [], { PATH: '/a:/tmp/.mount_x/b' }).includes('--setenv=PATH=/a:/tmp/.mount_x/b'))
}

if (failed) {
  console.log(`\n${failed} check(s) failed`)
  process.exit(1)
}
console.log('\nAll checks passed')
