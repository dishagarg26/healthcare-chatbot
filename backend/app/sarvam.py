"""Optional Sarvam AI Speech-to-Text and Text-to-Speech integration.

Extracted from `swasthya-setu/backend/ai/sarvam_service.py` without Django dependency.
"""

from __future__ import annotations

import logging
import os
import requests

from app.config import settings

logger = logging.getLogger(__name__)


class SarvamService:
    """Wrapper around Sarvam AI Indic STT (`saarika:v2.5`) and TTS (`bulbul:v3`)."""

    STT_NATIVE_URL = "https://api.sarvam.ai/speech-to-text"
    TTS_URL = "https://api.sarvam.ai/text-to-speech"

    def __init__(self, api_key: str | None = None) -> None:
        self.api_key = (api_key or settings.sarvam_api_key).strip()

    @property
    def is_configured(self) -> bool:
        return bool(self.api_key)

    def speech_to_text_native(self, file_path: str) -> tuple[str, str]:
        if not self.api_key:
            return "", "en-IN"
        try:
            headers = {"api-subscription-key": self.api_key}
            data = {
                "prompt": "medical consultation, swasthya setu, doctor, patient, symptoms",
                "model": "saarika:v2.5",
            }
            filename = os.path.basename(file_path)
            mime_type = "audio/ogg" if filename.endswith(".ogg") else "audio/wav"
            with open(file_path, "rb") as audio_file:
                resp = requests.post(
                    self.STT_NATIVE_URL,
                    headers=headers,
                    data=data,
                    files={"file": (filename, audio_file, mime_type)},
                    timeout=30,
                )
            resp.raise_for_status()
            payload = resp.json()
            return payload.get("transcript", ""), payload.get("language_code", "en-IN")
        except Exception as exc:
            logger.error("Sarvam STT failed: %s", exc)
            return "", "en-IN"

    def text_to_speech(
        self,
        text: str,
        target_language_code: str = "hi-IN",
        speaker: str = "priya",
    ) -> str:
        if not self.api_key:
            return ""
        try:
            headers = {
                "api-subscription-key": self.api_key,
                "Content-Type": "application/json",
            }
            payload = {
                "inputs": [text[:500]],
                "target_language_code": target_language_code,
                "speaker": speaker,
                "pace": 1.0,
                "speech_sample_rate": 8000,
                "enable_preprocessing": True,
                "model": "bulbul:v3",
            }
            resp = requests.post(self.TTS_URL, headers=headers, json=payload, timeout=30)
            resp.raise_for_status()
            audios = resp.json().get("audios", [])
            return audios[0] if audios else ""
        except Exception as exc:
            logger.error("Sarvam TTS failed: %s", exc)
            return ""
