# FocoFeed — Definición de Proyecto

## 1. Visión y Objetivo

**FocoFeed** es una aplicación web personal, sencilla y funcional que actúa como una portada personalizada de vídeos (estilo YouTube), centrada en una temática específica —inicialmente **noticias y divulgación técnica del sector aeroespacial**— sin ruido algorítmico, sin clickbait y sin enlaces rotos.

El objetivo es consumir contenido veraz y de alto rigor técnico de forma curada, con actualización automática dos veces al día (**08:00** y **20:00**) y actualización manual bajo demanda con un clic.

---

## 2. Arquitectura Editorial y Técnica (Principios Base)

### 2.1 Ingesta determinista (RSS y API oficial)

En lugar de hacer scraping complejo de páginas web, el backend se alimenta de fuentes estructuradas y gratuitas:

- **Canales de YouTube sin gastar cuota**: Cualquier canal de YouTube expone de forma nativa un feed Atom/XML público en la URL `https://www.youtube.com/feeds/videos.xml?channel_id=ID_DEL_CANAL`. Con eso se obtienen los últimos vídeos publicados (título, enlace, fecha, miniatura y descripción) sin claves ni límites de peticiones.
- **Descubrimiento en YouTube (opcional / por palabras clave)**: Para rastrear palabras clave fuera de los canales fijos (por ejemplo, `"ECLSS"`, `"Lunar Gateway"`, `"Ariane 6"`, `"Starship"`), la **YouTube Data API v3** ofrece de forma gratuita 100 llamadas diarias en su cupo dedicado a `search.list` (cada una devuelve hasta 50 resultados) y 10.000 unidades diarias para consultar detalles de vídeos o listas (`videos.list`). El usuario puede definir, añadir y eliminar sus propias palabras clave desde la interfaz.
- **Medios de prensa espacial**: Las webs serias del sector (**SpaceNews**, **European Spaceflight**, **Ars Technica Space**, **NASASpaceflight**, **ESA**) mantienen feeds RSS estándar. Sirven para que la app sepa qué ha pasado hoy en el mundo real y pueda cruzarlo con los vídeos que salgan.

### 2.2 Verificación de enlaces y filtrado técnico determinista

Antes de pasar candidatos al "Editor Jefe" o mostrarlos en portada, el pipeline garantiza la calidad técnica de los enlaces:

1. **Lista negra de canales**: Se descartan inmediatamente vídeos de canales bloqueados por el usuario.
2. **Validación de enlace activo (sin vídeos rotos)**:
   - Se consulta el endpoint oficial `oEmbed` de YouTube (`https://www.youtube.com/oembed?url=...&format=json`, gratuito y sin cuota) para verificar que el vídeo existe, es público y está disponible para reproducción.
   - Si existe `YOUTUBE_API_KEY`, se enriquece en lote con `videos.list` (`contentDetails,status,statistics`) para verificar `privacyStatus == "public"`, `embeddable == true`, duración exacta y visualizaciones.
3. **Filtro anti-Shorts**:
   - Si tenemos duración (API v3), se descartan vídeos `<= 65s`.
   - Sin API v3, se filtran heurísticamente por URL (`/shorts/`), etiquetas `#shorts` y comprobación de redirección de `/shorts/{video_id}`.

### 2.3 El "Editor Jefe" con Gemini (Curación programada)

En cada ciclo de actualización (08:00 y 20:00, o al pulsar "Actualizar ahora"), el backend recoge los vídeos recientes y los titulares de prensa espacial del día y los envía en un solo lote a un modelo rápido de Gemini (como **Gemini 4 Hydrogen**, **Gemini 3.8 Flash** o el modelo Flash configurado en `GEMINI_MODEL`) solicitando una salida estructurada en JSON (**Structured Outputs**).

Reglas editoriales definidas en el prompt del sistema:

- **Filtro anti-humo**: Descartar vídeos cortos (Shorts), títulos sensacionalistas sin fuentes nombradas o canales de la lista negra.
- **Puntuación y agrupación**: Valorar del 1 al 10 el rigor técnico de cada vídeo, agrupar los que cubran la misma noticia y seleccionar los mejores del día (5–8 destacados en portada, manteniendo el resto de candidatos válidos accesibles si el usuario quiere explorar).
- **Contexto previo**: Generar una tarjeta con un resumen de dos líneas en español que explique qué aporta realmente el vídeo antes de darle al play, indicando también con qué noticia real de prensa se relaciona cuando aplique.
- **Etiquetado temático**: Asignar etiquetas claras (`Propulsión`, `Lanzadores`, `Misiones Lunares`, `Europa / ESA`, `Hábitats / ECLSS`, `Satélites`, `Astronomía`, `Industria`).

> **Modo degradado elegante (sin claves API)**: Para que la app sea útil desde el minuto uno, si todavía no se ha configurado `GEMINI_API_KEY`, un curador determinista local filtra Shorts, cruza palabras clave con la prensa espacial del día y genera un feed operativo. Si no se ha configurado `YOUTUBE_API_KEY`, la ingesta funciona al 100% con los feeds RSS de YouTube y prensa.

