#requires -Version 7.5
[CmdletBinding()]
param([switch]$AsJson)

$ErrorActionPreference = 'Stop'
$examplesPath = Join-Path $PSScriptRoot 'examples'
$spec = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'v1.schema.json') -Raw -Encoding utf8 | ConvertFrom-Json -AsHashtable
$spec.Remove('oneOf')
$checks = [System.Collections.Generic.List[string]]::new()
$failedChecks = [System.Collections.Generic.List[string]]::new()
$firstFailureLine = $null

function Read-Example([string]$Name) {
    Get-Content -LiteralPath (Join-Path $examplesPath $Name) -Raw -Encoding utf8 |
        ConvertFrom-Json -AsHashtable -DateKind String
}

function Confirm-Check([string]$Name, [bool]$Condition) {
    if (-not $Condition) {
        $failedChecks.Add($Name)
        $script:firstFailureLine = $MyInvocation.ScriptLineNumber
        throw "계약 검사 실패 — $Name"
    }
    $checks.Add($Name)
}

function Test-Shape([string]$Definition, $Value) {
    $spec['$ref'] = '#/$defs/' + $Definition
    $schemaText = ConvertTo-Json $spec -Depth 32 -Compress
    $jsonText = ConvertTo-Json $Value -Depth 20 -Compress
    Test-Json -Json $jsonText -Schema $schemaText -ErrorAction SilentlyContinue
}

function Test-SameObservedAt([string]$EventTime, [string]$EvidenceTime) {
    $culture = [Globalization.CultureInfo]::InvariantCulture
    return [DateTimeOffset]::Parse($EventTime, $culture) -eq [DateTimeOffset]::Parse($EvidenceTime, $culture)
}

