[CmdletBinding(SupportsShouldProcess = $true, ConfirmImpact = 'High')]
param(
    [string]$Sender = '4WBJM9RyoYQiwtjB1YxdqJAF1SMVyUao7KjA6fMbQKAUKarpkk',
    [string]$ConcordiumClient = (Join-Path $env:LOCALAPPDATA 'Programs\ConcordiumClient-10.0.0-rc\concordium-client.exe')
)

$ErrorActionPreference = 'Stop'
$moduleReference = '8176a9ba8f26b48a570ba5d8097cb572100e575f9c15751b058e1e6c5dc2b110'
$contractName = 'nairatag_resolver'
$schemaPath = Join-Path $PSScriptRoot '..\app\public\concordium\nairatag_resolver.schema.bin'
$parameterPath = Join-Path $PSScriptRoot 'nairatag-resolver-testnet-init.json'

$clientCommand = Get-Command $ConcordiumClient -ErrorAction SilentlyContinue
if (-not $clientCommand) {
    throw "Could not find '$ConcordiumClient'. Install Concordium Client or pass its full path with -ConcordiumClient."
}
if (-not (Test-Path -LiteralPath $schemaPath -PathType Leaf)) {
    throw "Resolver schema file not found: $schemaPath"
}
if (-not (Test-Path -LiteralPath $parameterPath -PathType Leaf)) {
    throw "Resolver init parameter file not found: $parameterPath"
}

Write-Host 'Network: Concordium Testnet'
Write-Host "Sender: $Sender"
Write-Host "Module: $moduleReference"
Write-Host "Contract: $contractName"
Write-Host 'Parameter: attestor public key only'
Write-Host 'The Concordium Client will request local account-password confirmation before signing.'

if ($PSCmdlet.ShouldProcess("$Sender on Concordium Testnet", "Initialize $contractName")) {
    & $clientCommand.Source contract init $moduleReference `
        --sender $Sender `
        --energy 300000 `
        --contract $contractName `
        --parameter-json $parameterPath `
        --schema $schemaPath `
        --grpc-ip grpc.testnet.concordium.com `
        --grpc-port 20000 `
        --secure

    if ($LASTEXITCODE -ne 0) {
        throw "Concordium Client exited with code $LASTEXITCODE. No success was reported."
    }
}
