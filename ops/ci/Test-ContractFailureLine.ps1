using namespace System.Management.Automation.Language
param([string]$SuiteFile, [int]$Line)

$ErrorActionPreference = 'Stop'
$tokens = $null
$issues = $null
$tree = [Parser]::ParseFile($SuiteFile, [ref]$tokens, [ref]$issues)
if ($issues.Count -gt 0) { exit 1 }

# 주석·문자열·함수 선언은 호출이 아니다. 한 행에 호출이 둘이면 행 번호만으로 구분할 수 없다.
$calls = $tree.FindAll({
    param($node)
    $node -is [CommandAst] -and $node.Extent.StartLineNumber -eq $Line -and
        $node.GetCommandName() -ieq 'Confirm-Check'
}, $true)
if ($calls.Count -eq 1 -and $calls[0].CommandElements.Count -ge 3) { exit 0 }
exit 1
