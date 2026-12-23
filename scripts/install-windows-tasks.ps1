# Registers two Task Scheduler jobs for the current user (run once, in PowerShell):
#   .\scripts\install-windows-tasks.ps1 [-IntervalMinutes 10]
# Remove later with: .\scripts\install-windows-tasks.ps1 -Remove
param([int]$IntervalMinutes = 10, [switch]$Remove)
$names = "SabarimalaCheck", "SabarimalaDaily"
if ($Remove) {
  foreach ($n in $names) { Unregister-ScheduledTask -TaskName $n -Confirm:$false -ErrorAction SilentlyContinue }
  Write-Host "Removed."; return
}
$script = Join-Path $PSScriptRoot "run-check.ps1"
function Act($mode) {
  New-ScheduledTaskAction -Execute "powershell.exe" `
    -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$script`" $mode"
}
$set = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 15)
$every = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) `
  -RepetitionInterval (New-TimeSpan -Minutes $IntervalMinutes)
$daily = New-ScheduledTaskTrigger -Daily -At 8:00PM   # machine timezone must be India Standard Time
Register-ScheduledTask -TaskName "SabarimalaCheck" -Action (Act "") -Trigger $every -Settings $set -Force | Out-Null
Register-ScheduledTask -TaskName "SabarimalaDaily" -Action (Act "daily") -Trigger $daily -Settings $set -Force | Out-Null
Write-Host "Installed: check every $IntervalMinutes min + daily 8 PM. Log: $env:USERPROFILE\sabarimala-checker.log"
