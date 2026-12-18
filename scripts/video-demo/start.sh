#!/usr/bin/env bash
# Local teacher demo for YouTube learning materials. NOT production.
#
#   scripts/video-demo/start.sh            # set up (first run) and start everything
#   scripts/video-demo/start.sh --reseed   # also reset the demo class to its seeded state
#   scripts/video-demo/start.sh --rebuild  # force a fresh `next build`
#   scripts/video-demo/start.sh --stop     # stop the demo's tmux sessions
#
# Uses its own SQLite file (prisma/data/video-demo.db) and settings file
# (.env.video-demo, gitignored). It never reads or writes a live database,
# never touches AWS, and starts nothing outside this machine.
#
# tmux sessions:
#   talent-yt-web     next start on http://localhost:3000
#   talent-yt-worker  TALENT worker (dispatch + reconcile video imports)
#   talent-yt-search  local search service: WeMM encoder + vectors (127.0.0.1:11460)
#   talent-yt-proc    local processor polling for import jobs
set -euo pipefail
cd "$(dirname "$0")/../.."
ROOT=$PWD
ENV_FILE="$ROOT/.env.video-demo"
SESSIONS=(talent-yt-web talent-yt-worker talent-yt-search talent-yt-proc)

if [[ "${1:-}" == "--stop" ]]; then
  for s in "${SESSIONS[@]}"; do tmux kill-session -t "$s" 2>/dev/null && echo "stopped $s" || true; done
  exit 0
fi

if [[ ! -f "$ENV_FILE" ]]; then
  echo "Creating $ENV_FILE (local demo settings, gitignored)"
  cat > "$ENV_FILE" <<EOF
# Local YouTube-materials teacher demo only. Not production.
DATABASE_URL=file:./data/video-demo.db
APP_ENV=dev
AUTH_SECRET=$(openssl rand -hex 32)
AUTH_TRUST_HOST=true
API_KEY_ENCRYPTION_SECRET=$(openssl rand -hex 32)
VIDEO_FEATURE_ENABLED=true
NEXT_PUBLIC_VIDEO_FEATURE_ENABLED=true
VIDEO_PROCESSOR_SECRET=$(openssl rand -hex 32)
VIDEO_SEARCH_URL=http://127.0.0.1:11460
VIDEO_SEARCH_TOKEN=$(openssl rand -hex 24)
VIDEO_RERANK_LOCAL_URL=http://127.0.0.1:11440/v1
VIDEO_RERANK_LOCAL_MODEL=qwen4-35b-a3b-ud-q4-k-m
EOF
fi
set -a; . "$ENV_FILE"; set +a

[[ -d node_modules ]] || npm ci
npx prisma db push >/dev/null
npx prisma generate >/dev/null
if [[ "${1:-}" == "--reseed" || ! -f prisma/data/video-demo-credentials.txt ]]; then
  npm run --silent seed:video-demo
fi
if [[ "${1:-}" == "--rebuild" || ! -f .next/BUILD_ID ]]; then
  echo "Building (a few minutes the first time)…"
  npx next build >/tmp/talent-yt-build.log 2>&1 || { echo "build failed: see /tmp/talent-yt-build.log"; exit 1; }
fi

start() { # name, command
  tmux has-session -t "$1" 2>/dev/null && { echo "$1 already running"; return; }
  tmux new -d -s "$1" "cd '$ROOT' && set -a && . '$ENV_FILE' && set +a && $2 2>&1 | tee /tmp/$1.log"
  echo "started $1"
}

# Search service: optional. Without the encoder checkpoint, frozen benchmark
# queries still get vectors and everything else falls back to word search.
if [[ ! -f "$HOME/.cache/talent-video/models/wemm/config.json" ]]; then
  echo "Encoder checkpoint missing: meaning/picture search will run for benchmark prompts only."
  echo "  To enable free-text vectors (~2 GB, CPU):"
  echo "  uv run --project scripts/video-pilot/benchmark/runtime --locked hf download tencent/WeMM-Embedding-Omni-0.9B \\"
  echo "     --revision 027287f57de3d701f73361bfd35a141c997ebd81 --local-dir ~/.cache/talent-video/models/wemm"
fi
start talent-yt-search "uv run --project scripts/video-pilot/benchmark/runtime --locked python scripts/video-pilot/service/search_service.py"
start talent-yt-web "npx next start -p 3000"
start talent-yt-worker "npm run worker"
start talent-yt-proc "scripts/video-pilot/.venv/bin/python scripts/video-pilot/service/processor.py --base-url http://localhost:3000"

curl -s -m 2 "${VIDEO_RERANK_LOCAL_URL%/}/models" >/dev/null 2>&1 \
  && echo "Local Qwen4: reachable (ranking + support check on)" \
  || echo "Local Qwen4: NOT reachable — search keeps fused order and students get cards only for pins/approved clips"

echo
cat prisma/data/video-demo-credentials.txt
CLASS=$(sed -n 's/^class: //p' prisma/data/video-demo-credentials.txt)
echo
echo "Open:   http://localhost:3000/login   (sign in as video-teacher)"
echo "Studio: http://localhost:3000/teacher/classes/$CLASS/videos"
echo "Guide:  docs/features/youtube-teacher-demo.md"
