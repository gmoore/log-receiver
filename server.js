require('dotenv').config();
const express = require('express');
const cors = require('cors');
const sqlite3 = require('sqlite3').verbose();
const path = require('path');

// Configuration
const CONFIG = {
  port: process.env.PORT || 3000,
  apiKey: process.env.API_KEY,
  retentionDays: parseInt(process.env.LOG_RETENTION_DAYS) || 7,
  databasePath: process.env.DATABASE_PATH || './logs.db'
};

// Validate required config
if (!CONFIG.apiKey) {
  console.error('ERROR: API_KEY environment variable is required');
  process.exit(1);
}

console.log('Starting o19a Log Receiver...');
console.log(`Configuration:
  - Port: ${CONFIG.port}
  - Retention: ${CONFIG.retentionDays} days
  - Database: ${CONFIG.databasePath}
`);

// Initialize Express
const app = express();
app.use(cors());
app.use(express.json({ limit: '10mb' }));

// Initialize SQLite Database
const db = new sqlite3.Database(CONFIG.databasePath, (err) => {
  if (err) {
    console.error('Failed to connect to database:', err);
    process.exit(1);
  }
  console.log('Connected to SQLite database');
});

// Enable WAL mode for better concurrency
db.run('PRAGMA journal_mode = WAL');

// Create tables
db.serialize(() => {
  // Log entries table
  db.run(`
    CREATE TABLE IF NOT EXISTS log_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      hostname TEXT NOT NULL,
      sequence INTEGER NOT NULL,
      timestamp TEXT NOT NULL,
      type TEXT NOT NULL,
      level TEXT,
      process TEXT,
      source TEXT,
      message TEXT,
      data TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Sessions table
  db.run(`
    CREATE TABLE IF NOT EXISTS sessions (
      session_id TEXT PRIMARY KEY,
      hostname TEXT NOT NULL,
      first_seen DATETIME NOT NULL,
      last_seen DATETIME NOT NULL,
      entry_count INTEGER DEFAULT 0
    )
  `);

  // Create indexes
  db.run('CREATE INDEX IF NOT EXISTS idx_session_id ON log_entries(session_id)');
  db.run('CREATE INDEX IF NOT EXISTS idx_hostname ON log_entries(hostname)');
  db.run('CREATE INDEX IF NOT EXISTS idx_timestamp ON log_entries(timestamp DESC)');
  db.run('CREATE INDEX IF NOT EXISTS idx_created_at ON log_entries(created_at DESC)');
  db.run('CREATE INDEX IF NOT EXISTS idx_type ON log_entries(type)');
  db.run('CREATE INDEX IF NOT EXISTS idx_level ON log_entries(level)');

  console.log('Database tables initialized');
});

// Authentication Middleware
function authenticateApiKey(req, res, next) {
  const apiKey = req.headers['x-o19-api-key'] || req.query.api_key;

  if (!apiKey || apiKey !== CONFIG.apiKey) {
    return res.status(401).json({ error: 'Unauthorized: Invalid or missing API key' });
  }

  next();
}

// API Endpoints

// POST /api/v1/logs - Receive log batches
app.post('/api/v1/logs', authenticateApiKey, (req, res) => {
  const { session_id, hostname, batch_size, entries } = req.body;

  if (!session_id || !hostname || !entries || !Array.isArray(entries)) {
    return res.status(400).json({ error: 'Invalid request: missing required fields' });
  }

  const now = new Date().toISOString();

  db.serialize(() => {
    // Update or insert session
    db.run(
      `INSERT INTO sessions (session_id, hostname, first_seen, last_seen, entry_count)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(session_id) DO UPDATE SET
         last_seen = ?,
         entry_count = entry_count + ?`,
      [session_id, hostname, now, now, entries.length, now, entries.length]
    );

    // Insert log entries
    const stmt = db.prepare(`
      INSERT INTO log_entries (session_id, hostname, sequence, timestamp, type, level, process, source, message, data)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    entries.forEach(entry => {
      stmt.run(
        session_id,
        hostname,
        entry.sequence || 0,
        entry.timestamp || now,
        entry.type || 'log',
        entry.level || null,
        entry.process || null,
        entry.source || null,
        entry.message || '',
        entry.data ? JSON.stringify(entry.data) : entry.context ? JSON.stringify(entry.context) : null
      );
    });

    stmt.finalize();
  });

  res.json({
    success: true,
    received: entries.length,
    session_id,
    hostname
  });
});

