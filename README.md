<<<<<<< HEAD
# Krikbuzz Live 🏏

AI-powered, real-time cricket match centre with live scoring, ball-by-ball feed, predictions, leaderboard, fan chat and Ask the Match.

## Included in this starter

- Responsive dark sports-tech interface.
- Express REST API with the requested core routes.
- JWT signup/login and server-side fan/admin roles.
- SQLite persistence for users, balls, predictions and chat.
- Always-running `demo` simulator (one delivery every 3 seconds).
- WebSocket live events and sequence-based replay.
- Over prediction submission and scoring.
- Leaderboard.
- Chat rate limit and basic safety moderation.
- Ask the Match answers grounded in stored match data.
- Optional Gemini commentary integration.

## Requirements

- Node.js 20+
- npm

## Run locally

```bash
npm install
cp .env.example .env
# Edit .env and set a long random JWT_SECRET
npm start
```

Open http://localhost:3000.

The database file `krikbuzz.sqlite` is created automatically. The `demo` match starts automatically and continues generating deliveries.

## Admin account

The first run seeds an admin account using:

- Email: `admin@krikbuzz.local`
- Password: `ChangeMe123!`

Set `ADMIN_EMAIL` and `ADMIN_PASSWORD` in `.env` before the first run. Change these values before deploying. The admin role is assigned server-side.

The admin-only route is `POST /api/matches/demo/simulate` and requires a Bearer token.

## Optional AI commentary

Set `GEMINI_API_KEY` and optionally `GEMINI_MODEL` in `.env`. If no key is configured, a deterministic, clearly limited local commentary fallback is used. Live scoring and WebSocket delivery do not wait for AI commentary.

## API contract

- `GET /api/health`
- `POST /api/auth/signup` `{email,password,name}`
- `POST /api/auth/login` `{email,password}`
- `GET /api/matches`
- `GET /api/matches/:id`
- `GET /api/matches/:id/balls?since=<seq>`
- `GET /api/matches/:id/leaderboard`
- `POST /api/matches/:id/predictions` `{innings,over,bucket}`
- `GET /api/matches/:id/chat`
- `POST /api/matches/:id/chat` `{text}`
- `POST /api/matches/:id/ask` `{question}`
- `POST /api/matches/:id/simulate` (admin only)
- WebSocket `/ws?matchId=demo&since=<seq>`

## Important implementation notes

This is a runnable MVP foundation, not a load-tested production deployment. Before production use:
1. Replace the demo simulator with a single-leader/lease-based worker so multiple API replicas cannot generate duplicate balls.
2. Use Redis Streams or a replay/live handoff protocol with durable offsets for multi-instance WebSocket fan-out. The current single-process WebSocket implementation replays stored rows before switching to live events and is intended for local evaluation.
3. Upgrade chat moderation to a real moderation provider and fail closed if moderation is unavailable.
4. Move AI commentary to a durable background queue with retries and idempotency.
5. Add refresh-token/session management, CSRF protections where cookie auth is used, stricter validation, audit logs and production secret management.
6. Add integration tests, WebSocket race-condition tests and k6 load tests. Do not claim 50-client/100k-client performance until measured.
7. Review prediction over-boundary timing and innings transitions against a formal cricket scoring test suite before evaluation.

## Suggested next steps

- Add player-level batting and bowling scorecards.
- Add real cricket data provider integration.
- Add Redis Pub/Sub or Streams for horizontal scaling.
- Add PWA/offline scorecard and wicket notifications.
=======
# krikbuzz-live
AI-powered live cricket platform with real-time scores, smart commentary, predictions, and fan engagement.
>>>>>>> 158e1c4c972c98e5051e806a77bb2f62c819dc4c
