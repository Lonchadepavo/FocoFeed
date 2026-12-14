const DEFAULT_GH_REPO = "Lonchadepavo/FocoFeed";
const WORKFLOW_FILE = "update-feed.yml";

const state = {
  mode: "static", // "local" (FastAPI) | "static" (GitHub Pages)
  view: "featured",
  tag: "Todas",
  query: "",
  feedData: null,
  configData: null,
  ghConfigSha: null,
  currentVideo: null,
  hintDismissed: false,
  pollTimer: null,
};

const $ = (id) => document.getElementById(id);

function showToast(msg, duration = 3800, isHtml = false) {
  const el = $("toast");
  if (isHtml) el.innerHTML = msg;
  else el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(el._timer);
  el._timer = setTimeout(() => el.classList.add("hidden"), duration);
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatRelativeTime(iso) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const diffSec = Math.floor((Date.now() - date.getTime()) / 1000);
  if (diffSec < 60) return "ahora mismo";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `hace ${mins} min`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `hace ${hrs} h`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `hace ${days} d`;
  return date.toLocaleDateString("es-ES", { day: "2-digit", month: "short" });
}

function formatClock(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" });
}

function formatDuration(seconds) {
  if (!seconds || seconds <= 0) return "";
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${m}:${String(s).padStart(2, "0")}`;
}

/* === GitHub & LocalStorage helpers (for GitHub Pages mode) === */
function getGhRepo() {
  return (
    localStorage.getItem("focofeed-gh-repo") ||
    state.feedData?.github_repo ||
    DEFAULT_GH_REPO
  ).trim();
}

function getGhToken() {
  return (localStorage.getItem("focofeed-gh-token") || "").trim();
}

function getLocalBlocked() {
  try {
    return JSON.parse(localStorage.getItem("focofeed-local-blocked") || "[]");
  } catch {
    return [];
  }
}

function setLocalBlocked(list) {
  localStorage.setItem("focofeed-local-blocked", JSON.stringify(list));
}

function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

function base64ToUtf8(b64) {
  const binary = atob(b64.replace(/\n/g, ""));
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

async function apiLocal(url, options = {}) {
  const resp = await fetch(url, {
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(data.detail || `Error HTTP ${resp.status}`);
  return data;
}

async function ghApi(path, options = {}) {
  const token = getGhToken();
  const headers = {
    Accept: "application/vnd.github+json",
    ...(options.headers || {}),
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const resp = await fetch(`https://api.github.com${path}`, { ...options, headers });
  if (resp.status === 204) return {};
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data.message || `GitHub API HTTP ${resp.status}`);
  }
  return data;
}

async function readStaticConfig() {
  const repo = getGhRepo();
  const token = getGhToken();
  if (token) {
    const file = await ghApi(`/repos/${repo}/contents/config.json`);
    state.ghConfigSha = file.sha;
    return JSON.parse(base64ToUtf8(file.content));
  }
  const resp = await fetch(`./config.json?t=${Date.now()}`, { cache: "no-store" });
  if (!resp.ok) throw new Error("No se encontró config.json.");
  return resp.json();
}

async function saveStaticConfig(updatedCfg, commitMsg) {
  const repo = getGhRepo();
  const token = getGhToken();
  if (!token) {
    throw new Error(
      "Para guardar cambios permanentes en el repositorio necesitas pegar tu token personal de GitHub en «Configuración → API y GitHub»."
    );
  }
  if (!state.ghConfigSha) {
    const current = await ghApi(`/repos/${repo}/contents/config.json`);
    state.ghConfigSha = current.sha;
  }
  const contentStr = JSON.stringify(updatedCfg, null, 2) + "\n";
  const res = await ghApi(`/repos/${repo}/contents/config.json`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      message: commitMsg,
      content: utf8ToBase64(contentStr),
      sha: state.ghConfigSha,
    }),
  });
  state.ghConfigSha = res.content?.sha || null;
  return updatedCfg;
}

/* === Mode detection === */
async function detectMode() {
  const isLocalHost =
    location.hostname === "127.0.0.1" || location.hostname === "localhost";
  if (!isLocalHost) {
    state.mode = "static";
    return;
  }
  try {
    const resp = await fetch("/api/config", { method: "GET" });
    state.mode = resp.ok ? "local" : "static";
  } catch {
    state.mode = "static";
  }
}

/* === Rendering === */
function setRefreshingUI(isRunning) {
  const btn = $("refreshBtn");
  const icon = $("refreshIcon");
  const label = $("refreshLabel");
  btn.disabled = isRunning;
  icon.classList.toggle("spinning", isRunning);
  label.textContent = isRunning ? "Actualizando…" : "Actualizar";
}

