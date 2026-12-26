#!/usr/bin/env bash
set -Eeuo pipefail

release_sha="${1:-}"
readonly release_layout=3

if [[ ! "$release_sha" =~ ^[0-9a-f]{40}$ ]]; then
  echo "Usage: $0 <40-character-git-sha>" >&2
  exit 64
fi

repository_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
archive_path="$repository_root/creator-platform-${release_sha}.tar.gz"
staging_root="$(mktemp -d)"
release_root="$staging_root/release"
operations_root="$release_root/ops/db"

cleanup() {
  rm -rf -- "$staging_root"
}
trap cleanup EXIT

cd "$repository_root"

test -f apps/web/.next/standalone/apps/web/server.js
test -d apps/web/.next/static
test -f apps/worker/dist/index.cjs
test -f apps/worker/dist/byteplus-smoke.cjs
test -f packages/db/prisma/schema.prisma
test -d packages/db/prisma/migrations
test -f packages/db/prisma/promote-owner.ts
test -f packages/db/prisma/seed.ts
test -f packages/db/prisma/template-catalog.ts
test -f packages/db/prisma/templates.ts
test -f infra/deploy/creator-deploy
test -f infra/deploy/creator-ops

mkdir -p \
  "$release_root/apps/web/.next" \
  "$release_root/apps/worker" \
  "$release_root/ops/bin"

# The application runtime is copied exactly as produced by Next.js standalone.
# Nothing on the server may run a package manager against this tree.
cp -a apps/web/.next/standalone/. "$release_root/"
cp -a apps/web/.next/static "$release_root/apps/web/.next/static"

if [[ -d apps/web/public ]]; then
  cp -a apps/web/public "$release_root/apps/web/public"
fi

# Keep Next.js' legitimate runtime cache outside the immutable release tree.
rm -rf -- "$release_root/apps/web/.next/cache"
ln -s /var/www/creator-platform/.cache/next "$release_root/apps/web/.next/cache"

cp -a apps/worker/dist "$release_root/apps/worker/dist"
test -f "$release_root/apps/worker/dist/byteplus-smoke.cjs"
test -f "$release_root/apps/worker/dist/media-ops.cjs"
test -f "$release_root/apps/worker/dist/generation-readiness.cjs"

# The bundled image pipeline loads Sharp's platform native modules at runtime.
# Copy the deploy-resolved packages rather than relying on the server's pnpm store.
generation_runtime="$staging_root/generation-runtime"
pnpm --filter @aiwa/generation deploy --legacy "$generation_runtime"
sharp_runtime="$(readlink -f "$generation_runtime/node_modules/sharp")"
mkdir -p "$release_root/apps/worker/node_modules/@img"
cp -a "$sharp_runtime" "$release_root/apps/worker/node_modules/sharp"
cp -aL "$(dirname "$sharp_runtime")/@img/." \
  "$release_root/apps/worker/node_modules/@img/"
cp -aL "$(dirname "$sharp_runtime")/detect-libc" \
  "$release_root/apps/worker/node_modules/detect-libc"
cp -aL "$(dirname "$sharp_runtime")/semver" \
  "$release_root/apps/worker/node_modules/semver"
node -e 'require(process.argv[1])({create:{width:1,height:1,channels:3,background:"white"}}).jpeg().toBuffer().catch(()=>process.exit(1))' \
  "$release_root/apps/worker/node_modules/sharp"

# Build a portable Prisma/operations package in CI. It has its own node_modules
# and can be executed on the server without pnpm touching the web runtime.
pnpm --filter @aiwa/db deploy --legacy "$operations_root"
node "$operations_root/node_modules/prisma/build/index.js" generate --schema "$operations_root/prisma/schema.prisma"

# Staging is Ubuntu 22.04/OpenSSL 3. Releases are immutable at runtime, so both
# Prisma CLI and generated-client OpenSSL 3 engines must already be present.
prisma_cli_query_engine="$(
  find "$operations_root/node_modules" \
    -path '*/@prisma/engines/libquery_engine-debian-openssl-3.0.x.so.node' \
    -print -quit
)"
prisma_cli_schema_engine="$(
  find "$operations_root/node_modules" \
    -path '*/@prisma/engines/schema-engine-debian-openssl-3.0.x' \
    -print -quit
)"
prisma_client_query_engine="$(
  find "$operations_root/node_modules" \
    -path '*/.prisma/client/libquery_engine-debian-openssl-3.0.x.so.node' \
    -print -quit
)"
test -f "$prisma_cli_query_engine"
test -x "$prisma_cli_schema_engine"
test -f "$prisma_client_query_engine"

# Worker uses the same generated Prisma runtime as the isolated DB package.
mkdir -p "$release_root/apps/worker/node_modules/@prisma"
ln -s ../../../../ops/db/node_modules/@prisma/client "$release_root/apps/worker/node_modules/@prisma/client"

mkdir -p "$release_root/ops/systemd"
cp -a infra/systemd/. "$release_root/ops/systemd/"

cp infra/deploy/creator-deploy "$release_root/ops/bin/creator-deploy"
cp infra/deploy/creator-ops "$release_root/ops/bin/creator-ops"
chmod 0755 \
  "$release_root/ops/bin/creator-deploy" \
  "$release_root/ops/bin/creator-ops"

control_plane_files=(
  ops/bin/creator-deploy
  ops/bin/creator-ops
  ops/systemd/creator-web.service
  ops/systemd/creator-worker.service
  ops/systemd/creator-worker@.service
  ops/systemd/creator-worker@media.service.d/limits.conf
)
for control_plane_file in "${control_plane_files[@]}"; do
  test -f "$release_root/$control_plane_file"
done
(
  cd "$release_root"
  sha256sum "${control_plane_files[@]}" >ops/control-plane.sha256
  sha256sum --check --strict ops/control-plane.sha256
)
chmod 0644 "$release_root/ops/control-plane.sha256"

test -x "$operations_root/node_modules/.bin/prisma"
test -x "$operations_root/node_modules/.bin/tsx"
test -f "$operations_root/prisma/schema.prisma"
test -d "$operations_root/prisma/migrations"
test -f "$operations_root/prisma/promote-owner.ts"
test -f "$operations_root/prisma/seed.ts"
test -f "$operations_root/prisma/template-catalog.ts"
test -f "$operations_root/prisma/templates.ts"

next_runtime="$(
  find "$release_root" \
    -path '*/node_modules/next/package.json' \
    -print -quit 2>/dev/null
)"
test -n "$next_runtime"

printf '%s\n' "$release_sha" >"$release_root/RELEASE_SHA"
printf '%s\n' "$release_layout" >"$release_root/RELEASE_LAYOUT"
printf 'APP_VERSION=%s\n' "$release_sha" >"$release_root/release.env"

# GitHub's Ubuntu runners include pigz; use all available cores for release
# compression while keeping a standard gzip stream that production tar can read.
if command -v pigz >/dev/null 2>&1; then
  tar -C "$release_root" -I 'pigz -1 -p 2' -cf "$archive_path" .
  tar -I pigz -tf "$archive_path" >/dev/null
else
  tar -C "$release_root" -czf "$archive_path" .
  tar -tzf "$archive_path" >/dev/null
fi

# Keep the canonical archive at repository root for CI validation and stage an
# identical copy under dist/ for deployment workflows that transfer the release
# directly instead of using GitHub Actions artifact storage.
mkdir -p "$repository_root/dist"
cp -f -- "$archive_path" "$repository_root/dist/$(basename "$archive_path")"

echo "Created $(basename "$archive_path") with isolated operations tooling"
