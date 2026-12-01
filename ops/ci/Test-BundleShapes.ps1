#requires -Version 7.5
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
$documents = [Console]::In.ReadToEnd() | ConvertFrom-Json -AsHashtable -DateKind String
$schema = Get-Content -LiteralPath (Join-Path $PSScriptRoot '../../contracts/v1.schema.json') -Raw -Encoding utf8 |
    ConvertFrom-Json -AsHashtable
$schema.Remove('oneOf')
foreach ($definition in 'CheckEvent', 'Evidence') {
    $schema['$ref'] = '#/$defs/' + $definition
    $definitionSchema = ConvertTo-Json $schema -Depth 40 -Compress
    if (-not (Test-Json -Json $documents[$definition] -Schema $definitionSchema -ErrorAction SilentlyContinue)) {
        Write-Output $definition
        exit 2
    }
}
