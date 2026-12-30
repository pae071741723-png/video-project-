# Video Project

A self-hosted video creation app:

1. Gemini turns a prompt into a Thai narration and an English visual prompt.
2. Google Cloud Text-to-Speech creates narration audio.
3. Higgsfield queues a video generation job.
4. FFmpeg combines the generated video with the narration when the job finishes.

## Requirements

- Node.js 20.9 or later
- FFmpeg installed on the host (included in the Docker image)
- API access and billing enabled for Gemini, Google Cloud Text-to-Speech, and Higgsfield
- A Higgsfield model identifier enabled for your account

## Configure

Copy `.env.example` to `.env.local` and fill in the values. Keep `.env.local` private; it is ignored by Git.

| Variable | Purpose |
| --- | --- |
| `APP_ACCESS_PASSWORD` | Strong shared password required by the app's API routes |
| `GEMINI_API_KEY` | Gemini API key |
| `GEMINI_MODEL` | Optional Gemini model; defaults to `gemini-2.5-flash` |
| `GOOGLE_TTS_API_KEY` | Google Cloud API key with Text-to-Speech API enabled |
| `HIGGSFIELD_KEY_ID` | Higgsfield API key ID |
| `HIGGSFIELD_KEY_SECRET` | Higgsfield API key secret |
| `HIGGSFIELD_MODEL` | Exact video model path available to your Higgsfield account |

Never paste API keys into chat or commit them to this public repository. Set the same values as environment secrets on your private server. The app does not contain or provision provider credentials.

## Run locally

```sh
cp .env.example .env.local
# Edit .env.local with your credentials and a long random APP_ACCESS_PASSWORD.
npm install
npm run dev
```

Open `http://localhost:3000` and enter the app password. Each generation is an explicit action and may incur provider charges. The Higgsfield model and account must support the request format used by the app (`{ "prompt": "..." }`).

## Run with Docker

Build and run this image on a single self-hosted Node server with a persistent writable volume for `.data/jobs`:

```sh
docker build -t video-project .
docker run --rm -p 3000:3000 \
  --env-file .env.local \
  -v video-project-jobs:/app/.data/jobs \
  video-project
```

Do not expose an unauthenticated instance to the public internet. Use HTTPS and a strong app password. This starter is designed for a single Node server with persistent local storage; serverless/multi-instance deployments need shared storage and job coordination.

## Notes

- Higgsfield generation is asynchronous. The app polls the request and stores its result and TTS audio in `.data/jobs` until composition succeeds.
- FFmpeg loops the generated video to cover the narration duration, then encodes the narration as the output audio track.
- Composed MP4 files are returned directly to the browser and are not retained by the server.
- If a provider rejects a request, check the selected model, API access, credits, and provider limits. Do not retry an uncertain Higgsfield submission until checking its request history.