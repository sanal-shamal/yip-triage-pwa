import base64
import json
import os
import urllib.error
import urllib.request
from typing import Any

VALID_FLAGS = {"none", "yellow_flag", "red_flag"}


def analyze_triage_image(image_bytes: bytes, mime_type: str = "image/jpeg") -> dict[str, Any]:
    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    model = os.getenv("GEMINI_VISION_MODEL", "gemini-3.5-flash-lite").strip() or "gemini-3.5-flash-lite"

    if not image_bytes:
        return {
            "visual_flag": "none",
            "confidence": 0.0,
            "findings": "No image provided",
            "nurse_note": "Skipped visual check.",
            "source": "skipped",
        }

    if not api_key:
        return {
            "visual_flag": "none",
            "confidence": 0.0,
            "findings": "GEMINI_API_KEY not configured",
            "nurse_note": "Manual visual review required.",
            "source": "fallback",
        }

    prompt = (
        "You are a clinical triage vision assistant. Inspect this patient intake photo and return "
        "ONLY valid JSON with keys: visual_flag ('none'|'yellow_flag'|'red_flag'), "
        "confidence (0.0 to 1.0), findings (short string), nurse_note (short string). "
        "Use 'red_flag' for severe bleeding, deep burns, airway/cyanosis signs, or major trauma; "
        "'yellow_flag' for moderate wounds, localized swelling, or rash needing prompt check."
    )

    payload = {
        "contents": [
            {
                "parts": [
                    {"text": prompt},
                    {
                        "inline_data": {
                            "mime_type": mime_type or "image/jpeg",
                            "data": base64.b64encode(image_bytes).decode("ascii"),
                        }
                    },
                ]
            }
        ],
        "generationConfig": {"responseMimeType": "application/json"},
    }

    url = (
        f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
        f"?key={api_key}"
    )
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )

    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            raw = json.loads(resp.read().decode("utf-8"))
        text = raw["candidates"][0]["content"]["parts"][0]["text"]
        parsed = json.loads(text)
        flag = str(parsed.get("visual_flag", "none")).strip().lower()
        if flag not in VALID_FLAGS:
            flag = "none"
        conf = max(0.0, min(1.0, float(parsed.get("confidence", 0.5))))
        return {
            "visual_flag": flag,
            "confidence": conf,
            "findings": str(parsed.get("findings", "Visual review completed")).strip(),
            "nurse_note": str(parsed.get("nurse_note", "Verify during triage.")).strip(),
            "source": "gemini",
        }
    except (urllib.error.URLError, TimeoutError, KeyError, ValueError, json.JSONDecodeError) as exc:
        return {
            "visual_flag": "none",
            "confidence": 0.0,
            "findings": f"Vision fallback: {exc}",
            "nurse_note": "Gemini unavailable; nurse to inspect directly.",
            "source": "fallback",
        }