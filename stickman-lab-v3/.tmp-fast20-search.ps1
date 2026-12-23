$repo = (Get-Location).Path
$cases = @(
  @{side='r';speed='0.20';stage='1'}, @{side='l';speed='0.20';stage='1'},
  @{side='r';speed='0.3275';stage='1'}, @{side='l';speed='0.3275';stage='1'}
)
$jobs = foreach ($c in $cases) {
  Start-Job -ArgumentList $repo,$c.side,$c.speed,$c.stage -ScriptBlock {
    param($repo,$side,$speed,$stage)
    Set-Location $repo
    $env:PROBE_TARGET_SPEED = $speed
    $env:PROBE_STAGE2 = $stage
    $env:PROBE_MAX_STEPS = '20'
    $env:PROBE_PUSH_PCT = '0'
    $env:PROBE_FAST = '1'
    $tmp = Join-Path $env:TEMP ("fast20_{0}_{1}_{2}_{3}.json" -f $side,$speed,$stage,$PID)
    & node tools/run.mjs probe-continuous-walk $side 20 0.8 3009 28 *> $tmp
    $line = Get-Content -LiteralPath $tmp -Raw
    try {
      $j = $line | ConvertFrom-Json
      [pscustomobject]@{side=$side; speed=$speed; stage=$stage; completed=$j.completed; success=$j.success; fell=$j.fell; failReason=$j.failReason; phase=$j.finalPhase; minComY=$j.minComY; sim=$j.simulatedSeconds; standCount=@($j.standSamples).Count; stop=$j.stopConfirmedAt; stopDrift=$j.stopHoldDrift; gap=$j.stopMaxGap; handoff=($j.handoffEvents | ForEach-Object {$_.to}) -join ','}
    } catch {
      [pscustomobject]@{side=$side; speed=$speed; stage=$stage; parse='failed'; bytes=$line.Length; tail=$line.Substring([Math]::Max(0,$line.Length-300))}
    }
    Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
  }
}
$results = $jobs | Wait-Job | Receive-Job
$jobs | Remove-Job
$results | Sort-Object speed,side | Format-Table -AutoSize | Out-String -Width 240
