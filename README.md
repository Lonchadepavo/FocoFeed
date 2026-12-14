# FocoFeed

Feed personalizado de vídeos (estilo portada de YouTube) centrado en el **sector aeroespacial**, 100 % determinista (sin necesidad de claves de IA), con ingesta por RSS y YouTube Data API v3, verificación anti-enlaces rotos, filtro anti-Shorts y actualización automática a las **08:00** y **20:00** (`Europe/Madrid`).

Consulta [DEFINICION_PROYECTO.md](DEFINICION_PROYECTO.md) para ver la arquitectura detallada.

---

## Modo GitHub Pages + GitHub Actions (acceso desde cualquier ordenador)

1. **Activar GitHub Pages** (solo la primera vez):
   - Ve a **Settings → Pages → Build and deployment**:
     - Source: **Deploy from a branch**
     - Branch: **`main`** / Folder: **`/docs`** → **Save**.
   - Tu portada quedará publicada en:
     `https://lonchadepavo.github.io/FocoFeed/`
2. **(Opcional) Activar descubrimiento por palabras clave con YouTube Data API v3**:
   - Ve a **Settings → Secrets and variables → Actions → New repository secret**:
     - `YOUTUBE_API_KEY`: clave gratuita de YouTube Data API v3 (10.000 unidades/día gratis).
   - Sin esta clave, FocoFeed sigue funcionando al 100 % con los 12 canales RSS verificados y los 4 medios de prensa espacial.
3. **Instalar en la barra de tareas en cualquier ordenador**:
   - Abre `https://lonchadepavo.github.io/FocoFeed/` en Chrome o Edge y pulsa el icono de **Instalar FocoFeed** en la barra de direcciones (o *Aplicaciones → Instalar este sitio como aplicación*) → **Anclar a la barra de tareas**.
4. **(Opcional) Editar palabras clave / bloquear canales / actualizar desde la web**:
   - Crea un [Fine-grained Personal Access Token](https://github.com/settings/personal-access-tokens/new) limitado únicamente al repositorio `FocoFeed` con permisos **Contents (Read & Write)** y **Actions (Read & Write)**.
   - Pégalo en **Configuración → API y GitHub** dentro de la web (solo se guarda en tu navegador, nunca en el repo).

---

## Modo local (opcional)

También puedes ejecutar FocoFeed en local con FastAPI + SQLite:

```powershell
.\start.ps1
```

O crear un acceso directo silencioso en Windows con `.\crear_acceso_directo.ps1`.
