# Signs a release's Windows programs and packs them, on Windows:
# sign-windows-release.py, which says all of it, with the arguments given here.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File pill\scripts\sign-windows-release.ps1 `
#     --version 1.2.3 --bin-dir <dir> --pill-exe <file> --app-dist <dir> `
#     --install-ps1 <file> --unsigned-sums <file> --out-dir <dir>
#
# The exit code is Python's, and 1 when Python never ran. No parameters are
# declared and no cmdlet is used, as in sign-windows-file.ps1.
#
#   PILL_PYTHON   the Python to use (default: python)
$ErrorActionPreference = 'Stop'
$python = if ($env:PILL_PYTHON) { $env:PILL_PYTHON } else { 'python' }
$script = [IO.Path]::Combine($PSScriptRoot, 'sign-windows-release.py')
$global:LASTEXITCODE = $null
try {
  & $python -I $script @args
} catch {
  [Console]::Error.WriteLine("sign-windows-release.ps1: Python did not run: $($_.Exception.Message)")
  exit 1
}
if ($null -eq $LASTEXITCODE) { exit 1 }
exit $LASTEXITCODE
