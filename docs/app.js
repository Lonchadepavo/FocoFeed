const DEFAULT_GH_REPO = "Lonchadepavo/FocoFeed";
const WORKFLOW_FILE = "update-feed.yml";

const state = {
  mode: "static", // "local" (FastAPI) | "static" (GitHub Pages)
  view: "featured",
  tag: "Todas",
  query: "",
  historyQuery: "",
  hideWatched: localStorage.getItem("focofeed-hide-watched") === "1",
  feedData: null,
  configData: null,
  ghConfigSha: null,
  currentVideo: null,
  hintDismissed: false,
  pollTimer: null,
  isUpdatingWorkflow: false,
  lastFeedFetchMs: 0,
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

function getHistoryMap() {
  try {
    const raw = JSON.parse(localStorage.getItem("focofeed-history-v1") || "{}");
    const map = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};

    // Migrate any legacy focofeed-watched-v1 IDs seamlessly
    const legacyRaw = localStorage.getItem("focofeed-watched-v1");
    if (legacyRaw) {
      try {
        const legacy = JSON.parse(legacyRaw);
        let changed = false;
        for (const [vid, ts] of Object.entries(legacy || {})) {
          if (!map[vid]) {
            map[vid] = {
              video_id: vid,
              url: `https://www.youtube.com/watch?v=${vid}`,
              title: `Vídeo ${vid}`,
              channel_name: "YouTube",
              channel_id: "",
              thumbnail_url: `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`,
              duration_seconds: null,
              tags: [],
              watched_at: typeof ts === "number" ? ts : Date.now(),
            };
            changed = true;
          }
        }
        if (changed) saveHistoryMap(map);
        localStorage.removeItem("focofeed-watched-v1");
      } catch {
        // Ignore malformed legacy storage
      }
    }
    return map;
  } catch {
    return {};
  }
}

function saveHistoryMap(map) {
  const entries = Object.entries(map);
  if (entries.length > 500) {
    entries.sort((a, b) => (b[1]?.watched_at || 0) - (a[1]?.watched_at || 0));
    map = Object.fromEntries(entries.slice(0, 500));
  }
  localStorage.setItem("focofeed-history-v1", JSON.stringify(map));
}

function enrichHistoryFromFeed(videos) {
  if (!videos || !videos.length) return;
  const map = getHistoryMap();
  let changed = false;
  for (const v of videos) {
    const entry = map[v.video_id];
    if (entry && (!entry.channel_id || entry.title === `Vídeo ${v.video_id}`)) {
      map[v.video_id] = {
        ...entry,
        url: v.url || entry.url,
        title: v.title || entry.title,
        channel_name: v.channel_name || entry.channel_name,
        channel_id: v.channel_id || entry.channel_id,
        thumbnail_url: v.thumbnail_url || entry.thumbnail_url,
        duration_seconds: v.duration_seconds ?? entry.duration_seconds,
        tags: v.tags || entry.tags || [],
      };
      changed = true;
    }
  }
  if (changed) saveHistoryMap(map);
}

function isWatched(videoId) {
  return Boolean(getHistoryMap()[videoId]);
}

function setVideoWatched(videoOrId, watched) {
  const map = getHistoryMap();
  const isObj = typeof videoOrId === "object" && videoOrId !== null;
  const videoId = isObj ? videoOrId.video_id : videoOrId;
  if (!videoId) return;

  if (watched) {
    const fromFeed =
      (isObj ? videoOrId : null) ||
      (state.feedData?.videos || []).find((x) => x.video_id === videoId) ||
      map[videoId] ||
      {};
    map[videoId] = {
      video_id: videoId,
      url: fromFeed.url || `https://www.youtube.com/watch?v=${videoId}`,
      title: fromFeed.title || `Vídeo ${videoId}`,
      channel_name: fromFeed.channel_name || "YouTube",
      channel_id: fromFeed.channel_id || "",
      thumbnail_url: fromFeed.thumbnail_url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
      duration_seconds: fromFeed.duration_seconds ?? null,
      rigor_score: fromFeed.rigor_score ?? null,
      rigor_reason: fromFeed.rigor_reason || "",
      ai_summary: fromFeed.ai_summary || "",
      published_at: fromFeed.published_at || "",
      related_press_title: fromFeed.related_press_title || "",
      related_press_url: fromFeed.related_press_url || "",
      tags: fromFeed.tags || [],
      watched_at: Date.now(),
    };
  } else {
    delete map[videoId];
  }
  saveHistoryMap(map);
  updateHistoryBadge();
}

