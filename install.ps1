<#
.SYNOPSIS
Installs this Herdr app + Claude Code setup into the current user's profile (Windows).
.DESCRIPTION
Windows counterpart of install.sh. Every file it would overwrite is first copied to
<file>.bak-<yyyyMMdd-HHmmss>, and only when the content differs.
Herdr's own settings.json is never overwritten: only top-level keys missing from it are added.
.PARAMETER DryRun
Print what would change and change nothing.
.PARAMETER LinkRules
Also link ~\.claude\CLAUDE.md (and ~\.codex\AGENTS.md) to the shared ~\.agents\AGENTS.md
(needs Developer Mode or an elevated shell for mklink).
.EXAMPLE
powershell -ExecutionPolicy Bypass -File install.ps1 -DryRun
#>
[CmdletBinding()]
param(
    [switch]$DryRun,
    [switch]$LinkRules
)
$ErrorActionPreference = 'Stop'

$Src = $PSScriptRoot
$Home_ = $HOME
$HomeFwd = $Home_.Replace('\', '/')
$Stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$Script:Warnings = @()

function Get-Hash([string]$Path) { (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash }

function Backup-File([string]$Path) {
    $bak = "$Path.bak-$Stamp"
    Copy-Item -LiteralPath $Path -Destination $bak
    Write-Host "backup  $bak"
}

# Copy <source> to <target>, backing up the target when its content differs.
function Put-File([string]$Source, [string]$Target) {
    $exists = Test-Path -LiteralPath $Target
    if ($exists -and (Get-Hash $Source) -eq (Get-Hash $Target)) {
        Write-Host "same    $Target"
        return
    }
    if ($DryRun) {
        if ($exists) { Write-Host "would update $Target (backup first)" } else { Write-Host "would install $Target" }
        return
    }
    $dir = Split-Path -Parent $Target
    if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
    if ($exists) { Backup-File $Target }
    Copy-Item -LiteralPath $Source -Destination $Target -Force
    Write-Host "install $Target"
}

# Same, for generated text (written as UTF-8 without BOM).
function Put-Text([string]$Text, [string]$Target) {
    $exists = Test-Path -LiteralPath $Target
    if ($exists) {
        $current = [System.IO.File]::ReadAllText($Target, $Utf8NoBom)
        if ($current -ceq $Text) { Write-Host "same    $Target"; return }
    }
    if ($DryRun) {
        if ($exists) { Write-Host "would update $Target (backup first)" } else { Write-Host "would install $Target" }
        return
    }
    $dir = Split-Path -Parent $Target
    if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
    if ($exists) { Backup-File $Target }
    [System.IO.File]::WriteAllText($Target, $Text, $Utf8NoBom)
    Write-Host "install $Target"
}

function Invoke-Py([string[]]$PyArgs) {
    & py -3 -X utf8 -I @PyArgs
    if ($LASTEXITCODE -ne 0) { throw "py $($PyArgs -join ' ') failed with exit code $LASTEXITCODE" }
}

if (-not (Get-Command py -ErrorAction SilentlyContinue)) {
    throw "The Python launcher 'py' was not found. Install Python 3 from python.org (with the py launcher) and run again."
}
if ($DryRun) { Write-Host "Dry run: nothing will be changed." }

# --- Herdr app: mods, layout, keys, programs, icons -----------------------------------------
$cfgSrc = Join-Path $Src 'herdr\config'
$cfgDst = Join-Path $Home_ '.config\herdr-app'
Get-ChildItem -LiteralPath $cfgSrc -Recurse -File | Where-Object {
    $_.Name -notlike 'keys*.json' -and $_.Name -notlike 'programs*.json' -and
    -not ($_.Name -eq 'settings.json' -and $_.DirectoryName -eq $cfgSrc)
} | ForEach-Object {
    $rel = $_.FullName.Substring($cfgSrc.Length).TrimStart('\')
    Put-File $_.FullName (Join-Path $cfgDst $rel)
}
Put-File (Join-Path $cfgSrc 'keys.json') (Join-Path $cfgDst 'keys.json')
Put-File (Join-Path $cfgSrc 'programs.windows.json') (Join-Path $cfgDst 'programs.json')

# Herdr settings.json: never overwritten. Missing -> copied; present -> only missing top-level keys are added.
$settingsDst = Join-Path $cfgDst 'settings.json'
$settingsSrc = Join-Path $cfgSrc 'settings.json'
if (Test-Path -LiteralPath $settingsDst) {
    $mergeArgs = @((Join-Path $Src 'claude\bin\merge-settings.py'), 'add-missing', $settingsDst, $settingsSrc)
    if ($DryRun) { $mergeArgs += '--dry-run' }
    Invoke-Py $mergeArgs
} else {
    Put-File $settingsSrc $settingsDst
}

# --- Helper scripts (per-agent work, daily notes, + menu programs) + .cmd shims -------------
$binDst = Join-Path $Home_ '.local\bin'
Get-ChildItem -LiteralPath (Join-Path $Src 'herdr\bin') -File | Where-Object { $_.Name -ne 'herdr-claude-status' } | ForEach-Object {
    $name = $_.Name
    Put-File $_.FullName (Join-Path $binDst $name)
    $shim = '@py -3 -X utf8 "%~dp0' + $name + '" %*' + "`r`n"
    Put-Text $shim (Join-Path $binDst "$name.cmd")
}
$userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
$onPath = $false
if ($userPath) {
    foreach ($p in ($userPath -split ';')) {
        if ($p -and $p.TrimEnd('\').ToLower() -eq $binDst.TrimEnd('\').ToLower()) { $onPath = $true }
    }
}
if (-not $onPath) {
    $Script:Warnings += "$binDst is not on your user PATH. Herdr menu entries (herdr-notes, ...) will not start until you add it (Settings > System > About > Advanced system settings > Environment Variables)."
    Write-Host "warning $binDst is not on the user PATH"
}

# --- Notes vault (Obsidian): ~\herdr-notes, agent notes under agents\<day>\ ----------------
$vault = Join-Path $Home_ 'herdr-notes'
if ($DryRun) {
    Write-Host "would create vault $vault (if missing)"
} elseif (-not ((Test-Path -LiteralPath "$vault\agents") -and (Test-Path -LiteralPath "$vault\.obsidian"))) {
    New-Item -ItemType Directory -Force -Path "$vault\agents", "$vault\.obsidian" | Out-Null
    $appJson = "$vault\.obsidian\app.json"
    if (-not (Test-Path -LiteralPath $appJson)) {
        [System.IO.File]::WriteAllText($appJson, "{`n  `"newFileLocation`": `"root`",`n  `"alwaysUpdateLinks`": true`n}`n", $Utf8NoBom)
    }
    Write-Host "vault   $vault"
} else {
    Write-Host "same    $vault"
}

# --- Daily agent notes: Task Scheduler task \Herdr\AgentDiary -------------------------------
# Same slots as the launchd/systemd units: 18:30, 18:45, 19:00, 19:15, 19:30 and hourly 09:00-17:00.
# The script catches up missed days itself; StartWhenAvailable runs a missed slot once after wake.
$pywCmd = Get-Command pyw -ErrorAction SilentlyContinue
if ($pywCmd) { $pyw = $pywCmd.Source } else { $pyw = Join-Path $env:windir 'pyw.exe' }
$diaryArgs = '-3 -I "' + (Join-Path $binDst 'herdr-agent-diary') + '"'
$times = @('09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00', '17:00',
           '18:30', '18:45', '19:00', '19:15', '19:30')
if (-not (Test-Path -LiteralPath $pyw)) {
    $Script:Warnings += "pyw.exe not found at $pyw; the AgentDiary task will not run until Python's launcher is installed."
}
if ($DryRun) {
    Write-Host "would register scheduled task \Herdr\AgentDiary: $pyw $diaryArgs"
    Write-Host "        daily at $($times -join ', '); StartWhenAvailable, battery ok, IgnoreNew, 10 min limit"
} else {
    $action = New-ScheduledTaskAction -Execute $pyw -Argument $diaryArgs
    $triggers = @()
    foreach ($t in $times) { $triggers += New-ScheduledTaskTrigger -Daily -At $t }
    $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
        -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 10)
    $me = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
    $principal = New-ScheduledTaskPrincipal -UserId $me -LogonType Interactive -RunLevel Limited
    $existing = Get-ScheduledTask -TaskPath '\Herdr\' -TaskName 'AgentDiary' -ErrorAction SilentlyContinue
    Register-ScheduledTask -TaskPath '\Herdr\' -TaskName 'AgentDiary' -Action $action -Trigger $triggers `
        -Settings $settings -Principal $principal -Force `
        -Description 'Ask Herdr agents to write their daily note (/agent-notes diary)' | Out-Null
    if ($existing) { Write-Host "task    \Herdr\AgentDiary replaced" } else { Write-Host "task    \Herdr\AgentDiary registered" }
}

# --- Claude Code: hook, statusline, skill, RTK notes ---------------------------------------
$claude = Join-Path $Home_ '.claude'
Put-File (Join-Path $Src 'claude\hooks\herdr-app-sessions.py') (Join-Path $claude 'hooks\herdr-app-sessions.py')
Put-File (Join-Path $Src 'claude\statusline\statusline.js') (Join-Path $claude 'statusline\statusline.js')
Put-File (Join-Path $Src 'claude\skills\agent-notes\SKILL.md') (Join-Path $claude 'skills\agent-notes\SKILL.md')
Put-File (Join-Path $Src 'claude\RTK.md') (Join-Path $claude 'RTK.md')

# Claude settings: append the SessionStart/SessionEnd hooks, set statusLine (backed up first).
$mergeArgs = @((Join-Path $Src 'claude\bin\merge-settings.py'), 'settings', (Join-Path $claude 'settings.json'),
               (Join-Path $Src 'claude\settings.windows.example.json'), $HomeFwd)
if ($DryRun) { $mergeArgs += '--dry-run' }
Invoke-Py $mergeArgs

# --- Codex (only if installed) --------------------------------------------------------------
$codexCmd = Get-Command codex -ErrorAction SilentlyContinue
if ($codexCmd) {
    $codex = Join-Path $Home_ '.codex'
    Put-File (Join-Path $Src 'codex\statusline\herdr-statusline.py') (Join-Path $codex 'statusline\herdr-statusline.py')
    Put-File (Join-Path $Src 'codex\hooks\herdr-codex-session.py') (Join-Path $codex 'hooks\herdr-codex-session.py')
    Put-File (Join-Path $Src 'claude\skills\agent-notes\SKILL.md') (Join-Path $codex 'skills\agent-notes\SKILL.md')
    $hooksDst = Join-Path $codex 'hooks.json'
    if (-not (Test-Path -LiteralPath $hooksDst)) {
        $hooksText = [System.IO.File]::ReadAllText((Join-Path $Src 'codex\hooks.json'), $Utf8NoBom)
        $hooksText = $hooksText.Replace('python3 -I \"$HOME', 'py -3 -I \"' + $HomeFwd)
        Put-Text $hooksText $hooksDst
    } elseif ((Get-Content -LiteralPath $hooksDst -Raw) -notmatch 'herdr-codex-session') {
        Write-Host "note    add the SessionStart hook of codex\hooks.json to $hooksDst by hand (use: py -3 -I)"
    }
    if ($DryRun) {
        Write-Host "would register the herdr-statusline MCP server and merge codex\config.example.toml"
    } else {
        & codex mcp get herdr-statusline *> $null
        if ($LASTEXITCODE -ne 0) {
            & codex mcp add herdr-statusline -- py -3 -u (Join-Path $codex 'statusline\herdr-statusline.py') | Out-Null
            Write-Host "codex   MCP server herdr-statusline added"
        }
        $cfg = Join-Path $codex 'config.toml'
        if (-not (Test-Path -LiteralPath $cfg)) { New-Item -ItemType Directory -Force -Path $codex | Out-Null; New-Item -ItemType File -Path $cfg | Out-Null }
        $bak = "$cfg.bak-$Stamp"
        Copy-Item -LiteralPath $cfg -Destination $bak
        $added = (& py -3 -X utf8 -I (Join-Path $Src 'codex\bin\merge-config.py') $cfg (Join-Path $Src 'codex\config.example.toml') $HomeFwd)
        if ($added) { Write-Host "codex   ${cfg}: $added" } else { Remove-Item -LiteralPath $bak -Force }
    }
    $Script:Warnings += "Codex scripts were not tested on Windows. Trust the Herdr SessionStart hook once with /hooks in a Codex session."
} else {
    Write-Host "note    codex not found on PATH: skipping the Codex part"
}

# --- Shared global rules (only with -LinkRules) ---------------------------------------------
if ($LinkRules) {
    $rules = Join-Path $Home_ '.agents\AGENTS.md'
    if (-not (Test-Path -LiteralPath $rules)) {
        if ($DryRun) { Write-Host "would create $rules" } else {
            New-Item -ItemType Directory -Force -Path (Split-Path -Parent $rules) | Out-Null
            [System.IO.File]::WriteAllText($rules, "# Reglas globales (Claude Code y Codex)`n`nFuente unica de instrucciones globales: ~/.claude/CLAUDE.md y ~/.codex/AGENTS.md enlazan aqui.`n", $Utf8NoBom)
        }
    }
    $links = @((Join-Path $Home_ '.claude\CLAUDE.md'))
    if ($codexCmd) { $links += (Join-Path $Home_ '.codex\AGENTS.md') }
    foreach ($link in $links) {
        $item = Get-Item -LiteralPath $link -Force -ErrorAction SilentlyContinue
        if ($item -and $item.LinkType -eq 'SymbolicLink') {
            $same = $false
            foreach ($t in @($item.Target)) {
                if ($t) {
                    $norm = $t -replace '^/([a-zA-Z])/', '$1:/'
                    try { if ([System.IO.Path]::GetFullPath($norm).ToLower() -eq [System.IO.Path]::GetFullPath($rules).ToLower()) { $same = $true } } catch { }
                }
            }
            if ($same) { Write-Host "same    $link -> $rules"; continue }
        }
        if ($DryRun) { Write-Host "would link $link -> $rules"; continue }
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $link) | Out-Null
        if ($item) {
            if (-not $item.PSIsContainer -and $item.LinkType -ne 'SymbolicLink') {
                Add-Content -LiteralPath $rules -Value ("`n`n<!-- from $link -->") -Encoding UTF8
                Add-Content -LiteralPath $rules -Value (Get-Content -LiteralPath $link -Raw) -Encoding UTF8
            }
            Move-Item -LiteralPath $link -Destination "$link.bak-$Stamp"
            Write-Host "backup  $link.bak-$Stamp"
        }
        & cmd /c mklink "$link" "$rules" | Out-Null
        if ($LASTEXITCODE -ne 0) {
            $Script:Warnings += "mklink failed for $link (enable Developer Mode or run from an elevated shell); the old file is saved as $link.bak-$Stamp."
        } else {
            Write-Host "link    $link -> $rules"
        }
    }
} else {
    Write-Host "note    shared rules link skipped (use -LinkRules to link ~\.claude\CLAUDE.md to ~\.agents\AGENTS.md)"
}

Write-Host ""
foreach ($w in $Script:Warnings) { Write-Host "WARNING $w" }
Write-Host "Done. Restart Herdr, then pick the 'mascots' layout."
Write-Host "Claude Code: hooks and statusLine were merged into ~\.claude\settings.json (backup alongside if it changed)."
