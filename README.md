# o19a Log Receiver

Simple log receiver application for the o19a Electron app. Receives HTTP POST batches, stores them in SQLite, and displays them on a web dashboard.

## Features

- ✅ Receive log batches via HTTP POST endpoint
- ✅ Store logs in SQLite database with automatic cleanup
- ✅ Web dashboard with filtering and search
- ✅ API key authentication for security
- ✅ Auto-refresh every 5 seconds
- ✅ Filter by hostname, session_id, type, and level
- ✅ Expandable rows to view full log data
- ✅ Color-coded log levels
- ✅ Special display for transcript entries

## Quick Start

### 1. Install Dependencies

```bash
npm install
```

### 2. Create .env File

```bash
cp .env.example .env
```

Edit `.env` and set a strong API key:

```bash
API_KEY=your-secret-key-here
PORT=3000
LOG_RETENTION_DAYS=7
```

### 3. Start Server

```bash
npm start
```

The dashboard will be available at `http://localhost:3000`

### 4. Configure Electron App

Update your o19a Electron app `.env` file:

```bash
REMOTE_MONITORING_ENABLED=true
REMOTE_MONITORING_WEBHOOK_URL=http://localhost:3000/api/v1/logs
REMOTE_MONITORING_API_KEY=your-secret-key-here
```

And update `src/main/services/RemoteLogger.ts` to send the API key in the request headers (see below).

## API Endpoints

All API endpoints require authentication via `X-O19-API-Key` header or `api_key` query parameter.

### POST /api/v1/logs

Receive log batches from the Electron app.

**Headers:**
- `Content-Type: application/json`
- `X-O19-API-Key: your-secret-key-here`

**Request Body:**
```json
{
  "session_id": "03c93a2f33fb4a3a9f8c02d8004bdd1b",
  "hostname": "Garys-MacBook-Pro.local",
  "batch_size": 1,
  "entries": [
    {
      "type": "log",
      "session_id": "03c93a2f33fb4a3a9f8c02d8004bdd1b",
      "sequence": 38,
      "timestamp": "2026-02-09T23:10:46.523Z",
      "level": "log",
      "process": "renderer",
      "message": "Example log message",
      "context": {
        "session_id": "03c93a2f33fb4a3a9f8c02d8004bdd1b",
        "app_version": "1.0.0"
      }
    }
  ]
}
```

**Response:**
```json
{
  "success": true,
  "received": 1,
  "session_id": "03c93a2f33fb4a3a9f8c02d8004bdd1b",
  "hostname": "Garys-MacBook-Pro.local"
}
```

### GET /api/v1/logs

Query logs with optional filters.

**Query Parameters:**
- `hostname` - Filter by hostname
- `session_id` - Filter by session ID
- `type` - Filter by type (log, transcript)
- `level` - Filter by level (error, warn, info, log)
- `search` - Search in message text
- `limit` - Max number of results (default: 1000)

**Response:**
```json
{
  "entries": [...],
  "count": 42
}
```

### GET /api/v1/sessions

List all sessions.

**Response:**
```json
{
  "sessions": [
    {
      "session_id": "03c93a2f33fb4a3a9f8c02d8004bdd1b",
      "hostname": "Garys-MacBook-Pro.local",
      "first_seen": "2026-02-09T23:10:46.523Z",
      "last_seen": "2026-02-09T23:15:32.123Z",
      "entry_count": 142
    }
  ],
  "count": 1
}
```

### GET /api/v1/stats

Get statistics about stored logs.

**Response:**
```json
{
  "total_entries": 1420,
  "total_sessions": 5,
  "oldest_entry": "2026-02-03T12:00:00.000Z",
  "newest_entry": "2026-02-09T23:15:32.123Z"
}
```

## Electron App Changes

To support API key authentication, update the RemoteLogger in your o19a Electron app:

### File: `src/main/services/RemoteLogger.ts`

In the `sendBatch()` method, add the API key header:

```typescript
const response = await fetch(this.config.webhookUrl, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'X-O19-API-Key': process.env.REMOTE_MONITORING_API_KEY || ''
  },
  body: JSON.stringify({
    session_id: this.sessionId,
    hostname: hostname(),
    batch_size: batch.length,
    entries: batch
  }),
  signal: AbortSignal.timeout(5000)
})
```

### File: `.env`

Add the API key:

```bash
REMOTE_MONITORING_API_KEY=your-secret-key-here
```

### File: `.env.example`

Document the new variable:

```bash
# Remote Monitoring (Optional)
REMOTE_MONITORING_ENABLED=false
REMOTE_MONITORING_WEBHOOK_URL=
REMOTE_MONITORING_API_KEY=
```

## Deployment

### Option 1: Local Development

Already running if you followed Quick Start above!

### Option 2: Deploy to Render.com (Free)

1. Push this repository to GitHub
2. Go to [Render.com](https://render.com) and sign up/login
3. Click "New +" and select "Web Service"
4. Connect your GitHub repository
5. Configure:
   - **Build Command:** `npm install`
   - **Start Command:** `node server.js`
   - **Environment Variables:**
     - `API_KEY` = your-secret-key-here
     - `LOG_RETENTION_DAYS` = 7
6. Click "Create Web Service"
7. Wait for deployment (2-3 minutes)
8. Copy your Render URL (e.g., `https://your-app.onrender.com`)
9. Update Electron app `.env`:
   ```bash
   REMOTE_MONITORING_WEBHOOK_URL=https://your-app.onrender.com/api/v1/logs
   REMOTE_MONITORING_API_KEY=your-secret-key-here
   ```

### Option 3: Deploy to Railway/Fly.io

Similar process - create a new service, connect GitHub repo, set environment variables, and deploy.

## Database Maintenance

The server automatically cleans up old logs:

- **On startup:** Removes entries older than `LOG_RETENTION_DAYS`
- **Every 24 hours:** Runs cleanup while server is running
- **Orphaned sessions:** Automatically removed during cleanup
- **Database vacuum:** Reclaims disk space after cleanup

No manual maintenance or cron jobs required!

## Dashboard Usage

1. Open `http://localhost:3000` (or your deployed URL)
2. Enter your API key when prompted
3. Use filters to narrow down logs:
   - Select hostname from dropdown
   - Select session from dropdown
   - Filter by type (log/transcript)
   - Filter by level (error/warn/info/log)
   - Search in message text
4. Click on hostname/session to filter
5. Click on log rows to expand and view full data
6. Use keyboard shortcuts:
   - `R` - Refresh logs
   - `C` - Clear filters

## Storage Capacity

With 7-day retention:
- Average log entry: ~500 bytes
- ~30 logs/minute from Electron app
- Total logs/week: ~302,400 entries
- Database size: ~150 MB per week

## Troubleshooting

### "Unauthorized" error when accessing dashboard
- Check that your API key is correct
- Verify `.env` file has `API_KEY` set

### Logs not appearing
- Check Electron app console for errors
- Verify `REMOTE_MONITORING_WEBHOOK_URL` is correct
- Verify `REMOTE_MONITORING_API_KEY` matches server
- Check server logs for incoming requests

### Database growing too large
- Reduce `LOG_RETENTION_DAYS` in `.env`
- Restart server to trigger cleanup immediately

## License

MIT
