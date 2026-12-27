[CmdletBinding()]
param(
    [string]$Program = 'src-tauri/target/release/account-desk.exe'
)
# Exercise the actual Windows handoff with disposable copies. Never open a vault.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
. "$PSScriptRoot/client-lock.ps1"
$programFile = Get-Item -LiteralPath $Program
$fixture = Join-Path $root ('.qa/client-test-' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($fixture)
$target = Join-Path $fixture 'Account Desk.exe'
$loader = Join-Path $fixture 'WebView2Loader.dll'
$hash = (Get-FileHash -LiteralPath $programFile.FullName).Hash
Copy-Item -LiteralPath $programFile.FullName -Destination $target
Copy-Item -LiteralPath (Join-Path $programFile.DirectoryName 'WebView2Loader.dll') -Destination $loader
# Extra fixture bytes keep the PE version block intact. This file is never executed.
[IO.File]::AppendAllText($target,'previous')
$previous = (Get-FileHash -LiteralPath $target).Hash
$lock = Enter-ClientDelivery $target
try {
    $blocked = $false
    try { $other = Enter-ClientDelivery $target; $other.Dispose() } catch { $blocked = $true }
    if (!$blocked) { throw 'Concurrent delivery was allowed' }
    $request = @{Program=$programFile.FullName; ExpectedHash=$hash; Client=$target; PreviousBuild=$previous; DeliveryLock=$lock}
    foreach ($case in 'stale','wrong-program','loader') {
        $bad = $request.Clone()
        switch ($case) {
            'stale' { $bad.PreviousBuild = ('1' * 64); $pattern='Another build was installed*' }
            'wrong-program' { $bad.ExpectedHash = ('0' * 64); $pattern='Build changed during verification*' }
            'loader' { [IO.File]::AppendAllText($loader,'changed'); $pattern='WebView2Loader changed*' }
        }
        try { & "$PSScriptRoot/deploy-client.ps1" @bad; throw "Accepted $case" }
        catch { if ($_.Exception.Message -notlike $pattern) { throw } }
        if ((Get-FileHash -LiteralPath $target).Hash -ne $previous) { throw "Overwrote fixture in $case" }
    }
    Copy-Item -LiteralPath (Join-Path $programFile.DirectoryName 'WebView2Loader.dll') -Destination $loader -Force
    & "$PSScriptRoot/deploy-client.ps1" @request
    if ((Get-FileHash -LiteralPath $target).Hash -ne $hash) { throw 'Unexpected deployed file' }
    $backups = @(Get-ChildItem -LiteralPath $fixture -Recurse -Filter 'Account Desk.exe' | Where-Object { $_.FullName -ne $target })
    if ($backups.Count -ne 1 -or (Get-FileHash -LiteralPath $backups[0].FullName).Hash -ne $previous) { throw 'Missing prior build' }
    & "$PSScriptRoot/deploy-client.ps1" @request
} finally {
    $lock.Dispose()
}
$next = Enter-ClientDelivery $target
$next.Dispose()
Write-Output 'PASS: single writer, stale client, changed program, changed loader, preserved backup, same-build no-op and lock reacquisition.'
