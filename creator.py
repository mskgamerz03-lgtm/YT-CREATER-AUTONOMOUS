#!/usr/bin/env python3
"""Generate a child-friendly animated short and manage YouTube reports."""

from __future__ import annotations

import datetime as dt
import html
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Any

import cairosvg
import requests

API_ROOT = "https://www.googleapis.com"
SUPABASE_TABLES = {
    "jobs": "shorts_jobs",
    "reports": "weekly_reports",
}
BLOCKED_TERMS = re.compile(
    r"\b(?:kill|weapon|blood|gore|hate|stupid|idiot|dangerous challenge|"
    r"personal address|phone number|meet me|secret password)\b|"
    r"(?:मारो|हत्या|खून|हथियार|नफरत|गाली|खतरनाक|पता बताओ|फोन नंबर|अजनबी से मिलो)",
    re.IGNORECASE,
)
PALETTE = [
    ("#e5f2e9", "#6a9c74", "#f0c77c"),
    ("#e8eef8", "#6686b6", "#f0ad92"),
    ("#f8eee2", "#bf8b53", "#8db7a1"),
]


class CreatorError(RuntimeError):
    """An expected creator pipeline failure."""


def require_env(*names: str) -> dict[str, str]:
    missing = [name for name in names if not os.environ.get(name)]
    if missing:
        raise CreatorError(f"Missing required GitHub Actions secrets: {', '.join(missing)}")
    return {name: os.environ[name] for name in names}


def supabase_request(method: str, table: str, *, params: dict | None = None, body: Any = None) -> Any:
    config = require_env("SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY")
    url = f"{config['SUPABASE_URL'].rstrip('/')}/rest/v1/{table}"
    headers = {
        "apikey": config["SUPABASE_SERVICE_ROLE_KEY"],
        "Authorization": f"Bearer {config['SUPABASE_SERVICE_ROLE_KEY']}",
        "Content-Type": "application/json",
        "Prefer": "resolution=merge-duplicates,return=representation",
    }
    try:
        response = requests.request(method, url, headers=headers, params=params, json=body, timeout=30)
        response.raise_for_status()
    except requests.RequestException as exc:
        raise CreatorError(f"Supabase {method} {table} request failed: {exc}") from exc
    return response.json() if response.content else None


def fetch_job(job_date: str) -> dict | None:
    rows = supabase_request(
        "GET",
        SUPABASE_TABLES["jobs"],
        params={"job_date": f"eq.{job_date}", "select": "*", "limit": "1"},
    )
    return rows[0] if rows else None


def save_job(job_date: str, status: str, *, video_id: str | None = None, error: str | None = None) -> None:
    config = require_env("SUPABASE_OWNER_USER_ID")
    payload: dict[str, Any] = {
        "job_date": job_date,
        "owner_user_id": config["SUPABASE_OWNER_USER_ID"],
        "status": status,
        "updated_at": dt.datetime.now(dt.timezone.utc).isoformat(),
    }
    if video_id:
        payload["youtube_video_id"] = video_id
    if error:
        payload["error_message"] = error[:1000]
    supabase_request(
        "POST",
        SUPABASE_TABLES["jobs"],
        params={"on_conflict": "job_date"},
        body=payload,
    )


