$cases = @(
  @{side='r';speed='0.20';stage='0'},
  @{side='l';speed='0.20';stage='0'},
  @{side='r';speed='0.3275';stage='0'},
  @{side='l';speed='0.3275';stage='0'}
)
$results = foreach ($c in $cases) {
  $env:PROBE_TARGET_SPEED = $c.speed
  $env:PROBE_STAGE2 = $c.stage
  $env:PROBE_MAX_STEPS = '20'
  $env:PROBE_PUSH_PCT = '0'
  $env:PROBE_FAST = '0'
  $tmp = Join-Path $env:TEMP ("fast20_serial_{0}_{1}.json" -f $c.side,$PID)
  $err = Join-Path $env:TEMP ("fast20_serial_{0}_{1}.err" -f $c.side,$PID)
  & node tools/run.mjs probe-continuous-walk $c.side 0 0.8 3009 28 1> $tmp 2> $err
  try {
    $j = Get-Content -LiteralPath $tmp -Raw | ConvertFrom-Json -Depth 80
    [pscustomobject]@{side=$c.side; speed=$c.speed; stage=$c.stage; completed=$j.completed; success=$j.success; fell=$j.fell; failReason=$j.failReason; phase=$j.finalPhase; minComY=$j.minComY; sim=$j.simulatedSeconds; standCount=@($j.standSamples).Count; stop=$j.stopConfirmedAt; stopDrift=$j.stopHoldDrift; gap=$j.stopMaxGap; handoff=($j.handoffEvents | ForEach-Object {$_.to}) -join ','}
  } catch {
    [pscustomobject]@{side=$c.side; speed=$c.speed; stage=$c.stage; parse='failed'; error=$_.Exception.Message; bytes=(Get-Item $tmp).Length; stderr=(Get-Content -LiteralPath $err -Tail 3) -join ' | '}
  }
  Remove-Item -LiteralPath $tmp,$err -Force -ErrorAction SilentlyContinue
}
$results | Sort-Object speed,side | Format-Table -AutoSize | Out-String -Width 240
