import { initializeApp, getApps } from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-app.js';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  onAuthStateChanged,
} from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-auth.js';
import {
  getFirestore,
  collection,
  addDoc,
  doc,
  updateDoc,
  deleteDoc,
  onSnapshot,
  query,
  orderBy,
  serverTimestamp,
} from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-firestore.js';
import {
  getMessaging,
  getToken,
  onMessage
} from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-messaging.js';

const LOCAL_STORAGE_CONFIG_KEY = 'kaptaan_firebase_web_config_v1';
const AUTH_REDIRECT_PENDING_KEY = 'kaptaan_auth_redirect_pending_v1';

let appInstance = null;
let authInstance = null;
let dbInstance = null;
let messagingInstance = null;

/**
 * Parses either a raw Firebase Web API key ("AIza..."), JSON, or a pasted JS snippet
 * ("const firebaseConfig = { apiKey: '...', ... }") from Firebase Console.
 */
export function parseFirebaseSnippet(rawInput, defaults = {}) {
  const text = String(rawInput || '').trim();
  if (!text) return null;

  // Case 1: User pasted just the AIza... API key directly
  if (/^AIza[0-9A-Za-z_-]{25,}$/.test(text)) {
    return {
      ...defaults,
      apiKey: text,
      projectId: defaults.projectId || 'kaptaan-516512',
      authDomain: defaults.authDomain || 'kaptaan-516512.firebaseapp.com',
      storageBucket: defaults.storageBucket || 'kaptaan-516512.firebasestorage.app',
    };
  }

  // Case 2: Extract key: "value" pairs from pasted JS/JSON firebaseConfig snippet
  const extractField = (key) => {
    const regex = new RegExp(`["']?${key}["']?\\s*:\\s*["']([^"']+)["']`);
    const match = text.match(regex);
    return match ? match[1].trim() : '';
  };

  const apiKey = extractField('apiKey');
  if (!apiKey) return null;

  const projectId = extractField('projectId') || defaults.projectId || 'kaptaan-516512';
  return {
    apiKey,
    authDomain: extractField('authDomain') || defaults.authDomain || `${projectId}.firebaseapp.com`,
    projectId,
    storageBucket:
      extractField('storageBucket') || defaults.storageBucket || `${projectId}.firebasestorage.app`,
    messagingSenderId: extractField('messagingSenderId') || defaults.messagingSenderId || '',
    appId: extractField('appId') || defaults.appId || '',
  };
}

export function saveCustomFirebaseConfig(config) {
  localStorage.setItem(LOCAL_STORAGE_CONFIG_KEY, JSON.stringify(config));
}

export function clearCustomFirebaseConfig() {
  localStorage.removeItem(LOCAL_STORAGE_CONFIG_KEY);
}

export function resolveActiveFirebaseConfig(serverFirebaseConfig = {}) {
  // Server .env takes priority if FIREBASE_API_KEY is configured
  if (serverFirebaseConfig?.apiKey) {
    return { config: serverFirebaseConfig, source: 'env' };
  }

  // Otherwise check browser localStorage setup
  try {
    const saved = JSON.parse(localStorage.getItem(LOCAL_STORAGE_CONFIG_KEY) || 'null');
    if (saved?.apiKey) {
      return {
        config: {
          ...serverFirebaseConfig,
          ...saved,
        },
        source: 'local',
      };
    }
  } catch {
    // ignore corrupt storage
  }

  return { config: serverFirebaseConfig, source: 'missing' };
}

export function initFirebase(firebaseConfig) {
  if (!firebaseConfig?.apiKey) {
    return { ready: false };
  }
  if (!appInstance) {
    appInstance = getApps().length ? getApps()[0] : initializeApp(firebaseConfig);
    authInstance = getAuth(appInstance);
    dbInstance = getFirestore(appInstance);
  }
  return {
    ready: true,
    app: appInstance,
    auth: authInstance,
    db: dbInstance,
  };
}

export function watchAuth(callback) {
  if (!authInstance) return () => {};
  return onAuthStateChanged(authInstance, callback);
}

export async function signInWithGoogle() {
  if (!authInstance) throw new Error('Firebase Auth initialize nahi hua.');
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });

  try {
    const cred = await signInWithPopup(authInstance, provider);
    return cred.user;
  } catch (err) {
    // Fallback to redirect on strict mobile in-app browsers if popup is blocked
    if (err?.code === 'auth/popup-blocked') {
      localStorage.setItem(AUTH_REDIRECT_PENDING_KEY, '1');
      try {
        await signInWithRedirect(authInstance, provider);
        return null;
      } catch (redirectError) {
        localStorage.removeItem(AUTH_REDIRECT_PENDING_KEY);
        throw redirectError;
      }
    }
    throw err;
  }
}

