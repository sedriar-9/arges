# relaybot. profile helper (Windows).
# Chrome starts this when the extension asks to open a mail. It finds the Chrome
# profile that is signed in to the student's Gmail and opens the link there.
# It only reads Chrome's profile list; it never reads mail, cookies or passwords.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$stdin = [Console]::OpenStandardInput()
$stdout = [Console]::OpenStandardOutput()

function Read-Message {
  $head = New-Object byte[] 4
  $got = 0
  while ($got -lt 4) {
    $n = $stdin.Read($head, $got, 4 - $got)
    if ($n -le 0) { return $null }
    $got += $n
  }
  $len = [BitConverter]::ToInt32($head, 0)
  $buf = New-Object byte[] $len
  $got = 0
  while ($got -lt $len) {
    $n = $stdin.Read($buf, $got, $len - $got)
    if ($n -le 0) { break }
    $got += $n
  }
  return ([Text.Encoding]::UTF8.GetString($buf, 0, $got) | ConvertFrom-Json)
}

function Send-Message($obj) {
  $text = $obj | ConvertTo-Json -Depth 6 -Compress
  $bytes = [Text.Encoding]::UTF8.GetBytes($text)
  $stdout.Write([BitConverter]::GetBytes([int32]$bytes.Length), 0, 4)
  $stdout.Write($bytes, 0, $bytes.Length)
  $stdout.Flush()
}

function Get-UserDataDir {
  if ($env:RELAYBOT_CHROME_DIR) { return $env:RELAYBOT_CHROME_DIR }
  return (Join-Path $env:LOCALAPPDATA 'Google\Chrome\User Data')
}

# Emails listed in a profile's Preferences "account_info" (every Google account
# signed in on the web in that profile). Scanned as text because the file can
# be large.
function Get-AccountEmails($prefsPath) {
  $found = @()
  if (-not (Test-Path -LiteralPath $prefsPath)) { return $found }
  $text = [IO.File]::ReadAllText($prefsPath)
  $at = $text.IndexOf('"account_info"')
  if ($at -lt 0) { return $found }
  $start = $text.IndexOf('[', $at)
  if ($start -lt 0) { return $found }
  $depth = 0; $end = -1; $inStr = $false
  for ($i = $start; $i -lt $text.Length; $i++) {
    $c = $text[$i]
    if ($inStr) {
      if ($c -eq '\') { $i++ } elseif ($c -eq '"') { $inStr = $false }
      continue
    }
    if ($c -eq '"') { $inStr = $true }
    elseif ($c -eq '[') { $depth++ }
    elseif ($c -eq ']') { $depth--; if ($depth -eq 0) { $end = $i; break } }
  }
  if ($end -lt 0) { return $found }
  $block = $text.Substring($start, $end - $start + 1)
  foreach ($m in [regex]::Matches($block, '"email"\s*:\s*"([^"]+)"')) { $found += $m.Groups[1].Value.ToLower() }
  return $found
}

function Get-Profiles {
  $dir = Get-UserDataDir
  $statePath = Join-Path $dir 'Local State'
  if (-not (Test-Path -LiteralPath $statePath)) { throw "Couldn't find Chrome's profiles in $dir" }
  $state = [IO.File]::ReadAllText($statePath) | ConvertFrom-Json
  $out = @()
  foreach ($prop in $state.profile.info_cache.PSObject.Properties) {
    $emails = @()
    if ($prop.Value.user_name) { $emails += ([string]$prop.Value.user_name).ToLower() }
    $emails += Get-AccountEmails (Join-Path (Join-Path $dir $prop.Name) 'Preferences')
    $name = if ($prop.Value.name) { [string]$prop.Value.name } else { $prop.Name }
    $out += [pscustomobject]@{ dir = $prop.Name; name = $name; emails = @($emails | Sort-Object -Unique) }
  }
  return $out
}

function Get-ChromePath {
  foreach ($key in @('HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe',
                     'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe')) {
    try { $p = (Get-ItemProperty -LiteralPath $key -ErrorAction Stop).'(default)'; if ($p -and (Test-Path -LiteralPath $p)) { return $p } } catch {}
  }
  foreach ($p in @("$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
                   "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
                   "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe")) {
    if (Test-Path -LiteralPath $p) { return $p }
  }
  throw "Couldn't find chrome.exe"
}

try {
  $msg = Read-Message
  if ($null -eq $msg) { exit 0 }
  switch ($msg.action) {
    'profiles' { Send-Message @{ ok = $true; profiles = @(Get-Profiles) } }
    'ping'     { Send-Message @{ ok = $true } }
    'open' {
      $email = ([string]$msg.email).ToLower()
      $url = [string]$msg.url
      if ($url -notmatch '^https://mail\.google\.com/[^\s"''<>]*$') { throw 'Only Gmail links can be opened' }
      $match = @(Get-Profiles) | Where-Object { $_.emails -contains $email } | Select-Object -First 1
      if (-not $match) { Send-Message @{ ok = $false; error = "No Chrome profile is signed in to $email" }; break }
      if ($match.dir -notmatch '^[\w .-]+$') { throw 'Unexpected profile folder' }
      Start-Process -FilePath (Get-ChromePath) -ArgumentList ('--profile-directory="' + $match.dir + '" "' + $url + '"')
      Send-Message @{ ok = $true; profile = $match.name }
    }
    default { throw 'Unknown action' }
  }
} catch {
  Send-Message @{ ok = $false; error = $_.Exception.Message }
}
