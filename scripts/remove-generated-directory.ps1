function Remove-GeneratedDirectory {
  param([string]$Directory, [string]$Parent, [string]$NamePattern)
  $parentPath = (Resolve-Path -LiteralPath $Parent -ErrorAction Stop).Path
  $target = Get-Item -LiteralPath $Directory -Force -ErrorAction Stop
  $resolved = (Resolve-Path -LiteralPath $target.FullName -ErrorAction Stop).Path
  if (!$target.PSIsContainer -or $resolved -ne $target.FullName -or
      (Split-Path -Parent $resolved) -ne $parentPath -or $target.Name -notmatch $NamePattern -or
      ((Get-Item -LiteralPath $parentPath -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) -or
      ($target.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw "Unexpected generated directory $Directory"
  }
  if (Get-ChildItem -LiteralPath $resolved -Force -Recurse | Where-Object {$_.Attributes -band [IO.FileAttributes]::ReparsePoint} | Select-Object -First 1) {
    throw "Reparse point in generated directory $Directory"
  }
  Remove-Item -LiteralPath $resolved -Recurse -Force -ErrorAction Stop
}
