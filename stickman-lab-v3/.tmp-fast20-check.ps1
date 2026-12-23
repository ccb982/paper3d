$env:PROBE_TARGET_SPEED = '0.20'
$env:PROBE_STAGE2 = '1'
$env:PROBE_MAX_STEPS = '20'
$env:PROBE_PUSH_PCT = '0'
$env:PROBE_FAST = '0'
$tmp = Join-Path $env:TEMP ("fast20_check_{0}.json" -f $PID)
$err = Join-Path $env:TEMP ("fast20_check_{0}.err" -f $PID)
& node tools/run.mjs probe-continuous-walk r 0 0.8 3009 28 1> $tmp 2> $err
$j = Get-Content -LiteralPath $tmp -Raw | ConvertFrom-Json -Depth 80
[pscustomobject]@{side=$j.side; speed=$j.app.targetSpeed; target=$j.targetSteps; max=$env:PROBE_MAX_STEPS; completed=$j.completed; success=$j.success; fell=$j.fell; fail=$j.failReason; phase=$j.finalPhase; stop=$j.stopConfirmedAt; stand=@($j.standSamples).Count; sim=$j.simulatedSeconds} | Format-List
Remove-Item -LiteralPath $tmp,$err -Force -ErrorAction SilentlyContinue
