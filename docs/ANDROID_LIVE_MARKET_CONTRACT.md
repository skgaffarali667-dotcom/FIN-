# FINVOYAGE Android APK — Live Simulated Market API Contract

> **Important Disclosure**: This API serves a **simulated market experience** controlled by the FINVOYAGE Admin Panel. It does **not** connect to real stock exchanges, execute real trades, perform automatic wallet payouts, or guarantee profits. Always display the `Simulated Market` label returned by `disclaimer` in the Android UI.

## 1. Architecture Overview

- **Server-Authoritative State**: All prices, directions, bounds, timestamps, and monotonic `sequence_number` values are generated and persisted exclusively on the server (`public.advance_live_market_tick` RPC / `live-market-engine` Edge Function).
- **Read-Only Android Access**: Android clients (`anon` or logged-in `authenticated` regular users) can **only read** market state and price history. Any write attempt from a non-admin Android JWT is rejected by PostgreSQL RLS and server-side RBAC.
- **Synchronized Clients**: Every connected Android device reads the exact same `session.id`, `current_price`, `sequence_number`, `actual_trend`, `status`, and `server_time`.

---

## 2. RPC #1 — `get_live_market_state`

Call on app/screen launch and on reconnect.

- **Endpoint (PostgREST RPC)**: `POST https://qpotumngfypjpaazbdgz.supabase.co/rest/v1/rpc/get_live_market_state`
- **Edge Function Alternative**: `GET https://qpotumngfypjpaazbdgz.supabase.co/functions/v1/live-market-engine?action=state`
- **Headers**:
  - `apikey: <SUPABASE_ANON_KEY>`
  - `Authorization: Bearer <USER_JWT_OR_ANON_KEY>`
  - `Content-Type: application/json`

### Response Payload (`200 OK`)

```json
{
  "is_simulated": true,
  "disclaimer": "Simulated market experience for FINVOYAGE. Not a real stock exchange, brokerage, or investment guarantee.",
  "market_enabled": true,
  "settings_enabled": true,
  "total_sessions": 4,
  "server_time": "2026-12-14T18:30:05.120Z",
  "session": {
    "id": "8e4a8d28-6b2c-4f2d-a4c0-91b7c2d00112",
    "session_code": "MKT-20261214-180000-a1b2",
    "title": "Evening Simulated Session",
    "status": "running",
    "is_enabled": true,
    "is_simulated": true,
    "starting_price": 10000.00,
    "current_price": 10245.50,
    "high_price": 10280.00,
    "low_price": 9965.00,
    "profit_loss_amount": 245.50,
    "profit_loss_percent": 2.4550,
    "duration_seconds": 1800,
    "elapsed_active_seconds": 612,
    "remaining_seconds": 1188,
    "movement_speed_ms": 2000,
    "volatility": 0.35,
    "direction": "AUTO",
    "actual_trend": "UP",
    "started_at": "2026-12-14T18:19:53.000Z",
    "scheduled_end_at": "2026-12-14T18:49:53.000Z",
    "paused_at": null,
    "ended_at": null,
    "last_tick_at": "2026-12-14T18:30:04.900Z",
    "sequence_number": 306,
    "updated_at": "2026-12-14T18:30:04.900Z"
  }
}
```

---

## 3. RPC #2 — `get_live_market_history`

Fetches the chronological price points for the active (or specified) session to render the Android live line chart.

- **Endpoint (PostgREST RPC)**: `POST https://qpotumngfypjpaazbdgz.supabase.co/rest/v1/rpc/get_live_market_history`
- **Request Body**:
  ```json
  {
    "p_session_id": null,
    "p_limit": 200
  }
  ```
- **Edge Function Alternative**: `GET https://qpotumngfypjpaazbdgz.supabase.co/functions/v1/live-market-engine?action=history&limit=200`

### Response Array Item

```json
{
  "session_id": "8e4a8d28-6b2c-4f2d-a4c0-91b7c2d00112",
  "sequence_number": 306,
  "price": 10245.50,
  "delta": 14.25,
  "pct_change": 2.4550,
  "direction": "AUTO",
  "actual_trend": "UP",
  "recorded_at": "2026-12-14T18:30:04.900Z",
  "is_simulated": true
}
```

---

## 4. Real-Time Subscription (Supabase Realtime)

Subscribe to PostgreSQL changes on `public.market_sessions` and `public.market_price_history`:

- **Channel**: `live-market-apk`
- **Listeners**:
  1. `postgres_changes` (`event = '*'`, `schema = 'public'`, `table = 'market_sessions'`): Updates status (`running` / `paused` / `stopped` / `completed`), `current_price`, `profit_loss_amount`, `profit_loss_percent`, `remaining_seconds`, `direction`, `actual_trend`, and `last_tick_at`.
  2. `postgres_changes` (`event = 'INSERT'`, `schema = 'public'`, `table = 'market_price_history'`): Appends the new chart point if `point.session_id == activeSession.id`.

### Stale Update Guard (Required in Android Client)

Always ignore any incoming snapshot or tick whose `sequence_number < currentSequenceNumber` (for the same `session_id`):

```kotlin
fun shouldAcceptTick(currentSeq: Long, currentSessionId: String?, incomingSessionId: String, incomingSeq: Long): Boolean {
    if (currentSessionId == null || incomingSessionId != currentSessionId) return true
    return incomingSeq > currentSeq
}
```

---

## 5. Android UI Display Checklist

1. Display a clear **Simulated Market** label (`session.disclaimer`) on the chart header/footer.
2. Render `current_price`, **Green (`#16A34A`)** badge/delta when `profit_loss_amount >= 0`, and **Red (`#DC2626`)** when `profit_loss_amount < 0`.
3. Render `profit_loss_percent` (`pct_change`), smooth live line chart from `market_price_history`, `remaining_seconds` countdown (frozen while `status == "paused"`), market `status`, and `last_tick_at` / `updated_at`.
4. Never compute random price ticks locally on Android and never claim guaranteed returns.
