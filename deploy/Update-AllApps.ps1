# ===============================================================
# UPDATE ALL APPS  -  EK COMMAND ME GLOBAL UPDATE  (VS Code terminal)
#
# USE:
#   cd C:\Users\Rahul\Fcoy
#   git pull
#   powershell -ExecutionPolicy Bypass -File deploy\Update-AllApps.ps1
#
# Ye ek hi command me sab kuch update karti hai:
#   1/3 MASTER app build + deploy   (training-command-erp)
#       hosting + firestore/storage rules + functions
#   2/3 companies.json scan         (jinki keys bhari hain = deployed)
#   3/3 har company app build + deploy  (Deploy-Company.ps1 use hoti hai)
#       company apps ko WAHI rules + functions milte hain, sirf
#       master-only features (subscription tooling, dev console) OFF rehte hain
#
# Flags (optional):
#   -Yes            -> confirmation mat poocho
#   -SkipMaster     -> master deploy skip (sirf companies)
#   -Only master    -> SIRF master update
#   -Only bcoy,ccoy -> sirf ye companies update
#
# Log file: deploy\logs\update-all-<date>-<time>.log
# NOTE: $ErrorActionPreference = 'Continue' (Stop NAHI - PS5.1 stderr se script marti hai)
# ===============================================================
param(
  [string]$Only = '',
  [switch]$SkipMaster,
  [switch]$Yes
)

$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$logDir = Join-Path $PSScriptRoot 'logs'
if (-not (Test-Path $logDir)) { New-Item -ItemType Directory -Path $logDir | Out-Null }
$logPath = Join-Path $logDir ('update-all-{0:yyyyMMdd-HHmmss}.log' -f (Get-Date))

function Log([string]$m, [string]$c = 'Gray') {
  Write-Host $m -ForegroundColor $c
  Add-Content $logPath $m -Encoding UTF8
}

function Section([string]$m) { Log ''; Log $m 'Yellow' }

Log ''
Log '================  UPDATE ALL APPS (global update)  ================' 'Cyan'
Log ('Start : ' + (Get-Date))
Log ('Log   : ' + $logPath) 'DarkGray'

# -- Registry scan (pehle hi - confirm ke liye) --
$registry = Get-Content 'deploy\companies.json' -Raw -ErrorAction Stop | ConvertFrom-Json
$onlyList = @()
if ($Only -ne '' -and $Only -ne 'master') {
  $onlyList = @($Only.Split(',') | ForEach-Object { $_.Trim().ToLower() } | Where-Object { $_ })
}
$doMaster = (-not $SkipMaster) -and ($Only -eq '' -or $Only -eq 'master')

$targets = @()
foreach ($pr in $registry.PSObject.Properties) {
  $n = $pr.Name
  if ($n.StartsWith('_')) { continue }
  $c = $pr.Value
  if ($c.alreadyDeployed -eq $true) { continue }
  if ([string]::IsNullOrWhiteSpace("$($c.apiKey)")) { continue }
  if ($onlyList.Count -gt 0 -and $onlyList -notcontains $n) { continue }
  $targets += $n
}

Log ''
Log ('MASTER  : ' + $(if ($doMaster) { 'UPDATE hoga' } else { 'skip' }))
if ($targets.Count -gt 0) { Log ('COMPANIES: ' + ($targets -join ', ')) } else { Log 'COMPANIES: koi nahi (keys bhari company nahi mili)' }

if (-not $Yes) {
  $ans = Read-Host "`nItni apps UPDATE hongi. Continue? (Y/n)"
  if ($ans -match '^[nN]') { Log 'Cancelled by user.' 'Yellow'; exit 0 }
}

$results = @{}
$results['MASTER'] = 'SKIP'
foreach ($tn in $targets) { $results[$tn] = 'PENDING' }

# -- 1/3 MASTER --
if ($doMaster) {
  Section '>> PHASE 1/3  MASTER app - build + hosting/rules deploy...'
  cmd /c 'npm run build 2>&1'
  if ($LASTEXITCODE -ne 0) { $results['MASTER'] = 'FAIL'; Log '  [X] MASTER build FAIL - upar error dekho' 'Red' }
  else {
    # Was 'hosting' only, which shipped the UI while leaving the security
    # rules and the callables on whatever was deployed last. That is how the
    # master ended up running new screens against old rules for days.
    cmd /c 'firebase deploy --only hosting,firestore,storage 2>&1'
    if ($LASTEXITCODE -ne 0) { $results['MASTER'] = 'FAIL'; Log '  [X] MASTER hosting/rules deploy FAIL - upar error dekho' 'Red' }
    else {
      $results['MASTER'] = 'OK'
      Log '  [OK] MASTER hosting + rules deployed -> https://training-command-erp.web.app' 'Green'
      # Functions are NOT deployed here. They are the slow, flaky part
      # (Cloud Build cold starts, analyzer timeouts), so they all run at the
      # END in one retry phase - see PHASE 3. That way a function hiccup
      # never delays the hosting/rules rollout of the other apps.
    }
  }
} else {
  Log ''; Log '>> PHASE 1/3  MASTER skip' 'DarkGray'
}

