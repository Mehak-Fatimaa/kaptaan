import { extractTasksFromVoiceOrText, generateChatReply } from '../server/gemini.js';
import { getPKTNowContext } from '../server/dateContext.js';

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
    vibrate: [200, 100, 200],
    data: { taskId: payload.data?.taskId || '' },
    actions: [{ action: 'done', title: 'Stop & done' }]
  });
});`;
    const serviceWorkerWithClick = `${serviceWorker}
self.addEventListener('notificationclick', (event) => {
  const taskId = event.notification.data?.taskId;
  const markDone = event.action === 'done' && taskId;
  event.notification.close();
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const appWindow = windows.find((client) => new URL(client.url).origin === self.location.origin);
    if (appWindow) {
      if (markDone) appWindow.postMessage({ type: 'kaptaan-timer-done', taskId });
      return appWindow.focus();
    }
    const target = markDone ? '/?timerDone=' + encodeURIComponent(taskId) : '/';
    return self.clients.openWindow(target);
  })());
});`;
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.statusCode = 200;
    return res.end(serviceWorkerWithClick);
  }

  if (route === 'voice-task' && req.method === 'POST') {
    try {
      const { audioBase64, mimeType, text, existingTasks } = req.body || {};

      if (!audioBase64 && (!text || !String(text).trim())) {
        return res.status(400).json({ error: 'Kuch sunai nahi diya — mic daba kar dobara bolein.' });
      }

      const result = await extractTasksFromVoiceOrText({
        audioBase64,
        mimeType,
        text: text ? String(text).trim() : '',
        existingTasks: existingTasks || []
      });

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
