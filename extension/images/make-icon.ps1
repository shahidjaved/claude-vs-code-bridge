# Renders extension/images/icon.png (256x256): a suspension bridge linking two endpoints over a
# code glyph, on a dark rounded tile. Re-run after editing: pwsh extension/images/make-icon.ps1
Add-Type -AssemblyName System.Drawing
$size = 256
$bmp = New-Object System.Drawing.Bitmap $size, $size
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
$g.Clear([System.Drawing.Color]::Transparent)

function Color($hex, $alpha = 255) {
  $c = [System.Drawing.ColorTranslator]::FromHtml($hex)
  [System.Drawing.Color]::FromArgb($alpha, $c.R, $c.G, $c.B)
}

# Rounded tile with a vertical gradient.
$r = 52
$path = New-Object System.Drawing.Drawing2D.GraphicsPath
$path.AddArc(0, 0, $r * 2, $r * 2, 180, 90)
$path.AddArc($size - $r * 2 - 1, 0, $r * 2, $r * 2, 270, 90)
$path.AddArc($size - $r * 2 - 1, $size - $r * 2 - 1, $r * 2, $r * 2, 0, 90)
$path.AddArc(0, $size - $r * 2 - 1, $r * 2, $r * 2, 90, 90)
$path.CloseFigure()
$tile = New-Object System.Drawing.Drawing2D.LinearGradientBrush (New-Object System.Drawing.Point 0, 0), (New-Object System.Drawing.Point 0, $size), (Color '#1E293B'), (Color '#0B1120')
$g.FillPath($tile, $path)

$deckY = 158
$left = 46; $right = 210; $peakY = 62

# Suspension cables: verticals from the arch down to the deck.
$cable = New-Object System.Drawing.Pen (Color '#7DD3FC' 150), 3
for ($x = $left + 22; $x -le $right - 22; $x += 20) {
  $t = ($x - $left) / ($right - $left)
  $archY = $deckY - 4 * ($deckY - $peakY) * $t * (1 - $t)
  $g.DrawLine($cable, [single]$x, [single]($archY + 4), [single]$x, [single]($deckY - 4))
}

# Main arch (quadratic curve approximated by a Bezier) with a sky-to-amber gradient.
$archBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush (New-Object System.Drawing.Point $left, 0), (New-Object System.Drawing.Point $right, 0), (Color '#38BDF8'), (Color '#F59E0B')
$arch = New-Object System.Drawing.Pen $archBrush, 13
$arch.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
$arch.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
$cy = $deckY - 2 * ($deckY - $peakY)
$g.DrawBezier($arch, [single]$left, [single]$deckY, [single]($left + ($right - $left) / 3), [single]($deckY + 2 * ($cy - $deckY) / 3), [single]($right - ($right - $left) / 3), [single]($deckY + 2 * ($cy - $deckY) / 3), [single]$right, [single]$deckY)

# Deck.
$deck = New-Object System.Drawing.Pen (Color '#E2E8F0'), 10
$deck.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
$deck.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
$g.DrawLine($deck, 30, $deckY, 226, $deckY)

# Endpoints: the two sides being connected.
$g.FillEllipse((New-Object System.Drawing.SolidBrush (Color '#38BDF8')), $left - 15, $deckY - 15, 30, 30)
$g.FillEllipse((New-Object System.Drawing.SolidBrush (Color '#F59E0B')), $right - 15, $deckY - 15, 30, 30)
$g.FillEllipse((New-Object System.Drawing.SolidBrush (Color '#0B1120')), $left - 6, $deckY - 6, 12, 12)
$g.FillEllipse((New-Object System.Drawing.SolidBrush (Color '#0B1120')), $right - 6, $deckY - 6, 12, 12)

# Code glyph under the deck.
$font = New-Object System.Drawing.Font 'Consolas', 34, ([System.Drawing.FontStyle]::Bold), ([System.Drawing.GraphicsUnit]::Pixel)
$fmt = New-Object System.Drawing.StringFormat
$fmt.Alignment = [System.Drawing.StringAlignment]::Center
$g.DrawString('</>', $font, (New-Object System.Drawing.SolidBrush (Color '#94A3B8')), (New-Object System.Drawing.RectangleF 0, 182, $size, 50), $fmt)

$out = Join-Path $PSScriptRoot 'icon.png'
$bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()
"wrote $out"