def gemini_story(api_key: str) -> dict[str, Any]:
    model = os.environ.get("GEMINI_MODEL") or "gemini-2.5-flash"
    prompt = """हिंदी में 4–9 वर्ष के बच्चों के लिए एक मौलिक, सरल और प्यारी 2D कार्टून
कहानी केवल JSON में लिखें। असली व्यक्ति/जगह, तथ्यात्मक या शैक्षिक दावे, खतरनाक
काम, डरावनी बात, हिंसा, निजी जानकारी, या अजनबियों से संपर्क करने की बात न हो।
ठीक 3 दृश्य हों। हर दृश्य में `character` (एक दोस्ताना जानवर, 18 अक्षर तक),
`narration` (एक छोटा वाक्य, 90 अक्षर तक), और `background` (सरल जगह, 26 अक्षर तक)
हो। शीर्षक 30 अक्षर तक हो। भाषा सकारात्मक हो और अंत दयालु हो। कोई Markdown न दें।
JSON आकार: {"title":"...","scenes":[{"character":"...","narration":"...","background":"..."}]}

Return JSON only. No real people, factual claims, dangerous actions, scary content,
violence, personal information, or calls to contact strangers. Include exactly 3 scenes.
Each scene has
`character` (one friendly animal, max 18 chars), `narration` (one short sentence,
max 90 chars), and `background` (one simple setting, max 26 chars). Use simple
positive language, a kind ending, and no markdown. JSON shape:
{"title":"max 30 chars","scenes":[{"character":"...","narration":"...","background":"..."}]}"""
    try:
        response = requests.post(
            f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
            params={"key": api_key},
            json={
                "contents": [{"parts": [{"text": prompt}]}],
                "generationConfig": {"responseMimeType": "application/json", "temperature": 0.7},
                "safetySettings": [
                    {"category": category, "threshold": "BLOCK_LOW_AND_ABOVE"}
                    for category in (
                        "HARM_CATEGORY_HARASSMENT",
                        "HARM_CATEGORY_HATE_SPEECH",
                        "HARM_CATEGORY_SEXUALLY_EXPLICIT",
                        "HARM_CATEGORY_DANGEROUS_CONTENT",
                    )
                ],
            },
            timeout=90,
        )
        response.raise_for_status()
        text = response.json()["candidates"][0]["content"]["parts"][0]["text"]
        story = json.loads(text)
    except requests.RequestException as exc:
        status = exc.response.status_code if exc.response is not None else "network error"
        raise CreatorError(f"Gemini story request failed ({status}). Check the API key, model access, and free-tier quota.") from exc
    except (KeyError, IndexError, json.JSONDecodeError) as exc:
        raise CreatorError("Gemini did not return valid JSON in the expected story format.") from exc
    validate_story(story)
    return story


def validate_story(story: Any) -> None:
    if not isinstance(story, dict) or set(story) != {"title", "scenes"}:
        raise CreatorError("Generated story must contain only a title and scenes.")
    if not isinstance(story["title"], str) or not 1 <= len(story["title"]) <= 30:
        raise CreatorError("Generated title is missing or too long.")
    if BLOCKED_TERMS.search(story["title"]):
        raise CreatorError("Generated title failed the safety keyword check.")
    if not isinstance(story["scenes"], list) or len(story["scenes"]) != 3:
        raise CreatorError("Generated story must have exactly three scenes.")
    for scene in story["scenes"]:
        if not isinstance(scene, dict) or set(scene) != {"character", "narration", "background"}:
            raise CreatorError("A scene does not match the expected safe story format.")
        for field, max_length in (("character", 18), ("narration", 90), ("background", 26)):
            text = scene[field]
            if not isinstance(text, str) or not 1 <= len(text.strip()) <= max_length:
                raise CreatorError(f"Generated scene has an invalid {field}.")
            if BLOCKED_TERMS.search(text):
                raise CreatorError(f"Generated scene failed the safety keyword check ({field}).")


def render_scene(scene: dict[str, str], index: int, output: Path, title: str) -> None:
    background, character_color, accent = PALETTE[index % len(PALETTE)]
    title_text = html.escape(title)
    character = html.escape(scene["character"])
    words = scene["narration"].split()
    lines: list[str] = []
    current = ""
    for word in words:
        candidate = f"{current} {word}".strip()
        if len(candidate) > 34 and current:
            lines.append(current)
            current = word
        else:
            current = candidate
    if current:
        lines.append(current)
    if len(lines) > 3:
        raise CreatorError("Generated narration does not fit the on-screen captions.")
    narration = "".join(
        f'<tspan x="540" dy="{0 if line_index == 0 else 52}">{html.escape(line)}</tspan>'
        for line_index, line in enumerate(lines)
    )
    setting = html.escape(scene["background"])
    svg = f"""<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1920">
      <rect width="1080" height="1920" fill="{background}"/>
      <circle cx="850" cy="260" r="115" fill="{accent}" opacity=".72"/>
      <path d="M0 1300 Q240 1100 500 1300 T1080 1280 V1920 H0Z" fill="{accent}" opacity=".48"/>
      <path d="M0 1460 Q320 1270 610 1460 T1080 1410 V1920 H0Z" fill="{character_color}" opacity=".6"/>
      <rect x="76" y="115" width="928" height="210" rx="38" fill="#ffffff" opacity=".82"/>
      <text x="540" y="245" text-anchor="middle" font-family="Noto Sans Devanagari, sans-serif" font-size="54" font-weight="700" fill="#26352b">{title_text}</text>
      <circle cx="540" cy="900" r="185" fill="{character_color}"/>
      <circle cx="475" cy="865" r="18" fill="#26352b"/><circle cx="605" cy="865" r="18" fill="#26352b"/>
      <path d="M490 950 Q540 1000 590 950" fill="none" stroke="#26352b" stroke-width="16" stroke-linecap="round"/>
      <ellipse cx="360" cy="910" rx="85" ry="36" fill="{accent}" transform="rotate(-25 360 910)"/>
      <ellipse cx="720" cy="910" rx="85" ry="36" fill="{accent}" transform="rotate(25 720 910)"/>
      <text x="540" y="1200" text-anchor="middle" font-family="Noto Sans Devanagari, sans-serif" font-size="42" font-weight="600" fill="#26352b">{character}</text>
      <text x="540" y="1285" text-anchor="middle" font-family="Noto Sans Devanagari, sans-serif" font-size="32" fill="#526052">{setting}</text>
      <rect x="76" y="1535" width="928" height="260" rx="38" fill="#ffffff" opacity=".91"/>
      <text x="540" y="1640" text-anchor="middle" font-family="Noto Sans Devanagari, sans-serif" font-size="38" font-weight="600" fill="#26352b">{narration}</text>
    </svg>"""
    try:
        cairosvg.svg2png(bytestring=svg.encode("utf-8"), write_to=str(output), output_width=540, output_height=960)
    except (ValueError, OSError) as exc:
        raise CreatorError(f"Could not render a cartoon scene: {exc}") from exc