function renderTags(tags) {
  const allTags = ["Todas", ...(tags || [])];
  $("tagBar").innerHTML = allTags
    .map(
      (t) => `
      <button class="tag-pill ${state.tag === t ? "active" : ""}" data-tag="${escapeHtml(t)}">
        ${escapeHtml(t)}
      </button>`
    )
    .join("");

  $("tagBar").querySelectorAll(".tag-pill").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.tag = btn.dataset.tag;
      if (state.mode === "local") loadFeed();
      else renderStaticFeedView();
    });
  });
}

function renderPress(articles) {
  $("pressCount").textContent = String((articles || []).length);
  if (!articles || !articles.length) {
    $("pressList").innerHTML = `<p class="muted-sm">Aún no hay artículos de prensa cargados.</p>`;
    return;
  }
  $("pressList").innerHTML = articles
    .map(
      (a) => `
      <a class="press-item" href="${escapeHtml(a.url)}" target="_blank" rel="noopener noreferrer">
        <div class="press-source">
          <span>${escapeHtml(a.source)}</span>
          <span class="muted-sm">${formatRelativeTime(a.published_at)}</span>
        </div>
        <div class="press-title">${escapeHtml(a.title)}</div>
      </a>`
    )
    .join("");
}

function renderVideos(videos) {
  const grid = $("feedGrid");
  const empty = $("emptyState");

  if (!videos || videos.length === 0) {
    grid.innerHTML = "";
    empty.classList.remove("hidden");
    if (state.feedData?.is_refreshing) {
      $("emptyTitle").textContent = "Ingestando y verificando vídeos recientes…";
      $("emptySubtitle").textContent = "Comprobando feeds RSS, enlaces válidos y curación editorial.";
    } else {
      $("emptyTitle").textContent = "No hay vídeos para este filtro.";
      $("emptySubtitle").textContent = "Cambia de etiqueta, cambia a «Todos los verificados» o pulsa «Actualizar».";
    }
    return;
  }

  empty.classList.add("hidden");
  grid.innerHTML = videos
    .map((v) => {
      const dur = formatDuration(v.duration_seconds);
      const rigorClass = v.rigor_score >= 8 ? "rigor-high" : v.rigor_score >= 6 ? "rigor-mid" : "";
      const sourceLabel = v.matched_keyword
        ? `Keyword: ${v.matched_keyword}`
        : v.source_type === "youtube_api"
        ? "YouTube API"
        : "RSS";

      const pressHtml = v.related_press_title
        ? `<div class="press-ref">Prensa: <a href="${escapeHtml(v.related_press_url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(v.related_press_title)}</a></div>`
        : "";

      const tagsHtml = (v.tags || [])
        .map((t) => `<span class="mini-tag">${escapeHtml(t)}</span>`)
        .join("");

      return `
        <article class="video-card" data-video-id="${escapeHtml(v.video_id)}">
          <div class="thumb-wrap" data-open-video="${escapeHtml(v.video_id)}">
            <img src="${escapeHtml(v.thumbnail_url)}" alt="${escapeHtml(v.title)}" loading="lazy" />
            <div class="thumb-play"><span class="thumb-play-circle">▶</span></div>
            <span class="source-badge">${escapeHtml(sourceLabel)}</span>
            ${dur ? `<span class="duration-badge">${dur}</span>` : ""}
          </div>
          <div class="card-body">
            <h3 class="card-title" data-open-video="${escapeHtml(v.video_id)}">${escapeHtml(v.title)}</h3>
            <div class="card-channel-row">
              <span class="channel-name">${escapeHtml(v.channel_name)}</span>
              <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
                <span class="rigor-badge ${rigorClass}" title="Rigor técnico estimado">${v.rigor_score}/10</span>
                <span>${formatRelativeTime(v.published_at)}</span>
              </div>
            </div>
            <p class="card-summary">${escapeHtml(v.ai_summary || "")}</p>
            ${pressHtml}
            <div class="card-footer">
              <div class="card-tags">${tagsHtml}</div>
              <button
                class="block-btn"
                data-block-channel="${escapeHtml(v.channel_id)}"
                data-block-name="${escapeHtml(v.channel_name)}"
                title="Ocultar y bloquear este canal en futuras actualizaciones"
              >
                Bloquear canal
              </button>
            </div>
          </div>
        </article>`;
    })
    .join("");

  const byId = new Map(videos.map((v) => [v.video_id, v]));
  grid.querySelectorAll("[data-open-video]").forEach((el) => {
    el.addEventListener("click", () => {
      const video = byId.get(el.dataset.openVideo);
      if (video) openPlayer(video);
    });
  });

  grid.querySelectorAll("[data-block-channel]").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      await blockChannel(btn.dataset.blockChannel, btn.dataset.blockName);
    });
  });
}

