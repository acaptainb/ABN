# Valhalla Lite — 48-State Truck Routing (~1 GB Idle RAM, 3 GB Cap)

ABN runs Valhalla Lite strictly on `127.0.0.1:8002` with `server_threads=1` and `mem_limit: 3g` so it shares the 32 GB home server safely alongside PostgreSQL 18, Next.js, Python worker, and Ollama.

## One-time Tile Build

```bash
./scripts/build-valhalla.sh
```

This downloads (or reads a local) `us-latest.osm.pbf`, strips non-truck/non-road geometry using `osmium`, builds `docker/valhalla/custom_files/valhalla_tiles.tar` using 4 threads, and removes the `.osm.pbf` intermediates.

## Steady-State Run

```bash
cd docker/valhalla
docker compose up -d
```

Test truck routing (`costing: "truck"`):

```bash
curl -s http://127.0.0.1:8002/route \
  -H 'content-type: application/json' \
  -d '{"locations":[{"lat":41.8781,"lon":-87.6298},{"lat":32.7767,"lon":-96.7970}],"costing":"truck"}' | head -c 400
```