### 2.4 Portada personalizada y minimalista

Con el JSON ya limpio y persistido en **SQLite**, el frontend presenta una interfaz limpia y directa:

- **Cuadrícula de vídeos estilo portada de YouTube**: Tarjetas con miniatura verificada, duración, badge de rigor técnico (`9/10`), título, canal, fecha relativa, resumen editorial de 2 líneas y etiquetas temáticas.
- **Reproductor integrado**: Al hacer clic en una tarjeta se abre un reproductor modal embebido (con enlace directo a YouTube por si el canal restringe embed).
- **Filtros por temática** y selector de vista (*Selección del Editor* vs *Todos los verificados*).
- **Botón rápido "Bloquear canal"** en cada tarjeta para refinar filtros en un clic.
- **Contexto de prensa del día**: Panel desplegable/lateral compacto con los titulares RSS más recientes del sector espacial.
- **Botón de actualización manual ("Actualizar ahora")** junto al indicador de última actualización y próxima ejecución programada (`08:00` / `20:00`).
- **Panel de Configuración**:
  - Gestión de **palabras clave** para descubrimiento en YouTube API.
  - Gestión de **canales RSS de YouTube** (añadir por URL, `@handle` o `channel_id`, y eliminar).
  - Gestión de **medios RSS de prensa**.
  - Gestión de **canales bloqueados** (desbloquear en un clic).

---

## 3. Stack Tecnológico

- **Backend**: Python 3.12 + **FastAPI** + **Uvicorn**.
- **Scheduler**: **APScheduler** (`CronTrigger` a las `08:00` y `20:00` hora local) integrado en el ciclo de vida de la app.
- **Base de datos**: **SQLite** (`data/focofeed.db`), sin servicios externos.
- **Ingesta HTTP/RSS**: `httpx` (asíncrono con concurrencia controlada) + `feedparser`.
- **IA Editorial**: SDK oficial `google-genai` con `response_schema` (Pydantic Structured Outputs).
- **Frontend**: HTML5 + CSS moderno (sin frameworks pesados ni build step) + JavaScript vanilla modular servido directamente por FastAPI.

---

## 4. Estructura del Proyecto

```text
FocoFeed/
├── DEFINICION_PROYECTO.md          # Este documento
├── README.md                       # Guía rápida de despliegue en GitHub Pages y modo local
├── config.json                     # Fuentes (canales RSS, palabras clave, prensa, bloqueados)
├── requirements.txt                # Dependencias Python
├── .env.example                    # Plantilla de variables de entorno para ejecución local
├── .github/workflows/
│   └── update-feed.yml             # GitHub Actions (08:00 y 20:00 Europe/Madrid + manual)
├── scripts/
│   └── build_static_feed.py        # Generador de docs/feed.json (sin exponer secretos)
├── app/
│   ├── __init__.py
│   ├── main.py                     # FastAPI app (modo local opcional), API y scheduler
│   ├── config.py                   # Configuración y lectura de .env
│   ├── database.py                 # Esquema SQLite y helpers de persistencia + seeds
│   ├── ingest.py                   # Ingesta RSS YouTube, YouTube Data API v3 y RSS prensa
│   ├── verifier.py                 # Verificación anti-enlaces rotos (oEmbed) y filtro anti-Shorts
│   ├── curator.py                  # "Editor Jefe" con Gemini Structured Outputs + fallback local
│   └── pipeline.py                 # Orquestador completo para modo local
└── docs/                           # Portada web publicada por GitHub Pages (y servida en local)
    ├── index.html                  # Portada minimalista y modales (player + configuración)
    ├── styles.css                  # Estilos limpios (modo oscuro editorial + modo claro)
    ├── app.js                      # Modo dual automático (GitHub Pages estático / local FastAPI)
    ├── manifest.json               # Manifiesto PWA para anclar a la barra de tareas en cualquier PC
    ├── feed.json                   # Edición curada generada automáticamente a las 08:00 y 20:00
    └── focofeed.ico / icon-*.png   # Iconos de aplicación
```

---

## 5. Despliegue y Planificación de Actualizaciones

- **GitHub Pages + GitHub Actions (modo principal)**:
  - Las claves `GEMINI_API_KEY` y `YOUTUBE_API_KEY` se guardan de forma privada en **GitHub Secrets**.
  - El workflow `.github/workflows/update-feed.yml` se ejecuta automáticamente todos los días a las **08:00** y **20:00** (`Europe/Madrid`, ajustado a horario de verano e invierno) y también permite disparo manual (`workflow_dispatch`).
  - Publica `docs/feed.json` en `main`, que **GitHub Pages** sirve al instante en `https://lonchadepavo.github.io/FocoFeed/`.
- **Modo local (opcional)**:
  - `APScheduler` integrado en FastAPI (`08:00` y `20:00`) + lanzador silencioso `launcher.pyw`.

