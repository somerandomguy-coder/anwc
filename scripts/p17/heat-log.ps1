# Logs GPU temperature, load and power every 30 s while local runs are going. Stop with Ctrl+C or by its process id.
param([string]$Log = "$HOME\anwc-p17\gpu-heat.csv")
if (-not (Test-Path $Log)) { "time,temp_c,util_pct,mem_mib,power_w" | Out-File -Encoding utf8 $Log }
while ($true) {
  $q = (nvidia-smi --query-gpu=temperature.gpu,utilization.gpu,memory.used,power.draw --format=csv,noheader,nounits) -replace ' ', ''
  "$(Get-Date -Format s),$q" | Out-File -Append -Encoding utf8 $Log
  Start-Sleep 30
}
