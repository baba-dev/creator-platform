# Aiwa Creators generation launch review

Reviewed 26 December 2026 against main `6fde40e2`. Hold the full launch until
the release runs on the target host, its configuration passes inspection, and
funded acceptance jobs settle correctly. A green anonymous health probe checks
the web process only. It does not exercise the database, queues or providers.

## What was verified

- The [public pricing page](https://creator.aiwamediagroup.com/pricing)
  displayed 40 entries at review time. These included four image models, four
  Seedance models, TTS, Seed Audio, Whisper, OmniHuman, text and reasoning
  models, and 13 MediaKit tools. Published entries are evidence from the web
  process only. Seed Character, the preferred character model, was absent from
  this listing. Check the authenticated picker and its fallback before promising
  that model.
- A local clean MariaDB migration and seed preserved disabled Seedance rows,
  added token prices to them, left Seed Audio disabled without a price, and left
  the NVIDIA reasoning row without a price. Whisper and MediaKit needed registry
  sync. These observations describe a fresh installation. Never reseed an
  existing deployment to repair its commercial settings.
- Local verification used Node 24, MariaDB 11.8, Redis 8 and simulated provider
  responses. The readiness command blocked the clean seed and passed a separate
  synthetic configuration with all required task families covered. This does not
  test entitlement, provider acceptance, output quality, production traffic,
  payment collection or the host's actual credentials.

## Corrections in this release

| Priority       | Failure                                                                                                                                                                    | Change and verification                                                                                                                                                                                                                                 |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Launch blocker | Casting omitted the workspace during polling. Spokesperson read status and assets outside the returned job.                                                                | Shared client checks the workspace-scoped response, expected job ID, ready MIME type, review state and trusted driving-track duration. Verify audition playback, speech to video, and uploaded audio to video.                                          |
| Launch blocker | Normal speech could select per-second Seed Audio through the shared voice media kind.                                                                                      | Restrict speech selection, quotes and reservation to TTS pricing. Test direct quotes with Seed Audio and Whisper, and keep dedicated audio and transcription routes separate.                                                                           |
| Launch blocker | A missing worker adapter could repeatedly dispatch a queued reservation. Ambiguous Seed Audio output could release credits or settle the full reserve without valid usage. | Use the locked queued-only failure path, preserving sponsored text behavior. Incomplete audio usage requires review. Bill using original seconds and preserve playback duration separately. Check service environment parity before starting consumers. |
| High           | Seedance templates looked for individual duration flags. Image template estimates ignored Pro resolution and extra references.                                             | Accept bounded duration ranges and use the same image quote routine as generation. Check the five ten-second video templates against a compatible 1080p model.                                                                                          |
| High           | Two providers share the GPT-OSS 20B upstream ID. Retry keys changed on uncertain voice, transcription and audio submissions.                                               | Refuse ambiguous upstream quotes. Use the canonical model row ID and keep the request key for a same-input retry within the mounted client. The audition endpoint now requires a UUID. Deploy web and API together and refresh older tabs.              |
| High           | Prompt enhancement could offer unusable token prices. A missing provider could strand a reasoning job.                                                                     | Match Pixel and Studio to supported adapters and token rate requirements. Let the reasoning processor record a configuration failure. Show reasoning under Chat & reasoning on public pricing.                                                          |
| Operational    | The manual voice comparison workflow could not start because it referenced the runner in job-level environment configuration.                                              | Resolve the output directory on the generation step. Retain the explicit billable acknowledgement. The [previous failed run](https://github.com/baba-dev/creator-platform/actions/runs/51543605960) started no jobs.                                    |

## Read-only deployment check

Run the packaged check with the service identity and the same environment files
as the worker on the release being assessed. With the repository's standard
systemd paths, after that release is active, the command is

```bash
sudo systemd-run --quiet --pipe --wait --collect \
  --uid=aiwa-creator --gid=aiwa-creator \
  --working-directory=/var/www/creator-platform/current \
  --property=EnvironmentFile=/etc/aiwa-creators/creator.env \
  --property=EnvironmentFile=-/var/www/creator-platform/current/release.env \
  /usr/bin/node apps/worker/dist/generation-readiness.cjs
```

The check reads model and tool configuration, pings Redis, checks the configured
asset directory and FFmpeg binaries, and evaluates local rate and capability
rules. It never generates media, enables a model, changes a price or writes a
job. Run under each materially different service environment. The transient unit
does not reproduce every sandbox or network restriction of the running services.

- Exit 0 means required local checks passed. Validate live workers and signed
  media delivery separately.
- Exit 1 identifies missing task coverage, invalid enabled rows, infrastructure
  issues or incomplete MediaKit coverage. The full-catalogue check expects all
  13 tools. Disabled optional model alternatives are informational if their
  tasks are covered.
- Exit 2 means inspection failed. Check configuration parsing, DB access and
  migrations. Keep credentials and URLs out of incident notes.

Use Admin → Models to sync verified descriptors and review prices, effective
dates and enabled flags. Publish only verified commercial rates. Confirm
ModelArk, Speech, Vision, Groq, Gemini, Cloudflare and NVIDIA configuration
independently for the providers offered. Check NVIDIA commercial permission
before enabling paid text. Use the read-only Vision connection check. Sync
MediaKit separately. Ensure both web and workers use the same publicly reachable
HTTPS origin, storage and runtime secrets. Verify an active consumer for
generation, reasoning, provider-tools and asset-ingestion in the selected
[worker layout](worker-isolation.md). Never overlap all and split consumers.

## Acceptance matrix

Use an approved funded workspace with a spending ceiling. Record release SHA,
canonical model, price version, job ID, reserved and captured credits, terminal
state and asset IDs. Keep the raw content private. Repeat for every enabled
provider or model combination the launch promises. Stop on an ambiguous result.

| Area                               | Exercise                                                                                                                                                                                                               | Evidence required                                                                                                                                              |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Seedream 4.0, 4.5, 5 Lite, 5 Pro   | Text, references, multiple outputs where supported, Pro precision edit and 2K pricing                                                                                                                                  | Correct private output count, dimensions, preview, download and charge for saved outputs                                                                       |
| Seedance 2 Mini, Fast, 2.0 and 2.5 | Generate, first frame, first and last frame, image/video/audio references, edit, extend, synchronized audio and returned frame. Run 2.5 draft and final.                                                               | One durable task per submission, supported resolutions, video-input rates, polling without resubmission, playable video and actual usage settlement            |
| Speech and Seed Audio              | Audition, script and character narration, rate and style changes, audio match, reference image, saved voice, long-form stitching and subtitles                                                                         | Playable output, correct character or original-second units, released excess reserve, no duplicate submission after a dropped response                         |
| OmniHuman                          | Consented portrait with an existing track and separately with a short generated track                                                                                                                                  | Audio metadata below 60 seconds before submission, signed source retrieval, separate TTS and video charges, playable MP4, correct handling of a delayed result |
| Groq transcription                 | Audio and video sources, language hint and subtitle export                                                                                                                                                             | Transcript, SRT and VTT readable in the intended workspace, trusted duration and correct charge                                                                |
| Text, Pixel and prompt enhancement | Chat, character chat, scriptwriting, creative direction, brand strategy, story planning, enhancement, template handoff and approved Pixel workflow                                                                     | Correct selected adapter, preserved locale, usable output, no customer capture on sponsored work, no guessed usage                                             |
| MediaKit                           | Lip sync, portrait and green-screen matting, segmentation, quality assessment, smoothness with and without repair, scrolling text, compression, intelligent compression, cropping, face blur, pixelation and watermark | Valid source grants, stored output or analysis, accurate pricing metric and release of unused storage on analysis-only paths                                   |
| Native media and recovery          | Image edit, video export, preview variants, cancellation, provider rejection, interrupted transfer, duplicate submission, insufficient budget, quota and cross-workspace denial                                        | Correct permissions, durable originals, bounded media work, no duplicate ledger entries, no leaked holds on definite failure                                   |

Reconcile every billable job against its immutable price snapshot. Review
ambiguous outcomes with provider evidence before taking any financial action. A
timeout is never permission to resubmit. If rollout fails, pause new affected
work, preserve tasks, storage and ledger history, and follow the
[deployment rollback procedure](../runbooks/staging-deployment.md) and
[durable recovery guide](durable-media-recovery.md).
