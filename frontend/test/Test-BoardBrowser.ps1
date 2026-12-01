param(
    [ValidateSet('Demo', 'RequiredSkip')][string]$Scenario = 'Demo',
    [ValidateRange(1, 65535)][int]$Port = 4173
)

$ErrorActionPreference = 'Stop'
$cli = $env:ORCA_CLI_COMMAND
if (-not $cli) { $cli = if ($env:ORCA_DEV_REPO_ROOT) { 'orca-dev' } else { 'orca' } }
$page = $null
$passed = 0

function Invoke-Orca([string[]]$Arguments) {
    $output = & $cli @Arguments --json
    $receipt = ($output -join [Environment]::NewLine) | ConvertFrom-Json
    if (-not $receipt.ok) { throw ($receipt.error | ConvertTo-Json -Compress) }
    return $receipt.result
}

function Invoke-Page([string[]]$Arguments) {
    Invoke-Orca ($Arguments + @('--page', $page))
}

function Find-Control([string]$Role, [string]$Name) {
    $tree = Invoke-Page @('snapshot', '--interactive')
    foreach ($ref in $tree.refs.PSObject.Properties) {
        if ($ref.Value.role -eq $Role -and $ref.Value.name -eq $Name) { return '@' + $ref.Name }
    }
    throw "컨트롤을 찾을 수 없습니다. $Role $Name"
}

function Assert-Page([string]$Label, [string]$Expression) {
    $observed = Invoke-Page @('eval', '--expression', $Expression)
    if ([string]$observed.result -ne 'true') { throw "$Label 실패" }
    $script:passed++
    Write-Host "PASS $Label"
}

function Click-Control([string]$Role, [string]$Name) {
    $null = Invoke-Page @('click', '--element', (Find-Control $Role $Name))
}

try {
    $page = (Invoke-Orca @('tab', 'create', '--url', "http://127.0.0.1:$Port/")).browserPageId
    $null = Invoke-Page @('wait', '--selector', 'tbody a')
    Assert-Page '초기 보드의 검사 7개와 검토 보류' "document.querySelectorAll('tbody tr').length===7 && document.querySelector('#review-state').textContent==='검토 보류'"

    $null = Invoke-Page @('select', '--element', (Find-Control 'combobox' '검사 범위'), '--value', 'required')
    $requiredRows = if ($Scenario -eq 'RequiredSkip') { 3 } else { 2 }
    Assert-Page '필수 검사 필터' "document.querySelectorAll('tbody tr').length===$requiredRows"
    $null = Invoke-Page @('focus', '--element', (Find-Control 'link' '원본 근거 ev-checkout-blocked'))
    $null = Invoke-Page @('keypress', '--key', 'Enter')
    $null = Invoke-Page @('wait', '--selector', 'dialog[open] .evidence-message')
    Assert-Page '키보드로 원본의 실행 여부 조회' "document.querySelector('dialog').innerText.includes('실행하지 않음') && document.activeElement.matches('dialog button')"
    $null = Invoke-Page @('keypress', '--key', 'Escape')
    Assert-Page '상세 닫기 후 포커스 복귀' "!document.querySelector('dialog').open && document.activeElement.dataset.evidenceId==='ev-checkout-blocked'"
    $null = Invoke-Page @('viewport', '--width', '320', '--height', '740', '--scale', '1', '--mobile')
    Assert-Page '320px 보드 가로 넘침 0px' 'innerWidth===320 && document.documentElement.scrollWidth===320'

    Click-Control 'button' '로컬 데모 재실행'
    $null = Invoke-Page @('wait', '--selector', 'a[data-evidence-id="ev-checkout-pass"]')
    $expectedState = if ($Scenario -eq 'RequiredSkip') { '검토 보류' } else { '검토 가능' }
    Assert-Page '재실행 후 백엔드 판정과 결제 2차' "document.querySelector('#review-state').textContent==='$expectedState' && document.querySelector('a[data-evidence-id=`"ev-checkout-pass`"]').closest('tr').textContent.includes('2차')"
    Assert-Page '첫 재실행의 새 이벤트 1건과 이력 9건' "document.querySelector('#rerun-feedback').innerText.includes('검사 이벤트 1건이 새로 보입니다. 현재 이력 9건')"
    if ($Scenario -eq 'RequiredSkip') {
        Assert-Page '건너뛴 필수 검사 표시' "document.querySelector('a[data-evidence-id=`"ev-keyboard`"]').closest('tr').textContent.includes('필수건너뜀')"
    }
    Click-Control 'button' '로컬 데모 재실행'
    $null = Invoke-Page @('wait', '--text', '이전 화면 이후 새로 보이는 검사 이벤트가 없습니다. 현재 이력 9건입니다.')
    Click-Control 'link' '재실행 이력'
    $null = Invoke-Page @('wait', '--selector', '#view details')
    Assert-Page '반복 POST 후 이력 9건과 이전 SHA' "document.querySelectorAll('#view ol li').length===9 && document.querySelector('#view').innerText.includes('이전 SHA')"
    Click-Control 'link' '인수인계 보고서'
    $mode = if ($Scenario -eq 'RequiredSkip') { '요약 미제공' } else { '데모 요약' }
    $null = Invoke-Page @('wait', '--text', $mode)
    Assert-Page '보고서 모드와 유효한 원본 경로' "document.querySelector('#view').innerText.includes('$mode') && !!document.querySelector('#view a[href=`"/api/evidence/ev-unit`"]')"
    Write-Host "$Scenario 브라우저 검사 $passed 개 통과"
} finally {
    if ($page) { $null = Invoke-Orca @('tab', 'close', '--page', $page) }
}