function updateHeaderStatus(data, featuredCount, allCount) {
  $("topicBadge").textContent = data.topic_name || "Sector Aeroespacial";
  $("countFeatured").textContent = String(featuredCount ?? data.counts?.featured ?? 0);
  $("countAll").textContent = String(allCount ?? data.counts?.all ?? 0);

  $("tabFeatured").classList.toggle("active", state.view === "featured");
  $("tabAll").classList.toggle("active", state.view === "all");

  const run = data.latest_run;
  if (run && run.finished_at) {
    $("lastUpdateText").textContent = `Actualizado ${formatRelativeTime(run.finished_at)} (${formatClock(run.finished_at)})`;
    const isGemini = (run.curator_mode || "").startsWith("gemini:");
    $("curatorBadge").textContent = isGemini
      ? `Editor: ${run.curator_mode.replace("gemini:", "")}`
      : "Editor: Modo local";
  } else if (data.is_refreshing) {
    $("lastUpdateText").textContent = "Primera actualización en curso…";
  }

  const schedHours = (data.schedule?.hours || [8, 20])
    .map((h) => `${String(h).padStart(2, "0")}:00`)
    .join(" y ");
  const nextClock = formatClock(data.schedule?.next_run);
  $("nextRunText").textContent = nextClock
    ? `Próxima auto: ${nextClock} (${schedHours})`
    : `Auto: ${schedHours}`;

  if (state.mode === "local") setRefreshingUI(Boolean(data.is_refreshing));

  const integ = data.integrations || {};
  const missing = [];
  if (!integ.gemini_configured) missing.push("<strong>Gemini</strong> (Editor Jefe IA)");
  if (!integ.youtube_api_configured) missing.push("<strong>YouTube Data API v3</strong> (descubrimiento por palabras clave)");
  if (missing.length && !state.hintDismissed) {
    const where =
      state.mode === "static"
        ? "añadiéndolas en GitHub Secrets"
        : "añadiendo tus claves gratuitas";
    $("setupHintText").innerHTML = `Funcionando con RSS verificados. Puedes activar ${missing.join(" y ")} ${where}.`;
    $("setupHint").classList.remove("hidden");
  } else {
    $("setupHint").classList.add("hidden");
  }

  clearTimeout(state.pollTimer);
  if (state.mode === "local" && data.is_refreshing) {
    state.pollTimer = setTimeout(loadFeed, 2500);
  }
}

function renderStaticFeedView() {
  const data = state.feedData;
  if (!data) return;

  const localBlocked = new Set(getLocalBlocked().map((b) => b.channel_id));
  const visibleBase = (data.videos || []).filter((v) => !localBlocked.has(v.channel_id));

  const featuredPool = visibleBase.filter((v) => v.is_featured);
  let filtered = state.view === "featured" ? featuredPool : visibleBase;

  if (state.tag && state.tag !== "Todas") {
    filtered = filtered.filter((v) => (v.tags || []).includes(state.tag));
  }
  const q = state.query.trim().toLowerCase();
  if (q) {
    filtered = filtered.filter((v) => {
      const hay = `${v.title} ${v.channel_name} ${v.ai_summary || ""} ${(v.tags || []).join(" ")}`.toLowerCase();
      return hay.includes(q);
    });
  }

  updateHeaderStatus(data, featuredPool.length, visibleBase.length);
  renderTags(data.tags);
  renderPress(data.press_articles);
  renderVideos(filtered);
}

async function loadFeed() {
  if (state.mode === "local") {
    const params = new URLSearchParams({ view: state.view });
    if (state.tag && state.tag !== "Todas") params.set("tag", state.tag);
    if (state.query.trim()) params.set("q", state.query.trim());
    try {
      const data = await apiLocal(`/api/feed?${params.toString()}`);
      state.feedData = data;
      updateHeaderStatus(data);
      renderTags(data.tags);
      renderPress(data.press_articles);
      renderVideos(data.videos);
    } catch (err) {
      showToast(`Error cargando el feed: ${err.message}`);
    }
    return;
  }

  // Static / GitHub Pages mode
  try {
    const resp = await fetch(`./feed.json?t=${Date.now()}`, { cache: "no-store" });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    state.feedData = await resp.json();
    renderStaticFeedView();
  } catch (err) {
    showToast(`No se pudo cargar feed.json: ${err.message}`);
  }
}