function updateHistoryBadge() {
  const count = Object.keys(getHistoryMap()).length;
  const badge = $("historyCount");
  if (badge) badge.textContent = String(count);
}

function formatWatchedDate(ms) {
  if (!ms) return "";
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const timeStr = d.toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" });
  if (sameDay) return `Hoy · ${timeStr}`;
  const yest = new Date(now);
  yest.setDate(now.getDate() - 1);
  const isYest =
    d.getFullYear() === yest.getFullYear() &&
    d.getMonth() === yest.getMonth() &&
    d.getDate() === yest.getDate();
  if (isYest) return `Ayer · ${timeStr}`;
  return `${d.toLocaleDateString("es-ES", { day: "2-digit", month: "short" })} · ${timeStr}`;
}

function renderHistoryDrawer() {
  const listEl = $("historyList");
  const items = Object.values(getHistoryMap()).sort(
    (a, b) => (b.watched_at || 0) - (a.watched_at || 0)
  );
  updateHistoryBadge();

  const q = state.historyQuery.trim().toLowerCase();
  const filtered = q
    ? items.filter((it) => `${it.title} ${it.channel_name}`.toLowerCase().includes(q))
    : items;

  if (!filtered.length) {
    listEl.innerHTML = `<p class="muted-sm" style="padding:18px 6px;text-align:center;">${
      items.length
        ? "Ningún vídeo del historial coincide con la búsqueda."
        : "Todavía no has visto ningún vídeo. Al abrir cualquiera quedará guardado aquí."
    }</p>`;
    return;
  }

  listEl.innerHTML = filtered
    .map(
      (it) => `
      <div class="history-item">
        <div class="history-thumb" data-history-play="${escapeHtml(it.video_id)}">
          <img src="${escapeHtml(it.thumbnail_url)}" alt="${escapeHtml(it.title)}" loading="lazy" />
        </div>
        <div class="history-meta">
          <h4 class="history-title" data-history-play="${escapeHtml(it.video_id)}">${escapeHtml(it.title)}</h4>
          <div class="history-sub">${escapeHtml(it.channel_name)} · ${formatWatchedDate(it.watched_at)}</div>
          <div class="history-actions">
            <a class="history-link" href="${escapeHtml(it.url)}" target="_blank" rel="noopener noreferrer">YouTube ↗</a>
            <button class="history-remove" data-history-remove="${escapeHtml(it.video_id)}">Quitar</button>
          </div>
        </div>
      </div>`
    )
    .join("");

  const byId = new Map(filtered.map((it) => [it.video_id, it]));
  listEl.querySelectorAll("[data-history-play]").forEach((el) => {
    el.addEventListener("click", () => {
      const it = byId.get(el.dataset.historyPlay);
      if (!it) return;
      // Prefer full feed object if still present, otherwise play from history record
      const live = (state.feedData?.videos || []).find((v) => v.video_id === it.video_id);
      closeHistoryDrawer();
      openPlayer(
        live || {
          ...it,
          rigor_score: it.rigor_score || 8,
          rigor_reason: it.rigor_reason || "Recuperado desde tu historial de vídeos vistos",
        }
      );
    });
  });

  listEl.querySelectorAll("[data-history-remove]").forEach((btn) => {
    btn.addEventListener("click", () => {
      setVideoWatched(btn.dataset.historyRemove, false);
      renderHistoryDrawer();
      rerenderCurrentView();
    });
  });
}

