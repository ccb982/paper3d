foreach ($f in @('.tmp/left_fast.json','.tmp/gdebug.json','.tmp/stop20_fast.json','.tmp/realr_fast.json','.tmp/fastcorr_0.json','.tmp/fastcorr_1.json')) {
  if (Test-Path -LiteralPath $f) {
    $j = Get-Content -LiteralPath $f -Raw | ConvertFrom-Json
    [pscustomobject]@{
      file = $f
      side = $j.side
      target = $j.targetSteps
      completed = $j.completed
      success = $j.success
      fail = $j.failReason
      phase = $j.finalPhase
      sim = $j.simulatedSeconds
      speed = ($j.speed | ConvertTo-Json -Compress)
      stand = @($j.standSamples).Count
      app = ($j.app | ConvertTo-Json -Compress)
    }
  }
}
