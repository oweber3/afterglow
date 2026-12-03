param(
  [string]$Pids,
  [int]$IntervalMs = 1000,
  [int]$Count = 0   # 0 = until killed
)
# Prints one JSON line per sample: { t: epoch ms, procs: [{ pid, cpu: seconds, priv: bytes, ws: bytes }] }
$ids = $Pids.Split(",") | Where-Object { $_ } | ForEach-Object { [int]$_ }
$n = 0
while ($true) {
  $procs = @()
  foreach ($id in $ids) {
    $p = Get-Process -Id $id -ErrorAction SilentlyContinue
    if ($p) {
      $procs += [pscustomobject]@{ pid = $id; cpu = $p.TotalProcessorTime.TotalSeconds; priv = $p.PrivateMemorySize64; ws = $p.WorkingSet64 }
    }
  }
  $t = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $o = [pscustomobject]@{ t = $t; procs = $procs }
  [Console]::Out.WriteLine(($o | ConvertTo-Json -Compress -Depth 4))
  [Console]::Out.Flush()
  $n++
  if ($Count -gt 0 -and $n -ge $Count) { break }
  Start-Sleep -Milliseconds $IntervalMs
}