function needsMetadataResolution(entry) {
  if (!entry || !entry.video_id) return false;
  return !entry.title || entry.title === `Vídeo ${entry.video_id}` || entry.channel_name === "YouTube";
}

async function fetchYouTubeOEmbed(videoId) {
  const watchUrl = encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`);
  const endpoints = [
    `https://www.youtube.com/oembed?url=${watchUrl}&format=json`,
    `https://noembed.com/embed?url=${watchUrl}`,
  ];
  for (const url of endpoints) {
    try {
      const resp = await fetch(url);
      if (!resp.ok) continue;
      const data = await resp.json();
      if (data && data.title) {
        return {
          title: data.title,
          channel_name: data.author_name || "YouTube",
          thumbnail_url: data.thumbnail_url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
        };
      }
    } catch {
      // Try next endpoint
    }
  }
  return null;
}

async function resolveMissingHistoryMetadata() {
  const map = getHistoryMap();
  const missing = Object.values(map).filter(needsMetadataResolution);
  if (!missing.length) return;

  let changed = false;
  await Promise.all(
    missing.slice(0, 25).map(async (entry) => {
      const meta = await fetchYouTubeOEmbed(entry.video_id);
      if (!meta) return;
      map[entry.video_id] = {
        ...map[entry.video_id],
        title: meta.title,
        channel_name: meta.channel_name,
        thumbnail_url: meta.thumbnail_url,
      };
      changed = true;
    })
  );

  if (changed) {
    saveHistoryMap(map);
    if (!$("historyBackdrop").classList.contains("hidden")) {
      renderHistoryDrawer();
    }
  }
}

function openHistoryDrawer() {
  renderHistoryDrawer();
  $("historyBackdrop").classList.remove("hidden");
  resolveMissingHistoryMetadata();
}