async function pollGitHubWorkflow(repo, dispatchedAtMs) {
  for (let i = 0; i < 36; i++) {
    await new Promise((r) => setTimeout(r, 4000));
    try {
      const runs = await ghApi(`/repos/${repo}/actions/workflows/${WORKFLOW_FILE}/runs?per_page=3`);
      const latest = (runs.workflow_runs || []).find(
        (r) => new Date(r.created_at).getTime() >= dispatchedAtMs - 15000
      );
      if (!latest) continue;
      if (latest.status === "completed") {
        setRefreshingUI(false);
        if (latest.conclusion === "success") {
          showToast("Workflow completado. Recargando portada actualizada…", 4500);
          setTimeout(loadFeed, 6000);
        } else {
          showToast(`El workflow terminó con estado: ${latest.conclusion}.`, 5000);
        }
        return;
      }
    } catch {
      // Keep waiting gently
    }
  }
  setRefreshingUI(false);
  showToast("Actualización enviada. Recarga en unos segundos para ver los cambios.");
}

async function triggerManualRefresh() {
  if (state.mode === "local") {
    setRefreshingUI(true);
    showToast("Actualizando feeds RSS, verificando enlaces y curando portada…", 5000);
    try {
      const res = await apiLocal("/api/refresh", { method: "POST" });
      if (res.status === "already_running") {
        showToast("Ya había una actualización en curso.");
      } else {
        showToast(
          `Feed actualizado: ${res.featured_count} en portada · ${res.verified_count} verificados (${res.curator_mode}).`
        );
      }
      await loadFeed();
    } catch (err) {
      showToast(`Error al actualizar: ${err.message}`, 5000);
      setRefreshingUI(false);
    }
    return;
  }

  // Static / GitHub Pages mode
  const repo = getGhRepo();
  const token = getGhToken();
  if (!token) {
    await loadFeed();
    const actionsUrl = `https://github.com/${repo}/actions/workflows/${WORKFLOW_FILE}`;
    showToast(
      `Feed recargado. Para regenerarlo ahora desde GitHub, pulsa «Run workflow» en <a href="${escapeHtml(actionsUrl)}" target="_blank" rel="noopener noreferrer">GitHub Actions ↗</a> (o añade tu token en Configuración).`,
      6500,
      true
    );
    return;
  }

  setRefreshingUI(true);
  showToast("Disparando actualización en GitHub Actions (~30-45 s)…", 5500);
  try {
    const nowMs = Date.now();
    await ghApi(`/repos/${repo}/actions/workflows/${WORKFLOW_FILE}/dispatches`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ref: "main" }),
    });
    pollGitHubWorkflow(repo, nowMs);
  } catch (err) {
    setRefreshingUI(false);
    showToast(`No se pudo disparar GitHub Actions: ${err.message}`, 5500);
  }
}

/* === Player Modal === */
function openPlayer(video) {
  state.currentVideo = video;
  $("playerTitle").textContent = video.title;
  $("playerChannel").textContent = video.channel_name;
  $("playerDate").textContent = ` · ${formatRelativeTime(video.published_at)} · Rigor ${video.rigor_score}/10`;
  $("playerSummary").textContent = video.ai_summary || video.description || "";
  $("playerExternalLink").href = video.url;
  $("playerIframe").src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(video.video_id)}?autoplay=1&rel=0`;

  if (video.related_press_title) {
    $("playerPressRef").innerHTML = `Noticia de prensa relacionada: <a href="${escapeHtml(video.related_press_url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(video.related_press_title)} ↗</a>`;
    $("playerPressRef").classList.remove("hidden");
  } else {
    $("playerPressRef").classList.add("hidden");
  }

  $("playerTags").innerHTML = (video.tags || [])
    .map((t) => `<span class="mini-tag">${escapeHtml(t)}</span>`)
    .join("");

  $("playerModal").classList.remove("hidden");
}

function closePlayer() {
  $("playerModal").classList.add("hidden");
  $("playerIframe").src = "";
  state.currentVideo = null;
}

