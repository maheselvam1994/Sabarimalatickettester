# Windows wrapper used by Task Scheduler. Usage: run-check.ps1 [daily|manual]
param([string]$Mode = "")
Set-Location (Split-Path $PSScriptRoot -Parent)
$env:HEADED = "1"        # the portal accepts a real browser window; headless is blocked
$env:OFFSCREEN = "1"     # keep the window off-screen so it doesn't steal focus
$log = Join-Path $env:USERPROFILE "sabarimala-checker.log"
if ($Mode -eq "daily" -or $Mode -eq "manual") {
  npm run check --silent *>> $log
} else {
  npm run check:scheduled --silent *>> $log
}
