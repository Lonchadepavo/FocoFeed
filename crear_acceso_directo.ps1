# Crea el acceso directo FocoFeed.lnk (listo para anclar a la barra de tareas)
$ErrorActionPreference = "Stop"
$Root = $PSScriptRoot
$PythonW = Join-Path $Root ".venv\Scripts\pythonw.exe"
$Launcher = Join-Path $Root "launcher.pyw"
$Icon = Join-Path $Root "docs\focofeed.ico"

if (-not (Test-Path $PythonW)) {
    throw "No se encontró $PythonW. Ejecuta primero start.ps1 para crear .venv."
}

$WshShell = New-Object -ComObject WScript.Shell

$Targets = @(
    (Join-Path $Root "FocoFeed.lnk"),
    (Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\FocoFeed.lnk")
)

foreach ($LnkPath in $Targets) {
    $Shortcut = $WshShell.CreateShortcut($LnkPath)
    $Shortcut.TargetPath = $PythonW
    $Shortcut.Arguments = "`"$Launcher`""
    $Shortcut.WorkingDirectory = $Root
    $Shortcut.IconLocation = "$Icon,0"
    $Shortcut.Description = "FocoFeed - Feed aeroespacial verificado"
    $Shortcut.Save()
    Write-Host "Acceso directo creado: $LnkPath"
}
