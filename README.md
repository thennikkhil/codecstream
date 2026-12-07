# codecstream

Video infrastructure, not a YouTube clone. The dashboard is the first customer of my own API.

## What I built

Resumable uploads, an encrypted HLS pipeline, token-gated playback, and a searchable transcript. Amazon Transcribe creates timestamped transcript chunks, and keyword search jumps to matching moments in the video.

## What I'd do next

AI Q&A over the transcript.

## Deployment

Deploy `apps/dashboard` to Vercel with the Next.js preset and access to the repository workspace. Set `API_ORIGIN` in Production and Preview to the HTTPS Express origin for each environment. The dashboard proxies authentication, upload controls, and HLS key requests through that origin.

Run the API, Redis, and FFmpeg worker on the backend host with `docker compose --profile prod up -d --build`. Set `API_HOST` and `REDIS_PASSWORD` for Compose. Configure MongoDB, S3 access, and the same `KEY_ENCRYPTION_SECRET` on the API and worker. Use separate backend resources for staging.

For each environment, set the API's `DASHBOARD_ORIGIN` and `BETTER_AUTH_URL` to the stable dashboard HTTPS origin clients use for auth. Set the worker's `PUBLIC_APP_URL` to that same dashboard origin before encoding. HLS playlists embed that hostname when they are generated. If the hostname changes, update existing playlists or regenerate them before retiring the previous host.

Set `CDN_BASE_URL` on the API to the CloudFront origin that serves `hls/`. Allow the dashboard origin in S3 CORS for multipart `PUT` requests and in CDN CORS for playback `GET` requests. Check `/api/health` on the deployed dashboard, then sign in, upload a small video, and verify that it reaches Ready and plays.

Production API startup requires HTTPS auth origins and configured Resend credentials and sender address. The legacy account-verification script only updates explicitly listed addresses; in production, also pass `--confirm-production` after reviewing the targets.

Set `OWNER_EMAIL` on the API to the account email that should receive the owner upload limit (8 GiB per file); other accounts can upload up to 200 MiB per file. Create or verify the owner account through the normal email-auth flow—do not put its password in configuration or seed it directly.

## Interview demo and release checks

To publish a demo, enable sharing on a prepared video and set the dashboard's
`DEMO_WATCH_PATH` to its relative `/watch/<video-id>#<share-secret>` path before building.
The public `/demo` page opens that viewer. Disabling sharing invalidates the link and
iframe for future key requests. Keep real embed test pages and share URLs out of Git.
New watch links expire after 30 days. To replace a demo link, disable sharing, enable it
again, set the new `DEMO_WATCH_PATH`, and rebuild the dashboard. Existing links from
before expiration support keep working until the owner disables sharing.
Remove the old `NEXT_PUBLIC_DEMO_PASSWORD` and `NEXT_PUBLIC_DEMO_EMAIL` from deployment
settings. Keep the retired account address in the API's `DEMO_EMAIL` to deny existing
sessions access to private API routes. The signed-in device limit applies to owner playback.

Upload admission uses MongoDB transactions and requires a replica set (including Atlas)
or a sharded cluster. Deploy the key-serving API before the worker. Existing playlists
keep their original key endpoint. New encodes use independent keys for each rendition
and sequence-based IVs for each segment. The worker defaults to a two-hour source limit
and a one-hour cumulative rendition encoding budget per attempt. Interrupted transcription
can resume without encoding the video again. Superseded terminal jobs are reconciled on
the API recovery loop. Configure the HTTPS API hostname (`API_HOST`) before starting
the production Caddy service.

The release workflow runs type checks, dashboard lint, the production build, and the
release regression suite. With FFmpeg and Docker Compose installed, run the same suite
from the repository root:

```sh
docker compose -f compose.release-test.yml up -d --wait --wait-timeout 90
pnpm --filter api exec tsx --test tests/release.test.mjs
docker compose -f compose.release-test.yml down
```

Compose starts a disposable MongoDB replica set (`codecTest`) on `127.0.0.1:27029`
and Redis on `127.0.0.1:26379`. The suite supplies its own environment variables.

Before promoting a release, verify email delivery and run one upload through encoding,
transcription, anonymous embed playback, revocation, and deletion on staging.
