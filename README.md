# Blog Automation Crew

Full-stack TypeScript project that lets you generate devotional articles with a local Ollama-powered LLM and publish them straight into Strapi from a friendly React UI.

## Prerequisites

- Node.js 18+ installed locally
- [Ollama](https://ollama.com/) installed with the `gpt-oss:20b` model pulled (`ollama pull gpt-oss:20b`)
- Strapi API token with permission to create `pages-articles`

## Getting Started

### 1. Clone & install

```bash
# from the repo root
git clone <this-repo>
cd blog-automation
```

### 2. Configure the backend (`/server`)

```bash
cd server
cp .env.example .env
# edit .env to set STRAPI_TOKEN and any other overrides
# e.g. tune OLLAMA_MAX_TOKENS to cap generation length
npm install
npm run dev
```

The backend starts on `http://localhost:4000` and exposes `POST /api/articles/generate`.

### 3. Configure the frontend (`/client`)

```bash
cd ../client
cp .env.example .env
# adjust VITE_API_BASE_URL if the backend runs elsewhere
npm install
npm run dev
```

Vite serves the app on `http://localhost:5173` by default.

## Usage

1. Open the frontend in your browser.
2. Enter a devotional topic and click **Generate & Publish Article**.
3. The UI surfaces live progress as each agent completes its stage in the workflow:
   - Outline planning
   - Article drafting
   - SEO metadata generation
   - Strapi payload assembly and submission
4. On success, the UI shows the new article ID, slug, and the payload sent to Strapi.
5. Visit the Strapi dashboard (`https://supreme-gem-31f8ab630c.strapiapp.com/admin`) to review or edit the created entry.

## Development Notes

- Backend is an Express + TypeScript service using Ollama (GPT-OSS 20B) and Strapi REST APIs.
- Frontend is a Vite + React + TypeScript SPA consuming the backend endpoint.
- Update `.env` files to target different services or ports without changing code.
- A JSON repair micro-agent hardens the workflow against truncated or malformed LLM outputs when token limits are tight.
- Set `OLLAMA_DEBUG=true` in `server/.env` to log each prompt/response pair (trimmed via `OLLAMA_DEBUG_MAX_CHARS`).
