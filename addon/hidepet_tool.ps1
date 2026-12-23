# made by DoZ
# LU4 파티창에서 파티원의 펫/소환수 줄을 숨기는 패치 (한글패치와 별개. 한글패치 없이 영문판으로 쓰는 PC 에서도 됨)
#  (인수 없음) 설치: 게임 폴더의 paks 에 파일 3개를 넣고, 바탕화면에 'LU4 소환수 숨기기' 아이콘을 만듦
#  -Run    : 그 아이콘을 눌렀을 때. 런처가 지웠거나 새 판이 올라왔으면 다시 넣은 뒤 런처를 켬 (한글패치는 건드리지 않음)
#  -Remove : 제거. 넣은 파일 3개와 아이콘을 지움. 게임 원본 파일은 바꾸지 않음
param([switch]$Remove, [switch]$Run)
$Ver = '20261224.0025'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch {}
$Raw = 'https://raw.githubusercontent.com/qsejinp/LU4-Tools/main/'
$Data = Join-Path $env:LOCALAPPDATA 'LU4_Tools'
$Inst = Join-Path $Data 'HidePartyPet'                 # 설치된 프로그램 자리(아이콘이 여기 것을 실행)
$Flag = Join-Path $Data 'addon_hidepet.txt'            # 있으면 LU4 한글패치 아이콘으로 켤 때도 같이 넣어 줌
$CfgPath = Join-Path $Data 'hidepet.json'              # 게임 폴더 기억
$IconName = 'LU4 소환수 숨기기'
$Names = @('LU4-HidePartyPet_120_P.pak', 'LU4-HidePartyPet_120_P.ucas', 'LU4-HidePartyPet_120_P.utoc')
function Msg($t, $b = 'OK', $i = 'Information') { $o = New-Object System.Windows.Forms.Form; $o.TopMost = $true; $o.ShowInTaskbar = $false; $o.Opacity = 0; $o.StartPosition = 'CenterScreen'; $o.Show(); try { return [System.Windows.Forms.MessageBox]::Show($o, $t, 'LU4 파티 소환수 숨기기', $b, $i) } finally { $o.Close() } }
function Toast($text) {
  $t = New-Object System.Windows.Forms.Form; $t.FormBorderStyle = 'None'; $t.StartPosition = 'CenterScreen'; $t.TopMost = $true; $t.ShowInTaskbar = $false; $t.BackColor = [System.Drawing.Color]::FromArgb(28, 30, 36); $t.ClientSize = New-Object System.Drawing.Size 380, 84
  $l = New-Object System.Windows.Forms.Label; $l.Dock = 'Fill'; $l.TextAlign = 'MiddleCenter'; $l.ForeColor = [System.Drawing.Color]::White; $l.Font = New-Object System.Drawing.Font '맑은 고딕', 11; $l.Text = $text; $t.Controls.Add($l)
  $tm = New-Object System.Windows.Forms.Timer; $tm.Interval = 2500; $tm.Add_Tick({ $tm.Stop(); $t.Close() }); $tm.Start()
  [System.Windows.Forms.Application]::Run($t)
}
function Get-Text($url) { $wc = New-Object System.Net.WebClient; $wc.Encoding = [System.Text.Encoding]::UTF8; try { return $wc.DownloadString($url + '?t=' + [DateTime]::UtcNow.Ticks) } finally { $wc.Dispose() } }
function Sha256($path) { $s = [System.IO.File]::OpenRead($path); try { $h = [System.Security.Cryptography.SHA256]::Create(); return ([BitConverter]::ToString($h.ComputeHash($s)) -replace '-', '') } finally { $s.Dispose() } }
function Game-Running { return [bool]@(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -match '^(?i)lu4[\w.\-]*$' }).Count }
function Paks-Of($root) { return (Join-Path $root 'lu4\content\paks') }
function Game-Ver($root) { try { $j = Get-Content (Join-Path $root 'UpdateVersion.json') -Raw -Encoding UTF8 | ConvertFrom-Json; return [int]$j.version } catch { return 0 } }   # 런처가 적어 두는 게임 판
function Valid-Root($root) { return ($root -and (Test-Path (Paks-Of $root))) }
function Root-From($p) {
  if (-not $p) { return $null }
  $d = $p
  for ($i = 0; $i -lt 6 -and $d; $i++) { if (Valid-Root $d) { return $d }; $d = Split-Path $d -Parent }
  $c = Join-Path $p 'Liberta Ultimata 4'; if (Valid-Root $c) { return $c }
  return $null
}
function Find-Game {
  $found = $null
  # 1) 켜져 있는 런처의 위치
  try { foreach ($p in @(Get-Process -Name 'EGlobalLauncher' -ErrorAction SilentlyContinue)) { $r = Root-From (Split-Path $p.Path -Parent); if ($r) { $found = $r; break } } } catch {}
  # 2) 바탕화면/시작 메뉴 바로가기
  if (-not $found) {
    try {
      $sh = New-Object -ComObject WScript.Shell
      foreach ($d in @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('CommonDesktopDirectory'), [Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('CommonPrograms'))) {
        if (-not $d -or -not (Test-Path $d)) { continue }
        foreach ($l in @(Get-ChildItem $d -Filter *.lnk -Recurse -ErrorAction SilentlyContinue)) {
          try { $t = $sh.CreateShortcut($l.FullName).TargetPath; if ($t -match 'EGlobalLauncher|lu4') { $r = Root-From (Split-Path $t -Parent); if ($r) { $found = $r; break } } } catch {}
        }
        if ($found) { break }
      }
    } catch {}
  }
  # 3) 드라이브마다 흔한 위치
  if (-not $found) {
    foreach ($dr in @([System.IO.DriveInfo]::GetDrives() | Where-Object { $_.DriveType -eq 'Fixed' -and $_.IsReady })) {
      $cands = @((Join-Path $dr.Name 'EGlobalLauncher'), (Join-Path $dr.Name 'Liberta Ultimata 4'))
      try { foreach ($t in @(Get-ChildItem $dr.Name -Directory -ErrorAction SilentlyContinue)) { $cands += (Join-Path $t.FullName 'EGlobalLauncher'); $cands += (Join-Path $t.FullName 'Liberta Ultimata 4') } } catch {}
      foreach ($c in $cands) { if (Test-Path $c) { $r = Root-From $c; if ($r) { $found = $r; break } } }
      if ($found) { break }
    }
  }
  # 4) 직접 고르기
  if (-not $found) {
    Msg "게임 폴더를 자동으로 찾지 못했어요.`n`n다음 창에서 게임이 설치된 폴더(EGlobalLauncher 폴더)를 골라 주세요." | Out-Null
    while (-not $found) {
      $fb = New-Object System.Windows.Forms.FolderBrowserDialog; $fb.Description = 'LU4 게임이 설치된 폴더(EGlobalLauncher)를 골라 주세요'; $fb.ShowNewFolderButton = $false
      if ($fb.ShowDialog() -ne 'OK') { return $null }
      $found = Root-From $fb.SelectedPath
      if (-not $found) { if ((Msg "이 폴더에서 게임을 찾지 못했어요. 다시 고를까요?" 'YesNo' 'Warning') -ne 'Yes') { return $null } }
    }
  }
  return $found
}
# 파일 3개를 게임 폴더에 맞춰 넣음: 인터넷의 목록(addon/manifest.txt)과 다르면 받아서 바꿈. 인터넷이 안 되면 이 폴더에 든 파일로. 돌려주는 값: 넣은 파일 수
function Sync-Files($root) {
  $pk = Paks-Of $root; $want = @(); $gv = Game-Ver $root
  try {
    foreach ($ln in ((Get-Text ($Raw + 'addon/manifest.txt')) -split "`n")) {
      if ($ln.Trim() -match '^file=hidepet\|(LU4-HidePartyPet[A-Za-z0-9_\-]*\.(?:pak|ucas|utoc))\|(\d+)\|([0-9A-Fa-f]{64})$') { $want += @{ name = $Matches[1]; size = [int64]$Matches[2]; sha = $Matches[3].ToUpper() } }
      # gfile 줄(gameGuard): 게임 판이 같을 때만 넣음. 다르면 목록에서 빠져서 아래 정리에서 지워짐 (게임 공통 설계도를 덮는 파일이라 판이 바뀌면 위험)
      elseif ($ln.Trim() -match '^gfile=hidepet\|(\d+)\|(LU4-HidePartyPet[A-Za-z0-9_\-]*\.(?:pak|ucas|utoc))\|(\d+)\|([0-9A-Fa-f]{64})$') { if ($gv -gt 0 -and $gv -eq [int]$Matches[1]) { $want += @{ name = $Matches[2]; size = [int64]$Matches[3]; sha = $Matches[4].ToUpper() } } }
    }
  } catch {}
  $put = 0
  if ($want.Count) {
    $ac = Join-Path (Join-Path $Data 'patch_cache') 'addon'; if (-not (Test-Path $ac)) { New-Item -ItemType Directory -Path $ac -Force | Out-Null }
    foreach ($f in $want) {
      $to = Join-Path $pk $f.name
      if ((Test-Path $to) -and (Get-Item $to).Length -eq $f.size -and (Sha256 $to) -eq $f.sha) { continue }
      $src = $null
      foreach ($c in @((Join-Path $PSScriptRoot $f.name), (Join-Path $ac $f.name))) { if ((Test-Path $c) -and (Get-Item $c).Length -eq $f.size -and (Sha256 $c) -eq $f.sha) { $src = $c; break } }
      if (-not $src) {
        $src = Join-Path $ac $f.name
        $wc = New-Object System.Net.WebClient; try { $wc.DownloadFile([Uri]($Raw + 'addon/' + $f.name), $src) } finally { $wc.Dispose() }
        if ((Get-Item $src).Length -ne $f.size -or (Sha256 $src) -ne $f.sha) { Remove-Item $src -Force; throw ('받은 파일이 올바르지 않아요: ' + $f.name) }
      }
      Copy-Item $src $to -Force; $put++
    }
    # 이름이 바뀐 예전 판 파일 정리
    foreach ($old in @(Get-ChildItem $pk -Filter 'LU4-HidePartyPet*' -File -ErrorAction SilentlyContinue | Where-Object { (@($want | ForEach-Object { $_.name })) -notcontains $_.Name })) { Remove-Item $old.FullName -Force }
  } else {
    # 인터넷이 안 될 때: 이 폴더에 든 파일로
    foreach ($n in $Names) { $src = Join-Path $PSScriptRoot $n; $to = Join-Path $pk $n; if (-not (Test-Path $src)) { if (Test-Path $to) { continue }; throw ('파일이 없어요: ' + $n + ' (압축을 모두 풀고 실행해 주세요)') }; if (-not (Test-Path $to) -or (Get-Item $to).Length -ne (Get-Item $src).Length) { Copy-Item $src $to -Force; $put++ } }
  }
  return $put
}
# 프로그램 새 판 확인(아이콘으로 켤 때): 저장소의 addon/hidepet_tool.ps1 로 바꾸고 다시 실행
function Self-Update {
  try {
    $rv = (Get-Text ($Raw + 'addon/hidepet_tool_version.txt')).Trim().TrimStart([char]0xFEFF)
    if ($rv -notmatch '^\d{8}\.\d{4}$' -or $rv -le $Ver) { return }
    $new = (Get-Text ($Raw + 'addon/hidepet_tool.ps1')).TrimStart([char]0xFEFF)
    if ($new.Length -lt 3000 -or $new -notmatch 'made by DoZ' -or $new -notmatch [regex]::Escape($rv)) { return }
    [System.IO.File]::WriteAllText($PSCommandPath, $new, (New-Object System.Text.UTF8Encoding $true))
    Start-Process powershell -WindowStyle Hidden -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-STA', '-WindowStyle', 'Hidden', '-File', ('"' + $PSCommandPath + '"'), '-Run')
    [Environment]::Exit(0)
  } catch {}
}
function Saved-Root { try { $r = [string](Get-Content $CfgPath -Raw -Encoding UTF8 | ConvertFrom-Json).game; if (Valid-Root $r) { return $r } } catch {}; return $null }
function Desk-Links { $o = @(); foreach ($d in @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('Programs'))) { if ($d) { $o += (Join-Path $d ($IconName + '.lnk')) } }; return $o }
try {
  if ($Run) {
    Self-Update
    $root = Saved-Root; if (-not $root) { $root = Find-Game }; if (-not $root) { exit }
    $note = ''
    if (Game-Running) { $note = '게임이 켜져 있어서 그대로 뒀어요.' }
    else { try { $n = Sync-Files $root; $note = $(if ($n) { '소환수 숨기기를 다시 넣었어요.' } else { '소환수 숨기기가 들어 있어요.' }) } catch { $note = '소환수 숨기기를 넣지 못했어요: ' + $_.Exception.Message } }
    $lch = Join-Path (Split-Path $root -Parent) 'EGlobalLauncher.exe'; $started = $false
    if (-not (Game-Running) -and -not @(Get-Process -Name 'EGlobalLauncher' -ErrorAction SilentlyContinue).Count -and (Test-Path $lch)) { Start-Process -FilePath $lch -WorkingDirectory (Split-Path $lch -Parent); $started = $true }
    Toast ($note + $(if ($started) { "`n게임 런처를 켜요." } else { '' })); exit
  }
  if (Game-Running) { Msg '게임이 켜져 있어요. 게임을 모두 끄고 다시 실행해 주세요.' 'OK' 'Warning' | Out-Null; exit }
  $root = Find-Game; if (-not $root) { exit }
  $pk = Paks-Of $root
  if ($Remove) {
    try { if (Test-Path $Flag) { Remove-Item $Flag -Force } } catch {}
    $n = 0; foreach ($f in @(Get-ChildItem $pk -Filter 'LU4-HidePartyPet*' -File -ErrorAction SilentlyContinue)) { Remove-Item $f.FullName -Force; $n++ }
    foreach ($l in (Desk-Links)) { try { if (Test-Path $l) { Remove-Item $l -Force } } catch {} }
    try { if (Test-Path $CfgPath) { Remove-Item $CfgPath -Force } } catch {}
    try { if ((Test-Path $Inst) -and ($PSScriptRoot -ne $Inst)) { Remove-Item $Inst -Recurse -Force } } catch {}
    Msg $(if ($n) { "제거했어요. 파티창에 펫/소환수 줄이 다시 보여요.`n바탕화면의 '$IconName' 아이콘도 지웠어요.`n`n게임 폴더: $root" } else { "설치되어 있지 않아요.`n`n게임 폴더: $root" }) | Out-Null; exit
  }
  # ---- 설치 ----
  [void](Sync-Files $root)
  if (-not (Test-Path $Data)) { New-Item -ItemType Directory -Path $Data -Force | Out-Null }
  Set-Content -Path $Flag -Value 'on' -Encoding ASCII
  @{ game = $root } | ConvertTo-Json | Set-Content -Path $CfgPath -Encoding UTF8
  # 프로그램을 내 PC 에 두고(압축 푼 폴더를 지워도 되게) 바탕화면 아이콘을 만듦
  if ($PSScriptRoot -ne $Inst) {
    if (-not (Test-Path $Inst)) { New-Item -ItemType Directory -Path $Inst -Force | Out-Null }
    Copy-Item $PSCommandPath (Join-Path $Inst 'tool.ps1') -Force
    foreach ($n in $Names) { $src = Join-Path $PSScriptRoot $n; if (Test-Path $src) { Copy-Item $src (Join-Path $Inst $n) -Force } }
  }
  $vbs = Join-Path $Inst 'run.vbs'
  [System.IO.File]::WriteAllText($vbs, ('CreateObject("WScript.Shell").Run "powershell -NoProfile -ExecutionPolicy Bypass -STA -WindowStyle Hidden -File ""' + (Join-Path $Inst 'tool.ps1') + '"" -Run", 0, False' + "`r`n"), [System.Text.Encoding]::Unicode)
  $sh = New-Object -ComObject WScript.Shell; $lch = Join-Path (Split-Path $root -Parent) 'EGlobalLauncher.exe'
  foreach ($lp in (Desk-Links)) { try { $l = $sh.CreateShortcut($lp); $l.TargetPath = (Join-Path $env:WINDIR 'System32\wscript.exe'); $l.Arguments = '"' + $vbs + '"'; $l.WorkingDirectory = $Inst; if (Test-Path $lch) { $l.IconLocation = $lch + ',0' }; $l.Description = 'LU4 소환수 숨기기를 확인하고 게임 런처를 켭니다'; $l.Save() } catch {} }
  Msg "설치했어요. 게임을 켜면 파티창에 파티원의 펫/소환수 줄이 안 보여요.`n`n바탕화면에 '$IconName' 아이콘을 만들었어요.`n앞으로 이 아이콘으로 게임을 켜면, 점검·업데이트로 파일이 지워져도 자동으로 다시 넣고 새 판도 알아서 받아요.`n(한글패치를 쓰는 PC 는 'LU4 한글패치' 아이콘으로 켜도 같이 넣어 줘요)`n`n그만 쓰려면 '2_제거.bat'을 실행하세요. 파티창이 이상하게 보일 때도 제거하면 원래대로 돌아가요.`n`n게임 폴더: $root" | Out-Null
} catch { Msg ('실패: ' + $_.Exception.Message) 'OK' 'Error' | Out-Null }
