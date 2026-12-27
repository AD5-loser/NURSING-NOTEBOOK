'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { initializeApp, applicationDefault } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');

const ROOT = __dirname;
const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';
const ADMIN_EMAIL = 'tukitaki2025@gmail.com';

const firebaseConfigPath = path.join(ROOT, 'firebase-applet-config.json');
const firebaseConfig = JSON.parse(fs.readFileSync(firebaseConfigPath, 'utf8'));

let adminDb = null;
let adminAuth = null;

function initAdmin() {
  if (adminDb) return { db: adminDb, auth: adminAuth };
  const app = initializeApp({
    credential: applicationDefault(),
    projectId: firebaseConfig.projectId,
  });
  adminDb = getFirestore(app, firebaseConfig.firestoreDatabaseId);
  adminAuth = getAuth(app);
  return { db: adminDb, auth: adminAuth };
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
};

const BLOCKED_FILES = new Set([
  'server.js',
  'package.json',
  'package-lock.json',
  'bun.lock',
  'bun.lockb',
  'firestore.rules',
  'firebase-blueprint.json',
  '.firebaserc',
  '.gitignore',
  '.gcloudignore',
  '.gitattributes',
  'build.sh',
]);

// Simple in-memory rate limit for /api/track (per IP, per minute)
const rateBucket = new Map();
function isRateLimited(ip) {
  const now = Date.now();
  const windowMs = 60_000;
  const maxReqs = 60;
  const entry = rateBucket.get(ip);
  if (!entry || now > entry.resetAt) {
    rateBucket.set(ip, { count: 1, resetAt: now + windowMs });
    if (rateBucket.size > 5000) {
      for (const [k, v] of rateBucket) {
        if (now > v.resetAt) rateBucket.delete(k);
      }
    }
    return false;
  }
  entry.count += 1;
  return entry.count > maxReqs;
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 4096) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('INVALID_JSON'));
      }
    });
    req.on('error', reject);
  });
}

function utcDateKey() {
  return new Date().toISOString().slice(0, 10);
}

async function handleTrack(req, res) {
  const xff = (req.headers['x-forwarded-for'] || '').toString();
  const xffParts = xff.split(',').map((s) => s.trim()).filter(Boolean);
  const ip = xffParts.length
    ? xffParts[xffParts.length - 1]
    : (req.socket.remoteAddress || 'unknown');
  if (isRateLimited(ip)) {
    return sendJson(res, 429, { ok: false, error: 'Too many requests' });
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    const code = err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400;
    return sendJson(res, code, { ok: false, error: err.message });
  }

  const event = typeof body.event === 'string' ? body.event : '';
  if (!['visit', 'paper_click', 'resource_click'].includes(event)) {
    return sendJson(res, 400, { ok: false, error: 'Invalid event' });
  }

  const subjectCode =
    typeof body.subjectCode === 'string' && /^[A-Z0-9-]{2,20}$/.test(body.subjectCode.trim())
      ? body.subjectCode.trim()
      : '';
  const subjectName =
    typeof body.subjectName === 'string'
      ? body.subjectName.trim().slice(0, 120)
      : '';

  try {
    const { db } = initAdmin();
    const dateKey = utcDateKey();
    const dailyRef = db.collection('analytics_daily').doc(dateKey);
    const inc = {
      date: dateKey,
      visits: event === 'visit' ? FieldValue.increment(1) : FieldValue.increment(0),
      paperClicks: event === 'paper_click' ? FieldValue.increment(1) : FieldValue.increment(0),
      resourceClicks: event === 'resource_click' ? FieldValue.increment(1) : FieldValue.increment(0),
      updatedAt: FieldValue.serverTimestamp(),
    };
    const batch = db.batch();
    batch.set(dailyRef, inc, { merge: true });

    if (event === 'paper_click' && subjectCode) {
      const subjRef = db.collection('analytics_subjects').doc(subjectCode);
      batch.set(
        subjRef,
        {
          subjectCode,
          subjectName: subjectName || subjectCode,
          clicks: FieldValue.increment(1),
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
    }
    await batch.commit();
    return sendJson(res, 200, { ok: true });
  } catch (err) {
    console.error('Track error:', err.message);
    return sendJson(res, 200, { ok: false, skipped: true });
  }
}

async function handleVerifyAdmin(req, res) {
  const authHeader = req.headers.authorization || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/);
  if (!match) {
    return sendJson(res, 401, { ok: false, error: 'Missing bearer token' });
  }
  try {
    const { auth } = initAdmin();
    const decoded = await auth.verifyIdToken(match[1]);
    const isAdmin =
      decoded.email === ADMIN_EMAIL && decoded.email_verified === true;
    if (!isAdmin) {
      return sendJson(res, 403, { ok: false, error: 'Unauthorized account' });
    }
    return sendJson(res, 200, {
      ok: true,
      uid: decoded.uid,
      email: decoded.email,
    });
  } catch (err) {
    return sendJson(res, 401, { ok: false, error: 'Invalid token' });
  }
}

function serveStatic(req, res, pathname) {
  let cleanPath = decodeURIComponent(pathname);
  if (cleanPath === '/') cleanPath = '/index.html';
  if (cleanPath === '/admin') cleanPath = '/admin.html';

  const segments = cleanPath.split('/').filter(Boolean);
  if (segments.some((s) => s.startsWith('.') && s !== '.well-known')) {
    res.writeHead(404);
    res.end('Not Found');
    return;
  }
  if (segments.length === 1 && BLOCKED_FILES.has(segments[0])) {
    res.writeHead(404);
    res.end('Not Found');
    return;
  }
  if (segments[0] === 'node_modules' || segments[0] === 'tools') {
    res.writeHead(404);
    res.end('Not Found');
    return;
  }

  const resolved = path.resolve(ROOT, '.' + cleanPath);
  if (!resolved.startsWith(ROOT + path.sep) && resolved !== ROOT) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.stat(resolved, (err, stats) => {
    if (err || !stats.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    const ext = path.extname(resolved).toLowerCase();
    const contentType = MIME[ext] || 'application/octet-stream';
    const headers = {
      'Content-Type': contentType,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
      'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
    };
    if (cleanPath === '/admin.html') {
      headers['X-Robots-Tag'] = 'noindex, nofollow';
      headers['X-Frame-Options'] = 'DENY';
      headers['Cross-Origin-Opener-Policy'] = 'same-origin-allow-popups';
      headers['Cache-Control'] = 'no-store';
    } else if (ext === '.html' || cleanPath === '/sw.js' || cleanPath === '/firebase-applet-config.json') {
      headers['Cache-Control'] = 'public, max-age=300';
    } else if (['.png', '.jpg', '.jpeg', '.webp', '.svg', '.ico'].includes(ext)) {
      headers['Cache-Control'] = 'public, max-age=604800';
    } else {
      headers['Cache-Control'] = 'public, max-age=3600';
    }
    res.writeHead(200, headers);
    fs.createReadStream(resolved).pipe(res);
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

  if (url.pathname === '/api/health' && req.method === 'GET') {
    return sendJson(res, 200, { ok: true, service: 'nursing-notebook' });
  }
  if (url.pathname === '/api/track' && req.method === 'POST') {
    return handleTrack(req, res);
  }
  if (url.pathname === '/api/admin/verify' && req.method === 'POST') {
    return handleVerifyAdmin(req, res);
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
    return;
  }

  serveStatic(req, res, url.pathname);
});

server.listen(PORT, HOST, () => {
  console.log(`Nursing Notebook running at http://localhost:${PORT}`);
});
