param(
  [Parameter(Mandatory=$true)][string]$Archive,
  [string]$OutputDirectory = '.local/release-verification',
  [int]$Seconds = 12,
  [switch]$SkipDesktop
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'remove-generated-directory.ps1')
$project = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$inputArchive = (Resolve-Path -LiteralPath $Archive).Path
$expected = ((Get-Content -LiteralPath "$inputArchive.sha256" -Raw) -split '\s+')[0]
$computed = (Get-FileHash -LiteralPath $inputArchive -Algorithm SHA256).Hash.ToLowerInvariant()
if ($computed -ne $expected) { throw 'Release checksum differs.' }
$output = (New-Item -ItemType Directory -Force $OutputDirectory).FullName
$isolated = (New-Item -ItemType Directory (Join-Path $output ('isolated-'+[Guid]::NewGuid().ToString('n')))).FullName
& tar.exe -xf $inputArchive -C $isolated
if ($LASTEXITCODE -ne 0) { throw 'Release extraction failed.' }
$appDir = (Get-ChildItem -LiteralPath $isolated -Directory | Select-Object -First 1).FullName
$exe = Join-Path $appDir 'AI Usage Monitor.exe'
$cli = Join-Path $appDir 'usage.cmd'
if (!(Test-Path -LiteralPath $exe) -or !(Test-Path -LiteralPath $cli)) { throw 'Incomplete portable archive.' }
& node (Join-Path $project 'scripts/verify-icons.mjs') $exe
if ($LASTEXITCODE -ne 0) { throw 'Portable icon verification failed.' }
$db = Join-Path $isolated 'cli/usage.sqlite'
$plain = (& $cli --help | Out-String)
if ($LASTEXITCODE -ne 0 -or $plain -notmatch '^usage ' -or $plain -notmatch 'week\|month') { throw 'Bundled CLI help failed.' }
$cliStatus = (& $cli status --test --db $db | Out-String) | ConvertFrom-Json
$packageVersion = (Get-Content -LiteralPath (Join-Path $appDir 'resources/app/package.json') -Raw | ConvertFrom-Json).version
if ($LASTEXITCODE -ne 0 -or $cliStatus.version -ne $packageVersion) { throw 'Bundled CLI database failed.' }
foreach ($preset in @('week','month')) {
  $summary = (& $cli summary --test --db $db --range $preset --zone Asia/Shanghai | Out-String) | ConvertFrom-Json
  if ($LASTEXITCODE -ne 0 -or $summary.period.preset -ne $preset -or $summary.period.start -ge $summary.period.end) {
    throw "Bundled CLI failed to query $preset."
  }
}

$userData = Join-Path $isolated 'native'
$out = Join-Path $isolated 'native-out.txt'
$err = Join-Path $isolated 'native-err.txt'
$process = Start-Process -FilePath $exe -ArgumentList @('--test-data', ('--data-root="' + $userData + '"')) -WorkingDirectory $appDir -WindowStyle Hidden -PassThru -RedirectStandardOutput $out -RedirectStandardError $err
$observations = 0
$tcp = New-Object 'System.Collections.Generic.HashSet[string]'
$udp = New-Object 'System.Collections.Generic.HashSet[string]'
$pidList = New-Object 'System.Collections.Generic.HashSet[int]'
$window = $false
$idleMemory = 0L
try {
  $limit = [DateTime]::UtcNow.AddSeconds($Seconds)
  do {
    Start-Sleep -Milliseconds 400
    $process.Refresh()
    if ($process.HasExited) { throw "Native app exited prematurely ($($process.ExitCode))." }
    if ($process.MainWindowHandle -ne [IntPtr]::Zero -and $process.MainWindowTitle -like '*AI Usage Monitor*') { $window = $true }
    $processes = @(Get-Process -Name 'AI Usage Monitor' -ErrorAction SilentlyContinue | Where-Object Path -eq $exe)
    foreach($item in $processes) { [void]$pidList.Add([int]$item.Id) }
    if ($processes.Count -gt 0) { $idleMemory = ($processes | Measure-Object -Property WorkingSet64 -Sum).Sum }
    $network = & netstat.exe -ano
    if ($LASTEXITCODE -ne 0) { throw 'netstat could not list endpoints.' }
    foreach($line in $network) {
      if ($line -match '^\s*(TCP|UDP)\s+.+?\s+(\d+)\s*$' -and $pidList.Contains([int]$Matches[2])) {
        if ($Matches[1] -eq 'TCP') { [void]$tcp.Add($line.Trim()) } else { [void]$udp.Add($line.Trim()) }
      }
    }
    $observations++
  } while ([DateTime]::UtcNow -lt $limit)
  if (!(Test-Path -LiteralPath (Join-Path $userData 'usage.sqlite'))) { throw 'Native app did not create its isolated ledger.' }
  if ($pidList.Count -lt 2) { throw 'Native packaged process tree did not initialize.' }
  if ($tcp.Count -or $udp.Count) { throw 'Native app exposed or connected to a network endpoint.' }
} finally {
  if (!$process.HasExited) {
    if ($process.CloseMainWindow()) { [void]$process.WaitForExit(4000) }
    if (!$process.HasExited -and $process.Path -eq $exe) { Stop-Process -Id $process.Id }
  }
}
$nativeResult = [ordered]@{
  version = $cliStatus.version
  arch = 'x64'
  sha256 = $computed
  bytes = (Get-Item -LiteralPath $inputArchive).Length
  isolatedExtraction = $true
  nativeLaunchWithoutDebugger = $true
  visibleMainWindowDuringHiddenLaunch = $window
  bundledCli = $true
  observations = $observations
  durationSeconds = $Seconds
  appProcesses = $pidList.Count
  tcpEndpoints = $tcp.Count
  udpEndpoints = $udp.Count
  idleWorkingSetMiB = [math]::Round($idleMemory / 1MB, 1)
}
$nativeResult | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $output 'windows-release-results.json') -Encoding utf8
$nativeResult | ConvertTo-Json
if (!$SkipDesktop) {
  Push-Location -LiteralPath $project
  try {
    & node scripts/verify-desktop.mjs "--packaged=$exe" "--output=$output" "--screenshots=$(Join-Path $output 'screenshots')"
    if ($LASTEXITCODE -ne 0) { throw 'Packaged desktop user journeys failed.' }
    & node scripts/verify-language.mjs $exe $output
    if ($LASTEXITCODE -ne 0) { throw 'Packaged language and theme checks failed.' }
  } finally { Pop-Location }
}
Remove-GeneratedDirectory -Directory $isolated -Parent $output -NamePattern '^isolated-[0-9a-f]{32}$'
