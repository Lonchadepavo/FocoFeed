from __future__ import annotations

import json
import re
from typing import Any

from pydantic import BaseModel, Field

ALLOWED_TAGS = [
    "Propulsión",
    "Lanzadores",
    "Misiones Lunares",
    "Europa / ESA",
    "Hábitats / ECLSS",
    "Satélites",
    "Astronomía",
    "Robótica",
    "Industria",
]

TAG_KEYWORDS: dict[str, tuple[str, ...]] = {
    "Propulsión": ("engine", "raptor", "be-4", "merlin", "propulsion", "thruster", "motor", "propulsión", "methalox", "ion thruster", "ion drive", "hall thruster", "nuclear thermal", "static fire"),
    "Lanzadores": ("starship", "falcon", "ariane", "neutron", "new glenn", "vulcan", "launch", "booster", "rocket", "lanzamiento", "cohete", "starbase", "electron", "sls"),
    "Misiones Lunares": ("moon", "lunar", "artemis", "gateway", "luna", "hls", "chang'e", "clps", "south pole"),
    "Europa / ESA": ("esa", "ariane", "vega", "europe", "european", "europea", "cnes", "dlr", "miura", "pld space", "isar", "rfa", "eumetsat", "copernicus"),
    "Hábitats / ECLSS": ("eclss", "iss", "space station", "habitat", "hábitat", "life support", "astronaut", "crew dragon", "eva", "spacesuit", "axiom", "orbital reef", "tiangong"),
    "Satélites": ("starlink", "satellite", "satélite", "constellation", "galileo", "earth observation", "iris2", "ussf", "direct-to-cell"),
    "Astronomía": ("jwst", "webb", "roman", "hubble", "telescope", "galaxy", "galaxies", "exoplanet", "black hole", "cosmos", "universe", "nebula", "comet", "asteroid", "euclid"),
    "Robótica": ("mars", "rover", "perseverance", "curiosity", "europa clipper", "probe", "lander", "sonda", "marte", "voyager", "cassini", "dragonfly", "psyche"),
    "Industria": ("spacex", "blue origin", "rocket lab", "ula", "boeing", "relativity", "firefly", "contract", "budget", "faa", "funding", "ipo", "economic"),
}

TAG_REGEXES: dict[str, list[re.Pattern[str]]] = {
    tag: [re.compile(rf"(?<!\w){re.escape(kw)}(?!\w)", re.IGNORECASE) for kw in kws]
    for tag, kws in TAG_KEYWORDS.items()
}

TRUSTED_HIGH_RIGOR_CHANNELS = {
    "scott manley",
    "everyday astronaut",
    "nasaspaceflight",
    "european space agency, esa",
    "nasa",
    "nasa jet propulsion laboratory",
    "csi starbase",
    "marcus house",
    "fraser cain",
    "frontera espacial",
    "control de misión",
    "cdm extra",
    "cdeciencia news",
    "astrum español",
    "nasa en español",
    "spacex",
}

CLICKBAIT_PATTERNS = re.compile(
    r"(you won'?t believe|shocking|destroyed|insane!|mind blown|secret they hide|end of nasa|breaking!!|\?\?\?|!!!)",
    re.IGNORECASE,
)

STOPWORDS = {
    "the", "and", "for", "with", "that", "this", "from", "into", "about", "after",
    "over", "will", "have", "what", "when", "your", "more", "than", "para", "como",
    "sobre", "desde", "hacia", "entre", "esta", "este", "space", "video", "youtube",
    "live", "news", "update", "official", "full", "first", "second", "third", "2024",
    "2025", "2026", "2027", "today", "their", "there", "before", "could", "would",
    "takes", "place", "flight", "test", "program", "mission", "missions", "nasa",
}


class CuratedVideoDecision(BaseModel):
    video_id: str = Field(description="ID exacto del vídeo de entrada")
    keep: bool = Field(description="False si es humo, clickbait sin fuentes, Short o fuera de temática")
    discard_reason: str = Field(default="", description="Motivo breve si keep=False")
    rigor_score: int = Field(ge=1, le=10, description="Rigor técnico del 1 al 10")
    is_featured: bool = Field(description="True solo para los mejores 5-8 vídeos del día (evitando duplicados de la misma noticia)")
    summary_es: str = Field(description="Resumen editorial de máximo 2 líneas en español explicando qué aporta realmente el vídeo antes de reproducirlo")
    tags: list[str] = Field(description="Entre 1 y 3 etiquetas de la lista permitida")
    story_group: str = Field(default="", description="Etiqueta corta del evento/noticia común si varios vídeos cubren lo mismo")
    related_press_url: str = Field(default="", description="URL exacta de la noticia de prensa relacionada si aplica, o cadena vacía")


