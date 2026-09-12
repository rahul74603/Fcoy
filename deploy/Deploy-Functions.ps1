# ===============================================================
# SHARED: business Cloud Functions deploy (retry ke saath)
# ---------------------------------------------------------------
# Alag file isliye hai taaki Deploy-Company.ps1 aur Update-AllApps.ps1
# dono ise dot-source kar sakein BINA ek dusre ka body chalaye.
# (Deploy-Company.ps1 ko dot-source karne se uska poora deploy chal
#  jaata - isliye function yahan rakha hai.)
# ===============================================================

function Deploy-CompanyFunctions {
  param([Parameter(Mandatory=$true)][string]$ProjectId)

  # Name the functions explicitly. `--only functions` would include the AI
  # proxies, and Firebase resolves EVERY secret a deployed function declares
  # - which made a customer release stop and prompt for seven API keys.
  $bizFns = @(
    'renewSubscription', 'getSubscriptionStatus', 'backfillSubscriptionEndMillis',
    'createStaffAccount', 'auditStaffLogins', 'repairStaffLogin',
    # Backup + batch lifecycle. A customer's data needs the 2 AM daily backup
    # just as much as the master's - arguably more, since they have no other copy.
    'scheduledBackup', 'onBatchCreated', 'onBatchClosed'
  )
  $onlyArg = ($bizFns | ForEach-Object { "functions:$_" }) -join ','

  # Cloud Build is flaky on a cold project (a first deploy enables half a
  # dozen APIs). A plain retry almost always succeeds.
  for ($attempt = 1; $attempt -le 3; $attempt++) {
    Write-Host ("   functions deploy (" + $ProjectId + ") attempt " + $attempt + "/3...") -ForegroundColor DarkGray
    firebase deploy --only $onlyArg --project $ProjectId --non-interactive
    if ($LASTEXITCODE -eq 0) { return }
    if ($attempt -lt 3) {
      Write-Host "   [!] fail - 20s baad retry..." -ForegroundColor DarkYellow
      Start-Sleep -Seconds 20
    }
  }
  $global:LASTEXITCODE = 1
}