def run(command: list[str], *, timeout: int = 180) -> None:
    try:
        subprocess.run(command, check=True, capture_output=True, text=True, timeout=timeout)
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as exc:
        detail = getattr(exc, "stderr", "") or str(exc)
        raise CreatorError(f"Media tool failed: {detail[-1000:]}") from exc


def render_video(story: dict[str, Any], workdir: Path) -> Path:
    workdir.mkdir(parents=True, exist_ok=True)
    clips: list[Path] = []
    for index, scene in enumerate(story["scenes"]):
        image = workdir / f"scene-{index}.png"
        audio = workdir / f"voice-{index}.wav"
        clip = workdir / f"clip-{index}.mp4"
        render_scene(scene, index, image, story["title"])
        run(["espeak-ng", "-v", "hi", "-s", "145", "-w", str(audio), scene["narration"]])
        run([
            "ffmpeg", "-y", "-loop", "1", "-framerate", "30", "-i", str(image), "-i", str(audio),
            "-vf", "scale=1080:1920,format=yuv420p", "-c:v", "libx264", "-tune", "stillimage",
            "-c:a", "aac", "-b:a", "128k", "-shortest", "-movflags", "+faststart", str(clip),
        ])
        clips.append(clip)
    concat_file = workdir / "clips.txt"
    concat_file.write_text("".join(f"file '{clip.as_posix()}'\n" for clip in clips), encoding="utf-8")
    output = workdir / "kids-short.mp4"
    run(["ffmpeg", "-y", "-f", "concat", "-safe", "0", "-i", str(concat_file), "-c", "copy", str(output)])
    try:
        probe = subprocess.run(
            ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", str(output)],
            check=True,
            capture_output=True,
            text=True,
            timeout=30,
        )
        duration = float(probe.stdout.strip())
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired, ValueError) as exc:
        raise CreatorError(f"Could not verify the rendered video's duration: {exc}") from exc
    if not 0 < duration <= 60:
        raise CreatorError(f"Rendered video is {duration:.1f}s; refusing to publish outside the 1–60 second Shorts limit.")
    return output


def google_access_token() -> str:
    config = require_env("YOUTUBE_CLIENT_ID", "YOUTUBE_CLIENT_SECRET", "YOUTUBE_REFRESH_TOKEN")
    try:
        response = requests.post(
            "https://oauth2.googleapis.com/token",
            data={
                "client_id": config["YOUTUBE_CLIENT_ID"],
                "client_secret": config["YOUTUBE_CLIENT_SECRET"],
                "refresh_token": config["YOUTUBE_REFRESH_TOKEN"],
                "grant_type": "refresh_token",
            },
            timeout=30,
        )
        response.raise_for_status()
        return response.json()["access_token"]
    except (requests.RequestException, KeyError) as exc:
        raise CreatorError(f"Could not authorize the YouTube channel: {exc}") from exc


