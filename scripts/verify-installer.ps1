param(
  [Parameter(Mandatory=$true)][string]$Setup,
  [string]$OutputDirectory = '.local/installer-qa'
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'remove-generated-directory.ps1')
$project = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$artifact = (Resolve-Path -LiteralPath $Setup).Path
$actual = (Get-FileHash -LiteralPath $artifact -Algorithm SHA256).Hash.ToLowerInvariant()
$expected = ((Get-Content -LiteralPath "$artifact.sha256" -Raw) -split '\s+')[0]
if ($actual -ne $expected) { throw 'Installer checksum differs.' }
$destination = (New-Item -ItemType Directory -Force $OutputDirectory).FullName
$sandbox = (New-Item -ItemType Directory (Join-Path $destination ('payload-' + [Guid]::NewGuid().ToString('n')))).FullName
$extractor = Get-ChildItem -LiteralPath (Join-Path $project '.local/electron-builder-cache') -Filter 7za.exe -Recurse -File |
  Select-Object -First 1
if (!$extractor) { throw 'Build the Windows distribution to cache the installer extractor.' }
& $extractor.FullName x -y "-o$sandbox" $artifact | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Installer payload could not be extracted.' }
$exe = Join-Path $sandbox 'AI Usage Monitor.exe'
if (!(Test-Path -LiteralPath $exe)) { throw 'Missing packaged application.' }
& node (Join-Path $project 'scripts/verify-icons.mjs') $artifact $exe
if ($LASTEXITCODE -ne 0) { throw 'Installer icon verification failed.' }
$product = Get-Item -LiteralPath $exe
$app = Join-Path $sandbox 'resources/app'
if ($product.VersionInfo.ProductName -ne 'AI Usage Monitor' -or
    !(Test-Path -LiteralPath (Join-Path $app 'dist/en/index.html')) -or
    !(Test-Path -LiteralPath (Join-Path $app 'dist/index.html'))) {
  throw 'Installer branding or locale payload is incomplete.'
}
$result = [ordered]@{
  setupSHA256 = $actual
  productName = $product.VersionInfo.ProductName
  fileVersion = $product.VersionInfo.FileVersion
  signature = (Get-AuthenticodeSignature -LiteralPath $artifact).Status.ToString()
  extractedPayload = $true
  installAndUninstallOnHost = $false
}
Push-Location -LiteralPath $project
try {
  & node scripts/verify-language.mjs $exe $destination
  if ($LASTEXITCODE -ne 0) { throw 'Installer payload language tests failed.' }
} finally { Pop-Location }
$result | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $destination 'installer-results.json') -Encoding utf8
$result | ConvertTo-Json
Remove-GeneratedDirectory -Directory $sandbox -Parent $destination -NamePattern '^payload-[0-9a-f]{32}$'
