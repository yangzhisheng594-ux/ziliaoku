$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$repoRoot = Split-Path -Parent $PSScriptRoot
$sourcePath = Join-Path $repoRoot 'public\app-icon.png'
$foregroundPath = Join-Path $repoRoot 'src-tauri\icons\android-foreground-fit.png'
$backgroundPath = Join-Path $repoRoot 'src-tauri\icons\android-background-fit.png'
$iconRoots = @(
  (Join-Path $repoRoot 'src-tauri\icons\android'),
  (Join-Path $repoRoot 'src-tauri\gen\android\app\src\main\res')
)
$densities = @{
  'mipmap-mdpi' = 48
  'mipmap-hdpi' = 72
  'mipmap-xhdpi' = 96
  'mipmap-xxhdpi' = 144
  'mipmap-xxxhdpi' = 192
}

$source = [System.Drawing.Image]::FromFile($sourcePath)
$foregroundCanvas = [System.Drawing.Bitmap]::new(512, 512, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
$foregroundGraphics = [System.Drawing.Graphics]::FromImage($foregroundCanvas)
try {
  $foregroundGraphics.Clear([System.Drawing.Color]::Transparent)
  $foregroundGraphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $foregroundGraphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $fitSize = [int](512 * 0.72)
  $fitOffset = [int]((512 - $fitSize) / 2)
  $foregroundGraphics.DrawImage($source, $fitOffset, $fitOffset, $fitSize, $fitSize)
  $foregroundCanvas.Save($foregroundPath, [System.Drawing.Imaging.ImageFormat]::Png)
}
finally {
  $foregroundGraphics.Dispose()
  $foregroundCanvas.Dispose()
  $source.Dispose()
}

$foreground = [System.Drawing.Image]::FromFile($foregroundPath)
$background = [System.Drawing.Image]::FromFile($backgroundPath)
try {
  foreach ($root in $iconRoots) {
    foreach ($density in $densities.Keys) {
      $directory = Join-Path $root $density
      New-Item -ItemType Directory -Path $directory -Force | Out-Null
      $size = $densities[$density]
      $bitmap = [System.Drawing.Bitmap]::new($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
      $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
      try {
        $graphics.Clear([System.Drawing.Color]::Transparent)
        $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
        $graphics.DrawImage($background, 0, 0, $size, $size)
        $graphics.DrawImage($foreground, 0, 0, $size, $size)
        foreach ($name in @('ic_launcher.png', 'ic_launcher_round.png')) {
          $bitmap.Save((Join-Path $directory $name), [System.Drawing.Imaging.ImageFormat]::Png)
        }
      }
      finally {
        $graphics.Dispose()
        $bitmap.Dispose()
      }

      $adaptiveSize = [int]($size * 2.25)
      foreach ($asset in @(
        @{ Name = 'ic_launcher_background.png'; Image = $background },
        @{ Name = 'ic_launcher_foreground.png'; Image = $foreground }
      )) {
        $adaptiveBitmap = [System.Drawing.Bitmap]::new($adaptiveSize, $adaptiveSize, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
        $adaptiveGraphics = [System.Drawing.Graphics]::FromImage($adaptiveBitmap)
        try {
          $adaptiveGraphics.Clear([System.Drawing.Color]::Transparent)
          $adaptiveGraphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
          $adaptiveGraphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
          if ($asset.Name -eq 'ic_launcher_foreground.png') {
            # Android masks the central 72dp of the 108dp adaptive layer.
            # Keep the complete artwork inside its 66dp safe circle.
            $drawSize = [int]($adaptiveSize * 0.70)
            $inset = [int](($adaptiveSize - $drawSize) / 2)
            $adaptiveGraphics.DrawImage($asset.Image, $inset, $inset, $drawSize, $drawSize)
          } else {
            $adaptiveGraphics.Clear([System.Drawing.Color]::White)
          }
          $adaptiveBitmap.Save((Join-Path $directory $asset.Name), [System.Drawing.Imaging.ImageFormat]::Png)
        }
        finally {
          $adaptiveGraphics.Dispose()
          $adaptiveBitmap.Dispose()
        }
      }
    }
  }
}
finally {
  $foreground.Dispose()
  $background.Dispose()
}