# -- 2/3 + 3/3 Companies --
Section '>> PHASE 2/3  Company apps - build + hosting/rules deploy...'
if ($targets.Count -eq 0) {
  Log '  (kuch nahi karna - koi company ready nahi)' 'DarkGray'
}
foreach ($tn in $targets) {
  Log ''
  Log ("  --- " + $tn + " ---") 'Cyan'
  powershell -ExecutionPolicy Bypass -File "$PSScriptRoot\Deploy-Company.ps1" -Code $tn
  if ($LASTEXITCODE -ne 0) { $results[$tn] = 'FAIL'; Log ("  [X] " + $tn + " FAIL (detail upar scroll karo)") 'Red' }
  else { $results[$tn] = 'OK'; Log ("  [OK] " + $tn + " deployed") 'Green' }
}

# ══════════════════════════════════════════════════════════════════
# PHASE 3 - FUNCTIONS (sabse aakhir me, retry ke saath)
# ══════════════════════════════════════════════════════════════════
# Functions deploy hi wo hissa hai jo aksar fail hota hai: Cloud Build cold
# start, analyzer timeout ("Cannot determine backend specification"), naye
# project par aadha dozen API enable hona. Pehle ye har app ke beech me
# chalta tha, to ek app ka function hiccup baaki apps ka hosting/rules
# rollout rok deta tha - aur retry karne ke liye poori script dobara
# chalani padti thi (har app ka build phir se).
#
# Ab: saare apps ka hosting+rules pehle nikal jaata hai, phir yahan sirf
# functions - har app 3 attempt, 20s gap. Fail hua to sirf ye phase dobara
# chalao, build repeat nahi hoga.
Section '>> PHASE 3/3  Functions deploy (retry ke saath)...'

# Shared helper - dono scripts bilkul ek hi logic use karti hain.
. "$PSScriptRoot\Deploy-Functions.ps1"

$fnResults = @{}

# -- MASTER functions --
if ($doMaster -and $results['MASTER'] -like 'OK*') {
  Log ''
  Log '  --- MASTER functions ---' 'Cyan'
  $mOk = $false
  for ($mAttempt = 1; $mAttempt -le 3; $mAttempt++) {
    Log ("   attempt " + $mAttempt + "/3...") 'DarkGray'
    cmd /c 'firebase deploy --only functions --non-interactive 2>&1'
    if ($LASTEXITCODE -eq 0) { $mOk = $true; break }
    if ($mAttempt -lt 3) { Log '   [!] fail - 20s baad retry...' 'DarkYellow'; Start-Sleep -Seconds 20 }
  }
  if ($mOk) { $fnResults['MASTER'] = 'OK'; Log '  [OK] MASTER functions deployed' 'Green' }
  else {
    $fnResults['MASTER'] = 'FAIL'
    $results['MASTER'] = 'OK (functions FAIL)'
    Log '  [!] MASTER functions FAIL - app aur rules live hain, callables purane hain.' 'Yellow'
    Log '      Renewal / staff-login-repair iske bina purane version par chalenge.' 'Yellow'
  }
}

# -- COMPANY functions --
foreach ($tn in $targets) {
  if ($results[$tn] -ne 'OK') {
    Log ("  --- " + $tn + " functions SKIP (hosting/rules fail hua tha) ---") 'DarkGray'
    continue
  }
  $c = $registry.$tn
  $pid2 = "$($c.projectId)".Trim()
  if ([string]::IsNullOrWhiteSpace($pid2)) { continue }

  Log ''
  Log ("  --- " + $tn + " functions ---") 'Cyan'
  Deploy-CompanyFunctions -ProjectId $pid2
  if ($LASTEXITCODE -eq 0) { $fnResults[$tn] = 'OK'; Log ("  [OK] " + $tn + " functions deployed") 'Green' }
  else {
    $fnResults[$tn] = 'FAIL'
    $results[$tn] = 'OK (functions FAIL)'
    Log ("  [!] " + $tn + " functions FAIL - app aur rules live hain.") 'Yellow'
    Log '      Renewal / staff-login-repair / daily backup iske bina nahi chalenge.' 'Yellow'
  }
}

# -- REPORT CARD --
Log ''
Log '================  REPORT CARD  ================' 'Cyan'
foreach ($k in $results.Keys) {
  $v = $results[$k]
  $col = 'Gray'
  if ($v -eq 'OK') { $col = 'Green' }
  if ($v -eq 'FAIL') { $col = 'Red' }
  if ($v -like '*functions FAIL*') { $col = 'Yellow' }
  $fn = if ($fnResults.ContainsKey($k)) { $fnResults[$k] } else { '-' }
  Log ("  " + $k.PadRight(12) + " : app/rules " + $v.PadRight(22) + " | functions " + $fn) $col
}
$failCount = @($results.Values | Where-Object { $_ -eq 'FAIL' }).Count
Log ''
if ($failCount -gt 0) {
  Log "KUCH DEPLOYS FAIL HUE - upar 'deploying to' wale block dhoondh ke error paste karo" 'Red'
} else {
  Log 'PURA GLOBAL UPDATE COMPLETE. Saari apps ek hi version (Sidebar me version badge check karo).' 'Green'
}
Log ('End   : ' + (Get-Date))
Log ''
