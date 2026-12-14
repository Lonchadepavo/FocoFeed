# Detiene el servidor local de FocoFeed en segundo plano
$procs = Get-CimInstance Win32_Process | Where-Object {
    $_.CommandLine -like "*uvicorn*app.main:app*" -and $_.CommandLine -like "*FocoFeed*"
}
if (-not $procs) {
    $procs = Get-CimInstance Win32_Process | Where-Object {
        $_.CommandLine -like "*uvicorn*app.main:app*"
    }
}
if ($procs) {
    foreach ($p in $procs) {
        Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
        Write-Host "Servidor FocoFeed detenido (PID $($p.ProcessId))."
    }
} else {
    Write-Host "No había ningún servidor de FocoFeed ejecutándose."
}
