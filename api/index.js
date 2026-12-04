import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';
import { extractTasksFromVoiceOrText, generateChatReply } from '../server/gemini.js';
import { getPKTNowContext } from '../server/dateContext.js';

// Initialize Firebase Admin globally for the serverless function instance.
// Use the modular Admin SDK API; the default namespace's `apps` field is not
// available in every ESM/runtime combination.
let firebaseAdminApp = getApps()[0] || null;
if (!firebaseAdminApp) {
  if (process.env.FIREBASE_SERVICE_ACCOUNT_BASE64) {
    try {
      const serviceAccount = JSON.parse(Buffer.from(process.env.FIREBASE_SERVICE_ACCOUNT_BASE64, 'base64').toString('utf8'));
      firebaseAdminApp = initializeApp({ credential: cert(serviceAccount) });
      console.log('[FCM] Initialized with Service Account');
    } catch(e) {
      console.error('[FCM] Failed to parse FIREBASE_SERVICE_ACCOUNT_BASE64:', e);
    }
  } else {
    console.warn('[FCM] Credentials missing. Timers might not trigger push notifications.');
  }
}

export default async function handler(req, res) {
  // Add CORS headers just in case
  res.setHeader('Access-Control-Allow-Credentials', true);
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS,PATCH,DELETE,POST,PUT');
  res.setHeader('Access-Control-Allow-Headers', 'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  // Parse URL
  const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  // Vercel rewrites requests to this single function and pass the intended
  // endpoint through ?route=. Keep the pathname fallback for local/direct calls.
  let route = urlObj.searchParams.get('route') || urlObj.pathname;
  if (route.startsWith('/api/')) route = route.slice('/api/'.length);
  route = route.replace(/^\/+|\/+$/g, '');

  if (route === 'health') {
    return res.status(200).json({ ok: true, service: 'kaptaan-vercel' });
  }

  if (route === 'client-config') {
    const pkt = getPKTNowContext();
    return res.status(200).json({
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

  if (route === 'sw') {
    const firebaseConfig = {
      apiKey: process.env.FIREBASE_API_KEY || '',
      projectId: process.env.FIREBASE_PROJECT_ID || 'kaptaan-516512',
      messagingSenderId: process.env.FIREBASE_MESSAGING_SENDER_ID || '',
      appId: process.env.FIREBASE_APP_ID || '',
    };
    const serviceWorker = `
importScripts('https://www.gstatic.com/firebasejs/11.4.0/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/11.4.0/firebase-messaging-compat.js');
firebase.initializeApp(${JSON.stringify(firebaseConfig)});
const messaging = firebase.messaging();
messaging.onBackgroundMessage((payload) => {
  const title = payload.notification?.title || 'Kaptaan Timer';
  self.registration.showNotification(title, {
    body: payload.notification?.body || 'Aap ka time pura ho gaya!',
    icon: '/icon.svg',
    badge: '/icon.svg',
    vibrate: [200, 100, 200]
  });
});`;
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.statusCode = 200;
    return res.end(serviceWorker);
  }

  if (route === 'voice-task' && req.method === 'POST') {
    try {
      const { audioBase64, mimeType, text, fcmToken, existingTasks } = req.body || {};

      if (!audioBase64 && (!text || !String(text).trim())) {
        return res.status(400).json({ error: 'Kuch sunai nahi diya — mic daba kar dobara bolein.' });
      }

      const result = await extractTasksFromVoiceOrText({
        audioBase64,
        mimeType,
        text: text ? String(text).trim() : '',
        existingTasks: existingTasks || []
      });

      // FCM logic
      if (Array.isArray(result.tasks)) {
        result.tasks.forEach(task => {
          if (task.isTimer && task.timerMinutes > 0 && fcmToken) {
            if (firebaseAdminApp) {
              // Note: Serverless environments freeze after response, so setTimeout timers might not fire reliably.
              // For a Buildathon, this code is kept to show the logic.
              setTimeout(async () => {
                try {
                  await getMessaging(firebaseAdminApp).send({
                    token: fcmToken,
                    notification: {
                      title: 'Kaptaan Timer ⏰',
                      body: task.title || 'Aap ka time pura ho gaya!'
                    }
                  });
                } catch(e) {
                  console.error('[FCM] Failed:', e.message);
                }
              }, task.timerMinutes * 60 * 1000);
            }
          }
        });
      }
      return res.status(200).json(result);
    } catch (err) {
      console.error(err);
      return res.status(500).json({ error: err.message || 'Server error' });
    }
  }

  if (route === 'chat' && req.method === 'POST') {
    try {
      const { text, tasks } = req.body || {};
      if (!text || !String(text).trim()) {
        return res.status(400).json({ error: 'Message empty hai.' });
      }
      const result = await generateChatReply({
        text: String(text).trim(),
        tasks: Array.isArray(tasks) ? tasks : [],
      });
      return res.status(200).json(result);
    } catch (err) {
      console.error(err);
      return res.status(500).json({ error: err.message || 'Server error' });
    }
  }

  return res.status(404).json({ error: 'Route not found' });
}