async function blockChannel(channelId, channelName) {
  if (state.mode === "local") {
    try {
      await apiLocal("/api/blocked-channels", {
        method: "POST",
        body: JSON.stringify({ channel_id: channelId, channel_name: channelName }),
      });
      showToast(`Canal «${channelName}» bloqueado. Puedes desbloquearlo en Configuración.`);
      if (state.currentVideo?.channel_id === channelId) closePlayer();
      await loadFeed();
    } catch (err) {
      showToast(`No se pudo bloquear: ${err.message}`);
    }
    return;
  }

  // Static mode: hide immediately in browser + sync to config.json if token is set
  const local = getLocalBlocked();
  if (!local.some((b) => b.channel_id === channelId)) {
    local.push({ channel_id: channelId, channel_name: channelName });
    setLocalBlocked(local);
  }
  if (state.currentVideo?.channel_id === channelId) closePlayer();
  renderStaticFeedView();

  if (getGhToken()) {
    try {
      const cfg = await readStaticConfig();
      cfg.blocked_channels = cfg.blocked_channels || [];
      if (!cfg.blocked_channels.some((b) => b.channel_id === channelId)) {
        cfg.blocked_channels.push({ channel_id: channelId, channel_name: channelName });
        await saveStaticConfig(cfg, `chore(config): bloquear canal ${channelName}`);
      }
      showToast(`Canal «${channelName}» bloqueado y guardado en config.json.`);
    } catch (err) {
      showToast(`Ocultado en este navegador (error al sincronizar GitHub: ${err.message})`);
    }
  } else {
    showToast(`Canal «${channelName}» ocultado en este navegador. Con token de GitHub se sincroniza en todos tus PCs.`);
  }
}

/* === Configuration Modal === */
function switchConfigTab(tabName) {
  document.querySelectorAll(".cfg-tab").forEach((b) => {
    b.classList.toggle("active", b.dataset.tab === tabName);
  });
  document.querySelectorAll(".cfg-pane").forEach((p) => {
    p.classList.toggle("hidden", p.id !== `cfgTab-${tabName}`);
  });
}

async function openConfig(initialTab = "keywords") {
  $("configModal").classList.remove("hidden");
  switchConfigTab(initialTab);
  await loadConfig();
}

function closeConfig() {
  $("configModal").classList.add("hidden");
}

async function loadConfig() {
  try {
    if (state.mode === "local") {
      state.configData = await apiLocal("/api/config");
      renderConfigLocal(state.configData);
    } else {
      const cfg = await readStaticConfig();
      state.configData = cfg;
      renderConfigStatic(cfg);
    }
  } catch (err) {
    showToast(`Error cargando configuración: ${err.message}`);
  }
}