function Invoke-ExampleChecks {
    $demo = Read-Example 'demo.json'
    $board = Read-Example 'board.json'
    $handoff = Read-Example 'handoff.json'
    $summaryIn = Read-Example 'summary-input.json'
    $summaryOut = Read-Example 'summary-output.json'
    $additional = Read-Example 'additional-pr/pr-43.json'
    Confirm-Check 'default local demo' (Test-Shape 'LocalDemo' $demo)
    Confirm-Check 'additional local demo' (Test-Shape 'LocalDemo' $additional)
    Confirm-Check 'two PRs at the same target SHA' ($demo.pr.number -ne $additional.pr.number -and $demo.pr.headSha -ceq $additional.pr.headSha)
    Confirm-Check 'same check shows a different PR outcome' ($additional.initialEvents[0].checkId -cin $demo.pr.requiredChecks -and $additional.initialEvents[0].status -ceq 'passed')
    Confirm-Check 'second PR rerun regresses' ($additional.rerunEvents[0].status -ceq 'failed' -and $additional.rerunEvents[0].attempt -gt $additional.initialEvents[0].attempt)
    Confirm-Check 'PR object' (Test-Shape 'PullRequest' $demo.pr)
    Confirm-Check 'board' (Test-Shape 'Board' $board)
    Confirm-Check 'handoff' (Test-Shape 'Handoff' $handoff)
    $detail = Read-Example 'handoff-with-checks.json'
    Confirm-Check 'handoff with server-evaluated checks' (Test-Shape 'HandoffWithChecks' $detail)
    Confirm-Check 'nested handoff retains the v1 body' (Test-Shape 'Handoff' $detail.report)
    Confirm-Check 'unqualified v1 rejects detailed envelope' (-not (Test-Shape 'Handoff' $detail))
    Confirm-Check 'details require a report and rows' (-not (Test-Shape 'HandoffWithChecks' $detail.report))
    Confirm-Check 'example scope matches unique report checks' (@(Compare-Object $detail.report.scope $detail.checks.checkId).Count -eq 0 -and @($detail.checks.checkId | Sort-Object -Unique).Count -eq $detail.checks.Count)
    foreach ($entry in $detail.checks) {
        $linked = @($detail.report.evidence | Where-Object { $_.id -ceq $entry.evidenceId -and $_.sourceUrl -ceq $entry.sourceUrl })
        Confirm-Check "handoff row links its original $($entry.checkId)" ($linked.Count -eq 1)
    }
    $invalidDetail = $detail.Clone()
    $invalidDetail.checks = @($detail.checks[0].Clone())
    $invalidDetail.checks[0].status = 'success'
    Confirm-Check 'detailed handoff rejects unspecified check status' (-not (Test-Shape 'HandoffWithChecks' $invalidDetail))
    Confirm-Check 'summary input' (Test-Shape 'SummaryInput' $summaryIn)
    Confirm-Check 'summary output' (Test-Shape 'SummaryOutput' $summaryOut)

    $ids = [System.Collections.Generic.HashSet[string]]::new()
    $allEvents = @($demo.initialEvents) + @($demo.rerunEvents)
    $additionalEvents = @($additional.initialEvents) + @($additional.rerunEvents)
    foreach ($event in $additionalEvents) {
        Confirm-Check "additional PR identity $($event.eventId)" ($event.prNumber -eq $additional.pr.number -and $event.headSha -ceq $additional.pr.headSha)
    }
    foreach ($event in ($allEvents + $additionalEvents)) {
        Confirm-Check "event $($event.eventId)" (Test-Shape 'CheckEvent' $event)
        Confirm-Check "unique $($event.eventId)" ($ids.Add($event.eventId))
        $artifact = Read-Example "evidence/$($event.evidenceId).json"
        Confirm-Check "evidence $($artifact.id)" (Test-Shape 'Evidence' $artifact)
        Confirm-Check "linked $($artifact.id)" ($artifact.id -ceq $event.evidenceId)
        foreach ($field in 'prNumber','headSha','checkId','attempt','sequence','status') {
            Confirm-Check "$($artifact.id) $field" ($artifact[$field] -ceq $event[$field])
        }
        Confirm-Check "$($artifact.id) observedAt" (Test-SameObservedAt $event.observedAt $artifact.observedAt)
        if ($event.status -in 'passed','failed') {
            Confirm-Check "individual execution $($artifact.id)" ($artifact.executed -is [bool] -and $artifact.executed -and $artifact.kind -ceq 'check_result')
        }
    }

    Confirm-Check 'same instant with trailing zeros' (Test-SameObservedAt '2026-01-12T11:16:00.125Z' '2026-01-12T11:16:00.125000Z')
    Confirm-Check 'different observation one microsecond later' (-not (Test-SameObservedAt '2026-01-12T11:17:00.123400Z' '2026-01-12T11:17:00.123401Z'))
    $current = @($demo.initialEvents | Where-Object headSha -CEQ $demo.pr.headSha)
    $old = @($demo.initialEvents | Where-Object headSha -CNE $demo.pr.headSha)
    $states = @($current.status | Sort-Object -Unique)
    Confirm-Check 'seven statuses in target commit' (($states -join ',') -ceq 'environment_blocked,failed,not_run,passed,pending,skipped,unknown')
    Confirm-Check 'prior SHA shows a passed checkout attempt' (@($old | Where-Object { $_.status -ceq 'passed' -and $_.checkId -ceq 'checkout-flow' }).Count -gt 0)
    Confirm-Check 'initial review held' ($board.reviewState -ceq 'on_hold' -and $handoff.reviewState -ceq $board.reviewState)
    Confirm-Check 'complete event history' (($board.history.eventId | Sort-Object) -join ',' -ceq (($demo.initialEvents.eventId | Sort-Object) -join ','))
    Confirm-Check 'board rows cover current checks' ((($board.checks.checkId | Sort-Object) -join ',') -ceq (($current.checkId | Sort-Object) -join ','))
    Confirm-Check 'prior SHA excluded from current evidence' (@($board.checks | Where-Object evidenceId -In $old.evidenceId).Count -eq 0)
    Confirm-Check 'same SHA recovery' ($demo.rerunEvents[0].headSha -ceq $demo.pr.headSha -and $demo.rerunEvents[0].checkId -ceq 'checkout-flow' -and $demo.rerunEvents[0].attempt -eq 2 -and $demo.rerunEvents[0].status -ceq 'passed')
    Confirm-Check 'scope covers board' ((($handoff.scope | Sort-Object) -join ',') -ceq (($board.checks.checkId | Sort-Object) -join ','))
    $unverified = @($board.checks | Where-Object status -NotIn 'passed','failed' | ForEach-Object checkId | Sort-Object)
    Confirm-Check 'unverified covers unresolved execution' ((($handoff.unverified | Sort-Object) -join ',') -ceq ($unverified -join ','))
    Confirm-Check 'demo label' ($handoff.summaryMode -ceq 'demo' -and $handoff.summary.mode -ceq 'demo')
    foreach ($id in $summaryOut.evidenceIds) {
        Confirm-Check "summary cites input $id" ($id -cin $summaryIn.checks.evidenceId)
    }
    foreach ($item in $handoff.evidence) {
        Confirm-Check "local source $($item.id)" ($item.id -cin $current.evidenceId -and $item.sourceUrl -ceq "/api/evidence/$($item.id)")
    }

    $invalid = $current[0].Clone()
    $invalid.status = 'success'
    Confirm-Check 'reject non-contract status' (-not (Test-Shape 'CheckEvent' $invalid))
    $invalid.status = 'passed'
    $invalid.headSha = 'abc'
    Confirm-Check 'reject shortened SHA' (-not (Test-Shape 'CheckEvent' $invalid))
    $invalid = $current[0].Clone()
    $invalid.Remove('attempt')
    Confirm-Check 'reject event missing attempt' (-not (Test-Shape 'CheckEvent' $invalid))
    $extraInput = $summaryIn.Clone()
    $extraInput.rawLog = 'synthetic raw text'
    Confirm-Check 'reject unfiltered AI field' (-not (Test-Shape 'SummaryInput' $extraInput))
    $outage = $handoff.Clone()
    $outage.summaryMode = 'unavailable'
    Confirm-Check 'outage cannot expose stale summary' (-not (Test-Shape 'Handoff' $outage))
    $outage.summary = $null
    Confirm-Check 'outage keeps report with no summary' (Test-Shape 'Handoff' $outage)
    $outage.summaryMode = 'demo'
    Confirm-Check 'demo label needs a summary' (-not (Test-Shape 'Handoff' $outage))
    $row = $board.checks[0].Clone()
    $row.evidenceId = $null
    Confirm-Check 'row cannot link without a source ID' (-not (Test-Shape 'CheckRow' $row))
    $row.sourceUrl = $null
    Confirm-Check 'passed row requires evidence' (-not (Test-Shape 'CheckRow' $row))
    $row.status = 'unknown'
    $row.reason = 'evidence_missing'
    Confirm-Check 'unavailable source has no link' (Test-Shape 'CheckRow' $row)
    $row.evidenceId = $board.checks[0].evidenceId
    Confirm-Check 'available source must have a link' (-not (Test-Shape 'CheckRow' $row))
    $rerun = Read-Example 'demo-rerun-request.json'
    Confirm-Check 'rerun carries displayed PR head' ((Test-Shape 'DemoRerunRequest' $rerun) -and $rerun.expectedHeadSha -ceq $demo.pr.headSha)
    Confirm-Check 'legacy empty rerun body' (Test-Shape 'DemoRerunRequest' @{})
    Confirm-Check 'rerun rejects shortened head' (-not (Test-Shape 'DemoRerunRequest' @{expectedHeadSha = 'abcd'}))
    Confirm-Check 'rerun rejects uppercase head' (-not (Test-Shape 'DemoRerunRequest' @{expectedHeadSha = 'A' * 40}))
    Confirm-Check 'rerun rejects extra newline' (-not (Test-Shape 'DemoRerunRequest' @{expectedHeadSha = $rerun.expectedHeadSha + [char]10}))
    Confirm-Check 'rerun rejects null head' (-not (Test-Shape 'DemoRerunRequest' @{expectedHeadSha = $null}))
    Confirm-Check 'rerun rejects alternate PR' (-not (Test-Shape 'DemoRerunRequest' @{expectedHeadSha = $rerun.expectedHeadSha; prNumber = 43}))
    $overview = Read-Example 'check-overview.json'
    Confirm-Check 'checks view with event identities' (Test-Shape 'CheckOverview' $overview)
    Confirm-Check 'overview shares board target and evaluation' (
        (ConvertTo-Json @($overview.pr, $overview.reviewState, $overview.reviewedAt, $overview.checks) -Depth 8 -Compress) -ceq
        (ConvertTo-Json @($board.pr, $board.reviewState, $board.reviewedAt, $board.checks) -Depth 8 -Compress))
    Confirm-Check 'overview retains every event identity in board order' (
        ($overview.historyEventIds -join ',') -ceq ($board.history.eventId -join ','))
    Confirm-Check 'history view requires full events' (-not (Test-Shape 'Board' $overview))
    Confirm-Check 'overview excludes full history' (-not (Test-Shape 'CheckOverview' $board))
    $changed = $overview.Clone()
    $changed.historyEventIds = @()
    Confirm-Check 'new PR can have no event identities' (Test-Shape 'CheckOverview' $changed)
    $changed.historyEventIds = @('event-1', 'event-1')
    Confirm-Check 'overview rejects repeated identity' (-not (Test-Shape 'CheckOverview' $changed))
    $changed.historyEventIds = @('event/1')
    Confirm-Check 'overview rejects malformed identity' (-not (Test-Shape 'CheckOverview' $changed))
    $changed.Remove('historyEventIds')
    Confirm-Check 'overview requires complete identity list' (-not (Test-Shape 'CheckOverview' $changed))
    $changed = $overview.Clone()
    $changed.history = $board.history
    Confirm-Check 'overview and full history have separate wire shapes' (-not (Test-Shape 'CheckOverview' $changed))
    return [ordered]@{ events = $allEvents.Count; initial = $demo.initialEvents.Count; rerun = $demo.rerunEvents.Count; statuses = $states.Count; priorShaEvents = $old.Count; additionalPrEvents = $additionalEvents.Count }
}

$status = 'unknown'
$coverage = $null
try {
    $coverage = Invoke-ExampleChecks
    if ($checks.Count -gt 0) { $status = 'passed' }
} catch {
    if ($failedChecks.Count -gt 0) { $status = 'failed' }
    if (-not $AsJson) { [Console]::Error.WriteLine($_.Exception.Message) }
}
$result = [ordered]@{
    checkId = 'contracts'
    status = $status
    passed = $checks.Count
    failed = $failedChecks.Count
    skipped = 0
    failedChecks = $failedChecks.ToArray()
    coverage = $coverage
}
if ($status -eq 'failed') { $result['firstFailureLine'] = $firstFailureLine }
if ($AsJson) {
    $result | ConvertTo-Json -Depth 4 -Compress
} else {
    Write-Output ("{0} {1} checks; events={2} initial={3} rerun={4} statuses={5} prior_sha_events={6}; failed={7} skipped=0" -f $status.ToUpperInvariant(), $checks.Count, $coverage.events, $coverage.initial, $coverage.rerun, $coverage.statuses, $coverage.priorShaEvents, $failedChecks.Count)
}
if ($status -ne 'passed') { exit 1 }
