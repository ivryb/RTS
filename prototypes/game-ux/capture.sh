port=5377
bunx vite --port $port --strictPort >/tmp/vite-$1.log 2>&1 & until curl -sf -o /dev/null http://localhost:$port; do sleep 1; done
timeout 200 bun prototypes/game-ux/capture.mjs "$1" $port "${2:-}"; code=$?; kill %1; exit $code
