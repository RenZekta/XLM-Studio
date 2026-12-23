// The guard script that reopens XLM Studio when it dies without quitting. It is a shell (or
// PowerShell) process rather than a second Electron one: far smaller, so it is not what the
// system kills when memory runs out, and it holds no file of the app open.


// Run with bash where there is one. $1 marker file, $2 app pid, $3 app to start, the rest its arguments. The guard leaves as
// soon as the marker is gone or belongs to another run, which is how quitting disarms it.
export const POSIX_GUARD = [
  'marker=$1; pid=$2; target=$3; shift 3',
  // The guard inherits the app's open sockets. Kept, they would hold its helper processes and
  // ports alive after it dies. Only bash can close them all; 255 is the script it is reading.
  'if [ -n "$BASH_VERSION" ]; then for f in /dev/fd/*; do n=${f##*/}; [ "$n" -gt 2 ] && [ "$n" -ne 255 ] && eval "exec $n>&-"; done 2>/dev/null; fi',
  'armed() { [ "$(cat "$marker" 2>/dev/null)" = "$pid" ]; }',
  'began=$(date +%s)',
  'while armed && kill -0 "$pid" 2>/dev/null; do sleep 2; done',
  'armed || exit 0',
  'if [ $(( $(date +%s) - began )) -lt 60 ]; then streak=$(( ${XLM_WD_STREAK:-0} + 1 )); else streak=0; fi',
  'delay=$(( 3 + streak * 10 )); [ "$delay" -gt 60 ] && delay=60',
  'sleep "$delay"',
  'armed || exit 0',
  'XLM_WD_STREAK=$streak; export XLM_WD_STREAK',
  'exec "$target" "$@"'
].join('\n')

export const WINDOWS_GUARD = [
  "$ErrorActionPreference = 'SilentlyContinue'",
  'function Armed { (Get-Content -Raw $env:XLM_WD_MARKER) -eq $env:XLM_WD_PID }',
  '$began = Get-Date',
  'while ((Armed) -and (Get-Process -Id $env:XLM_WD_PID)) { Start-Sleep 2 }',
  'if (-not (Armed)) { exit }',
  '$streak = 0; if (((Get-Date) - $began).TotalSeconds -lt 60) { $streak = [int]$env:XLM_WD_STREAK + 1 }',
  'Start-Sleep ([Math]::Min(3 + $streak * 10, 60))',
  'if (-not (Armed)) { exit }',
  '$env:XLM_WD_STREAK = $streak',
  'if ($env:XLM_WD_ARGS) { Start-Process -FilePath $env:XLM_WD_TARGET -ArgumentList $env:XLM_WD_ARGS } else { Start-Process -FilePath $env:XLM_WD_TARGET }'
].join('\n')