function renderConfigLists({ keywords, channels, pressFeeds, blockedChannels }) {
  $("keywordsList").innerHTML = keywords.length
    ? keywords
        .map(
          (k) => `
          <div class="item-row">
            <span>${escapeHtml(k.phrase)}</span>
            <button class="btn btn-sm btn-danger-ghost" data-del-kw="${escapeHtml(k.id)}">Eliminar</button>
          </div>`
        )
        .join("")
    : `<p class="muted-sm">No hay palabras clave configuradas.</p>`;

  $("keywordsList").querySelectorAll("[data-del-kw]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        if (state.mode === "local") {
          await apiLocal(`/api/keywords/${btn.dataset.delKw}`, { method: "DELETE" });
        } else {
          const cfg = await readStaticConfig();
          cfg.keywords = (cfg.keywords || []).filter((p) => p !== btn.dataset.delKw);
          await saveStaticConfig(cfg, `chore(config): eliminar keyword "${btn.dataset.delKw}"`);
        }
        showToast("Palabra clave eliminada.");
        await loadConfig();
      } catch (err) {
        showToast(err.message, 5000);
      }
    });
  });

  $("channelsList").innerHTML = channels.length
    ? channels
        .map(
          (c) => `
          <div class="item-row">
            <div class="item-row-meta">
              <strong>${escapeHtml(c.name || c.channel_id)}</strong>
              <span class="item-row-sub">${escapeHtml(c.channel_id)}${c.notes ? ` · ${escapeHtml(c.notes)}` : ""}</span>
            </div>
            <button class="btn btn-sm btn-danger-ghost" data-del-ch="${escapeHtml(c.channel_id)}">Quitar</button>
          </div>`
        )
        .join("")
    : `<p class="muted-sm">No hay canales RSS configurados.</p>`;

  $("channelsList").querySelectorAll("[data-del-ch]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        if (state.mode === "local") {
          await apiLocal(`/api/channels/${encodeURIComponent(btn.dataset.delCh)}`, { method: "DELETE" });
        } else {
          const cfg = await readStaticConfig();
          cfg.channels = (cfg.channels || []).filter((c) => c.channel_id !== btn.dataset.delCh);
          await saveStaticConfig(cfg, `chore(config): quitar canal ${btn.dataset.delCh}`);
        }
        showToast("Canal eliminado.");
        await loadConfig();
      } catch (err) {
        showToast(err.message, 5000);
      }
    });
  });

  $("pressFeedsList").innerHTML = pressFeeds.length
    ? pressFeeds
        .map(
          (p) => `
          <div class="item-row">
            <div class="item-row-meta">
              <strong>${escapeHtml(p.name)}</strong>
              <span class="item-row-sub">${escapeHtml(p.url)}</span>
            </div>
            <button class="btn btn-sm btn-danger-ghost" data-del-press="${escapeHtml(p.id)}">Quitar</button>
          </div>`
        )
        .join("")
    : `<p class="muted-sm">No hay medios RSS configurados.</p>`;

  $("pressFeedsList").querySelectorAll("[data-del-press]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        if (state.mode === "local") {
          await apiLocal(`/api/press-feeds/${btn.dataset.delPress}`, { method: "DELETE" });
        } else {
          const cfg = await readStaticConfig();
          cfg.press_feeds = (cfg.press_feeds || []).filter((p) => p.url !== btn.dataset.delPress);
          await saveStaticConfig(cfg, `chore(config): quitar medio RSS`);
        }
        showToast("Medio RSS eliminado.");
        await loadConfig();
      } catch (err) {
        showToast(err.message, 5000);
      }
    });
  });

  $("blockedList").innerHTML = blockedChannels.length
    ? blockedChannels
        .map(
          (b) => `
          <div class="item-row">
            <div class="item-row-meta">
              <strong>${escapeHtml(b.channel_name || b.channel_id)}</strong>
              <span class="item-row-sub">${escapeHtml(b.channel_id)}</span>
            </div>
            <button class="btn btn-sm btn-ghost" data-unblock-ch="${escapeHtml(b.channel_id)}">Desbloquear</button>
          </div>`
        )
        .join("")
    : `<p class="muted-sm">No tienes ningún canal bloqueado.</p>`;

  $("blockedList").querySelectorAll("[data-unblock-ch]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const cid = btn.dataset.unblockCh;
      try {
        if (state.mode === "local") {
          await apiLocal(`/api/blocked-channels/${encodeURIComponent(cid)}`, { method: "DELETE" });
          await loadFeed();
        } else {
          setLocalBlocked(getLocalBlocked().filter((b) => b.channel_id !== cid));
          if (getGhToken()) {
            const cfg = await readStaticConfig();
            cfg.blocked_channels = (cfg.blocked_channels || []).filter((b) => b.channel_id !== cid);
            await saveStaticConfig(cfg, `chore(config): desbloquear canal ${cid}`);
          }
          renderStaticFeedView();
        }
        showToast("Canal desbloqueado.");
        await loadConfig();
      } catch (err) {
        showToast(err.message, 5000);
      }
    });
  });
}

function renderConfigLocal(cfg) {
  $("githubModeBox").classList.add("hidden");
  $("localKeysGroup").classList.remove("hidden");

  renderConfigLists({
    keywords: cfg.keywords || [],
    channels: cfg.channels || [],
    pressFeeds: cfg.press_feeds || [],
    blockedChannels: cfg.blocked_channels || [],
  });

  const hrs = (cfg.schedule?.hours || [8, 20]).map((h) => `${String(h).padStart(2, "0")}:00`).join(" y ");
  $("cfgScheduleInfo").textContent = `${hrs} (${cfg.schedule?.timezone || "local"})`;
  $("setTopicName").value = cfg.topic_name || "Sector Aeroespacial";
  $("setMaxFeatured").value = cfg.settings?.max_featured_videos || 8;
  $("setGeminiModel").value = cfg.settings?.gemini_model || "gemini-2.5-flash";
  $("setGeminiKey").value = "";
  $("setYtKey").value = "";

  const gStat = $("geminiKeyStatus");
  gStat.textContent = cfg.settings?.gemini_configured ? "● Configurada" : "○ No configurada";
  gStat.classList.toggle("ok", Boolean(cfg.settings?.gemini_configured));

  const yStat = $("ytKeyStatus");
  yStat.textContent = cfg.settings?.youtube_api_configured ? "● Configurada" : "○ No configurada";
  yStat.classList.toggle("ok", Boolean(cfg.settings?.youtube_api_configured));
}

