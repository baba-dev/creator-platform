# Image, video, and voice generation

Studio submits image, asynchronous MP4 video and MP3 speech jobs through
verified provider adapters. Seedream 5.0 Lite is requested as PNG; Seedream 4.5
and the current Seedream 4.0 application contract use provider-default JPEG.
Prompt enhancement targets image and video; it is not shown for literal voice
scripts. Tenant-owned image references and supported video reference modes are
enabled only when the selected model advertises the corresponding capability.
Generation integration is exercised in CI with real MariaDB and Redis services.

## Image model matrix

| Model             | Resolutions | Ratios                                    | Stored output | References | Related outputs                          | Provider prompt optimization               |
| ----------------- | ----------- | ----------------------------------------- | ------------- | ---------- | ---------------------------------------- | ------------------------------------------ |
| Seedream 5.0 Lite | 2K, 3K, 4K  | 1:1, 4:3, 3:4, 16:9, 9:16, 3:2, 2:3, 21:9 | PNG; 4K JPEG  | Up to 14   | Up to the 15-image input/output envelope | Standard                                   |
| Seedream 4.5      | 2K, 4K      | Same eight common ratios                  | JPEG          | Up to 14   | Up to the 15-image input/output envelope | Standard                                   |
| Seedream 4.0      | 1K, 2K, 4K  | Same eight common ratios                  | JPEG          | Up to 14   | Up to the 15-image input/output envelope | Standard; provider also supports fast mode |

Seedream 4.0's 1K common mappings include 1024×1024 at 1:1 and 1312×736 at 16:9;
dimensions vary by aspect ratio, so Studio labels resolution tiers rather than
implying one fixed pixel dimension. Fast provider prompt optimization is
documented as a lower-latency, potentially slightly lower-quality mode and is
not yet exposed by the application.

## Deployment

Use the normal release deployment. The migration maps legacy image catalog IDs
onto `seedream-5-0-260128`, `seedream-4-5-251128`, and `seedream-4-0-250828`,
preserving IDs, prices, enabled flags and history. A fresh database still
requires `pnpm db:seed`.

Both services read the existing `BYTEPLUS_API_KEY`, region and ModelArk URL.
Voice additionally requires `BYTEPLUS_SPEECH_API_KEY`; ModelArk and legacy App
ID/access-token credentials are not interchangeable with that key.
`ASSET_STORAGE_ROOT` defaults to `/var/www/creator-platform/shared/assets`. The
directory must be writable by `aiwa-creator`, live outside immutable releases,
and be backed up with the database. The standard bootstrap already creates its
parent with the correct ownership. Multi-host deployments must mount the same
shared filesystem on web and worker.

The worker uses the generated Prisma runtime shipped in the isolated operations
package. No server-side dependency installation is required.

## Flow and accounting

1. Authenticated submission validates origin, input, active organization,
   membership, model, current price version, spending cap and storage quota.
2. An organization row lock serializes admission. Job creation, credit
   reservation, a pending asset allocation (25 MiB image or 100 MiB video) and
   QUEUED status commit in one database transaction. The browser never sets
   credit amounts.
3. Every ten seconds the worker publishes durable QUEUED/PROCESSING records into
   Redis/BullMQ. Redis failures do not lose accepted jobs.
4. An atomic QUEUED → SUBMITTED claim permits only one provider submission.
   Image output metadata or the asynchronous video task ID is persisted before
   recovery continues. Video task status is polled without resubmission.
5. The worker validates the HTTPS CDN destination against explicit BytePlus and
   documented ModelArk object-storage hosts, resolves and pins a public IPv4
   address, revalidates up to three redirects, limits downloads to 25 MiB, and
   verifies the expected PNG, JPEG, or MP4 signature before persistence. It
   atomically writes media into shared storage. A second database transaction
   marks the asset READY, captures reserved credits and marks the job SUCCEEDED.
6. Studio polls job history and balance. Previews/downloads authorize current
   membership on every request; provider URLs and filesystem paths are private.

Definite provider rejection releases credits and the pending storage allocation.
A rate-limit response (HTTP 429) is also definite: nothing was accepted or
billed. Those jobs return to QUEUED for up to ten minutes, then fail and release
their credits. In a multi-image request, images that fail individually are left
out of the charge and the successful ones are delivered. Storage retries reuse
saved output metadata without another generation call. Failures are recorded on
the job with sanitized storage error codes/messages and are retried with queue
backoff plus a one-minute redispatch cooldown rather than a tight loop.
Synchronous provider timeouts and interrupted submissions enter MANUAL_REVIEW
with credits reserved: BytePlus does not provide a verified image-submission
idempotency/retrieval guarantee, so retrying could incur another provider
charge. After 24 hours, unresolved image or voice storage failures require
review; video tasks enter review after a two-hour recovery window. An operator
must reconcile the provider outcome before refunding/releasing a reservation or
restoring PROCESSING for storage recovery; do not requeue uncertain submissions.

