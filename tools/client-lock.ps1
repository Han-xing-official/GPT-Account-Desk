# The handle belongs to this PowerShell process. Windows releases it even on a crash.
function Enter-ClientDelivery([string]$Client) {
    $destination = Get-Item -LiteralPath $Client -ErrorAction Stop
    $lockPath = Join-Path $destination.DirectoryName '.account-desk-delivery.lock'
    try {
        return [IO.FileStream]::new($lockPath, [IO.FileMode]::CreateNew,
            [IO.FileAccess]::ReadWrite, [IO.FileShare]::None, 1, [IO.FileOptions]::DeleteOnClose)
    } catch {
        throw "Cannot reserve the shared installation. Check other builds and folder permissions. $($_.Exception.Message)"
    }
}
