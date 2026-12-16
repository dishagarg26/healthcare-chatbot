"""Application configuration loaded from environment variables."""

from dataclasses import dataclass
import os
from pathlib import Path
from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BASE_DIR / ".env")


@dataclass(frozen=True)
class Settings:
    """Runtime settings supporting both Local Zero-Config and Cloud modes."""

    gemini_api_key: str = os.getenv("GEMINI_API_KEY", "").strip()
    pinecone_api_key: str = os.getenv("PINECONE_API_KEY", "").strip()
    pinecone_index_name: str = os.getenv("PINECONE_INDEX_NAME", "swasthya-setu-rag").strip()
    gemini_model: str = os.getenv("GEMINI_MODEL", "gemini-2.5-flash").strip()
    gemini_embedding_model: str = os.getenv("GEMINI_EMBEDDING_MODEL", "gemini-embedding-001").strip()
    sarvam_api_key: str = os.getenv("SARVAM_API_KEY", "").strip()
    database_path: str = os.getenv("DATABASE_PATH", str(BASE_DIR / "data" / "health_rag.db"))
    cors_origins: tuple[str, ...] = tuple(
        origin.strip()
        for origin in os.getenv("CORS_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173").split(",")
        if origin.strip()
    )

    @property
    def cloud_llm_enabled(self) -> bool:
        return bool(self.gemini_api_key)

    @property
    def cloud_vector_enabled(self) -> bool:
        return bool(self.gemini_api_key and self.pinecone_api_key)

    @property
    def voice_enabled(self) -> bool:
        return bool(self.sarvam_api_key)


settings = Settings()