export async function signOutUser() {
  if (!authInstance) return;
  localStorage.removeItem(AUTH_REDIRECT_PENDING_KEY);
  await signOut(authInstance);
}

/**
 * Subscribe in real time to all tasks for the signed-in user: users/{uid}/tasks
 */
export function subscribeToUserTasks(uid, onTasks, onError) {
  if (!dbInstance || !uid) return () => {};
  const tasksRef = collection(dbInstance, 'users', uid, 'tasks');
  const q = query(tasksRef, orderBy('date', 'asc'));

  return onSnapshot(
    q,
    (snapshot) => {
      const items = snapshot.docs.map((docSnap) => ({
        id: docSnap.id,
        ...docSnap.data(),
      }));
      // Secondary sort by time (empty times after timed tasks or at end of day) then createdAt
      items.sort((a, b) => {
        if ((a.date || '') !== (b.date || '')) {
          return (a.date || '').localeCompare(b.date || '');
        }
        const tA = a.time || '99:99';
        const tB = b.time || '99:99';
        if (tA !== tB) return tA.localeCompare(tB);
        return 0;
      });
      onTasks(items);
    },
    (err) => {
      console.error('[Firestore Tasks Listener Error]:', err);
      if (onError) onError(err);
    }
  );
}

export async function saveExtractedTasks(uid, tasks, transcript = '') {
  if (!dbInstance || !uid) throw new Error('User signed in nahi hai.');
  const tasksRef = collection(dbInstance, 'users', uid, 'tasks');
  const saved = [];

  for (const t of tasks) {
    const cleanTask = {
      title: String(t.title || '').trim(),
      date: String(t.date || '').trim(),
      time: String(t.time || '').trim(),
      type: String(t.type || 'personal').trim(),
      isTimer: Boolean(t.isTimer && Number(t.timerMinutes) > 0),
      timerMinutes: t.isTimer ? Math.max(1, Number(t.timerMinutes) || 0) : 0,
      timerDueAt: t.isTimer && Number(t.timerMinutes) > 0
        ? new Date(Date.now() + Number(t.timerMinutes) * 60_000).toISOString()
        : '',
      done: false,
      transcript: String(transcript || '').trim(),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    const docRef = await addDoc(tasksRef, cleanTask);
    saved.push({ id: docRef.id, ...cleanTask });
  }
  return saved;
}

export async function toggleTaskDone(uid, taskId, done) {
  const ref = doc(dbInstance, 'users', uid, 'tasks', taskId);
  await updateDoc(ref, {
    done: Boolean(done),
    updatedAt: serverTimestamp(),
  });
}

export async function updateTaskFields(uid, taskId, updates) {
  const ref = doc(dbInstance, 'users', uid, 'tasks', taskId);
  const payload = { updatedAt: serverTimestamp() };
  if (updates.title !== undefined) payload.title = String(updates.title).trim();
  if (updates.date !== undefined) payload.date = String(updates.date).trim();
  if (updates.time !== undefined) payload.time = String(updates.time).trim();
  if (updates.type !== undefined) payload.type = String(updates.type || 'personal').trim();
  if (updates.timerDueAt !== undefined) payload.timerDueAt = String(updates.timerDueAt || '').trim();
  await updateDoc(ref, payload);
}

export async function deleteTaskById(uid, taskId) {
  const ref = doc(dbInstance, 'users', uid, 'tasks', taskId);
  await deleteDoc(ref);
}

export async function requestFCMToken(vapidKey) {
  if (!appInstance || !vapidKey) return null;
  try {
    const permission = await Notification.requestPermission();
    if (permission === 'granted') {
      if (!messagingInstance) messagingInstance = getMessaging(appInstance);
      const token = await getToken(messagingInstance, { vapidKey });
      
      // Listen for foreground messages
      onMessage(messagingInstance, (payload) => {
        console.log('[FCM Foreground]', payload);
        // Show native notification if in foreground and not actively looking at tab
        if (document.hidden) {
          new Notification(payload.notification.title || 'Kaptaan Timer', {
            body: payload.notification.body,
            icon: '/icon.png'
          });
        }
      });
      return token;
    } else {
      console.warn('Notification permission denied by user.');
    }
  } catch (err) {
    console.error('FCM permission/token error:', err);
  }
  return null;
}