function closeHistoryDrawer() {
  $("historyBackdrop").classList.add("hidden");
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

function getRigorReason(video) {
  if (video.rigor_reason && video.rigor_reason.trim()) {
    return video.rigor_reason.trim();
  }
  // Fallback for cached feed entries generated before rigor_reason existed
  const parts = ["Base 6 (enlace verificado, no Short)"];
  if (video.source_type === "rss") parts.push("+1 canal seguido por RSS");
  else if (video.matched_keyword) parts.push(`descubierto por keyword «${video.matched_keyword}»`);
  if (video.related_press_title) parts.push("+1 coincide con noticia de prensa del día");
  if ((video.rigor_score || 0) >= 8) parts.push("+2 canal de referencia");
  return parts.join(" · ");
}

function renderVideos(videos) {
  const grid = $("feedGrid");
  const empty = $("emptyState");
  const watchedMap = getHistoryMap();
  updateHistoryBadge();

  const visibleList = state.hideWatched
    ? (videos || []).filter((v) => !watchedMap[v.video_id])
    : (videos || []);

  // Update hide-watched button state & counter against full loaded feed
  const allLoadedVideos = state.feedData?.videos || videos || [];
  const watchedInFeed = allLoadedVideos.filter((v) => watchedMap[v.video_id]).length;
  $("watchedCount").textContent = String(watchedInFeed);
  $("hideWatchedBtn").classList.toggle("active", state.hideWatched);
  $("hideWatchedBtn").setAttribute("aria-pressed", String(state.hideWatched));

  if (!visibleList || visibleList.length === 0) {
    grid.innerHTML = "";
    empty.classList.remove("hidden");
    if (state.feedData?.is_refreshing) {
      $("emptyTitle").textContent = "Ingestando y verificando vídeos recientes…";
      $("emptySubtitle").textContent = "Comprobando feeds RSS, enlaces válidos y curación editorial.";
    } else if (state.hideWatched && (videos || []).length > 0) {
      $("emptyTitle").textContent = "Ya has visto todos los vídeos de esta vista.";
      $("emptySubtitle").textContent = "Desactiva «Ocultar vistos» o cambia a «Todos los verificados».";
    } else {
      $("emptyTitle").textContent = "No hay vídeos para este filtro.";
      $("emptySubtitle").textContent = "Cambia de etiqueta, cambia a «Todos los verificados» o pulsa «Actualizar».";
    }
    return;
  }

  empty.classList.add("hidden");
  grid.innerHTML = visibleList
    .map((v) => {
      const watched = Boolean(watchedMap[v.video_id]);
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

      const rigorReason = getRigorReason(v);
      const tagsHtml = (v.tags || [])
        .map((t) => `<span class="mini-tag">${escapeHtml(t)}</span>`)
        .join("");

      return `
        <article class="video-card ${watched ? "is-watched" : ""}" data-video-id="${escapeHtml(v.video_id)}">
          <div class="thumb-wrap" data-open-video="${escapeHtml(v.video_id)}">
            <img src="${escapeHtml(v.thumbnail_url)}" alt="${escapeHtml(v.title)}" loading="lazy" />
            ${watched ? `<span class="watched-banner">✓ Visto</span><span class="watched-bar"></span>` : ""}
            <div class="thumb-play"><span class="thumb-play-circle">▶</span></div>
            <span class="source-badge">${escapeHtml(sourceLabel)}</span>
            ${dur ? `<span class="duration-badge">${dur}</span>` : ""}
          </div>
          <div class="card-body">
            <h3 class="card-title" data-open-video="${escapeHtml(v.video_id)}">${escapeHtml(v.title)}</h3>
            <div class="card-channel-row">
              <span class="channel-name">${escapeHtml(v.channel_name)}</span>
              <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
                <button
                  type="button"
                  class="rigor-badge ${rigorClass}"
                  data-toggle-rigor="${escapeHtml(v.video_id)}"
                  title="Rigor ${v.rigor_score}/10: ${escapeHtml(rigorReason)} (clic para ver detalle)"
                  aria-expanded="false"
                >
                  ${v.rigor_score}/10 <span class="rigor-badge-info">ⓘ</span>
                </button>
                <span>${formatRelativeTime(v.published_at)}</span>
              </div>
            </div>
            <div class="rigor-reason-box hidden" data-rigor-detail="${escapeHtml(v.video_id)}">
              <strong>Por qué ${v.rigor_score}/10:</strong> ${escapeHtml(rigorReason)}
            </div>
            <p class="card-summary">${escapeHtml(v.ai_summary || "")}</p>
            ${pressHtml}
            <div class="card-footer">
              <div class="card-tags">${tagsHtml}</div>
              <div class="card-footer-actions">
                <button
                  class="watched-toggle-btn"
                  data-toggle-watched="${escapeHtml(v.video_id)}"
                  title="${watched ? "Marcar como no visto" : "Marcar como visto"}"
                >
                  ${watched ? "No visto" : "✓ Visto"}
                </button>
                <button
                  class="block-btn"
                  data-block-channel="${escapeHtml(v.channel_id)}"
                  data-block-name="${escapeHtml(v.channel_name)}"
                  title="Ocultar y bloquear este canal en futuras actualizaciones"
                >
                  Bloquear
                </button>
              </div>
            </div>
          </div>
        </article>`;
    })
    .join("");

  const byId = new Map(visibleList.map((v) => [v.video_id, v]));
  grid.querySelectorAll("[data-open-video]").forEach((el) => {
    el.addEventListener("click", () => {
      const video = byId.get(el.dataset.openVideo);
      if (video) openPlayer(video);
    });
  });

  grid.querySelectorAll("[data-toggle-rigor]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const vid = btn.dataset.toggleRigor;
      const box = grid.querySelector(`[data-rigor-detail="${CSS.escape(vid)}"]`);
      if (!box) return;
      const isHidden = box.classList.toggle("hidden");
      btn.setAttribute("aria-expanded", String(!isHidden));
    });
  });

  grid.querySelectorAll("[data-toggle-watched]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const vid = btn.dataset.toggleWatched;
      const video = byId.get(vid) || vid;
      const next = !isWatched(vid);
      setVideoWatched(video, next);
      rerenderCurrentView();
    });
  });

  grid.querySelectorAll("[data-block-channel]").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      await blockChannel(btn.dataset.blockChannel, btn.dataset.blockName);
    });
  });
}