function renderConfigStatic(cfg) {
  $("githubModeBox").classList.remove("hidden");
  $("localKeysGroup").classList.add("hidden");

  // Merge repo blocked_channels with local browser blocked list
  const mergedBlockedMap = new Map();
  for (const b of cfg.blocked_channels || []) mergedBlockedMap.set(b.channel_id, b);
  for (const b of getLocalBlocked()) mergedBlockedMap.set(b.channel_id, b);

  renderConfigLists({
    keywords: (cfg.keywords || []).map((phrase) => ({ id: phrase, phrase })),
    channels: cfg.channels || [],
    pressFeeds: (cfg.press_feeds || []).map((p) => ({ id: p.url, ...p })),
    blockedChannels: Array.from(mergedBlockedMap.values()),
  });

  const hrs = (cfg.schedule_hours || [8, 20]).map((h) => `${String(h).padStart(2, "0")}:00`).join(" y ");
  $("cfgScheduleInfo").textContent = `${hrs} (${cfg.timezone || "Europe/Madrid"}) vía GitHub Actions`;

  const repo = getGhRepo();
  $("ghRepoInput").value = repo;
  $("ghTokenInput").value = "";
  $("ghSecretsLink").href = `https://github.com/${repo}/settings/secrets/actions`;
  $("ghActionsLink").href = `https://github.com/${repo}/actions/workflows/${WORKFLOW_FILE}`;

  const tokStat = $("ghTokenStatus");
  const hasTok = Boolean(getGhToken());
  tokStat.textContent = hasTok ? "● Conectado en este navegador" : "○ Solo lectura";
  tokStat.classList.toggle("ok", hasTok);

  const integ = state.feedData?.integrations || {};
  $("ghGeminiStatus").textContent = integ.gemini_configured ? `● Activo (${integ.gemini_model})` : "○ No configurado";
  $("ghYtStatus").textContent = integ.youtube_api_configured ? "● Activo" : "○ No configurado";

  $("setTopicName").value = cfg.topic_name || "Sector Aeroespacial";
  $("setMaxFeatured").value = cfg.max_featured_videos || 8;
  $("setGeminiModel").value = cfg.gemini_model || "gemini-2.5-flash";
}

