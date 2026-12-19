param(
  [string]$OutDir = "D:\Develop\QuestionFlow\dist"
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
$SourceFile = Join-Path $RepoRoot "desktop\QuestionFlowLauncher.cs"
$OutExe = Join-Path $OutDir "QuestionFlow.exe"
$Csc = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"

if (-not (Test-Path $Csc)) {
  throw "未找到 Windows 内置 C# 编译器: $Csc"
}

if (-not (Test-Path $OutDir)) {
  New-Item -ItemType Directory -Path $OutDir -Force | Out-Null
}

& $Csc /nologo /target:winexe /optimize+ `
  /reference:System.Windows.Forms.dll `
  /reference:System.Drawing.dll `
  /out:$OutExe `
  $SourceFile

if ($LASTEXITCODE -ne 0) {
  throw "编译 QuestionFlow.exe 失败 (exit=$LASTEXITCODE)"
}

$Item = Get-Item $OutExe
Write-Output "Built: $($Item.FullName) ($($Item.Length) bytes)"
