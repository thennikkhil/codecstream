# CodecStream

## Secure video streaming infrastructure — from upload to playback.

CodecStream is a full-stack video-on-demand platform that handles the infrastructure behind video streaming: resumable uploads, asynchronous video transcoding, encrypted adaptive HLS delivery, and searchable, timestamped transcripts.

Rather than building another YouTube clone, I built the video infrastructure itself — with a dashboard that acts as the first consumer of my own API.

**[Try CodecStream live ↗](https://codecstream.heynik.me/)** · **[Browse the backend](apps/api)** · **[Explore the video worker](apps/worker)**

![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-339933?logo=nodedotjs&logoColor=white)
![FFmpeg](https://img.shields.io/badge/FFmpeg-007808?logo=ffmpeg&logoColor=white)
![AWS](https://img.shields.io/badge/AWS-232F3E?logo=amazonwebservices&logoColor=white)
![Redis](https://img.shields.io/badge/Redis-DC382D?logo=redis&logoColor=white)
[![Release checks](https://github.com/thennikkhil/codecstream/actions/workflows/checks.yml/badge.svg)](https://github.com/thennikkhil/codecstream/actions/workflows/checks.yml)

**[Quickstart](#quickstart) · [Architecture](#system-architecture) · [API reference](#api-reference) · [Local development](#local-development)**

**[Read the case study and watch the 4:16 walkthrough](https://www.heynik.me/codecstream)**

[![CodecStream case study with the embedded video walkthrough](docs/images/codecstream-case-study.png)](https://www.heynik.me/codecstream)

## What CodecStream solves

Uploading a video is easy. Reliably uploading gigabytes over an unstable connection, processing them without blocking an API, securely delivering multiple qualities, and finding a spoken phrase inside a recording is considerably harder.

CodecStream combines these workflows into one system.

| Resumable uploads                       | Adaptive streaming         | Controlled playback              |
| --------------------------------------- | -------------------------- | -------------------------------- |
| Up to 8 GiB with owner quota            | Up to four HLS resolutions | 5-minute playback JWTs           |
| 16 MiB parts, four concurrent transfers | 360p / 480p / 720p / 1080p, with a single rendition near the source height for sources below 360p | Per-rendition AES-128 encryption |

## Quickstart

- **Evaluate the product:** open the [live dashboard](https://codecstream.heynik.me/) and choose **Sign in as a guest**. Try an existing video before uploading a small, non-sensitive clip.
- **Evaluate the backend without an AWS account:** use the isolated integration suite below. It uses local MongoDB and Redis, plus an HTTP fixture for S3 and Transcribe.

```bash
git clone https://github.com/thennikkhil/codecstream.git
cd codecstream
pnpm install --frozen-lockfile
docker compose -f compose.release-test.yml up -d --wait
pnpm --filter api exec tsx --test tests/release.test.mjs
docker compose -f compose.release-test.yml down
```

Requires Node.js 22+, pnpm 12.6.0, Docker Compose and FFmpeg/FFprobe. These commands exercise the backend, not a fully interactive local dashboard. For the full application, see [Local development](#local-development).

## System architecture

```mermaid
flowchart TD
    B[Browser] <-->|Same-origin API calls| D[Next.js Dashboard]
    D <-->|Proxied API calls| A[Express API]
    A <-->|Auth, metadata, encrypted keys and watch progress| M[(MongoDB)]
    A -->|Manage multipart uploads| S[(Amazon S3)]
    B -->|Upload parts using presigned URLs| S
    A -->|Processing job| Q[(Redis / BullMQ)]
    A <-->|Optional playback device claims| Q
    Q -->|Processing job| W[Video Worker]
    S -->|Source video| W
    W -->|Encrypted HLS and thumbnails| S
    W -->|Temporary MP3| S
    W -->|Submit S3 URI and poll job| T[Amazon Transcribe]
    S -->|Read MP3| T
    T -->|Transcript result URL| W
    W -->|Status, encrypted keys and transcript| M
    S -->|HLS output and thumbnails| C[CloudFront CDN]
    C -->|HLS manifests, segments and thumbnails| B
```

The browser gets presigned upload URLs and requests HLS decryption keys through the dashboard proxy. It sends upload parts directly to S3 and fetches playlists and segments from CloudFront. The worker downloads the transcript JSON from the result URL before saving timed chunks in MongoDB. The production Compose profile includes Caddy as a reverse proxy in front of Express.

## Engineering highlights

### 01 · Resumable multipart uploads

Large uploads bypass the API server using presigned S3 URLs. The client splits files into 16 MiB parts, uploads four concurrently, retries failed transfers and refreshes expiring URLs.

When an upload is interrupted, the client reconciles its state with the parts already stored in S3 and transfers only what remains. Upload reservations enforce per-user quotas even when requests arrive concurrently.

[Upload API](apps/api/src/routes/uploads.ts) · [Client uploader](apps/dashboard/lib/uploader.ts)

### 02 · Fault-tolerant video processing

BullMQ queues processing jobs with three attempts and exponential backoff. Stable job IDs prevent duplicate enqueueing, while a recovery loop reconciles completed uploads that have not reached the queue.

The FFmpeg worker produces a source-aware HLS bitrate ladder without upscaling. It also generates thumbnails, publishes processing progress and removes temporary files after success or failure. Transcription can recover separately after encoding has completed.

[Queue and recovery](apps/api/src/queue.ts) · [Worker pipeline](apps/worker/src/process.ts) · [Bitrate ladder](apps/worker/src/ladder.ts)

### 03 · Encrypted playback and access control

HLS segments use AES-128 encryption with distinct keys per rendition. The keys themselves are stored encrypted with AES-256-GCM.

For authenticated playback, the API issues short-lived JWTs bound to a video, user and device. The key endpoint validates those claims before releasing a decryption key. Optional device restrictions use Redis, while playback heartbeats refresh tokens and save watch progress.

The dashboard also supports viewer watermarks and revocable video sharing. These controls are access protections, not commercial DRM.

[Playback authorization](apps/api/src/routes/playback.ts) · [Key endpoint](apps/api/src/routes/keys.ts) · [Key encryption](apps/worker/src/crypto.ts)

### 04 · Search inside a video

FFmpeg extracts audio for Amazon Transcribe, which produces word-level timestamps. Transcript chunks are stored in MongoDB and exposed through an authenticated search endpoint.

Phrase-first matching returns relevant words, surrounding context and timestamps, allowing viewers to jump directly to the moment something was said.

[Transcription pipeline](apps/worker/src/ai.ts) · [Search algorithm](apps/api/src/search.ts)

## Try it out

1. Open the [live dashboard](https://codecstream.heynik.me/).
2. Choose **Sign in as a guest**.
3. Open an existing video or upload a small clip.
4. Explore the processing status, playback quality, transcript search and video settings.

Guest access uses a shared library. Only upload files you are comfortable sharing with other guests. Availability of guest sign-in depends on deployment configuration.

### Upload limits

| Limit                        | Regular accounts, including guests | Configured owner |
| ---------------------------- | ---------------------------------: | ---------------: |
| Maximum file size            |                            300 MiB |            8 GiB |
| Uploads per rolling 24 hours |                                 10 |               20 |
| Active uploads               |                                  1 |                3 |

[Quota configuration](apps/api/src/limits.ts)

## Design decisions

| Decision                          | Benefit and trade-off                                                                                                                          |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Direct-to-S3 uploads              | Keeps large media payloads off Express; requires multipart session tracking and bucket CORS.                                                   |
| BullMQ instead of a managed queue | Straightforward Node.js retries, job IDs and progress tracking; Redis persistence and worker availability become operational responsibilities. |
| Redis for playback device claims  | Expiring claims fit short-lived playback state; MongoDB remains the durable store for video metadata and watch progress.                       |
| Same-origin dashboard proxy       | Simplifies browser session cookies and API calls; the dashboard must have a correctly configured upstream API origin.                          |
| Separate encoding worker          | Isolates CPU-intensive FFmpeg jobs from HTTP requests; capacity must be managed independently.                                                 |

## API reference

Paths in the table are relative to the Express API origin. The dashboard proxies them through its own `/api` prefix. Express mounts Better Auth at `/api/auth/*splat`, and the dashboard preserves the `/api/auth/` prefix when proxying those requests.

| Method | Endpoint                        | Purpose                                | Authorization                    |
| ------ | ------------------------------- | -------------------------------------- | -------------------------------- |
| GET    | `/health`                       | Health check                           | Public                           |
| GET    | `/me`                           | Get the current user                   | Session                          |
| POST   | `/guest-login`                  | Sign in to the shared guest account    | No session required, dashboard origin required |
| POST   | `/uploads`                      | Create multipart session               | Session                          |
| POST   | `/uploads/:id/parts`            | Presign selected parts                 | Owner session                    |
| GET    | `/uploads/:id`                  | Reconcile uploaded parts               | Owner session                    |
| POST   | `/uploads/:id/complete`         | Complete upload and enqueue processing | Owner session                    |
| DELETE | `/uploads/:id`                  | Cancel unfinished upload               | Owner session                    |
| GET    | `/videos`                       | List owned videos                      | Session                          |
| GET    | `/videos/:id`                   | Video metadata and processing status   | Owner session                    |
| PATCH  | `/videos/:id`                   | Rename a video                         | Owner session                    |
| DELETE | `/videos/:id`                   | Delete a video and its stored media    | Owner session                    |
| PUT    | `/videos/:id/thumbnail`         | Upload a custom thumbnail              | Owner session                    |
| DELETE | `/videos/:id/thumbnail`         | Restore the generated thumbnail        | Owner session                    |
| PATCH  | `/videos/:id/settings`          | Set watermark and device limit         | Owner session                    |
| POST   | `/videos/:id/playback-token`    | Issue 300-second playback JWT          | Owner session                    |
| POST   | `/playback/heartbeat`           | Refresh JWT and save progress          | Owner session                    |
| GET    | `/keys/:videoId?rendition=720p` | Retrieve rendition decryption key      | Playback JWT or authorized share |
| GET    | `/videos/:id/transcript`        | Retrieve timed transcript              | Owner session                    |
| GET    | `/videos/:id/search?q=phrase`   | Find matching spoken words             | Owner session                    |
| PUT    | `/videos/:id/sharing`           | Enable or revoke sharing               | Owner session                    |
| GET    | `/shared/:id`                   | Load shared playback metadata          | Share authorization              |

[Route registration](apps/api/src/index.ts) · [Shared types](packages/shared/src/index.ts)

## Technology stack

| Layer              | Technologies                                     |
| ------------------ | ------------------------------------------------ |
| Frontend           | Next.js, React, TypeScript, Tailwind CSS, hls.js |
| API                | Node.js, Express, TypeScript, Zod, Better Auth   |
| Processing         | BullMQ, Redis, FFmpeg, Amazon Transcribe         |
| Storage & delivery | MongoDB, Amazon S3, CloudFront                   |
| Infrastructure     | Docker Compose, Caddy, GitHub Actions            |
| Monorepo           | pnpm workspaces, shared TypeScript schemas       |

## Local development

### Prerequisites

- Node.js 22 or newer; pnpm 12.6.0
- Docker and Docker Compose
- FFmpeg and FFprobe available on your PATH
- MongoDB replica set (transactions are used for upload quotas)
- AWS credentials with the required S3 and Transcribe permissions, an S3 bucket with upload CORS configured, and CloudFront configured to serve the HLS objects

### 1. Clone and install

```bash
git clone https://github.com/thennikkhil/codecstream.git
cd codecstream
pnpm install --frozen-lockfile

cp .env.example .env
cp apps/api/.env.example apps/api/.env
cp apps/worker/.env.example apps/worker/.env
```

### 2. Configure services

Choose either a persistent MongoDB replica set (for example Atlas) or the existing disposable development/test services. The latter require no extra Compose file:

```bash
docker compose -f compose.release-test.yml up -d --wait
```

For this local-only option, set the following in both the API and worker environment files:

```dotenv
MONGODB_URI=mongodb://127.0.0.1:27029/codecstream_dev?replicaSet=codecTest&directConnection=true
REDIS_URL=redis://127.0.0.1:26379
```

**Warning:** this Compose configuration uses temporary storage; stopping/removing its containers can lose local data. For persistent Redis instead, set `REDIS_PASSWORD` in root `.env`, run `docker compose up -d redis`, and use `redis://:YOUR_PASSWORD@127.0.0.1:6379` in both services with a persistent MongoDB replica set.

Fill in the remaining environment values:

| Configuration                                               | Where                                                |
| ----------------------------------------------------------- | ---------------------------------------------------- |
| `MONGODB_URI`, `REDIS_URL`, `AWS_REGION`, `S3_BUCKET`       | API and worker                                       |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`                | API and worker, or AWS credential provider           |
| `KEY_ENCRYPTION_SECRET`                                     | API and worker; identical 32-byte base64 secret      |
| `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `DASHBOARD_ORIGIN` | API; local URLs as in template                       |
| `CDN_BASE_URL`                                              | API, CloudFront distribution URL for HLS delivery    |
| `PUBLIC_APP_URL`                                            | Worker; local dashboard URL: `http://localhost:3000` |
| `TRANSCRIBE_LANGS`                                          | Worker, comma-separated language codes. Remove the blank line from the copied template to use `en-US,en-IN`. |
| `RESEND_API_KEY`, `EMAIL_FROM`                              | API; account emails                                  |
| `OWNER_EMAIL`, `GUEST_PASSWORD`                             | API; optional owner and guest settings               |

Generate secrets using `openssl rand -base64 32` separately for the authentication secret and shared encryption secret. Never commit them. See the [API](apps/api/.env.example) and [worker](apps/worker/.env.example) templates for additional configuration.

Configure S3 CORS for the dashboard origin, including PUT requests and exposed ETag headers. CloudFront must serve the HLS prefix, not private originals. Ensure the worker can call Amazon Transcribe. The full dashboard workflow still requires configured AWS services; the integration suite does not.

### 3. Start the application

Run each command in a separate terminal from the repository root:

```bash
pnpm dev:api
pnpm --filter worker dev
pnpm dev:dashboard
```

Open [http://localhost:3000](http://localhost:3000). The API defaults to port 4000; the dashboard proxies requests to it (override with `API_ORIGIN` if needed). Check `curl http://localhost:4000/health` before opening the dashboard.

To enable local guest access after configuring `GUEST_PASSWORD`:

```bash
pnpm --filter api exec tsx scripts/seed-guest.ts
```

## Troubleshooting

| Symptom                                         | What to check                                                                                                                               |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| FFmpeg fails to start                           | Run `ffmpeg -version` and `ffprobe -version` in the worker environment.                                                                     |
| Upload returns 403 or CORS error                | Check bucket region, IAM permissions, dashboard origin, PUT and ETag CORS settings; refresh expired part URLs.                              |
| HLS manifest or segment fails                   | Check `CDN_BASE_URL`, CloudFront origin permissions and the HLS prefix.                                                                     |
| Key request returns 401/403 or decryption fails | Check playback authorization, active device, `PUBLIC_APP_URL` baked into playlists, and identical encryption secrets across API and worker. |
| MongoDB rejects transactions                    | Use a replica set and the correct replica-set URI, not a standalone MongoDB instance.                                                       |
| Dashboard API proxy fails                       | Verify `/health` on Express and `API_ORIGIN` in the dashboard.                                                                              |

## Repository structure

| Directory                              | Responsibility                                                           |
| -------------------------------------- | ------------------------------------------------------------------------ |
| [apps/api](apps/api)                   | REST routes, authentication, quota enforcement, queues and playback keys |
| [apps/worker](apps/worker)             | Transcoding, HLS encryption, thumbnails and transcription                |
| [apps/dashboard](apps/dashboard)       | Upload manager, video library and HLS player                             |
| [packages/shared](packages/shared)     | Shared types and validation schemas                                      |
| [.github/workflows](.github/workflows) | Automated release checks                                                 |

## Testing and CI

The GitHub Actions workflow runs API and worker type checks, dashboard lint and build, and integration tests against isolated MongoDB and Redis services.

The integration suite covers upload quota concurrency, access-controlled sharing and revocation, thumbnail replacement, encrypted segment decryption, and recovery after transcoding interruptions.

```bash
docker compose -f compose.release-test.yml up -d --wait
pnpm --filter api typecheck
pnpm --filter worker typecheck
pnpm --filter dashboard lint
pnpm --filter api exec tsx --test tests/release.test.mjs
pnpm --filter dashboard build
docker compose -f compose.release-test.yml down
```

[Integration test suite](apps/api/tests/release.test.mjs) · [CI workflow](.github/workflows/checks.yml)

## Current scope and future improvements

- Video-on-demand only; live streaming is outside the current scope.
- Workers process one video at a time per process. Multi-worker throughput and concurrency have not yet been load-tested.
- Transcript search currently uses lexical matching rather than semantic embeddings.
- Managed AWS services introduce infrastructure configuration and usage costs.

## Security

See [SECURITY.md](SECURITY.md) for private vulnerability reporting instructions.

## Contributing

Bug reports and technical feedback are welcome through [GitHub Issues](https://github.com/thennikkhil/codecstream/issues). Please describe the expected behavior, reproduction steps and relevant logs without exposing credentials. For larger proposed changes, open an issue for discussion first and include relevant tests with any pull request.

---

Built by **[Nikhil Kumar](https://github.com/thennikkhil)**.