class CuratedEdition(BaseModel):
    editor_note: str = Field(description="Breve nota editorial de 1 línea sobre el foco del día")
    decisions: list[CuratedVideoDecision]


def _extract_tokens(text: str) -> set[str]:
    words = re.findall(r"[a-zA-Z0-9áéíóúñÁÉÍÓÚÑ-]{4,}", text.lower())
    return {w for w in words if w not in STOPWORDS}


def _match_press_article(video: dict[str, Any], press_articles: list[dict[str, Any]]) -> tuple[str, str]:
    v_tokens = _extract_tokens(f"{video['title']} {video.get('description', '')[:200]}")
    if not v_tokens:
        return "", ""
    best_overlap = 0
    best_art: dict[str, Any] | None = None
    for art in press_articles[:25]:
        a_tokens = _extract_tokens(art["title"])
        overlap = len(v_tokens & a_tokens)
        if overlap > best_overlap:
            best_overlap = overlap
            best_art = art
    if best_art and best_overlap >= 2:
        return best_art["title"], best_art["url"]
    return "", ""


def _infer_tags(text: str) -> list[str]:
    matched: list[str] = []
    for tag, patterns in TAG_REGEXES.items():
        if any(p.search(text) for p in patterns):
            matched.append(tag)
    if not matched:
        matched = ["Industria"]
    return matched[:3]


SPONSOR_OR_BOILERPLATE_RE = re.compile(
    r"(\btry\b.{0,40}\bnow\b|sponsor|patreon|merch\b|subscribe|follow us|discount code|"
    r"promo code|use code|with code\b|\d+%\s*off\b|free shipping|for free\b|sign up|"
    r"check out my|support (this|us|the) channel|join this channel|click on the link|"
    r"gift for|twitter|instagram|discord|tiktok|facebook|affiliate|referral|timestamps?:|"
    r"chapters?:|\b00:00\b|\b0:00\b|thank(s| you) to .{0,35} for)",
    re.IGNORECASE,
)