function rerenderCurrentView() {
  if (state.mode === "static") {
    renderStaticFeedView();
  } else if (state.feedData) {
    renderVideos(state.feedData.videos || []);
  }
}

function updateHeaderStatus(data, featuredCount, allCount) {
  $("topicBadge").textContent = data.topic_name || "Sector Aeroespacial";
  $("countFeatured").textContent = String(featuredCount ?? data.counts?.featured ?? 0);
  $("countAll").textContent = String(allCount ?? data.counts?.all ?? 0);

  $("tabFeatured").classList.toggle("active", state.view === "featured");
  $("tabAll").classList.toggle("active", state.view === "all");

  const run = data.latest_run;
  const integ = data.integrations || {};
  if (run && run.finished_at) {
    $("lastUpdateText").textContent = `Actualizado ${formatRelativeTime(run.finished_at)} (${formatClock(run.finished_at)})`;
    $("curatorBadge").textContent = integ.youtube_api_configured
      ? "RSS + YouTube API"
      : "RSS verificados";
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

function getLastScheduledSlotDate(hours) {
  const sorted = (hours && hours.length ? [...hours] : [8, 20]).map(Number).sort((a, b) => a - b);
  const now = new Date();
  let lastSlot = null;
  for (const h of sorted) {
    const cand = new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, 10, 0, 0);
    if (cand <= now) lastSlot = cand;
  }
  if (!lastSlot) {
    const prev = new Date(now);
    prev.setDate(now.getDate() - 1);
    lastSlot = new Date(prev.getFullYear(), prev.getMonth(), prev.getDate(), sorted[sorted.length - 1], 10, 0, 0);
  }
  return lastSlot;
}

function maybeAutoCatchupRefresh(data) {
  if (state.mode !== "static" || !getGhToken() || state.isUpdatingWorkflow) return;
  const finishedAt = data?.latest_run?.finished_at;
  if (!finishedAt) return;
  const lastRunMs = new Date(finishedAt).getTime();
  if (Number.isNaN(lastRunMs)) return;

  const lastSlot = getLastScheduledSlotDate(data.schedule?.hours || [8, 20]);
  // Give GitHub Actions a 15-minute grace window after 08:00/20:00 before auto-catching up
  const graceMs = lastSlot.getTime() + 15 * 60 * 1000;
  if (Date.now() < graceMs) return;

  // If the latest feed is older than the scheduled slot (minus 30 min tolerance), trigger catch-up once
  if (lastRunMs < lastSlot.getTime() - 30 * 60 * 1000) {
    const lastAttempt = Number(localStorage.getItem("focofeed-last-auto-dispatch") || "0");
    if (Date.now() - lastAttempt < 20 * 60 * 1000) return;
    localStorage.setItem("focofeed-last-auto-dispatch", String(Date.now()));
    const slotClock = lastSlot.toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" });
    triggerManualRefresh(`La edición automática de las ${slotClock.slice(0, 2)}:00 iba con retraso en GitHub; actualizando ahora…`);
  }
}

async function loadFeed() {
  state.lastFeedFetchMs = Date.now();
  if (state.mode === "local") {
    const params = new URLSearchParams({ view: state.view });
    if (state.tag && state.tag !== "Todas") params.set("tag", state.tag);
    if (state.query.trim()) params.set("q", state.query.trim());
    try {
      const data = await apiLocal(`/api/feed?${params.toString()}`);
      state.feedData = data;
      enrichHistoryFromFeed(data.videos);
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
    if (getGhToken()) {
      try {
        const file = await ghApi(`/repos/${getGhRepo()}/contents/docs/feed.json?ref=main`);
        state.feedData = JSON.parse(base64ToUtf8(file.content));
        enrichHistoryFromFeed(state.feedData.videos);
        renderStaticFeedView();
        maybeAutoCatchupRefresh(state.feedData);
        return;
      } catch {
        // Fallback to static Pages feed.json
      }
    }
    const resp = await fetch(`./feed.json?t=${Date.now()}`, { cache: "no-store" });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    state.feedData = await resp.json();
    enrichHistoryFromFeed(state.feedData.videos);
    renderStaticFeedView();
    maybeAutoCatchupRefresh(state.feedData);
  } catch (err) {
    showToast(`No se pudo cargar feed.json: ${err.message}`);
  }
}

async function pollGitHubWorkflow(repo, dispatchedAtMs) {
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 3500));
    try {
      const runs = await ghApi(`/repos/${repo}/actions/workflows/${WORKFLOW_FILE}/runs?per_page=3`);
      const latest = (runs.workflow_runs || []).find(
        (r) => new Date(r.created_at).getTime() >= dispatchedAtMs - 15000
      );
      if (!latest) continue;
      if (latest.status === "completed") {
        state.isUpdatingWorkflow = false;
        setRefreshingUI(false);
        if (latest.conclusion === "success") {
          showToast("Feed actualizado. Cargando la nueva edición…", 3500);
          await loadFeed();
        } else {
          showToast(`El workflow terminó con estado: ${latest.conclusion}.`, 5000);
        }
        return;
      }
    } catch {
      // Keep waiting gently
    }
  }
  state.isUpdatingWorkflow = false;
  setRefreshingUI(false);
  showToast("Actualización enviada. Recarga en unos segundos para ver los cambios.");
}

