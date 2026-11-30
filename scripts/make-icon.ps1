param([string]$OutputDirectory = (Join-Path $PSScriptRoot '../desktop/icons'))
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$output = (New-Item -ItemType Directory -Force $OutputDirectory).FullName
function Color([string]$hex) { [System.Drawing.ColorTranslator]::FromHtml($hex) }
function RoundedPath([single]$x, [single]$y, [single]$width, [single]$radius) {
  $path = [System.Drawing.Drawing2D.GraphicsPath]::new()
  $d = $radius * 2
  $path.AddArc($x, $y, $d, $d, 180, 90)
  $path.AddArc($x + $width - $d, $y, $d, $d, 270, 90)
  $path.AddArc($x + $width - $d, $y + $width - $d, $d, $d, 0, 90)
  $path.AddArc($x, $y + $width - $d, $d, $d, 90, 90)
  $path.CloseFigure()
  return $path
}
function Stroke([string]$hex,[single]$width) {
  $pen = [System.Drawing.Pen]::new((Color $hex), $width)
  $pen.StartCap = $pen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
  $pen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
  return $pen
}
$art = [System.Drawing.Bitmap]::new(1024,1024)
$graphics = [System.Drawing.Graphics]::FromImage($art)
$graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$graphics.ScaleTransform(4,4)
$tile = RoundedPath 12 12 232 55
$brush = [System.Drawing.Drawing2D.LinearGradientBrush]::new(
  [System.Drawing.PointF]::new(20,15), [System.Drawing.PointF]::new(229,243),
  (Color '#34226A'), (Color '#12122C'))
$graphics.FillPath($brush,$tile)
$rim = Stroke '#7857C3' 3
$graphics.DrawPath($rim,$tile)
$grid = Stroke '#51407C' 5
$graphics.DrawLine($grid,55,190,199,190)
$graphics.DrawLine($grid,55,190,55,70)
$signal = Stroke '#C5ADFF' 15
$points = [System.Drawing.PointF[]]@(
  [System.Drawing.PointF]::new(56,147),[System.Drawing.PointF]::new(88,147),
  [System.Drawing.PointF]::new(113,104),[System.Drawing.PointF]::new(139,160),
  [System.Drawing.PointF]::new(173,89),[System.Drawing.PointF]::new(199,89)
)
$graphics.DrawLines($signal,$points)
$dot = [System.Drawing.SolidBrush]::new((Color '#52E3CF'))
$graphics.FillEllipse($dot,188,78,22,22)
foreach($item in @($dot,$signal,$grid,$rim,$brush,$tile,$graphics)) {$item.Dispose()}

$frames = foreach($size in @(16,20,24,32,40,48,64,128,256)){
  $image = [System.Drawing.Bitmap]::new($size,$size)
  $target = [System.Drawing.Graphics]::FromImage($image)
  $target.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $target.DrawImage($art,0,0,$size,$size)
  $stream = [System.IO.MemoryStream]::new()
  $image.Save($stream,[System.Drawing.Imaging.ImageFormat]::Png)
  $bytes = $stream.ToArray()
  if($size -eq 256){[System.IO.File]::WriteAllBytes((Join-Path $output 'app.png'),$bytes)}
  [pscustomobject]@{Size=$size; Bytes=$bytes}
  foreach($item in @($stream,$target,$image)) {$item.Dispose()}
}
$art.Dispose()
$ico = [System.IO.BinaryWriter]::new([System.IO.File]::Create((Join-Path $output 'app.ico')))
try {
  $ico.Write([uint16]0)
  $ico.Write([uint16]1)
  $ico.Write([uint16]$frames.Count)
  $offset = 6 + $frames.Count * 16
  foreach($frame in $frames){
    $size = [byte]($frame.Size % 256)
    $ico.Write($size)
    $ico.Write($size)
    $ico.Write([uint16]0)
    $ico.Write([uint16]1)
    $ico.Write([uint16]32)
    $ico.Write([uint32]$frame.Bytes.Length)
    $ico.Write([uint32]$offset)
    $offset += $frame.Bytes.Length
  }
  foreach($frame in $frames){$ico.Write([byte[]]$frame.Bytes)}
} finally {$ico.Dispose()}