def _build_local_summary(video: dict[str, Any], related_press_title: str) -> str:
    desc = (video.get("description") or "").strip()
    # Strip URLs, hashtags, and timestamp blocks
    cleaned = re.sub(r"https?://\S+", "", desc)
    cleaned = re.sub(r"#\w+", "", cleaned)
    cleaned = re.sub(r"\b\d{1,2}:\d{2}(?::\d{2})?\b", "", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()

    sentences = [s.strip() for s in re.split(r"(?<=[.!?])\s+", cleaned) if len(s.strip()) >= 28]
    useful = [s for s in sentences if not SPONSOR_OR_BOILERPLATE_RE.search(s)]
    if useful:
        snippet = " ".join(useful[:2])
        if len(snippet) > 210:
            snippet = snippet[:207].rstrip() + "…"
        return snippet
    if related_press_title:
        return f"Cobertura en vídeo de {video['channel_name']} relacionada con: «{related_press_title[:130]}»."
    return f"Publicado por {video['channel_name']} sobre actualidad técnica del sector aeroespacial."


def curate_locally(
    videos: list[dict[str, Any]],
    press_articles: list[dict[str, Any]],
    max_featured: int,
) -> tuple[list[dict[str, Any]], str]:
    """Deterministic curator with transparent per-video rigor score explanations."""
    scored: list[dict[str, Any]] = []
    for v in videos:
        title = v["title"]
        ch_lower = v["channel_name"].lower()
        score = 6
        reasons: list[str] = ["Base 6 (enlace verificado, no Short)"]

        if ch_lower in TRUSTED_HIGH_RIGOR_CHANNELS:
            score += 2
            reasons.append("+2 canal de referencia")
        if v.get("source_type") == "rss":
            score += 1
            reasons.append("+1 canal seguido por RSS")
        elif v.get("matched_keyword"):
            reasons.append(f"descubierto por keyword «{v['matched_keyword']}»")

        dur = v.get("duration_seconds")
        if dur and dur >= 600 and ch_lower not in TRUSTED_HIGH_RIGOR_CHANNELS:
            score += 1
            reasons.append(f"+1 formato largo ({dur // 60} min)")

        rel_title, rel_url = _match_press_article(v, press_articles)
        if rel_title:
            score += 1
            reasons.append("+1 coincide con noticia de prensa del día")

        # Anti-clickbait heuristic
        is_discarded = False
        discard_reason = ""
        if CLICKBAIT_PATTERNS.search(title):
            score -= 3
            reasons.append("-3 titular con tono sensacionalista")
            if ch_lower not in TRUSTED_HIGH_RIGOR_CHANNELS:
                is_discarded = True
                discard_reason = "Titular sensacionalista detectado por filtro anti-humo"

        caps_words = [w for w in title.split() if len(w) >= 4 and w.isupper()]
        if len(caps_words) >= 4 and ch_lower not in TRUSTED_HIGH_RIGOR_CHANNELS:
            score -= 2
            reasons.append("-2 abuso de mayúsculas en el titular")

        raw_score = score
        score = max(1, min(10, score))
        if raw_score > 10:
            reasons.append("tope 10/10")

        tags = _infer_tags(f"{title} {v.get('description', '')[:300]}")

        item = dict(v)
        item["rigor_score"] = score
        item["rigor_reason"] = " · ".join(reasons)
        item["is_discarded"] = is_discarded
        item["discard_reason"] = discard_reason
        item["is_featured"] = False
        item["tags"] = tags
        item["ai_summary"] = _build_local_summary(v, rel_title)
        item["story_group"] = rel_title[:60] if rel_title else ""
        item["related_press_title"] = rel_title
        item["related_press_url"] = rel_url
        item["curated_by"] = "determinista"
        scored.append(item)

    # Pick top featured ensuring channel diversity (max 1 per channel first, then max 2)
    eligible = [v for v in scored if not v["is_discarded"]]
    eligible.sort(key=lambda x: (x["rigor_score"], x["published_at"]), reverse=True)

    channel_counts: dict[str, int] = {}
    seen_groups: set[str] = set()
    featured_count = 0
    for cap in (1, 2, 4):
        for v in eligible:
            if featured_count >= max_featured:
                break
            if v["is_featured"]:
                continue
            cid = v["channel_id"]
            grp = v["story_group"].lower()
            if channel_counts.get(cid, 0) >= cap:
                continue
            if cap <= 2 and grp and grp in seen_groups:
                continue
            v["is_featured"] = True
            channel_counts[cid] = channel_counts.get(cid, 0) + 1
            if grp:
                seen_groups.add(grp)
            featured_count += 1
        if featured_count >= max_featured:
            break

    return scored, "determinista"


def curate_with_gemini(
    videos: list[dict[str, Any]],
    press_articles: list[dict[str, Any]],
    api_key: str,
    model_name: str,
    topic_name: str,
    max_featured: int,
) -> tuple[list[dict[str, Any]], str]:
    """
    Runs the 'Editor Jefe' in a single batched Gemini call using Structured Outputs (JSON).
    Falls back cleanly to curate_locally if the API call fails.
    """
    if not api_key or not videos:
        return curate_locally(videos, press_articles, max_featured)

    try:
        from google import genai
        from google.genai import types
    except Exception:
        return curate_locally(videos, press_articles, max_featured)

    # Keep prompt compact and within fast single-call budget (top 40 freshest candidates)
    batch = sorted(videos, key=lambda x: x["published_at"], reverse=True)[:40]
    overflow = [v for v in videos if v["video_id"] not in {b["video_id"] for b in batch}]

    press_context = [
        {
            "source": a["source"],
            "title": a["title"],
            "url": a["url"],
            "published_at": a["published_at"][:16],
        }
        for a in press_articles[:18]
    ]
    press_by_url = {a["url"]: a["title"] for a in press_articles}

    video_payload = [
        {
            "video_id": v["video_id"],
            "title": v["title"],
            "channel": v["channel_name"],
            "published_at": v["published_at"][:16],
            "source": v.get("source_type", "rss"),
            "matched_keyword": v.get("matched_keyword", ""),
            "duration_seconds": v.get("duration_seconds"),
            "description_excerpt": (v.get("description") or "")[:320],
        }
        for v in batch
    ]

    system_instruction = f"""Eres el Editor Jefe de FocoFeed, un curador técnico especializado en {topic_name}.
Tu misión es revisar el lote de vídeos candidatos y las noticias reales de prensa del sector para confeccionar una portada rigurosa, útil y libre de clickbait.

Reglas editoriales estrictas:
1. Filtro anti-humo: Marca keep=False para vídeos sensacionalistas sin fuentes verificables, clickbait exagerado, resúmenes reciclados por IA de baja calidad, Shorts o contenido ajeno a {topic_name}.
2. Puntuación y agrupación: Valora del 1 al 10 el rigor técnico de cada vídeo. Si varios vídeos cubren exactamente la misma noticia o lanzamiento, ponles el mismo `story_group` y marca `is_featured=True` solo en el mejor de ese grupo.
3. Selección de portada: Marca `is_featured=True` en exactamente entre 5 y {max_featured} vídeos (los mejores del lote, priorizando diversidad de temas y canales).
4. Contexto previo: Escribe `summary_es` en español claro y conciso (máximo 2 líneas, ~180 caracteres) explicando qué aporta realmente el vídeo antes de darle al play.
5. Etiquetas permitidas (elige entre 1 y 3 exactamente de esta lista): {", ".join(ALLOWED_TAGS)}.
6. Cruce con prensa: Si un vídeo cubre una de las noticias de prensa proporcionadas, pon su `related_press_url` exacta; si no, déjalo vacío.
Devuelve una decisión para TODOS los `video_id` del lote."""

    user_content = json.dumps(
        {
            "prensa_reciente": press_context,
            "videos_candidatos": video_payload,
        },
        ensure_ascii=False,
    )

    try:
        client = genai.Client(api_key=api_key)
        response = client.models.generate_content(
            model=model_name,
            contents=user_content,
            config=types.GenerateContentConfig(
                system_instruction=system_instruction,
                response_mime_type="application/json",
                response_schema=CuratedEdition,
                temperature=0.2,
            ),
        )
        raw_text = response.text
        edition = CuratedEdition.model_validate_json(raw_text)
    except Exception as exc:
        curated, _ = curate_locally(videos, press_articles, max_featured)
        return curated, f"local_fallback (Gemini error: {type(exc).__name__})"

    decision_map = {d.video_id: d for d in edition.decisions}
    results: list[dict[str, Any]] = []

    for v in batch:
        dec = decision_map.get(v["video_id"])
        item = dict(v)
        if dec:
            valid_tags = [t for t in dec.tags if t in ALLOWED_TAGS]
            if not valid_tags:
                valid_tags = _infer_tags(f"{v['title']} {v.get('description', '')[:200]}")
            rel_url = dec.related_press_url if dec.related_press_url in press_by_url else ""
            item["rigor_score"] = int(dec.rigor_score)
            item["is_discarded"] = not dec.keep
            item["discard_reason"] = dec.discard_reason
            item["is_featured"] = bool(dec.is_featured and dec.keep)
            item["ai_summary"] = dec.summary_es.strip()
            item["tags"] = valid_tags[:3]
            item["story_group"] = dec.story_group.strip()
            item["related_press_url"] = rel_url
            item["related_press_title"] = press_by_url.get(rel_url, "")
            item["curated_by"] = f"gemini:{model_name}"
        else:
            rel_title, rel_url = _match_press_article(v, press_articles)
            item["rigor_score"] = 6
            item["is_discarded"] = False
            item["discard_reason"] = ""
            item["is_featured"] = False
            item["ai_summary"] = _build_local_summary(v, rel_title)
            item["tags"] = _infer_tags(v["title"])
            item["story_group"] = ""
            item["related_press_url"] = rel_url
            item["related_press_title"] = rel_title
            item["curated_by"] = f"gemini:{model_name}"
        results.append(item)

    if overflow:
        overflow_curated, _ = curate_locally(overflow, press_articles, max_featured=0)
        for ov in overflow_curated:
            ov["is_featured"] = False
        results.extend(overflow_curated)

    # Guarantee at least some featured videos if Gemini was overly strict
    featured = [r for r in results if r["is_featured"] and not r["is_discarded"]]
    if not featured:
        keepable = [r for r in results if not r["is_discarded"]]
        keepable.sort(key=lambda x: (x["rigor_score"], x["published_at"]), reverse=True)
        for r in keepable[:max_featured]:
            r["is_featured"] = True

    return results, f"gemini:{model_name}"
