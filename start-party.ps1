# Starts the game. Leave this window open all night.
#
#   Online (PC at home, party somewhere else):  double-click start-party.cmd
#     The game is reachable from anywhere through a Cloudflare quick tunnel
#     (free, no account). The address is new every time the tunnel starts.
#
#   Local (laptop at the party, same Wi-Fi as the guests):  double-click start-local.cmd
#     No tunnel: phones connect straight to the laptop over the Wi-Fi.
#
# Either way it prints the links and saves them to party-links.txt:
#   TV:       .../host    the shared screen
#   Phone:    .../admin   the game master's controls (needs the admin PIN)
#   Players:  ...         also shown as a QR code on the TV
#
# If the tunnel drops, it is started again right away and the game keeps
# running, so nobody loses their points. Only the address changes: open the new
# links from party-links.txt (or this window) and let the players scan the QR again.

param([switch]$Local)

$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$Port = if ($env:PORT) { [int]$env:PORT } else { 3000 } # the server reads PORT too
$LinksFile = Join-Path $PSScriptRoot 'party-links.txt'

function Write-Banner([string[]]$Lines) {
  Write-Host ''
  Write-Host ('=' * 64) -ForegroundColor Yellow
  foreach ($l in $Lines) { Write-Host "  $l" -ForegroundColor Yellow }
  Write-Host ('=' * 64) -ForegroundColor Yellow
  Write-Host ''
}

function Show-Links([string]$Url, [string]$TvUrl, [string]$Note) {
  $links = @(
    "TV (shared screen):   $TvUrl",
    "Your phone (control): $Url/admin",
    "Admin PIN:            $(Get-AdminPin)",
    "Players:              $Url   (QR code on the TV)"
  )
  Set-Content -Path $LinksFile -Value (@("Updated $(Get-Date -Format 'HH:mm:ss')") + $links)
  Write-Banner (@($Note, '') + $links + @('', 'Saved to party-links.txt. Press Ctrl+C to stop.'))
}

function Get-AdminPin {
  if ($env:ADMIN_PIN) { return $env:ADMIN_PIN }
  return (Get-Content (Join-Path $PSScriptRoot 'admin-pin.txt') -ErrorAction SilentlyContinue | Select-Object -First 1)
}

# Starts the game server and waits until it answers. Scores live in its memory,
# so it is only ever started again if it has stopped.
function Test-GameServer {
  try {
    Invoke-WebRequest "http://127.0.0.1:$Port/api/join-info" -UseBasicParsing -TimeoutSec 2 | Out-Null
    return $true
  } catch { return $false }
}

function Start-GameServer {
  if (Test-GameServer) {
    throw "Something is already running on port $Port. Close the other game window first."
  }
  $proc = Start-Process node -ArgumentList 'server.js' -WorkingDirectory $PSScriptRoot -NoNewWindow -PassThru
  for ($i = 0; $i -lt 30 -and -not $proc.HasExited; $i++) {
    Start-Sleep -Milliseconds 500
    if (Test-GameServer) { return $proc }
  }
  if (-not $proc.HasExited) { Stop-Process -Id $proc.Id -Force }
  throw "The game server did not start on port $Port."
}

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Host 'Node.js is not installed. Get it from https://nodejs.org and run this again.' -ForegroundColor Red
  exit 1
}
# A window opened before cloudflared was installed doesn't have it on its PATH yet:
# look in the install folders too.
if (-not (Get-Command cloudflared -ErrorAction SilentlyContinue)) {
  $dir = @("$env:ProgramFiles\cloudflared", "${env:ProgramFiles(x86)}\cloudflared") |
    Where-Object { Test-Path (Join-Path $_ 'cloudflared.exe') } | Select-Object -First 1
  if ($dir) { $env:Path = "$dir;$env:Path" }
}
if (-not $Local -and -not (Get-Command cloudflared -ErrorAction SilentlyContinue)) {
  Write-Host 'cloudflared is not installed. Install it with:' -ForegroundColor Red
  Write-Host '  winget install --id Cloudflare.cloudflared'
  Write-Host 'then open a NEW window and run this again. (Or use start-local.cmd on the party Wi-Fi.)'
  exit 1
}
if (-not (Test-Path (Join-Path $PSScriptRoot 'node_modules'))) {
  Write-Host 'Installing packages (first time only)...'
  & npm install --no-fund --no-audit
}

# Keep the PC from going to sleep while this window is open.
Add-Type -Namespace Party -Name Power -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint esFlags);'
[void][Party.Power]::SetThreadExecutionState([uint32]'0x80000001') # ES_CONTINUOUS | ES_SYSTEM_REQUIRED

$server = $null
try {
  $server = Start-GameServer

  if ($Local) {
    # The server picks the Wi-Fi address it can be reached on (also used for the QR code).
    $url = ((Invoke-WebRequest "http://127.0.0.1:$Port/api/join-info" -UseBasicParsing).Content | ConvertFrom-Json).url
    Show-Links $url "http://localhost:$Port/host  (on this laptop)" 'The game is running on this laptop. Keep this window open.'
    Write-Host 'Phones must be on the same Wi-Fi as this laptop. If Windows asks about the firewall'
    Write-Host 'for Node.js, allow it (also on public networks if the party Wi-Fi is "public").'
    Write-Host 'Phones still cannot connect? Guest Wi-Fi often blocks devices from seeing each other:'
    Write-Host 'then run start-party.cmd instead, which goes through the internet.'
    Write-Host ''
    while ($true) {
      if ($server.HasExited) {
        Write-Host 'The game server stopped. Starting it again (scores are reset)...' -ForegroundColor Red
        $server = Start-GameServer
      }
      Start-Sleep -Seconds 2
    }
  }

  # Online: keep a tunnel open. When it drops, open a new one; the game keeps running.
  $attempt = 0
  while ($true) {
    $attempt += 1
    if ($server.HasExited) {
      Write-Host 'The game server stopped. Starting it again (scores are reset)...' -ForegroundColor Red
      $server = Start-GameServer
    }
    Write-Host $(if ($attempt -eq 1) { 'Opening the tunnel...' } else { 'Opening a new tunnel...' })
    $note = if ($attempt -eq 1) { 'The game is online. Keep this window open.' }
            else { 'NEW ADDRESS: the tunnel was restarted. Open the new links; the game and scores are unchanged.' }

    # cloudflared logs to stderr; only the address (and real errors) are shown.
    $ErrorActionPreference = 'Continue'
    $shown = $false
    & cloudflared tunnel --no-autoupdate --url "http://127.0.0.1:$Port" 2>&1 | ForEach-Object {
      $line = "$_"
      if (-not $shown -and $line -match 'https://[a-z0-9-]+\.trycloudflare\.com') {
        $shown = $true
        Show-Links $Matches[0] "$($Matches[0])/host" $note
      } elseif ($line -match ' ERR ') {
        Write-Host $line -ForegroundColor DarkGray
      }
    }
    $ErrorActionPreference = 'Stop'

    Write-Host "The tunnel stopped. Trying again in 5 seconds... (Ctrl+C to quit)" -ForegroundColor Red
    Start-Sleep -Seconds 5
  }
} finally {
  if ($server -and -not $server.HasExited) { Stop-Process -Id $server.Id -Force }
  [void][Party.Power]::SetThreadExecutionState([uint32]'0x80000000') # back to normal sleep rules
}
