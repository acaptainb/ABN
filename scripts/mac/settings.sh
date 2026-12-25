# Mac mini (Apple M6, 12 cores, 32 GB unified memory). One place for the runtime knobs.
# 32 GB is shared by macOS, Postgres, Next.js, the Python worker, Valhalla, and one local model.
# Leave the rest of the machine free: do not keep a second model loaded, and do not pin the model in memory all day.

# Ollama: one model, one request at a time, flash attention on Apple GPU.
export OLLAMA_HOST="${OLLAMA_HOST:-127.0.0.1:11434}"
export OLLAMA_MODELS="${OLLAMA_MODELS:-/Volumes/ssd/ollama/models}"
export OLLAMA_MAX_LOADED_MODELS=1
export OLLAMA_NUM_PARALLEL=1
export OLLAMA_FLASH_ATTENTION=1
# Unload a few minutes after the last question so idle RAM goes back to the Mac. Not 24h.
export OLLAMA_KEEP_ALIVE="${OLLAMA_KEEP_ALIVE:-5m}"
export OLLAMA_MODEL="${OLLAMA_MODEL:-qwen3-vl:8b-instruct}"

# Valhalla truck routing, native (no Docker). Skip start when the config is not built yet.
VALHALLA_BIN="${VALHALLA_BIN:-/Volumes/ssd/apps-data/valhalla/venv/lib/python3.13/site-packages/valhalla/bin/valhalla_service}"
VALHALLA_CONFIG="${VALHALLA_CONFIG:-/Volumes/ssd/apps-data/valhalla/valhalla.json}"
VALHALLA_HOST="127.0.0.1"
VALHALLA_PORT="${VALHALLA_PORT:-8002}"
VALHALLA_THREADS="${VALHALLA_THREADS:-2}"

# Log files under data/mac/ (gitignored). Rotate when a file grows past this many bytes.
LOG_CAP_BYTES="${LOG_CAP_BYTES:-5242880}"

# Seconds to wait for /Volumes/ssd at login, and for a hung open() while macOS asks to Allow the disk.
SSD_WAIT_SECS="${SSD_WAIT_SECS:-180}"
SSD_PROBE_SECS="${SSD_PROBE_SECS:-8}"
HEALTH_WAIT_SECS="${HEALTH_WAIT_SECS:-90}"
