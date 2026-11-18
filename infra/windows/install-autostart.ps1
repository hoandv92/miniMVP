# Đăng ký Scheduled Task camflow_host_bridge để host_bridge tự chạy khi Bắp Đại Ca đăng nhập Windows.
# Chạy bằng quyền người dùng thường, không cần admin.
#
#   .\install-autostart.ps1              cài hoặc cập nhật task
#   .\install-autostart.ps1 -StartNow    cài rồi chạy ngay
#   .\install-autostart.ps1 -Uninstall   gỡ task

param(
    [switch]$Uninstall,
    [switch]$StartNow
)

$ErrorActionPreference = 'Stop'

# Hằng số
$TaskName = 'camflow_host_bridge'
$TaskDescription = 'Chạy host_bridge (cam-flow) khi đăng nhập, tự khởi động lại khi lỗi.'

if ($Uninstall) {
    $existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    if ($null -eq $existing) {
        Write-Host ('Không có task {0} để gỡ.' -f $TaskName)
        return
    }
    Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    Write-Host ('Đã gỡ task {0}. Tiến trình host_bridge đang chạy (nếu có) cần tắt thủ công.' -f $TaskName)
    return
}

$WrapperPath = Join-Path $PSScriptRoot 'run-host-bridge.ps1'
if (-not (Test-Path -LiteralPath $WrapperPath)) {
    throw ('Không tìm thấy {0}' -f $WrapperPath)
}

$CurrentUser = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name

# Chạy bằng chính người dùng hiện tại, trong phiên desktop (Chrome của module Flow cần màn hình).
$action = New-ScheduledTaskAction -Execute 'powershell.exe' `
    -Argument ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "{0}"' -f $WrapperPath)
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $CurrentUser
$principal = New-ScheduledTaskPrincipal -UserId $CurrentUser -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet `
    -ExecutionTimeLimit (New-TimeSpan -Seconds 0) `
    -MultipleInstances IgnoreNew `
    -StartWhenAvailable `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -RestartCount 3 `
    -RestartInterval (New-TimeSpan -Minutes 1)

# -Force ghi đè task cũ, nên chạy lại script vẫn an toàn.
Register-ScheduledTask -TaskName $TaskName -Description $TaskDescription `
    -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
Write-Host ('Đã đăng ký task {0} cho người dùng {1}.' -f $TaskName, $CurrentUser)

if ($StartNow) {
    Start-ScheduledTask -TaskName $TaskName
    Write-Host 'Đã yêu cầu chạy task ngay. Kiểm tra http://127.0.0.1:8790/health.'
}
