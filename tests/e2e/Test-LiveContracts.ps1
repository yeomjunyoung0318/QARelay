#requires -Version 7.5
param(
    [Parameter(Mandatory)][string]$Trace,
    [Parameter(Mandatory)][string]$Schema
)
$ErrorActionPreference = 'Stop'
$spec = Get-Content -LiteralPath $Schema -Raw -Encoding utf8 | ConvertFrom-Json -AsHashtable
$spec.Remove('oneOf')
$schemas = @{}
$counts = [ordered]@{}
$failures = [System.Collections.Generic.List[string]]::new()
$total = 0
foreach ($line in [IO.File]::ReadLines($Trace)) {
    $entry = ConvertFrom-Json -InputObject $line -AsHashtable -DateKind String
    $shape = $entry.shape
    if (-not $schemas.ContainsKey($shape)) {
        if (-not $spec['$defs'].Contains($shape)) { throw "계약에 없는 응답 형식 $shape" }
        $spec['$ref'] = '#/$defs/' + $shape
        $schemas[$shape] = ConvertTo-Json $spec -Depth 50 -Compress
        $counts[$shape] = 0
    }
    $counts[$shape]++
    $total++
    $body = ConvertTo-Json $entry.body -Depth 40 -Compress
    if (-not (Test-Json -Json $body -Schema $schemas[$shape] -ErrorAction SilentlyContinue)) {
        $failures.Add("$total $($entry.method) $($entry.path) $shape")
    }
}
[ordered]@{ checked = $total; shapes = $counts; failures = @($failures) } | ConvertTo-Json -Depth 4 -Compress
if ($failures.Count -gt 0) { exit 1 }
