"""
Kiroku Note Backend Configuration
---------------------------------
Centralized host, port, and user-data settings for the local FastAPI backend.
"""
from __future__ import annotations

import logging
import os
from pathlib import Path
import re
import sys
from typing import Any

from app.services.operational_diagnostics import record_operational_failure


logger = logging.getLogger(__name__)

APP_NAME = "KirokuNote"
APP_VERSION = "2.1.0"

DEFAULT_KIROKU_HOST = "127.0.0.1"
DEFAULT_KIROKU_PORT = 21828
DEFAULT_ALLOWED_ORIGIN_REGEX = r"^http://(localhost|127\.0\.0\.1)(:\d+)?$"
LEGACY_EXTENSION_ORIGIN_REGEX = r"chrome-extension://.*"
DEFAULT_EXTENSION_IDS: tuple[str, ...] = ("chnnchfpjephcpgamfkjnfobfnjabika",)


def _comma_separated(env: dict[str, str], name: str) -> tuple[str, ...]:
    return tuple(value.strip() for value in env.get(name, "").split(",") if value.strip())


def get_allowed_extension_ids(env: dict[str, str] | None = None) -> tuple[str, ...]:
    """Return explicit production, pinned default, and opt-in development extension IDs."""
    env_dict = os.environ if env is None else env
    production = _comma_separated(env_dict, "KIROKU_EXTENSION_IDS")
    defaults = DEFAULT_EXTENSION_IDS
    development = ()
    if env_dict.get("KIROKU_ENABLE_DEV_EXTENSION_IDS", "").strip().lower() in {"1", "true", "yes"}:
        development = _comma_separated(env_dict, "KIROKU_DEV_EXTENSION_IDS")
    return tuple(dict.fromkeys((*production, *defaults, *development)))


def get_extension_origin_policy(env: dict[str, str] | None = None) -> str:
    """Return the staged extension-origin policy; allowlisting is the default."""
    value = (os.environ if env is None else env).get("KIROKU_EXTENSION_ORIGIN_POLICY", "allowlist").strip().lower()
    return value if value in {"legacy", "allowlist"} else "allowlist"


def is_legacy_extension_origin_rollback_enabled(env: dict[str, str] | None = None) -> bool:
    """Allow the old broad extension policy only as an explicit temporary rollback."""
    env_dict = os.environ if env is None else env
    return (
        get_extension_origin_policy(env_dict) == "legacy"
        and env_dict.get("KIROKU_ALLOW_LEGACY_EXTENSION_ORIGINS", "").strip().lower() in {"1", "true", "yes"}
    )


def get_allowed_origin_regex(env: dict[str, str] | None = None) -> str:
    """
    Resolve regex pattern for trusted CORS origins.
    Defaults to loopback localhost/127.0.0.1. Extension origins are accepted
    only when explicitly configured and the allowlist stage is active.
    Can be extended with comma-separated origins in KIROKU_ALLOWED_ORIGINS.
    Never permits wildcard '*' with credentials.
    """
    env_dict = os.environ if env is None else env
    if is_legacy_extension_origin_rollback_enabled(env_dict):
        return f"^({DEFAULT_ALLOWED_ORIGIN_REGEX[1:-1]}|{LEGACY_EXTENSION_ORIGIN_REGEX})$"
    origins = [f"chrome-extension://{extension_id}" for extension_id in get_allowed_extension_ids(env_dict)]
    custom = env_dict.get("KIROKU_ALLOWED_ORIGINS")
    if custom and str(custom).strip():
        origins.extend(o.strip() for o in str(custom).split(",") if o.strip() and o.strip() != "*")

    if not origins:
        return DEFAULT_ALLOWED_ORIGIN_REGEX

    escaped = [re.escape(o) for o in origins]
    custom_subpattern = "|".join(escaped)
    return f"^({DEFAULT_ALLOWED_ORIGIN_REGEX[1:-1]}|{custom_subpattern})$"


def get_allowed_host_regex(env: dict[str, str] | None = None) -> str:
    """Resolve regex pattern for trusted Host headers (prevent DNS rebinding while allowing tunnels)."""
    env_dict = os.environ if env is None else env
    hosts = [
        r"localhost",
        r"127\.0\.0\.1",
        r"testserver",
        r"10\.\d{1,3}\.\d{1,3}\.\d{1,3}",
        r"172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}",
        r"192\.168\.\d{1,3}\.\d{1,3}",
        r".*\.onrender\.com",
    ]
    custom = env_dict.get("KIROKU_ALLOWED_HOSTS")
    if custom and str(custom).strip():
        for h in str(custom).split(","):
            h = h.strip()
            if h and h != "*":
                hosts.append(re.escape(h))
    pattern = "|".join(hosts)
    return rf"^({pattern})(:\d+)?$"


