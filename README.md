# Dexcom API Sample App (Node.js)

A sample Node.js + Express application demonstrating integration with the [Dexcom API v3](https://developer.dexcom.com/). This app showcases OAuth 2.0 authentication and fetching continuous glucose monitoring (CGM) data.

## Features

### Authentication
- OAuth 2.0 Authorization Code flow with PKCE state validation
- Automatic token refresh when expired
- Session-based token storage

### Data Endpoints
| Route | Description |
|-------|-------------|
| `/egvs` | Estimated Glucose Values (JSON) |
| `/egvs.html` | EGVs in HTML table format |
| `/egvs.csv` | EGVs as downloadable CSV |
| `/egvs.chart` | EGVs visualized with Chart.js |
| `/events` | User-entered events - carbs, insulin, exercise, health, etc. (JSON) |
| `/events.html` | Events in HTML table format |
| `/alerts` | Alert records - high, low, urgent low (JSON) |
| `/alerts.html` | Alerts in HTML table format |
| `/calibrations` | Calibration entries (JSON) |
| `/calibrations.html` | Calibrations in HTML table format |
| `/devices` | Device/transmitter information (JSON) |
| `/devices.html` | Devices in HTML table format |
| `/combined.chart` | Fused visualization: EGVs + Events + Alerts |

### Chart Features
- Glucose range bands (very high, high, target, low, very low)
- Events distinguished by type with unique colors/shapes
- Dynamic legend showing only present data types
- Customizable thresholds via query params

## Prerequisites

- **Node.js** 18+ 
- **Dexcom Developer Account** - Register at [developer.dexcom.com](https://developer.dexcom.com/)
- **Dexcom App Credentials** - Create an app to get Client ID and Client Secret

## Installation

1. **Clone the repository**
   ```bash
   git clone https://github.com/YOUR_USERNAME/dexcom-api-sample-node.git
   cd dexcom-api-sample-node
   ```

2. **Install dependencies**
   ```bash
   npm install
   ```

3. **Configure environment variables**
   ```bash
   cp .env.example .env
   ```
   
   Edit `.env` with your Dexcom app credentials:
   ```
   DEXCOM_CLIENT_ID=your_client_id
   DEXCOM_CLIENT_SECRET=your_client_secret
   DEXCOM_REDIRECT_URI=http://localhost:3000/callback
   DEXCOM_ENV=SANDBOX
   SESSION_SECRET=your_random_secret_string
   ```

4. **Start the server**
   ```bash
   npm start
   ```
   
   Or with auto-reload for development:
   ```bash
   npm run dev
   ```

5. **Open in browser**
   ```
   http://localhost:3000
   ```

## Environment Variables

| Variable | Required | Description |
|----------|----------|-------------|
| `DEXCOM_CLIENT_ID` | Yes | Your Dexcom app Client ID |
| `DEXCOM_CLIENT_SECRET` | Yes | Your Dexcom app Client Secret |
| `DEXCOM_REDIRECT_URI` | Yes | OAuth callback URL (must match Dexcom portal) |
| `DEXCOM_ENV` | No | `SANDBOX` (default), `US`, `EU`, or `JP` |
| `SESSION_SECRET` | No | Secret for session encryption (defaults to `change_me`) |
| `PORT` | No | Server port (defaults to `3000`) |

## Usage

1. Click **Login** to start the OAuth flow
2. Authorize with your Dexcom sandbox or real account
3. Browse EGVs, Events, Alerts, Calibrations, Devices
4. Use `?hours=48` or `?hours=168` to change the time window (default: 24h, max: 720h/30 days)
5. View charts with glucose range bands and event markers

### Query Parameters

**Time window:**
- `?hours=24` - Last 24 hours (default)
- `?hours=48` - Last 48 hours
- `?hours=168` - Last 7 days

**Chart thresholds (mg/dL):**
- `?veryLow=54` - Very low threshold
- `?low=70` - Low threshold  
- `?high=180` - High threshold
- `?veryHigh=250` - Very high threshold
- `?yMin=40` - Y-axis minimum
- `?yMax=300` - Y-axis maximum

## Sandbox Testing

Dexcom provides a [sandbox environment](https://developer.dexcom.com/docs/dexcom/sandbox-data/) with simulated users:

| User | Device |
|------|--------|
| User4 | G6 Touchscreen Receiver |
| User6 | G6 Mobile App |
| User7 | G7 Mobile App |
| User8 | ONE+ Mobile App |

**No password required** — select a user from the dropdown during OAuth login.

Set `DEXCOM_ENV=SANDBOX` in your `.env` file.

## Project Structure

```
dexcom-api-sample-node/
├── server.cjs        # Main application (Express routes, OAuth, API calls)
├── package.json      # Dependencies and scripts
├── .env.example      # Environment variable template
├── .env              # Your local environment (git-ignored)
├── .gitignore        # Git ignore rules
└── README.md         # This file
```

## OAuth Flow

### Overview

A quick conceptual view of the authorization flow:

```
Browser                     Node Server                    Dexcom API
   |                            |                              |
   |  1. GET /login             |                              |
   |--------------------------->|                              |
   |  2. Redirect to Dexcom     |                              |
   |<---------------------------|                              |
   |  3. User authorizes        |                              |
   |---------------------------------------------------------->|
   |  4. Redirect to /callback  |                              |
   |<----------------------------------------------------------|
   |  5. GET /callback?code=... |                              |
   |--------------------------->|                              |
   |                            |  6. POST /oauth2/token       |
   |                            |----------------------------->|
   |                            |  7. { access_token, ... }    |
   |                            |<-----------------------------|
   |  8. Redirect to /me        |                              |
   |<---------------------------|                              |
```

### Detailed Sequence

Full implementation details with session handling, data fetching, and token refresh:

```
Browser                          Node (server.cjs)                        Dexcom API
   |                                    |                                      |
   |============================== OAuth Authorization ========================|
   |                                    |                                      |
   |  1. GET /login                     |                                      |
   |----------------------------------->|                                      |
   |                                    | Generates state, stores in session   |
   |  2. 302 Redirect to Dexcom         |                                      |
   |     /v3/oauth2/login?client_id=... |                                      |
   |<-----------------------------------|                                      |
   |                                    |                                      |
   |  3. GET /v3/oauth2/login?client_id=...&state=...                          |
   |-------------------------------------------------------------------------->|
   |                                    |                                      |
   |  4. 200 OK - HTML login/consent page                                      |
   |<--------------------------------------------------------------------------|
   |                                    |                                      |
   |  5. POST login form (user credentials & consent)                          |
   |-------------------------------------------------------------------------->|
   |                                    |                                      |
   |  6. 302 Redirect to /callback?code=...&state=...                          |
   |<--------------------------------------------------------------------------|
   |                                    |                                      |
   |  7. GET /callback?code=...&state=..|                                      |
   |----------------------------------->|                                      |
   |                                    | Validate state matches session       |
   |                                    |                                      |
   |                                    |  8. POST /v3/oauth2/token            |
   |                                    |     { code, client_id, secret }      |
   |                                    |------------------------------------->|
   |                                    |                                      |
   |                                    |  9. { access_token, refresh_token }  |
   |                                    |<-------------------------------------|
   |                                    | Store tokens in session              |
   |                                    |                                      |
   | 10. 302 Redirect to /me            |                                      |
   |<-----------------------------------|                                      |
   |                                    |                                      |
   | 11. GET /me                        |                                      |
   |----------------------------------->|                                      |
   | 12. JSON session info              |                                      |
   |<-----------------------------------|                                      |
   |                                    |                                      |
   |================================= Data Fetch ==============================|
   |                                    |                                      |
   | 13. GET /egvs                      |                                      |
   |----------------------------------->| Check if token expired               |
   |                                    |                                      |
   |                                    | 14. GET /v3/users/self/egvs          |
   |                                    |     Authorization: Bearer <token>    |
   |                                    |------------------------------------->|
   |                                    |                                      |
   |                                    | 15. JSON EGVs response               |
   |                                    |<-------------------------------------|
   |                                    |                                      |
   | 16. JSON to browser                |                                      |
   |<-----------------------------------|                                      |
   |                                    |                                      |
   |=============================== Token Refresh =============================|
   |                                    |                                      |
   | (If token expired)                 |                                      |
   |                                    | POST /v3/oauth2/token                |
   |                                    |  { grant_type: refresh_token }       |
   |                                    |------------------------------------->|
   |                                    |                                      |
   |                                    | { new access_token, refresh_token }  |
   |                                    |<-------------------------------------|
   |                                    | Update session, retry API call       |
```

## Tech Stack

- **Runtime:** Node.js 18+
- **Framework:** Express 5
- **HTTP Client:** Axios
- **Session:** express-session (MemoryStore)
- **Charts:** Chart.js 4 with date-fns adapter
- **Module System:** CommonJS

## Limitations

This is a **sample/learning application** intended for local development:

- ⚠️ MemoryStore loses sessions on restart
- ⚠️ No HTTPS (required for production)
- ⚠️ No rate limiting
- ⚠️ No security headers

See [Production Considerations](#production-considerations) for hardening.

## Production Considerations

For production deployment, add:

1. **Persistent session store** (Redis, PostgreSQL)
2. **HTTPS** with secure cookie settings
3. **Security headers** (`helmet` middleware)
4. **Rate limiting** (`express-rate-limit`)
5. **Structured logging** (winston, pino)
6. **Process manager** (PM2, Docker)

## License

ISC

## Resources

- [Dexcom Developer Portal](https://developer.dexcom.com/)
- [Dexcom API v3 Documentation](https://developer.dexcom.com/docs/dexcomv3/)
- [Sandbox Data Guide](https://developer.dexcom.com/docs/dexcom/sandbox-data/)
