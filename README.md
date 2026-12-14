# FocoFeed

Feed personalizado de vídeos (estilo portada de YouTube) centrado en una temática específica —preconfigurado para **actualidad del sector aeroespacial**— con ingesta determinista por RSS y YouTube Data API v3, verificación anti-enlaces rotos, curación editorial con Gemini (Structured Outputs) y actualización automática a las **08:00** y **20:00** (`Europe/Madrid`).

Consulta [DEFINICION_PROYECTO.md](DEFINICION_PROYECTO.md) para ver la arquitectura detallada.

---

## Modo GitHub Pages + GitHub Actions (acceso desde cualquier ordenador)

Una vez subido a `https://github.com/Lonchadepavo/FocoFeed`:

1. **Activar GitHub Pages** (solo la primera vez):
   - Ve a **Settings → Pages → Build and deployment**:
     - Source: **Deploy from a branch**
     - Branch: **`main`** / Folder: **`/docs`** → **Save**.
   - En ~1 minuto tu portada quedará publicada en:
     `https://lonchadepavo.github.io/FocoFeed/`
2. **Añadir tus claves privadas (opcionales, pero recomendadas)**:
   - Ve a **Settings → Secrets and variables → Actions → New repository secret**:
     - `GEMINI_API_KEY`: clave gratuita de [Google AI Studio](https://aistudio.google.com/apikey) para el *Editor Jefe* con resúmenes en español y rigor 1–10.
     - `YOUTUBE_API_KEY`: clave gratuita de YouTube Data API v3 para el descubrimiento por **palabras clave personalizadas**.
3. **Instalar en la barra de tareas en cualquier ordenador**:
   - Abre `https://lonchadepavo.github.io/FocoFeed/` en Chrome o Edge y pulsa el icono de **Instalar FocoFeed** en la barra de direcciones (o *Aplicaciones → Instalar este sitio como aplicación*) y ánclalo a la barra de tareas.
4. **Activar botones de edición/actualización desde la web (opcional)**:
   - Crea un [Fine-grained Personal Access Token](https://github.com/settings/personal-access-tokens/new) limitado únicamente al repositorio `FocoFeed` con permisos **Contents (Read & Write)** y **Actions (Read & Write)**.
   - Pégalo en **Configuración → API y GitHub** dentro de la web (solo se guarda en tu navegador, nunca en el repo).

---

## Modo local (opcional)

También puedes ejecutar FocoFeed en local con FastAPI + SQLite:

```powershell
.\start.ps1
```

O crear un acceso directo silencioso en Windows con `.\crear_acceso_directo.ps1`.
