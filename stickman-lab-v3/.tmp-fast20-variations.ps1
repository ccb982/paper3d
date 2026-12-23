$cases = @(
  @{side='r';speed='0.20';stage='1';entry='0.8';seed='3009'},
  @{side='r';speed='0.20';stage='1';entry='0.8';seed='2001'},
  @{side='r';speed='0.20';stage='1';entry='0.8';seed='4001'},
  @{side='r';speed='0.20';stage='1';entry='0.8';seed='5001'},
  @{side='r';speed='0.20';stage='1';entry='1.2';seed='3009'},
  @{side='r';speed='0.20';stage='1';entry='1.6';seed='3009'}
)
$results = foreach ($c in $cases) {
  $env:PROBE_TARGET_SPEED = $c.speed
  $env:PROBE_STAGE2 = $c.stage
  $env:PROBE_MAX_STEPS = '20'
  $env:PROBE_PUSH_PCT = '0'
  $env:PROBE_FAST = '0'
  $tmp = Join-Path $env:TEMP ("fast20_var_{0}_{1}_{2}.json" -f $c.seed,$c.entry,$PID)
  $err = Join-Path $env:TEMP ("fast20_var_{0}_{1}_{2}.err" -f $c.seed,$c.entry,$PID)
  & node tools/run.mjs probe-continuous-walk $c.side 0 $c.entry $c.seed 28 1> $tmp 2> $err
  try {
    $j = Get-Content -LiteralPath $tmp -Raw | ConvertFrom-Json -Depth 80
    [pscustomobject]@{side=$c.side; speed=$c.speed; stage=$c.stage; entry=$c.entry; seed=$c.seed; completed=$j.completed; success=$j.success; fell=$j.fell; failReason=$j.failReason; phase=$j.finalPhase; minComY=$j.minComY; sim=$j.simulatedSeconds; standCount=@($j.standSamples).Count; stop=$j.stopConfirmedAt; stopDrift=$j.stopHoldDrift; gap=$j.stopMaxGap}
  } catch {
    [pscustomobject]@{side=$c.side; speed=$c.speed; stage=$c.stage; entry=$c.entry; seed=$c.seed; parse='failed'; error=$_.Exception.Message; bytes=(Get-Item $tmp).Length; stderr=(Get-Content -LiteralPath $err -Tail 3) -join ' | '}
  }
  Remove-Item -LiteralPath $tmp,$err -Force -ErrorAction SilentlyContinue
}
$results | Format-Table -AutoSize | Out-String -Width 240
