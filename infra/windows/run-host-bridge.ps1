# Vòng lặp giữ host_bridge chạy: khởi động, ghi log, chờ lùi bước rồi chạy lại khi thoát.
# Được gọi bởi Scheduled Task camflow_host_bridge (xem install-autostart.ps1).

param(
    # Phải trùng CAMFLOW_DATA_ROOT trong .env, thư mục con \logs.
    [string]$LogDir = 'D:\camflow\logs'
)

$ErrorActionPreference = 'Stop'

# Hằng số
$BackoffInitialSec = 5
$BackoffMaxSec = 60
$StableRunSec = 300
$LogFileName = 'host_bridge-service.log'

# Thư mục gốc repo = hai cấp trên infra\windows
$RepoRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$HostBridgeDir = Join-Path $RepoRoot 'host_bridge'

if (-not (Test-Path -LiteralPath $LogDir)) {
    New-Item -ItemType Directory -Path $LogDir -Force | Out-Null
}
$LogPath = Join-Path $LogDir $LogFileName

function Write-WrapperLog {
    param([string]$Message)
    $line = '{0} [wrapper] {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message
    Add-Content -LiteralPath $LogPath -Value $line -Encoding utf8
}

# npm chạy qua cmd để stdout và stderr cùng ghi trực tiếp vào một file log.
$CmdArgs = '/d /c npm --prefix "{0}" start >> "{1}" 2>&1' -f $HostBridgeDir, $LogPath

$delay = $BackoffInitialSec
$child = $null
try {
    while ($true) {
        $started = Get-Date
        Write-WrapperLog ('Khởi động host_bridge, lùi bước hiện tại {0}s' -f $delay)
        $child = Start-Process -FilePath 'cmd.exe' -ArgumentList $CmdArgs -WindowStyle Hidden -PassThru
        $child.WaitForExit()
        $ranSec = [int]((Get-Date) - $started).TotalSeconds
        Write-WrapperLog ('host_bridge thoát với mã {0} sau {1}s' -f $child.ExitCode, $ranSec)

        if ($ranSec -ge $StableRunSec) {
            $delay = $BackoffInitialSec
        }
        Start-Sleep -Seconds $delay
        $delay = [Math]::Min($delay * 2, $BackoffMaxSec)
    }
}
finally {
    # Khi wrapper bị dừng, dọn cây tiến trình con đang chạy.
    if ($child -and -not $child.HasExited) {
        & taskkill.exe /T /F /PID $child.Id | Out-Null
    }
}
