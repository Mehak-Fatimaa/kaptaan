import http from 'node:http';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applicationDefault, cert, getApps, initializeApp } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';
import { extractTasksFromVoiceOrText, generateChatReply } from './gemini.js';
import { getPKTNowContext } from './dateContext.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.join(__dirname, '..');
const publicDir = path.join(rootDir, 'public');

// Load .env using Node 22 built-in process.loadEnvFile if .env exists
const envPath = path.join(rootDir, '.env');
if (existsSync(envPath) && typeof process.loadEnvFile === 'function') {
  process.loadEnvFile(envPath);
}

// Initialize Firebase Admin (for Push Notifications) using the modular SDK API.
let firebaseAdminApp = getApps()[0] || null;
if (!firebaseAdminApp && process.env.FIREBASE_SERVICE_ACCOUNT_BASE64) {
  try {
    const serviceAccount = JSON.parse(Buffer.from(process.env.FIREBASE_SERVICE_ACCOUNT_BASE64, 'base64').toString('utf8'));
    firebaseAdminApp = initializeApp({ credential: cert(serviceAccount) });
    console.log('[FCM] Firebase Admin initialized with Service Account JSON.');
  } catch(e) {
    console.error('[FCM] Failed to parse FIREBASE_SERVICE_ACCOUNT_BASE64:', e);
  }
} else if (!firebaseAdminApp && process.env.GOOGLE_APPLICATION_CREDENTIALS) {
  firebaseAdminApp = initializeApp({ credential: applicationDefault() });
  console.log('[FCM] Firebase Admin initialized via GOOGLE_APPLICATION_CREDENTIALS.');
} else if (!firebaseAdminApp && process.env.K_SERVICE) {
  firebaseAdminApp = initializeApp({
    credential: applicationDefault(),
    projectId: process.env.FIREBASE_PROJECT_ID || 'kaptaan-516512',
  });
  console.log('[FCM] Firebase Admin initialized via Cloud Run ADC.');
} else if (!firebaseAdminApp) {
  console.warn('[FCM] Firebase Admin credentials missing. Push notifications (timers) will be disabled.');
}

const PORT = Number(process.env.PORT) || 8080;
const MAX_BODY_BYTES = 14 * 1024 * 1024; // 14 MB for recorded voice blobs

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
};

