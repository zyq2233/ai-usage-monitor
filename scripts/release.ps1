param([switch]$SkipBuild, [switch]$PortableOnly)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'remove-generated-directory.ps1')
$project = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$package = Get-Content -Raw -Encoding utf8 (Join-Path $project 'package.json') | ConvertFrom-Json
$name = "AI-Usage-Monitor-$($package.version)-windows-x64"
$release = (New-Item -ItemType Directory -Force (Join-Path $project 'release')).FullName
$runtime = Join-Path $project 'node_modules/electron/dist'
$exe = Join-Path $runtime 'electron.exe'
if ([System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture -ne 'X64') { throw 'This script needs Windows x64.' }
$stageParent = (New-Item -ItemType Directory -Force (Join-Path $project '.local')).FullName
$staging = (New-Item -ItemType Directory (Join-Path $stageParent ('package-' + [Guid]::NewGuid().ToString('n')))).FullName
Push-Location -LiteralPath $project
try {
  if (!(Test-Path -LiteralPath $exe)) {
    $env:electron_config_cache = Join-Path $project '.local/electron-cache'
    & node node_modules/electron/install.js
    if ($LASTEXITCODE -ne 0) { throw 'Electron download failed.' }
  }
  if (!$SkipBuild) {
    & npm.cmd run build
    if ($LASTEXITCODE -ne 0) { throw 'Production build failed.' }
  }
  if (!(Test-Path -LiteralPath 'dist/index.html') -or !(Test-Path -LiteralPath 'dist/en/index.html')) { throw 'Missing a production locale.' }
  $bundle = (New-Item -ItemType Directory (Join-Path $staging $name)).FullName
  Get-ChildItem -LiteralPath $runtime | ForEach-Object {
    Copy-Item -LiteralPath $_.FullName -Destination $bundle -Recurse
  }
  Rename-Item -LiteralPath (Join-Path $bundle 'electron.exe') -NewName 'AI Usage Monitor.exe'
  & node scripts/windows-resources.mjs (Join-Path $bundle 'AI Usage Monitor.exe') 'desktop/icons/app.ico' $package.version
  if ($LASTEXITCODE -ne 0) { throw 'Windows executable branding failed.' }
  $app = (New-Item -ItemType Directory (Join-Path $bundle 'resources/app')).FullName
  $runtimePackages = (New-Item -ItemType Directory (Join-Path $app 'node_modules')).FullName
  # Only ship runtime code and selected assets. Local data and debug output
  # can otherwise be copied along with a whole source or screenshot directory.
  foreach ($piece in @('dist','package.json','package-lock.json')) {
    Copy-Item -LiteralPath (Join-Path $project $piece) -Destination $app -Recurse
  }
  $core = (New-Item -ItemType Directory (Join-Path $app 'core')).FullName
  Get-ChildItem -LiteralPath (Join-Path $project 'core') -File -Filter '*.mjs' | Copy-Item -Destination $core
  $null = New-Item -ItemType Directory -Path (Join-Path $app 'desktop/icons') -Force
  foreach ($piece in @('desktop/main.cjs','desktop/preload.cjs','desktop/icons/app.ico','desktop/icons/app.png')) {
    Copy-Item -LiteralPath (Join-Path $project $piece) -Destination (Join-Path $app $piece)
  }
  $scope = (New-Item -ItemType Directory (Join-Path $runtimePackages '@js-temporal')).FullName
  Copy-Item -LiteralPath (Join-Path $project 'node_modules/@js-temporal/polyfill') -Destination $scope -Recurse
  foreach ($dependency in @('fzstd','jsbi')) {
    Copy-Item -LiteralPath (Join-Path $project "node_modules/$dependency") -Destination $runtimePackages -Recurse
  }
  & node --input-type=module -e "import {pathToFileURL} from 'node:url'; await import(pathToFileURL(process.argv[1]))" (Join-Path $core 'service.mjs')
  if ($LASTEXITCODE -ne 0) { throw 'Missing packaged runtime dependency.' }
  $licenses = (New-Item -ItemType Directory (Join-Path $bundle 'licenses')).FullName
  Move-Item -LiteralPath (Join-Path $bundle 'LICENSE') -Destination (Join-Path $licenses 'electron-LICENSE')
  $frontend = @('react','react-dom','echarts','zrender','tslib','lucide-react','@fontsource-variable/noto-sans-sc','@fontsource-variable/jetbrains-mono')
  foreach($dep in $frontend) {
    $location = Join-Path $project "node_modules/$dep"
    if (Test-Path -LiteralPath $location) {
      Get-ChildItem -LiteralPath $location -File | Where-Object Name -Match '^(license|notice|ofl)' | ForEach-Object {
        Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $licenses (($dep -replace '[@/]','_')+'-'+$_.Name))
      }
    }
  }
  foreach ($nameToCopy in @('README.md','LICENSE')) {
    Copy-Item -LiteralPath (Join-Path $project $nameToCopy) -Destination $bundle
  }
  $bundleDocs = (New-Item -ItemType Directory (Join-Path $bundle 'docs')).FullName
  foreach ($doc in @('DATA_SOURCES.md','METRICS.md','WINDOWS.md','ARCHITECTURE.md')) {
    Copy-Item -LiteralPath (Join-Path $project "docs/$doc") -Destination $bundleDocs
  }
  $images = (New-Item -ItemType Directory (Join-Path $bundleDocs 'images')).FullName
  foreach ($image in @('overview.png','activity.png')) {
    Copy-Item -LiteralPath (Join-Path $project "docs/images/$image") -Destination $images
  }
  Set-Content -Encoding ascii -LiteralPath (Join-Path $bundle 'usage.cmd') -Value @'
@echo off
setlocal
set ELECTRON_RUN_AS_NODE=1
"%~dp0AI Usage Monitor.exe" "%~dp0resources\app\core\cli.mjs" %*
exit /b %ERRORLEVEL%
'@
  $archive = Join-Path $release "$name.zip"
  $pending = Join-Path $staging "$name.zip"
  & tar.exe -a -cf $pending -C $staging $name
  if ($LASTEXITCODE -ne 0) { throw 'Windows archive could not be built.' }
  $hash = (Get-FileHash -LiteralPath $pending -Algorithm SHA256).Hash.ToLowerInvariant()
  Copy-Item -LiteralPath $pending -Destination $archive -Force
  Set-Content -Encoding ascii -LiteralPath "$archive.sha256" -Value "$hash  $name.zip"
  Get-Item -LiteralPath $archive | Select-Object FullName,Length
  Write-Output $hash
  if (!$PortableOnly) {
    $env:ELECTRON_BUILDER_CACHE = Join-Path $project '.local/electron-builder-cache'
    $env:CSC_IDENTITY_AUTO_DISCOVERY = 'false'
    $installerDir = Join-Path $staging 'installer'
    & node node_modules/electron-builder/cli.js --win nsis --x64 --prepackaged $bundle --config scripts/windows-installer.json "--config.directories.output=$installerDir" --publish never
    if ($LASTEXITCODE -ne 0) { throw 'Windows installer build failed.' }
    $setup = "$name-setup.exe"
    Copy-Item -LiteralPath (Join-Path $installerDir $setup) -Destination (Join-Path $release $setup) -Force
    $installerPath = Join-Path $release $setup
    $installerHash = (Get-FileHash -LiteralPath $installerPath -Algorithm SHA256).Hash.ToLowerInvariant()
    Set-Content -Encoding ascii -LiteralPath "$installerPath.sha256" -Value "$installerHash  $setup"
    Get-Item -LiteralPath $installerPath | Select-Object FullName,Length
    Write-Output $installerHash
  }
} finally {
  Pop-Location
  Remove-GeneratedDirectory -Directory $staging -Parent $stageParent -NamePattern '^package-[0-9a-f]{32}$'
}