/* === Event Bindings === */
function initEvents() {
  const savedTheme = localStorage.getItem("focofeed-theme") || "dark";
  document.documentElement.setAttribute("data-theme", savedTheme);
  $("themeToggleBtn").addEventListener("click", () => {
    const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    localStorage.setItem("focofeed-theme", next);
  });

  $("tabFeatured").addEventListener("click", () => {
    state.view = "featured";
    if (state.mode === "local") loadFeed();
    else renderStaticFeedView();
  });
  $("tabAll").addEventListener("click", () => {
    state.view = "all";
    if (state.mode === "local") loadFeed();
    else renderStaticFeedView();
  });

  let searchTimer;
  $("searchInput").addEventListener("input", (e) => {
    state.query = e.target.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      if (state.mode === "local") loadFeed();
      else renderStaticFeedView();
    }, 180);
  });

  $("refreshBtn").addEventListener("click", triggerManualRefresh);
  $("pressToggleBtn").addEventListener("click", () => $("pressPanel").classList.toggle("hidden"));
  $("closePressBtn").addEventListener("click", () => $("pressPanel").classList.add("hidden"));

  $("configBtn").addEventListener("click", () => openConfig("keywords"));
  $("openApiConfigBtn").addEventListener("click", () => openConfig("api"));
  $("dismissHintBtn").addEventListener("click", () => {
    state.hintDismissed = true;
    $("setupHint").classList.add("hidden");
  });

  $("closePlayerBtn").addEventListener("click", closePlayer);
  $("playerModal").addEventListener("click", (e) => {
    if (e.target === $("playerModal")) closePlayer();
  });
  $("playerBlockBtn").addEventListener("click", () => {
    if (state.currentVideo) blockChannel(state.currentVideo.channel_id, state.currentVideo.channel_name);
  });

  $("closeConfigBtn").addEventListener("click", closeConfig);
  $("configModal").addEventListener("click", (e) => {
    if (e.target === $("configModal")) closeConfig();
  });
  document.querySelectorAll(".cfg-tab").forEach((btn) => {
    btn.addEventListener("click", () => switchConfigTab(btn.dataset.tab));
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      closePlayer();
      closeConfig();
    }
  });

  // Add Keyword
  $("addKeywordForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const phrase = $("keywordInput").value.trim();
    if (!phrase) return;
    try {
      if (state.mode === "local") {
        await apiLocal("/api/keywords", { method: "POST", body: JSON.stringify({ phrase }) });
      } else {
        const cfg = await readStaticConfig();
        cfg.keywords = cfg.keywords || [];
        if (!cfg.keywords.includes(phrase)) {
          cfg.keywords.push(phrase);
          await saveStaticConfig(cfg, `chore(config): añadir keyword "${phrase}"`);
        }
      }
      $("keywordInput").value = "";
      showToast(`Palabra clave «${phrase}» añadida.`);
      await loadConfig();
    } catch (err) {
      showToast(err.message, 5500);
    }
  });

  // Add Channel
  $("addChannelForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const input = $("channelInput").value.trim();
    if (!input) return;
    const btn = $("addChannelSubmit");
    btn.disabled = true;
    btn.textContent = "Guardando…";
    try {
      if (state.mode === "local") {
        const ch = await apiLocal("/api/channels", { method: "POST", body: JSON.stringify({ input }) });
        showToast(`Canal añadido y verificado: ${ch.name}`);
      } else {
        const cfg = await readStaticConfig();
        cfg.channels = cfg.channels || [];
        cfg.channels.push({ channel_id: input, name: input, notes: "" });
        await saveStaticConfig(cfg, `chore(config): añadir canal ${input}`);
        showToast(`Canal «${input}» guardado. GitHub Actions lo resolverá automáticamente al actualizar.`);
      }
      $("channelInput").value = "";
      await loadConfig();
    } catch (err) {
      showToast(err.message, 5500);
    } finally {
      btn.disabled = false;
      btn.textContent = "Añadir canal";
    }
  });

  // Add Press Feed
  $("addPressForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = $("pressNameInput").value.trim();
    const url = $("pressUrlInput").value.trim();
    if (!name || !url) return;
    try {
      if (state.mode === "local") {
        await apiLocal("/api/press-feeds", { method: "POST", body: JSON.stringify({ name, url }) });
      } else {
        const cfg = await readStaticConfig();
        cfg.press_feeds = cfg.press_feeds || [];
        cfg.press_feeds.push({ name, url });
        await saveStaticConfig(cfg, `chore(config): añadir medio RSS ${name}`);
      }
      $("pressNameInput").value = "";
      $("pressUrlInput").value = "";
      showToast(`Medio RSS «${name}» añadido.`);
      await loadConfig();
    } catch (err) {
      showToast(err.message, 5500);
    }
  });

  // GitHub browser token form
  $("ghTokenForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const repo = $("ghRepoInput").value.trim() || DEFAULT_GH_REPO;
    const token = $("ghTokenInput").value.trim();
    localStorage.setItem("focofeed-gh-repo", repo);
    if (token) localStorage.setItem("focofeed-gh-token", token);
    state.ghConfigSha = null;
    showToast("Conexión con GitHub guardada en este navegador.");
    await loadConfig();
  });

  $("ghClearTokenBtn").addEventListener("click", async () => {
    localStorage.removeItem("focofeed-gh-token");
    state.ghConfigSha = null;
    showToast("Token de GitHub borrado de este navegador.");
    await loadConfig();
  });

  // Editorial settings form
  $("settingsForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const topicName = $("setTopicName").value.trim();
    const maxFeatured = Number($("setMaxFeatured").value) || 8;
    const geminiModel = $("setGeminiModel").value.trim();

    try {
      if (state.mode === "local") {
        const payload = {
          topic_name: topicName,
          max_featured_videos: maxFeatured,
          gemini_model: geminiModel,
        };
        const gKey = $("setGeminiKey").value.trim();
        const yKey = $("setYtKey").value.trim();
        if (gKey) payload.gemini_api_key = gKey;
        if (yKey) payload.youtube_api_key = yKey;
        await apiLocal("/api/settings", { method: "PUT", body: JSON.stringify(payload) });
        showToast("Ajustes guardados. Pulsa «Actualizar» para aplicarlos.");
        await loadConfig();
        await loadFeed();
      } else {
        const cfg = await readStaticConfig();
        if (topicName) cfg.topic_name = topicName;
        cfg.max_featured_videos = Math.max(3, Math.min(20, maxFeatured));
        if (geminiModel) cfg.gemini_model = geminiModel;
        await saveStaticConfig(cfg, "chore(config): actualizar ajustes editoriales");
        showToast("Ajustes guardados en config.json. Pulsa «Actualizar» para regenerar el feed.");
        await loadConfig();
      }
    } catch (err) {
      showToast(err.message, 5500);
    }
  });
}

(async function bootstrap() {
  initEvents();
  await detectMode();
  await loadFeed();
})();