The administrative interface provides a purpose-built resolution workflow at
`/admin/jobs/[jobId]`. Permitted actions are:

- **Reconcile Provider Outcome**: Record external provider evidence (support
  ticket ID, ModelArk console logs, or live video task polling) establishing
  whether a charge occurred.
- **Recover Output**: Persist already-generated media from a verified output URL
  (downloading, storing, capturing credits, and marking SUCCEEDED) or restore
  PROCESSING to resume worker storage retries without resubmitting.
- **Release Reservation**: Return reserved customer credits via an immutable
  RELEASE ledger entry and immediately delete pending storage allocations after
  establishing no provider charge occurred.
- **Refund Settled Job**: Issue an audited credit refund on captured jobs with a
  mandatory documented reason.

Every action requires explicit operator evidence/reason, an idempotency key, and
emits an immutable AuditEvent. MANUAL_REVIEW is enforced as a controlled state
machine: release requires a prior FAILED, CANCELLED, or NOT_SUBMITTED
reconciliation; recovery/resume requires a prior SUCCEEDED reconciliation. Voice
recovery can only finalize an already-stored, validated MP3 and never
re-synthesizes an uncertain request. Generic blind resubmission is prohibited.

## Verification

CI uses disposable MariaDB and Redis services to verify concurrent admission,
reservation, real BullMQ delivery, asset writing, capture, duplicate processing,
insufficient funds, spending caps and access checks. Only the external provider
response and CDN download are mocked; no credentials or paid calls are required.
Unit tests cover definite failures, uncertain timeouts and storage retries.

After deployment, use a funded workspace with enabled, priced image, video and
voice models. Generate one of each, wait for Ready, verify in-browser MP4
seeking and MP3 playback, and download the expected PNG or JPEG image, MP4
video, and MP3 audio. Confirm one RESERVATION and one CAPTURE per successful job
and the corresponding wallet decreases. This live Studio acceptance check
requires the deployed server's provider key; the adapter smoke test alone does
not prove the complete deployed flow.

## Production storage origins

ModelArk output URLs are provider-managed signed object URLs. AP Southeast image
generation can use Volcengine TOS origins such as
`ark-acg-ap-southeast-1.tos-ap-southeast-1.volces.com`. The downloader trusts
only the documented generated-media bucket hosts plus existing BytePlus CDN/TOS
domains; it does not trust the whole `volces.com` namespace. When BytePlus adds
or changes an output origin, verify it against BytePlus documentation before
changing the allowlist.

The worker never logs or exposes signed provider URLs. Storage/download failures
may log the job ID, safe error class/message, and retry count only.

## Seedream 5.0 Pro

Seedream 5.0 Pro uses the canonical BytePlus model ID
`dola-seedream-5-0-pro-260628`. The application exposes the verified normal
generation and image-to-image editing envelope:

- output tiers: 1K, 1.5K and 2K; 1.5K is the recommended default because it is
  billed at the same provider tier as 1K;
- eight common aspect ratios are advertised by Studio, using Pro-specific
  dimension mappings rather than the older Seedream size table;
- up to 10 reference images and exactly one generated image per request;
- coordinate-guided edits use `<bbox>x1 y1 x2 y2</bbox>` on the normalized 0–999
  image coordinate grid;
- the Precision Image Desk obtains a signed quote first, then submits the
  internal model ID and price-version ID returned by that quote. It never
  hard-codes the database model primary key.

Seedream 5.0 Pro does **not** use sequential image generation. Provider-native
layer decomposition is also a separate API mode with a base image plus multiple
layer outputs, metadata and separate layer billing. The application
intentionally does not advertise decomposition until those outputs have a
dedicated durable asset/billing contract. The manual Layered Canvas and PSD
export are independent of provider decomposition and remain available.

The browser PSD writer emits PSD v1 RGBA raster layers with required Layer &
Mask framing, raw-channel padding, a merged transparency channel, opacity,
visibility and supported blend modes. It rejects malformed buffers and enforces
browser-safe dimension/layer pixel budgets before allocating export buffers.
