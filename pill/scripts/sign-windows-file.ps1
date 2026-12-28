# Signs one Windows file, or with --verify checks some: sign-windows-file.py, for
# what can only run a command, such as Tauri's bundle.windows.signCommand and,
# through it, NSIS's !uninstfinalize.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File pill\scripts\sign-windows-file.ps1 <file>
#
# What signs, and with what, is in the environment (sign-windows-file.py says
# all of it). Every argument is passed on as it is. The exit code is Python's,
# and 1 when Python never ran: a caller that looks at it is never told 0 of a
# file that was not signed. No parameters are declared, so that PowerShell
# takes none of the arguments for itself, and no cmdlet is used, so that it runs
# under Windows PowerShell started from PowerShell 7 too.
#
#   PILL_PYTHON   the Python to use (default: python)
$ErrorActionPreference = 'Stop'
$python = if ($env:PILL_PYTHON) { $env:PILL_PYTHON } else { 'python' }
$script = [IO.Path]::Combine($PSScriptRoot, 'sign-windows-file.py')
$global:LASTEXITCODE = $null
try {
  & $python -I $script @args
} catch {
  [Console]::Error.WriteLine("sign-windows-file.ps1: Python did not run: $($_.Exception.Message)")
  exit 1
}
if ($null -eq $LASTEXITCODE) { exit 1 }
exit $LASTEXITCODE