def load_dotenv(env_path: Path | None = None, override: bool = False) -> None:
    """
    Load environment variables from a .env file into os.environ.
    Uses standard library only (no external dependencies).
    Does not overwrite existing environment variables unless override=True.
    """
    if env_path is None:
        custom_env = os.environ.get("KIROKU_ENV_FILE")
        if custom_env and str(custom_env).strip():
            env_path = Path(str(custom_env).strip())
        else:
            repo_root = Path(__file__).resolve().parent.parent.parent
            env_path = repo_root / ".env"

    if not env_path.is_file():
        return

    try:
        with open(env_path, "r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line or line.startswith("#"):
                    continue
                if line.startswith("export "):
                    line = line[7:].strip()
                if "=" not in line:
                    continue
                key, val = line.split("=", 1)
                key = key.strip()
                val = val.strip()
                if not key:
                    continue
                if (val.startswith('"') and val.endswith('"')) or (val.startswith("'") and val.endswith("'")):
                    val = val[1:-1]
                if override or key not in os.environ:
                    os.environ[key] = val
    except Exception as exc:
        record_operational_failure("config.dotenv_load", exc)


# Automatically load root .env if present on module import
load_dotenv()

DEFAULT_OCR_HOST = "127.0.0.1"
DEFAULT_OCR_PORT = 21829
DEFAULT_OCR_URL = f"http://{DEFAULT_OCR_HOST}:{DEFAULT_OCR_PORT}"

DEFAULT_LLM_PROVIDER = "none"
DEFAULT_OLLAMA_URL = "http://localhost:11434"
DEFAULT_GROQ_MODEL = "llama-3.1-8b-instant"
DEFAULT_GEMINI_MODEL = "gemini-2.0-flash"
DEFAULT_OLLAMA_MODEL = "qwen2.5:1.5b"
DEFAULT_LLM_TIMEOUT = 45.0
MIN_LLM_TIMEOUT = 5.0
MAX_LLM_TIMEOUT = 180.0
DEFAULT_LLM_JLPT_LEVEL = "N3"
VALID_JLPT_LEVELS = frozenset({"N1", "N2", "N3", "N4", "N5"})
DEFAULT_LEARNER_JLPT_LEVEL = "N3"
_JLPT_DIFFICULTY: dict[str, int] = {"N5": 1, "N4": 2, "N3": 3, "N2": 4, "N1": 5}
VALID_TOKENIZER_MODES = frozenset({"sudachi"})
VALID_SUDACHI_DICTIONARIES = frozenset({"small", "core"})


def get_tokenizer_mode(env: dict[str, str] | None = None) -> str:
    """Resolve the tokenizer rollout mode, strictly defaulting to Sudachi."""
    value = (os.environ if env is None else env).get("KIROKU_TOKENIZER", "sudachi").strip().lower()
    return value if value in VALID_TOKENIZER_MODES else "sudachi"


def get_sudachi_dictionary_variant(env: dict[str, str] | None = None) -> str:
    """Resolve the selected Sudachi dictionary variant."""
    value = (os.environ if env is None else env).get(
        "KIROKU_SUDACHI_DICTIONARY", "small"
    ).strip().lower()
    return value if value in VALID_SUDACHI_DICTIONARIES else "small"


def get_llm_config_file_path(env: dict[str, str] | None = None) -> Path:
    """Resolve the JSON file path for stored LLM configuration."""
    return get_data_dir(env) / "llm_config.json"


def get_secrets_file_path(env: dict[str, str] | None = None) -> Path:
    """Resolve the encrypted secrets storage file path."""
    env_dict = os.environ if env is None else env
    custom = env_dict.get("KIROKU_SECRETS_PATH")
    if custom and str(custom).strip():
        return Path(str(custom).strip())
    return get_data_dir(env_dict) / ".secrets.enc"


def load_stored_llm_config(env: dict[str, str] | None = None) -> dict[str, Any]:
    """Load stored LLM settings from JSON file in user data directory if present."""
    config_path = get_llm_config_file_path(env)
    if not config_path.is_file():
        return {}
    try:
        import json
        with open(config_path, "r", encoding="utf-8") as f:
            data = json.load(f)
            if isinstance(data, dict):
                # Security migration: ensure raw api_key is NEVER stored in llm_config.json
                if "api_key" in data:
                    legacy_key = str(data.pop("api_key", "")).strip()
                    if legacy_key:
                        try:
                            from app.services.secret_store import get_secret_store
                            store = get_secret_store(secrets_path=get_secrets_file_path(env))
                            if not store.has_secret("llm_api_key"):
                                store.set_secret("llm_api_key", legacy_key)
                        except Exception as exc:
                            record_operational_failure("config.llm_secret_migration", exc)
                    try:
                        save_stored_llm_config(data, env)
                    except Exception as exc:
                        record_operational_failure("config.llm_config_migration", exc)
                return data
    except Exception as exc:
        record_operational_failure("config.llm_config_load", exc)
    return {}


def save_stored_llm_config(config_dict: dict[str, Any], env: dict[str, str] | None = None) -> None:
    """Save stored LLM settings to JSON file in user data directory (excluding secrets)."""
    config_path = get_llm_config_file_path(env)
    config_path.parent.mkdir(parents=True, exist_ok=True)
    # Defense-in-depth: Never write raw api_key to JSON configuration file
    cleaned = {k: v for k, v in config_dict.items() if k != "api_key"}
    import json
    with open(config_path, "w", encoding="utf-8") as f:
        json.dump(cleaned, f, indent=2, ensure_ascii=False)


def get_app_config_file_path(env: dict[str, str] | None = None) -> Path:
    """Resolve JSON file path for stored general application configuration."""
    return get_data_dir(env) / "app_config.json"


def load_stored_app_config(env: dict[str, str] | None = None) -> dict[str, Any]:
    """Load stored application settings from JSON file in user data directory."""
    config_path = get_app_config_file_path(env)
    if not config_path.is_file():
        return {}
    try:
        import json
        with open(config_path, "r", encoding="utf-8") as f:
            data = json.load(f)
            return data if isinstance(data, dict) else {}
    except Exception as exc:
        record_operational_failure("config.app_config_load", exc)
        return {}


def save_stored_app_config(config_dict: dict[str, Any], env: dict[str, str] | None = None) -> None:
    """Save application settings to JSON file in user data directory."""
    config_path = get_app_config_file_path(env)
    config_path.parent.mkdir(parents=True, exist_ok=True)
    import json
    with open(config_path, "w", encoding="utf-8") as f:
        json.dump(config_dict, f, indent=2, ensure_ascii=False)


VALID_DICTIONARY_BACKENDS = frozenset({"local", "local+yomitan", "yomitan", "auto"})


def get_dictionary_backend(env: dict[str, str] | None = None) -> str:
    """Resolve configured dictionary backend: local (default), local+yomitan, yomitan, auto."""
    env_dict = os.environ if env is None else env
    val = env_dict.get("DICTIONARY_BACKEND") or env_dict.get("KIROKU_DICTIONARY_BACKEND")
    if val:
        norm = val.strip().lower()
        if norm in VALID_DICTIONARY_BACKENDS:
            return norm
    stored = load_stored_app_config(env_dict)
    dict_cfg = stored.get("dictionary")
    if isinstance(dict_cfg, dict) and "backend" in dict_cfg:
        norm = str(dict_cfg["backend"]).strip().lower()
        if norm in VALID_DICTIONARY_BACKENDS:
            return norm
    return "local"


def is_yomitan_secondary_enabled(env: dict[str, str] | None = None) -> bool:
    """Resolve whether Yomitan secondary lookup is enabled."""
    env_dict = os.environ if env is None else env
    val = env_dict.get("KIROKU_YOMITAN_SECONDARY") or env_dict.get("KIROKU_DICTIONARY_YOMITAN_SECONDARY")
    if val is not None:
        return val.strip().lower() in {"1", "true", "yes", "on"}

    stored = load_stored_app_config(env_dict)
    dict_cfg = stored.get("dictionary")
    if isinstance(dict_cfg, dict) and "yomitan_secondary" in dict_cfg:
        return bool(dict_cfg["yomitan_secondary"])
    if "dictionary.yomitan_secondary" in stored:
        return bool(stored["dictionary.yomitan_secondary"])

    backend = get_dictionary_backend(env_dict)
    if backend in ("local+yomitan", "auto"):
        return True
    return False


def get_app_data_dir(env: dict[str, str] | None = None) -> Path:
    """
    Resolve the base user-data directory for Kiroku Note.

    Resolution order:
      1. KIROKU_DATA_DIR environment variable (explicit override)
      2. In frozen / packaged mode: %LOCALAPPDATA%/KirokuNote (Windows) or ~/.local/share/KirokuNote
      3. In development mode: <repo_root>/backend/data (project-local for safety)
    """
    env_dict = os.environ if env is None else env
    custom = env_dict.get("KIROKU_DATA_DIR") or env_dict.get("ANKIMINER_DATA_DIR")
    if custom and str(custom).strip():
        return Path(str(custom).strip())

    if getattr(sys, "frozen", False):
        if sys.platform == "win32" or os.name == "nt":
            local_appdata = env_dict.get("LOCALAPPDATA")
            if local_appdata and str(local_appdata).strip():
                return Path(str(local_appdata).strip()) / APP_NAME
            return Path.home() / "AppData" / "Local" / APP_NAME
        return Path.home() / ".local" / "share" / APP_NAME

    return Path(__file__).resolve().parent.parent


def get_data_dir(env: dict[str, str] | None = None) -> Path:
    """Resolve data directory."""
    app_dir = get_app_data_dir(env)
    return app_dir / "data"


def get_logs_dir(env: dict[str, str] | None = None) -> Path:
    """Resolve logs directory."""
    app_dir = get_app_data_dir(env)
    return app_dir / "logs"


def get_db_path(env: dict[str, str] | None = None) -> Path:
    """
    Resolve the SQLite database file path.

    Resolution order:
      1. KIROKU_DB_PATH (or ANKIMINER_DB_PATH) environment variable (explicit override).
      2. Explicit KIROKU_DATA_DIR (or ANKIMINER_DATA_DIR) override.
      3. Installed PC database discovery:
         - Windows (or if LOCALAPPDATA in env / sys.platform == "win32"):
           Check %LOCALAPPDATA%/KirokuNote/data/kiroku.db (or Path.home() / AppData / Local / KirokuNote / data / kiroku.db).
           If kiroku.db exists, return it; if ankiminer.db exists there, return ankiminer.db.
         - Linux / POSIX:
           Check ~/.local/share/KirokuNote/data/kiroku.db (or ankiminer.db).
           If it exists, return it.
      4. Standard / project-local fallback:
         get_data_dir(env_dict) / "kiroku.db" (or ankiminer.db if that exists).
    """
    env_dict = os.environ if env is None else env
    custom = env_dict.get("KIROKU_DB_PATH") or env_dict.get("ANKIMINER_DB_PATH")
    if custom and str(custom).strip():
        return Path(str(custom).strip())

    custom_data_dir = env_dict.get("KIROKU_DATA_DIR") or env_dict.get("ANKIMINER_DATA_DIR")
    if custom_data_dir and str(custom_data_dir).strip():
        data_dir = get_data_dir(env_dict)
        kiroku_path = data_dir / "kiroku.db"
        if kiroku_path.exists():
            return kiroku_path
        legacy_path = data_dir / "ankiminer.db"
        if legacy_path.exists():
            return legacy_path
        return kiroku_path

    # Installed PC database discovery
    if "LOCALAPPDATA" in env_dict or sys.platform == "win32":
        candidate_bases: list[Path] = []
        local_appdata = env_dict.get("LOCALAPPDATA")
        if local_appdata and str(local_appdata).strip():
            candidate_bases.append(Path(str(local_appdata).strip()))

        # Only check Path.home() if LOCALAPPDATA was not explicitly overridden in passed env
        if env is None or "LOCALAPPDATA" not in env:
            try:
                home_local = Path.home() / "AppData" / "Local"
                if home_local not in candidate_bases:
                    candidate_bases.append(home_local)
            except Exception as exc:
                record_operational_failure("config.windows_data_directory", exc, level=logging.DEBUG)

        for base in candidate_bases:
            kiroku_candidate = base / APP_NAME / "data" / "kiroku.db"
            if kiroku_candidate.is_file():
                return kiroku_candidate
            legacy_candidate = base / APP_NAME / "data" / "ankiminer.db"
            if legacy_candidate.is_file():
                return legacy_candidate
    elif sys.platform.startswith("linux") or sys.platform == "darwin" or os.name == "posix":
        xdg_data = env_dict.get("XDG_DATA_HOME")
        posix_base: Path | None = None
        if xdg_data and str(xdg_data).strip():
            posix_base = Path(str(xdg_data).strip())
        else:
            try:
                posix_base = Path.home() / ".local" / "share"
            except Exception as exc:
                record_operational_failure("config.posix_data_directory", exc, level=logging.DEBUG)

        if posix_base is not None:
            kiroku_posix = posix_base / APP_NAME / "data" / "kiroku.db"
            if kiroku_posix.is_file():
                return kiroku_posix
            legacy_posix = posix_base / APP_NAME / "data" / "ankiminer.db"
            if legacy_posix.is_file():
                return legacy_posix

    # Project-local / standard fallback
    fallback_dir = get_data_dir(env_dict)
    kiroku_path = fallback_dir / "kiroku.db"
    if kiroku_path.exists():
        return kiroku_path
    legacy_path = fallback_dir / "ankiminer.db"
    if legacy_path.exists():
        return legacy_path
    return kiroku_path


def get_media_dir(env: dict[str, str] | None = None) -> Path:
    """
    Resolve the media storage directory.

    Resolution order:
      1. KIROKU_MEDIA_DIR environment variable (explicit override)
      2. If discovered db_path has an adjacent media folder, use it
      3. <app_data_dir>/media or <app_data_dir>/data/media (dev)
    """
    env_dict = os.environ if env is None else env
    custom = env_dict.get("KIROKU_MEDIA_DIR") or env_dict.get("ANKIMINER_MEDIA_DIR")
    if custom and str(custom).strip():
        return Path(str(custom).strip())

    try:
        resolved_db = get_db_path(env_dict)
        parent_media = resolved_db.parent.parent / "media"
        if parent_media.is_dir():
            return parent_media
        local_media = resolved_db.parent / "media"
        if local_media.is_dir():
            return local_media
    except Exception:
        pass

    if getattr(sys, "frozen", False):
        return get_app_data_dir(env_dict) / "media"
    return get_app_data_dir(env_dict) / "data" / "media"


def get_study_dir(env: dict[str, str] | None = None) -> Path:
    """
    Resolve the study root directory.

    Resolution order:
      1. KIROKU_STUDY_DIR environment variable (explicit override, primarily for tests)
      2. <app_data_dir>/study
    """
    env_dict = os.environ if env is None else env
    custom = env_dict.get("KIROKU_STUDY_DIR")
    if custom and str(custom).strip():
        return Path(str(custom).strip())
    return get_app_data_dir(env_dict) / "study"


def get_study_db_path(env: dict[str, str] | None = None) -> Path:
    """Resolve the study SQLite database file path."""
    return get_study_dir(env) / "study.db"


def get_study_media_dir(env: dict[str, str] | None = None) -> Path:
    """Resolve the study content-addressed media directory."""
    return get_study_dir(env) / "media"


def get_study_backups_dir(env: dict[str, str] | None = None) -> Path:
    """Resolve the study database backups directory."""
    return get_study_dir(env) / "backups"


def get_ocr_model_dir(env: dict[str, str] | None = None) -> Path:
    """
    Resolve the directory for the pinned manga-ocr offline model weights.

    Resolution order:
      1. KIROKU_OCR_MODEL_PATH environment variable (explicit override)
      2. In frozen mode: <app_dir>/ocr/models/manga-ocr-base or <app_dir>/models/manga-ocr-base
      3. %LOCALAPPDATA%/KirokuNote/models/manga-ocr-base
      4. In dev mode: <repo_root>/backend/data/models/manga-ocr-base
    """
    env_dict = os.environ if env is None else env
    custom = env_dict.get("KIROKU_OCR_MODEL_PATH")
    if custom and str(custom).strip():
        return Path(str(custom).strip())

    if getattr(sys, "frozen", False):
        exe_dir = Path(sys.executable).resolve().parent
        for candidate in [
            exe_dir / "ocr" / "models" / "manga-ocr-base",
            exe_dir / "models" / "manga-ocr-base",
            exe_dir / "ocr" / "models",
            exe_dir / "models",
            exe_dir / "KirokuOCR" / "models" / "manga-ocr-base",
            exe_dir / "KirokuOCR" / "models",
        ]:
            if candidate.is_dir():
                return candidate

    for reg_path in _get_registry_install_paths():
        for candidate in [
            reg_path / "ocr" / "models" / "manga-ocr-base",
            reg_path / "models" / "manga-ocr-base",
            reg_path / "KirokuOCR" / "models" / "manga-ocr-base",
        ]:
            if candidate.is_dir():
                return candidate

    return get_data_dir(env_dict) / "models" / "manga-ocr-base"


def resolve_port(env: dict[str, str] | None = None) -> int:
    """
    Resolve the backend listening port.

    Resolution order:
      1. KIROKU_PORT environment variable (integer)
      2. DEFAULT_KIROKU_PORT (21828)

    Validates that the resulting port is an integer in the valid TCP range 1-65535.
    """
    env_dict = os.environ if env is None else env
    raw = env_dict.get("KIROKU_PORT") or env_dict.get("ANKIMINER_PORT") or env_dict.get("PORT")
    if raw is None or not str(raw).strip():
        return DEFAULT_KIROKU_PORT

    raw_str = str(raw).strip()
    try:
        port = int(raw_str)
    except ValueError:
        raise ValueError(
            f"Invalid port value: '{raw_str}'. Port must be an integer between 1 and 65535."
        )

    if not (1 <= port <= 65535):
        raise ValueError(
            f"Port out of range: {port}. Port must be between 1 and 65535."
        )

    return port


def resolve_ocr_port(env: dict[str, str] | None = None) -> int:
    """
    Resolve the standalone OCR daemon listening port.

    Resolution order:
      1. KIROKU_OCR_PORT
      2. DEFAULT_OCR_PORT (21829)

    Validates that the resulting port is an integer in the valid TCP range 1-65535.
    """
    env_dict = os.environ if env is None else env
    raw = env_dict.get("KIROKU_OCR_PORT")
    if raw is None or not str(raw).strip():
        return DEFAULT_OCR_PORT

    raw_str = str(raw).strip()
    try:
        port = int(raw_str)
    except ValueError:
        raise ValueError(
            f"Invalid port value: '{raw_str}'. Port must be an integer between 1 and 65535."
        )

    if not (1 <= port <= 65535):
        raise ValueError(
            f"Port out of range: {port}. Port must be between 1 and 65535."
        )

    return port


def resolve_ocr_url(env: dict[str, str] | None = None) -> str:
    """
    Resolve the standalone OCR daemon URL.

    Resolution order:
      1. KIROKU_OCR_URL (e.g. 'http://127.0.0.1:21829')
      2. Derived from resolve_ocr_port(): 'http://127.0.0.1:<port>'
    """
    env_dict = os.environ if env is None else env
    custom_url = env_dict.get("KIROKU_OCR_URL")
    if custom_url and str(custom_url).strip():
        return str(custom_url).strip().rstrip("/")

    port = resolve_ocr_port(env_dict)
    return f"http://{DEFAULT_OCR_HOST}:{port}"


def _get_registry_install_paths() -> list[Path]:
    """Discover installation directories registered by Inno Setup in Windows Registry."""
    if sys.platform != "win32" and os.name != "nt":
        return []

    discovered: list[Path] = []
    seen: set[str] = set()

    def _add_path(raw_p: str | None) -> None:
        if not raw_p:
            return
        p_str = str(raw_p).strip()
        if not p_str or p_str.lower() in seen:
            return
        seen.add(p_str.lower())
        try:
            discovered.append(Path(p_str))
        except Exception as exc:
            # A malformed registry candidate is optional discovery data.
            record_operational_failure("config.anki_candidate_path", exc, level=logging.DEBUG)

    try:
        import winreg

        uninstall_key_path = r"Software\Microsoft\Windows\CurrentVersion\Uninstall"
        for root_hkey in (winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE):
            try:
                with winreg.OpenKey(root_hkey, uninstall_key_path) as root_key:
                    num_subkeys = winreg.QueryInfoKey(root_key)[0]
                    for i in range(num_subkeys):
                        try:
                            subkey_name = winreg.EnumKey(root_key, i)
                            with winreg.OpenKey(root_key, subkey_name) as subkey:
                                is_match = (
                                    "8B84B425-4521-4E65-A6FB-1EE08C36A780" in subkey_name
                                    or "C4318E29-22B4-463F-A238-C6207FB8652A" in subkey_name
                                )
                                if not is_match:
                                    try:
                                        display_name, _ = winreg.QueryValueEx(subkey, "DisplayName")
                                        if "Kiroku" in str(display_name):
                                            is_match = True
                                    except OSError:
                                        pass

                                if is_match:
                                    for val_name in ("InstallLocation", "Inno Setup: App Path"):
                                        try:
                                            loc, _ = winreg.QueryValueEx(subkey, val_name)
                                            _add_path(loc)
                                        except OSError:
                                            continue
                        except OSError:
                            continue
            except OSError:
                continue
    except Exception as exc:
        record_operational_failure("config.anki_registry_discovery", exc, level=logging.DEBUG)

    return discovered


def resolve_ocr_exe_path(env: dict[str, str] | None = None) -> Path | None:
    """
    Resolve the path to the KirokuOCR.exe standalone executable if installed.

    Candidate discovery locations:
      1. KIROKU_OCR_EXE environment variable (explicit override)
      2. Windows Registry InstallLocations (Inno Setup registered paths)
      3. In frozen / packaged mode:
         - <app_dir>/ocr/KirokuOCR.exe (Standard Inno Setup {app}/ocr layout)
         - <app_dir>/ocr/KirokuOCR/KirokuOCR.exe
         - <app_dir>/KirokuOCR.exe
         - Adjacent directories (<app_dir>ocr/ocr/KirokuOCR.exe, <app_dir>ocr/KirokuOCR.exe)
      4. In development / source repository mode:
         - <repo_root>/dist/ocr/KirokuOCR.exe
         - <repo_root>/dist/ocr/KirokuOCR/KirokuOCR.exe (onedir build)
      5. Common local appdata:
         - %LOCALAPPDATA%/KirokuNote/ocr/KirokuOCR.exe
         - %LOCALAPPDATA%/Programs/Kiroku Note/ocr/KirokuOCR.exe
    """
    env_dict = os.environ if env is None else env
    custom_exe = env_dict.get("KIROKU_OCR_EXE")
    if custom_exe and str(custom_exe).strip():
        custom_path = Path(str(custom_exe).strip())
        return custom_path if custom_path.is_file() else None

    candidates: list[Path] = []

    # 1. Registry discovery
    for reg_path in _get_registry_install_paths():
        candidates.append(reg_path / "ocr" / "KirokuOCR.exe")
        candidates.append(reg_path / "ocr" / "KirokuOCR" / "KirokuOCR.exe")
        candidates.append(reg_path / "KirokuOCR.exe")
        candidates.append(reg_path / "KirokuOCR" / "KirokuOCR.exe")
        candidates.append(reg_path / "Kiroku Note" / "ocr" / "KirokuOCR.exe")

    # 2. Frozen mode discovery
    if getattr(sys, "frozen", False):
        exe_dir = Path(sys.executable).resolve().parent
        candidates.append(exe_dir / "ocr" / "KirokuOCR.exe")
        candidates.append(exe_dir / "ocr" / "KirokuOCR" / "KirokuOCR.exe")
        candidates.append(exe_dir / "KirokuOCR.exe")
        candidates.append(exe_dir / "KirokuOCR" / "KirokuOCR.exe")
        parent_dir = exe_dir.parent
        dir_name = exe_dir.name
        candidates.append(parent_dir / f"{dir_name}ocr" / "ocr" / "KirokuOCR.exe")
        candidates.append(parent_dir / f"{dir_name}ocr" / "KirokuOCR.exe")
    else:
        repo_root = Path(__file__).resolve().parent.parent.parent
        candidates.append(repo_root / "dist" / "ocr" / "KirokuOCR.exe")
        candidates.append(repo_root / "dist" / "ocr" / "KirokuOCR" / "KirokuOCR.exe")

    # 3. Common LocalAppData locations
    if sys.platform == "win32" or os.name == "nt":
        local_appdata = env_dict.get("LOCALAPPDATA")
        if local_appdata and str(local_appdata).strip():
            base_local = Path(str(local_appdata).strip())
        else:
            base_local = Path.home() / "AppData" / "Local"

        candidates.append(base_local / APP_NAME / "ocr" / "KirokuOCR.exe")
        candidates.append(base_local / APP_NAME / "ocr" / "KirokuOCR" / "KirokuOCR.exe")
        candidates.append(base_local / APP_NAME / "KirokuOCR.exe")
        candidates.append(base_local / APP_NAME / "KirokuOCR" / "KirokuOCR.exe")
        candidates.append(base_local / "Programs" / "Kiroku Note" / "KirokuOCR.exe")
        candidates.append(base_local / "Programs" / "Kiroku Note" / "KirokuOCR" / "KirokuOCR.exe")
        candidates.append(base_local / "Programs" / "Kiroku Note" / "ocr" / "KirokuOCR.exe")
        candidates.append(base_local / "Programs" / "Kiroku Note" / "ocr" / "KirokuOCR" / "KirokuOCR.exe")

    for candidate in candidates:
        if candidate.is_file():
            return candidate

    return None


def resolve_ocr_dev_command(env: dict[str, str] | None = None) -> list[str] | None:
    """
    Resolve the development OCR module command when the OCR environment exists.
    Used exclusively in development mode when a packaged binary is not present.
    """
    if getattr(sys, "frozen", False):
        return None

    env_dict = os.environ if env is None else env
    if "KIROKU_OCR_EXE" in env_dict:
        return None

    repo_root = Path(__file__).resolve().parent.parent.parent
    ocr_server_module = repo_root / "ocr_server" / "server.py"
    if not ocr_server_module.is_file():
        return None

    if sys.platform == "win32" or os.name == "nt":
        venv_py = repo_root / ".venv-ocr" / "Scripts" / "python.exe"
    else:
        venv_py = repo_root / ".venv-ocr" / "bin" / "python"

    py_bin = str(venv_py) if venv_py.is_file() else sys.executable
    return [py_bin, "-m", "ocr_server.server"]


def resolve_llm_timeout(env: dict[str, str] | None = None) -> float:
    """
    Resolve LLM request timeout in seconds.
    Clamped between MIN_LLM_TIMEOUT (5.0s) and MAX_LLM_TIMEOUT (180.0s).
    Default is DEFAULT_LLM_TIMEOUT (45.0s).
    """
    env_dict = os.environ if env is None else env
    val = env_dict.get("KIROKU_LLM_TIMEOUT")
    if val is not None and str(val).strip():
        try:
            parsed = float(str(val).strip())
            return max(MIN_LLM_TIMEOUT, min(MAX_LLM_TIMEOUT, parsed))
        except (ValueError, TypeError):
            pass
    stored = load_stored_llm_config(env)
    if "timeout" in stored:
        try:
            parsed = float(stored["timeout"])
            return max(MIN_LLM_TIMEOUT, min(MAX_LLM_TIMEOUT, parsed))
        except (ValueError, TypeError):
            pass
    return DEFAULT_LLM_TIMEOUT


def get_llm_provider(env: dict[str, str] | None = None) -> str:
    """Resolve configured LLM provider (groq, gemini, ollama, none). Env takes precedence over stored config."""
    env_dict = os.environ if env is None else env
    val = env_dict.get("KIROKU_LLM_PROVIDER")
    if val and str(val).strip():
        return str(val).strip().lower()
    stored = load_stored_llm_config(env)
    if stored.get("provider") and str(stored["provider"]).strip():
        return str(stored["provider"]).strip().lower()
    return DEFAULT_LLM_PROVIDER


def get_llm_api_key(env: dict[str, str] | None = None) -> str | None:
    """
    Resolve configured LLM API key for cloud providers.

    Precedence:
      1. Explicitly configured secure stored key in SecretStore
      2. Existing environment variable fallback (KIROKU_LLM_API_KEY)
    """
    # 1. Check secure OS SecretStore first
    try:
        from app.services.secret_store import get_secret_store
        secrets_path = get_secrets_file_path(env)
        store = get_secret_store(secrets_path=secrets_path)
        key = store.get_secret("llm_api_key")
        if key and key.strip():
            return key.strip()
    except Exception as exc:
        record_operational_failure("config.llm_secret_read", exc)

    # 2. Fall back to environment variable
    env_dict = os.environ if env is None else env
    provider = get_llm_provider(env)
    if provider == "gemini":
        gemini_key = env_dict.get("GEMINI_API_KEY")
        if gemini_key and str(gemini_key).strip():
            return str(gemini_key).strip()

    val = env_dict.get("KIROKU_LLM_API_KEY")
    if val and str(val).strip():
        return str(val).strip()

    gemini_key = env_dict.get("GEMINI_API_KEY")
    if gemini_key and str(gemini_key).strip():
        return str(gemini_key).strip()

    groq_key = env_dict.get("GROQ_API_KEY")
    if groq_key and str(groq_key).strip():
        return str(groq_key).strip()

    return None


def get_llm_key_name(env: dict[str, str] | None = None) -> str | None:
    """Resolve user-defined non-secret API key name from stored config."""
    stored = load_stored_llm_config(env)
    if stored.get("key_name") and str(stored["key_name"]).strip():
        return str(stored["key_name"]).strip()
    return None


def has_secure_llm_key(env: dict[str, str] | None = None) -> bool:
    """Check if an API key is stored in the secure SecretStore."""
    try:
        from app.services.secret_store import get_secret_store
        secrets_path = get_secrets_file_path(env)
        store = get_secret_store(secrets_path=secrets_path)
        return store.has_secret("llm_api_key")
    except Exception:
        # An unreadable secret store means no usable key; callers treat this as "not configured".
        return False


def get_llm_ollama_url(env: dict[str, str] | None = None) -> str:
    """Resolve configured Ollama base URL. Env takes precedence over stored config."""
    env_dict = os.environ if env is None else env
    val = env_dict.get("KIROKU_OLLAMA_URL")
    if val and str(val).strip():
        return str(val).strip().rstrip("/")
    stored = load_stored_llm_config(env)
    if stored.get("ollama_url") and str(stored["ollama_url"]).strip():
        return str(stored["ollama_url"]).strip().rstrip("/")
    return DEFAULT_OLLAMA_URL


def get_llm_model(env: dict[str, str] | None = None, provider: str | None = None) -> str | None:
    """Resolve user-specified LLM model override, if any. Env takes precedence over stored config."""
    env_dict = os.environ if env is None else env
    val = env_dict.get("KIROKU_LLM_MODEL")
    if val and str(val).strip():
        return str(val).strip()
    stored = load_stored_llm_config(env)
    stored_provider = stored.get("provider")
    current_provider = provider or get_llm_provider(env)
    if stored_provider and current_provider and str(stored_provider).strip().lower() != str(current_provider).strip().lower():
        return None
    if stored.get("model") and str(stored["model"]).strip():
        return str(stored["model"]).strip()
    return None


def resolve_default_llm_model(provider: str) -> str | None:
    """Resolve default model for a given provider if not overridden."""
    norm = provider.lower()
    if norm == "groq":
        return DEFAULT_GROQ_MODEL
    elif norm == "gemini":
        return DEFAULT_GEMINI_MODEL
    elif norm == "ollama":
        return DEFAULT_OLLAMA_MODEL
    return None


def is_llm_configured(env: dict[str, str] | None = None) -> bool:
    """Check whether a usable LLM provider is configured."""
    provider = get_llm_provider(env)
    if provider in ("groq", "gemini"):
        return bool(get_llm_api_key(env))
    if provider == "ollama":
        return bool(get_llm_ollama_url(env))
    return False


def get_llm_jlpt_level(env: dict[str, str] | None = None) -> str:
    """
    Resolve configured JLPT level for LLM prompting (N5, N4, N3, N2, N1).
    Precedence:
      1. KIROKU_LLM_JLPT_LEVEL environment variable
      2. Stored non-secret config in llm_config.json
      3. DEFAULT_LLM_JLPT_LEVEL (N3)
    """
    env_dict = os.environ if env is None else env
    val = env_dict.get("KIROKU_LLM_JLPT_LEVEL")
    if val and str(val).strip().upper() in VALID_JLPT_LEVELS:
        return str(val).strip().upper()
    stored = load_stored_llm_config(env)
    if stored.get("jlpt_level") and str(stored["jlpt_level"]).strip().upper() in VALID_JLPT_LEVELS:
        return str(stored["jlpt_level"]).strip().upper()
    return DEFAULT_LLM_JLPT_LEVEL


def normalize_jlpt_level(raw: str | None) -> str | None:
    """Normalize raw JLPT level text (e.g. 'n4', 'N4', '4') into standard 'N1'..'N5'. Returns None if invalid."""
    if raw is None or isinstance(raw, bool):
        return None
    if not isinstance(raw, (str, int)):
        return None
    s = str(raw).strip().upper()
    if s in VALID_JLPT_LEVELS:
        return s
    m = re.match(r"^(?:JLPT\s*)?N?([1-5])$", s)
    if m:
        candidate = f"N{m.group(1)}"
        if candidate in VALID_JLPT_LEVELS:
            return candidate
    return None


def get_learner_jlpt_level(env: dict[str, str] | None = None) -> str | None:
    """
    Resolve the unified learner JLPT level (N5..N1).

    Precedence:
      1. KIROKU_LEARNER_JLPT_LEVEL environment variable (if valid after normalization).
      2. learner_jlpt_level key in load_stored_llm_config(env) (if valid after normalization).
      3. Fallback: jlpt_level key in load_stored_llm_config(env) (if valid after normalization).
      4. Returns None if no valid JLPT level is configured (no default fallback).
    """
    env_dict = os.environ if env is None else env

    # 1. Environment variable
    env_val = env_dict.get("KIROKU_LEARNER_JLPT_LEVEL")
    if env_val is not None:
        norm = normalize_jlpt_level(env_val)
        if norm:
            return norm

    # 2 & 3. Stored configuration
    stored = load_stored_llm_config(env)
    if "learner_jlpt_level" in stored:
        norm = normalize_jlpt_level(stored.get("learner_jlpt_level"))
        if norm:
            return norm

    if "jlpt_level" in stored:
        norm = normalize_jlpt_level(stored.get("jlpt_level"))
        if norm:
            return norm

    return None


def is_within_learner_level(target_level: str | None, learner_level: str | None = None) -> bool:
    """
    Determine whether target_level difficulty is within (less than or equal to) learner_level.

    JLPT ranking: N5 (easiest) -> N4 -> N3 -> N2 -> N1 (hardest).
    Target level None or invalid returns False.
    Learner level resolves via get_learner_jlpt_level() if invalid or unspecified.
    """
    norm_target = normalize_jlpt_level(target_level)
    if norm_target is None:
        return False

    norm_learner = normalize_jlpt_level(learner_level)
    if norm_learner is None:
        norm_learner = get_learner_jlpt_level()
    if norm_learner is None:
        return False

    return _JLPT_DIFFICULTY[norm_target] <= _JLPT_DIFFICULTY[norm_learner]


DEFAULT_ANKI_KNOWN_MIN_INTERVAL = 21
DEFAULT_ANKI_MAX_LAPSES = 5


def get_anki_known_min_interval(env: dict[str, str] | None = None) -> int:
    """Resolve minimum Anki review interval (days) required to treat a word as 'known'."""
    env_dict = os.environ if env is None else env
    raw = env_dict.get("KIROKU_ANKI_KNOWN_INTERVAL")
    if raw is not None:
        try:
            val = int(str(raw).strip())
            if val >= 1:
                return val
        except ValueError:
            pass

    stored = load_stored_app_config(env_dict)
    anki_cfg = stored.get("anki") if isinstance(stored.get("anki"), dict) else {}
    if "known_min_interval" in anki_cfg:
        try:
            val = int(anki_cfg["known_min_interval"])
            if val >= 1:
                return val
        except (TypeError, ValueError):
            pass
    return DEFAULT_ANKI_KNOWN_MIN_INTERVAL


def get_anki_max_lapses(env: dict[str, str] | None = None) -> int:
    """Resolve maximum Anki lapse count permitted while remaining 'known'."""
    env_dict = os.environ if env is None else env
    raw = env_dict.get("KIROKU_ANKI_MAX_LAPSES")
    if raw is not None:
        try:
            val = int(str(raw).strip())
            if val >= 1:
                return val
        except ValueError:
            pass

    stored = load_stored_app_config(env_dict)
    anki_cfg = stored.get("anki") if isinstance(stored.get("anki"), dict) else {}
    if "max_lapses" in anki_cfg:
        try:
            val = int(anki_cfg["max_lapses"])
            if val >= 1:
                return val
        except (TypeError, ValueError):
            pass
    return DEFAULT_ANKI_MAX_LAPSES