def upload_video(video: Path, title: str, access_token: str, description: str) -> str:
    headers = {"Authorization": f"Bearer {access_token}", "Content-Type": "application/json"}
    metadata = {
        "snippet": {
            "title": title[:100],
            "description": description[:5000],
            "categoryId": "1",
            "tags": ["kids cartoon", "short story", "YouTube Shorts"],
        },
        "status": {
            "privacyStatus": "public",
            "selfDeclaredMadeForKids": True,
        },
    }
    try:
        with video.open("rb") as media:
            size = video.stat().st_size
            start = requests.post(
                f"{API_ROOT}/upload/youtube/v3/videos",
                params={"uploadType": "resumable", "part": "snippet,status"},
                headers={
                    **headers,
                    "X-Upload-Content-Type": "video/mp4",
                    "X-Upload-Content-Length": str(size),
                },
                json=metadata,
                timeout=45,
            )
            start.raise_for_status()
            upload_url = start.headers.get("Location")
            if not upload_url:
                raise CreatorError("YouTube did not return a resumable upload URL.")
            response = requests.put(
                upload_url,
                data=media,
                headers={"Authorization": f"Bearer {access_token}", "Content-Type": "video/mp4", "Content-Length": str(size)},
                timeout=600,
            )
            response.raise_for_status()
            video_id = response.json().get("id")
            if not video_id:
                raise CreatorError("YouTube upload completed without returning a video ID.")
            return video_id
    except requests.RequestException as exc:
        status = exc.response.status_code if exc.response is not None else "network error"
        raise CreatorError(f"YouTube upload failed ({status}). Check channel authorization, quota, and API access.") from exc


def daily_publish() -> None:
    secrets = require_env(
        "GEMINI_API_KEY", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_OWNER_USER_ID",
        "YOUTUBE_CLIENT_ID", "YOUTUBE_CLIENT_SECRET", "YOUTUBE_REFRESH_TOKEN",
    )
    job_date = dt.datetime.now(dt.timezone.utc).date().isoformat()
    existing = fetch_job(job_date)
    if existing and existing["status"] == "published":
        print(f"A short is already published for {job_date}; skipping duplicate.")
        return
    if existing and existing["status"] == "uploading":
        raise CreatorError(
            f"An earlier upload for {job_date} has an uncertain outcome. Check YouTube before changing its Supabase job status."
        )
    save_job(job_date, "generating")
    upload_started = False
    video_id = None
    try:
        story = gemini_story(secrets["GEMINI_API_KEY"])
        access_token = google_access_token()
        video = render_video(story, Path("artifacts"))
        description = (
            "An original gentle cartoon story created for young viewers. "
            "Made with AI-assisted narration and visuals. Please watch together with a parent or guardian.\n\n"
            "#Shorts #KidsStories"
        )
        save_job(job_date, "uploading")
        upload_started = True
        video_id = upload_video(video, story["title"], access_token, description)
        save_job(job_date, "published", video_id=video_id)
        print(f"Published YouTube video https://youtu.be/{video_id}")
    except Exception as exc:
        try:
            save_job(job_date, "uploading" if upload_started else "failed", video_id=video_id, error=str(exc))
        except Exception as save_exc:
            print(f"Could not record failure status: {save_exc}", file=sys.stderr)
        raise


def weekly_report() -> None:
    require_env(
        "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_OWNER_USER_ID",
        "YOUTUBE_CLIENT_ID", "YOUTUBE_CLIENT_SECRET", "YOUTUBE_REFRESH_TOKEN",
    )
    today = dt.datetime.now(dt.timezone.utc).date()
    end_date = today - dt.timedelta(days=1)
    start_date = end_date - dt.timedelta(days=6)
    access_token = google_access_token()
    try:
        response = requests.get(
            "https://youtubeanalytics.googleapis.com/v2/reports",
            params={
                "ids": "channel==MINE",
                "startDate": start_date.isoformat(),
                "endDate": end_date.isoformat(),
                "metrics": "views,estimatedMinutesWatched,averageViewDuration,subscribersGained,likes,comments,shares",
                "dimensions": "day",
                "sort": "day",
            },
            headers={"Authorization": f"Bearer {access_token}"},
            timeout=45,
        )
        response.raise_for_status()
        report = response.json()
    except requests.RequestException as exc:
        raise CreatorError(f"YouTube Analytics request failed: {exc}") from exc
    payload = {
        "week_start": start_date.isoformat(),
        "week_end": end_date.isoformat(),
        "owner_user_id": require_env("SUPABASE_OWNER_USER_ID")["SUPABASE_OWNER_USER_ID"],
        "report_data": report,
        "updated_at": dt.datetime.now(dt.timezone.utc).isoformat(),
    }
    supabase_request("POST", SUPABASE_TABLES["reports"], params={"on_conflict": "week_start"}, body=payload)
    print(f"Saved YouTube report for {start_date} through {end_date}.")


if __name__ == "__main__":
    try:
        if len(sys.argv) != 2 or sys.argv[1] not in {"daily", "weekly"}:
            raise CreatorError("Usage: python creator.py [daily|weekly]")
        if sys.argv[1] == "daily":
            daily_publish()
        else:
            weekly_report()
    except CreatorError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        sys.exit(1)