// GET /api/v1/logs - Query logs with filters
app.get('/api/v1/logs', authenticateApiKey, (req, res) => {
  const { hostname, session_id, limit = 1000, level, type, search } = req.query;

  let query = 'SELECT * FROM log_entries WHERE 1=1';
  const params = [];

  if (hostname) {
    query += ' AND hostname = ?';
    params.push(hostname);
  }

  if (session_id) {
    query += ' AND session_id = ?';
    params.push(session_id);
  }

  if (level) {
    query += ' AND level = ?';
    params.push(level);
  }

  if (type) {
    query += ' AND type = ?';
    params.push(type);
  }

  if (search) {
    query += ' AND message LIKE ?';
    params.push(`%${search}%`);
  }

  query += ' ORDER BY timestamp DESC LIMIT ?';
  params.push(parseInt(limit));

  db.all(query, params, (err, rows) => {
    if (err) {
      console.error('Query error:', err);
      return res.status(500).json({ error: 'Database query failed' });
    }

    // Parse JSON data field
    const entries = rows.map(row => ({
      ...row,
      data: row.data ? JSON.parse(row.data) : null
    }));

    res.json({
      entries,
      count: entries.length
    });
  });
});

// GET /api/v1/sessions - List all sessions
app.get('/api/v1/sessions', authenticateApiKey, (req, res) => {
  db.all(
    'SELECT * FROM sessions ORDER BY last_seen DESC',
    [],
    (err, rows) => {
      if (err) {
        console.error('Query error:', err);
        return res.status(500).json({ error: 'Database query failed' });
      }

      res.json({
        sessions: rows,
        count: rows.length
      });
    }
  );
});

// GET /api/v1/stats - Get statistics
app.get('/api/v1/stats', authenticateApiKey, (req, res) => {
  db.get('SELECT COUNT(*) as total_entries FROM log_entries', (err1, entryCount) => {
    if (err1) {
      return res.status(500).json({ error: 'Database query failed' });
    }

    db.get('SELECT COUNT(*) as total_sessions FROM sessions', (err2, sessionCount) => {
      if (err2) {
        return res.status(500).json({ error: 'Database query failed' });
      }

      db.get('SELECT MIN(created_at) as oldest, MAX(created_at) as newest FROM log_entries', (err3, timeRange) => {
        if (err3) {
          return res.status(500).json({ error: 'Database query failed' });
        }

        res.json({
          total_entries: entryCount.total_entries,
          total_sessions: sessionCount.total_sessions,
          oldest_entry: timeRange.oldest,
          newest_entry: timeRange.newest
        });
      });
    });
  });
});

// GET / - Serve dashboard
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'dashboard.html'));
});

// Cleanup function - runs on startup and every 24 hours
function runCleanup() {
  const cutoffDate = new Date(Date.now() - CONFIG.retentionDays * 24 * 60 * 60 * 1000);
  const cutoffISO = cutoffDate.toISOString();

  console.log(`Running cleanup: removing entries older than ${CONFIG.retentionDays} days (before ${cutoffISO})`);

  db.serialize(() => {
    // Delete old entries
    db.run('DELETE FROM log_entries WHERE created_at < ?', [cutoffISO], function(err) {
      if (err) {
        console.error('Cleanup error:', err);
      } else {
        console.log(`Deleted ${this.changes} old log entries`);
      }
    });

    // Delete orphaned sessions
    db.run('DELETE FROM sessions WHERE session_id NOT IN (SELECT DISTINCT session_id FROM log_entries)', function(err) {
      if (err) {
        console.error('Cleanup error:', err);
      } else {
        console.log(`Deleted ${this.changes} orphaned sessions`);
      }
    });

    // Vacuum to reclaim space
    db.run('VACUUM', (err) => {
      if (err) {
        console.error('Vacuum error:', err);
      } else {
        console.log('Database vacuumed successfully');
      }
    });
  });
}

// Run cleanup on startup
setTimeout(runCleanup, 5000);

// Run cleanup every 24 hours
setInterval(runCleanup, 24 * 60 * 60 * 1000);

// Start server
app.listen(CONFIG.port, () => {
  console.log(`
✅ o19a Log Receiver is running!

  🌐 Dashboard: http://localhost:${CONFIG.port}
  📡 API Endpoint: http://localhost:${CONFIG.port}/api/v1/logs
  🔑 API Key: ${CONFIG.apiKey.substring(0, 8)}...

  💡 Next steps:
  1. Create .env file with API_KEY
  2. Open dashboard in browser
  3. Update Electron app with webhook URL and API key
`);
});

// Handle shutdown gracefully
process.on('SIGINT', () => {
  console.log('\nShutting down gracefully...');
  db.close((err) => {
    if (err) {
      console.error('Error closing database:', err);
    } else {
      console.log('Database connection closed');
    }
    process.exit(0);
  });
});