function sendJson(res, statusCode, data) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error('Recording is too large. Please keep voice notes under 1 minute.'));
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
        reject(new Error('Invalid JSON payload.'));
      }
    });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = urlObj.pathname;

    // 1. Health check (useful for Cloud Run)
    if (req.method === 'GET' && pathname === '/api/health') {
      return sendJson(res, 200, { ok: true, service: 'kaptaan' });
    }

    // 2. Public Firebase client config (NEVER exposes GEMINI_API_KEY)
    if (req.method === 'GET' && pathname === '/api/client-config') {
      const pkt = getPKTNowContext();
      return sendJson(res, 200, {
        pktToday: pkt.todayISO,
        pktWeekday: pkt.todayWeekdayLabel,
        firebaseConfig: {
          apiKey: process.env.FIREBASE_API_KEY || '',
          authDomain: process.env.FIREBASE_AUTH_DOMAIN || 'kaptaan-516512.firebaseapp.com',
          projectId: process.env.FIREBASE_PROJECT_ID || 'kaptaan-516512',
          storageBucket: process.env.FIREBASE_STORAGE_BUCKET || 'kaptaan-516512.firebasestorage.app',
          messagingSenderId: process.env.FIREBASE_MESSAGING_SENDER_ID || '',
          appId: process.env.FIREBASE_APP_ID || '',
          vapidKey: process.env.FIREBASE_VAPID_KEY || '',
        },
      });
    }

    // 2.5. Dynamic Firebase Messaging Service Worker
    if (req.method === 'GET' && pathname === '/firebase-messaging-sw.js') {
      const fbConfig = {
        apiKey: process.env.FIREBASE_API_KEY || '',
        projectId: process.env.FIREBASE_PROJECT_ID || 'kaptaan-516512',
        messagingSenderId: process.env.FIREBASE_MESSAGING_SENDER_ID || '',
        appId: process.env.FIREBASE_APP_ID || '',
      };
      
      const swCode = `
importScripts('https://www.gstatic.com/firebasejs/11.4.0/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/11.4.0/firebase-messaging-compat.js');
firebase.initializeApp(${JSON.stringify(fbConfig)});
const messaging = firebase.messaging();
messaging.onBackgroundMessage((payload) => {
  const notificationTitle = payload.notification.title || 'Kaptaan Timer';
  const notificationOptions = {
    body: payload.notification.body,
    icon: '/icon.svg',
    badge: '/icon.svg',
    vibrate: [200, 100, 200]
  };
  self.registration.showNotification(notificationTitle, notificationOptions);
});
      `;
      res.writeHead(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cache-Control': 'no-cache',
      });
      return res.end(swCode.trim());
    }

    // 3. Server-side Gemini Flash Voice/Text -> Structured Task endpoint
    if (req.method === 'POST' && pathname === '/api/voice-task') {
      const body = await readJsonBody(req);
      const { audioBase64, mimeType, text, fcmToken, existingTasks } = body || {};

      if (!audioBase64 && (!text || !String(text).trim())) {
        return sendJson(res, 400, {
          error: 'Kuch sunai nahi diya — mic daba kar dobara bolein.',
        });
      }

      const result = await extractTasksFromVoiceOrText({
        audioBase64,
        mimeType,
        text: text ? String(text).trim() : '',
        existingTasks: existingTasks || []
      });

      // Handle Timer Logic (Push Notification)
      if (Array.isArray(result.tasks)) {
        result.tasks.forEach(task => {
          if (task.isTimer && task.timerMinutes > 0 && fcmToken) {
            if (firebaseAdminApp) {
              console.log(`[Timer] Scheduling push notification for "${task.title}" in ${task.timerMinutes} minutes.`);
              setTimeout(async () => {
                try {
                  await getMessaging(firebaseAdminApp).send({
                    token: fcmToken,
                    notification: {
                      title: 'Kaptaan Timer ⏰',
                      body: task.title || 'Aap ka time pura ho gaya!'
                    }
                  });
                  console.log(`[FCM] Sent notification "${task.title}" to client.`);
                } catch(e) {
                  console.error('[FCM] Failed to send push notification:', e.message);
                }
              }, task.timerMinutes * 60 * 1000);
            } else {
              console.warn(`[Timer] Cannot schedule push for "${task.title}" because Firebase Admin is not configured.`);
            }
          }
        });
      }

      return sendJson(res, 200, result);
    }

    // 3.5. Chat Endpoint
    if (req.method === 'POST' && pathname === '/api/chat') {
      const body = await readJsonBody(req);
      const { text, tasks } = body || {};

      if (!text || !String(text).trim()) {
        return sendJson(res, 400, { error: 'Message empty hai.' });
      }

      const result = await generateChatReply({
        text: String(text).trim(),
        tasks: Array.isArray(tasks) ? tasks : [],
      });

      return sendJson(res, 200, result);
    }

    // 4. Static files from /public (with SPA fallback to index.html)
    let safeRelPath = path.normalize(decodeURIComponent(pathname)).replace(/^(\.\.(\/|\\|$))+/, '');
    if (safeRelPath === '/' || safeRelPath === '\\' || safeRelPath === '.') {
      safeRelPath = 'index.html';
    }
    let filePath = path.join(publicDir, safeRelPath);

    try {
      const stat = await fs.stat(filePath);
      if (stat.isDirectory()) {
        filePath = path.join(filePath, 'index.html');
      }
      const content = await fs.readFile(filePath);
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
      });
      return res.end(content);
    } catch {
      // SPA fallback
      const indexHtml = await fs.readFile(path.join(publicDir, 'index.html'));
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache',
      });
      return res.end(indexHtml);
    }
  } catch (err) {
    console.error('[Kaptaan Server Error]:', err);
    return sendJson(res, 500, {
      error: err?.message || 'Server mein masla aaya. Dobara koshish karein.',
    });
  }
});

server.listen(PORT, () => {
  console.log(`Kaptaan server running at http://localhost:${PORT}`);
});
