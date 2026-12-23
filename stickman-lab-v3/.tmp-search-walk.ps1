$repo = (Get-Location).Path
$cases = @(
  @{side='l';speed='0.10';stage='0'}, @{side='r';speed='0.10';stage='0'},
  @{side='l';speed='0.10';stage='1'}, @{side='r';speed='0.10';stage='1'},
  @{side='l';speed='0.15';stage='0'}, @{side='r';speed='0.15';stage='0'},
  @{side='l';speed='0.15';stage='1'}, @{side='r';speed='0.15';stage='1'},
  @{side='l';speed='0.20';stage='0'}, @{side='r';speed='0.20';stage='0'},
  @{side='l';speed='0.20';stage='1'}, @{side='r';speed='0.20';stage='1'}
)
$jobs = foreach ($c in $cases) {
  Start-Job -ArgumentList $repo,$c.side,$c.speed,$c.stage -ScriptBlock {
    param($repo,$side,$speed,$stage)
    Set-Location $repo
    $env:PROBE_TARGET_SPEED = $speed
    $env:PROBE_STAGE2 = $stage
    $env:PROBE_MAX_STEPS = '20'
    $tmp = Join-Path $env:TEMP ("walk_{0}_{1}_{2}_{3}.json" -f $side,$speed,$stage,$PID)
    & node tools/run.mjs probe-continuous-walk $side 20 0.8 3009 40 *> $tmp
    $line = Get-Content $tmp -Raw
    try {
      $j = $line | ConvertFrom-Json
      [pscustomobject]@{side=$side; speed=$speed; stage=$stage; completed=$j.completed; success=$j.success; failReason=$j.failReason; phase=$j.finalPhase; minComY=$j.minComY; sim=$j.simulatedSeconds; standCount=@($j.standSamples).Count; handoff=($j.handoffEvents | ForEach-Object {$_.to}) -join ','; stop=$j.stopConfirmedAt}
    } catch {
      [pscustomobject]@{side=$side; speed=$speed; stage=$stage; parse='failed'; tail=$line.Substring([Math]::Max(0,$line.Length-200))}
    }
    Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
  }
}
$results = $jobs | Wait-Job | Receive-Job
$jobs | Remove-Job
$results | Sort-Object speed,stage,side | Format-Table -AutoSize | Out-String -Width 240