async function triggerManualRefresh(customMessage = "") {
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

  state.isUpdatingWorkflow = true;
  setRefreshingUI(true);
  showToast(customMessage || "Disparando actualización en GitHub Actions (~30-45 s)…", 5500);
  try {
    const nowMs = Date.now();
    await ghApi(`/repos/${repo}/actions/workflows/${WORKFLOW_FILE}/dispatches`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ref: "main" }),
    });
    pollGitHubWorkflow(repo, nowMs);
  } catch (err) {
    state.isUpdatingWorkflow = false;
    setRefreshingUI(false);
    showToast(`No se pudo disparar GitHub Actions: ${err.message}`, 5500);
  }
}

/* === Player Modal === */
function updatePlayerWatchedButton() {
  if (!state.currentVideo) return;
  const watched = isWatched(state.currentVideo.video_id);
  $("playerToggleWatchedBtn").textContent = watched ? "Marcar no visto" : "Marcar visto";
}

function openPlayer(video) {
  state.currentVideo = video;
  // Automatically mark video as watched & save full record to history
  setVideoWatched(video, true);
  rerenderCurrentView();
  updatePlayerWatchedButton();

  $("playerTitle").textContent = video.title;
  $("playerChannel").textContent = video.channel_name;
  $("playerDate").textContent = ` · ${formatRelativeTime(video.published_at)} · Rigor ${video.rigor_score}/10`;
  $("playerRigorReason").innerHTML = `<strong>Rigor ${video.rigor_score}/10:</strong> ${escapeHtml(getRigorReason(video))}`;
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
  $("setYtKey").value = "";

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
  $("ghYtStatus").textContent = integ.youtube_api_configured ? "● Activo" : "○ No configurado (usando solo RSS)";

  $("setTopicName").value = cfg.topic_name || "Sector Aeroespacial";
  $("setMaxFeatured").value = cfg.max_featured_videos || 8;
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
  $("hideWatchedBtn").addEventListener("click", () => {
    state.hideWatched = !state.hideWatched;
    localStorage.setItem("focofeed-hide-watched", state.hideWatched ? "1" : "0");
    rerenderCurrentView();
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

  $("refreshBtn").addEventListener("click", () => triggerManualRefresh());
  $("pressToggleBtn").addEventListener("click", () => $("pressPanel").classList.toggle("hidden"));
  $("closePressBtn").addEventListener("click", () => $("pressPanel").classList.add("hidden"));

  // History right drawer
  $("historyToggleBtn").addEventListener("click", openHistoryDrawer);
  $("closeHistoryBtn").addEventListener("click", closeHistoryDrawer);
  $("historyBackdrop").addEventListener("click", (e) => {
    if (e.target === $("historyBackdrop")) closeHistoryDrawer();
  });
  $("historySearchInput").addEventListener("input", (e) => {
    state.historyQuery = e.target.value;
    renderHistoryDrawer();
  });
  $("exportHistoryBtn").addEventListener("click", () => {
    const items = Object.values(getHistoryMap()).sort(
      (a, b) => (b.watched_at || 0) - (a.watched_at || 0)
    );
    const blob = new Blob([JSON.stringify(items, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `focofeed-historial-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(`Historial exportado (${items.length} vídeos).`);
  });
  $("importHistoryBtn").addEventListener("click", () => $("importHistoryFile").click());
  $("importHistoryFile").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const arr = Array.isArray(parsed) ? parsed : Object.values(parsed || {});
      const map = getHistoryMap();
      let added = 0;
      for (const it of arr) {
        if (!it || !it.video_id) continue;
        if (!map[it.video_id]) {
          map[it.video_id] = it;
          added++;
        }
      }
      saveHistoryMap(map);
      renderHistoryDrawer();
      rerenderCurrentView();
      showToast(`Historial importado (+${added} vídeos nuevos).`);
    } catch (err) {
      showToast(`No se pudo importar el archivo: ${err.message}`);
    } finally {
      e.target.value = "";
    }
  });
  $("clearHistoryBtn").addEventListener("click", () => {
    if (!Object.keys(getHistoryMap()).length) return;
    if (!confirm("¿Seguro que quieres borrar todo tu historial de vídeos vistos?")) return;
    saveHistoryMap({});
    renderHistoryDrawer();
    rerenderCurrentView();
    showToast("Historial borrado.");
  });

  $("configBtn").addEventListener("click", () => openConfig("keywords"));

  $("closePlayerBtn").addEventListener("click", closePlayer);
  $("playerModal").addEventListener("click", (e) => {
    if (e.target === $("playerModal")) closePlayer();
  });
  $("playerToggleWatchedBtn").addEventListener("click", () => {
    if (!state.currentVideo) return;
    const next = !isWatched(state.currentVideo.video_id);
    setVideoWatched(state.currentVideo, next);
    updatePlayerWatchedButton();
    rerenderCurrentView();
    showToast(next ? "Vídeo marcado como visto." : "Vídeo quitado del historial.");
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
      closeHistoryDrawer();
    }
  });

  // Auto-refresh open page periodically (every 10 min) and when returning to tab (>= 3 min)
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && !state.isUpdatingWorkflow) {
      if (Date.now() - state.lastFeedFetchMs >= 3 * 60 * 1000) {
        loadFeed();
      }
    }
  });
  setInterval(() => {
    if (document.visibilityState === "visible" && !state.isUpdatingWorkflow) {
      loadFeed();
    }
  }, 10 * 60 * 1000);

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

    try {
      if (state.mode === "local") {
        const payload = {
          topic_name: topicName,
          max_featured_videos: maxFeatured,
        };
        const yKey = $("setYtKey").value.trim();
        if (yKey) payload.youtube_api_key = yKey;
        await apiLocal("/api/settings", { method: "PUT", body: JSON.stringify(payload) });
        showToast("Ajustes guardados. Pulsa «Actualizar» para aplicarlos.");
        await loadConfig();
        await loadFeed();
      } else {
        const cfg = await readStaticConfig();
        if (topicName) cfg.topic_name = topicName;
        cfg.max_featured_videos = Math.max(3, Math.min(20, maxFeatured));
        await saveStaticConfig(cfg, "chore(config): actualizar ajustes del feed");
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
  resolveMissingHistoryMetadata();
})();
