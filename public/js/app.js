import {
  parseFirebaseSnippet,
  saveCustomFirebaseConfig,
  resolveActiveFirebaseConfig,
  initFirebase,
  watchAuth,
  signInWithGoogle,
  signOutUser,
  subscribeToUserTasks,
  saveExtractedTasks,
  toggleTaskDone,
  updateTaskFields,
  deleteTaskById,
  requestFCMToken,
} from './firebase.js';
import { VoiceRecorder } from './voice.js';

// State
const state = {
  user: null,
  pktToday: '',
  pktWeekday: '',
  tasks: [],
  activeTab: 'home', // 'home' | 'chat' | 'tasks'
  taskFilter: 'all', // 'all' | 'pending' | 'done'
  unsubscribeTasks: null,
  recordingSeconds: 0,
  recordingInterval: null,
  isProcessingVoice: false,
  vapidKey: '',
  fcmToken: null,
  pendingConflict: null, // { message, proposedTasks, originalTasks }
  hasCheckedMissedTasks: false,
  timerHandles: new Map(),
  notificationRegistration: null,
  authRestoreTimer: null,
  activeTimerAlertId: '',
  pendingTimerDoneId: new URLSearchParams(window.location.search).get('timerDone') || '',
};

const recorder = new VoiceRecorder();

// DOM Elements
const el = {
  splash: document.getElementById('splash-screen'),
  authScreen: document.getElementById('auth-screen'),
  mainScreen: document.getElementById('main-screen'),
  setupBox: document.getElementById('firebase-setup-box'),
  configInput: document.getElementById('firebase-config-input'),
  saveConfigBtn: document.getElementById('save-firebase-config-btn'),
  googleSigninBtn: document.getElementById('google-signin-btn'),
  googleSigninLabel: document.getElementById('google-signin-label'),
  googleSigninSpinner: document.getElementById('google-signin-spinner'),
  splashSubtitle: document.getElementById('splash-subtitle'),
  authError: document.getElementById('auth-error'),

  pktDateLabel: document.getElementById('pkt-date-label'),
  userAvatar: document.getElementById('user-avatar'),
  signoutBtn: document.getElementById('signout-btn'),
  micGreeting: document.getElementById('mic-greeting'),

  homeView: document.getElementById('home-view'),
  chatView: document.getElementById('chat-view'),
  tasksView: document.getElementById('tasks-view'),

  chatForm: document.getElementById('chat-form'),
  chatInput: document.getElementById('chat-input'),
  chatMessages: document.getElementById('chat-messages'),
  chatSuggestions: document.querySelector('.chat-suggestions'),
  enableNotificationsBtn: document.getElementById('enable-notifications-btn'),
  notificationStatus: document.getElementById('notification-status'),
  timerAlert: document.getElementById('timer-alert'),
  timerAlertTask: document.getElementById('timer-alert-task'),
  timerAlertStopBtn: document.getElementById('timer-alert-stop'),
  timerAlertDismissBtn: document.getElementById('timer-alert-dismiss'),

  micWrapper: document.querySelector('.mic-wrapper'),
  micBtn: document.getElementById('mic-btn'),
  micIconIdle: document.getElementById('mic-icon-idle'),
  micIconStop: document.getElementById('mic-icon-stop'),
  micSpinner: document.getElementById('mic-spinner'),
  micStatus: document.getElementById('mic-status'),
  micTimer: document.getElementById('mic-timer'),

  quickTextForm: document.getElementById('quick-text-form'),
  quickTextInput: document.getElementById('quick-text-input'),
  quickTextSubmit: document.getElementById('quick-text-submit'),

  confirmationCard: document.getElementById('confirmation-card'),
  confirmationBadge: document.getElementById('confirmation-badge'),
  dismissConfirmationBtn: document.getElementById('dismiss-confirmation-btn'),
  confirmationMsg: document.getElementById('confirmation-msg'),
  confirmationTranscript: document.getElementById('confirmation-transcript'),
  confirmationTasks: document.getElementById('confirmation-tasks'),
  conflictActions: document.getElementById('conflict-actions'),
  conflictConfirmBtn: document.getElementById('conflict-confirm-btn'),
  conflictCancelBtn: document.getElementById('conflict-cancel-btn'),
  voiceError: document.getElementById('voice-error'),

  todayCountBadge: document.getElementById('today-count-badge'),
  todayTasksList: document.getElementById('today-tasks-list'),
  seeAllTasksLink: document.getElementById('see-all-tasks-link'),

  allTasksList: document.getElementById('all-tasks-list'),
  filterChips: document.querySelectorAll('.filter-chip'),
  navTabs: document.querySelectorAll('.nav-tab'),
  navPendingBadge: document.getElementById('nav-pending-badge'),

  editModal: document.getElementById('edit-modal'),
  closeEditModalBtn: document.getElementById('close-edit-modal-btn'),
  cancelEditBtn: document.getElementById('cancel-edit-btn'),
  editTaskForm: document.getElementById('edit-task-form'),
  editTaskId: document.getElementById('edit-task-id'),
  editTaskTitle: document.getElementById('edit-task-title'),
  editTaskDate: document.getElementById('edit-task-date'),
  editTaskTime: document.getElementById('edit-task-time'),
  editTaskType: document.getElementById('edit-task-type'),

  missedModal: document.getElementById('missed-modal'),
  closeMissedModalBtn: document.getElementById('close-missed-modal-btn'),
  dismissMissedBtn: document.getElementById('dismiss-missed-btn'),
  missedTasksList: document.getElementById('missed-tasks-list'),
};

// Formatting helpers
const TYPE_ICONS = {
  study: '📚 Study',
  assignment: '📝 Assignment',
  exam: '🎯 Exam',
  class: '🏫 Class',
  reminder: '⏰ Reminder',
  personal: '🏠 Personal',
};

function hasUrduScript(str) {
  return /[\u0600-\u06FF]/.test(str || '');
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatTime12h(time24) {
  if (!time24 || !time24.includes(':')) return '';
  const [hStr, mStr] = time24.split(':');
  const h = Number(hStr);
  if (Number.isNaN(h)) return time24;
  const period = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 || 12;
  return `${h12}:${mStr} ${period}`;
}

function computeClientPKTToday() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Karachi',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const y = parts.find((p) => p.type === 'year').value;
  const m = parts.find((p) => p.type === 'month').value;
  const d = parts.find((p) => p.type === 'day').value;
  return `${y}-${m}-${d}`;
}

function addDaysISO(isoDate, deltaDays) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 7, 0, 0) + deltaDays * 86400000);
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

function formatDateHeading(dateISO) {
  const today = state.pktToday || computeClientPKTToday();
  if (!dateISO) return 'No date';
  if (dateISO === today) return `Today (${dateISO})`;
  if (dateISO === addDaysISO(today, 1)) return `Tomorrow (${dateISO})`;
  if (dateISO === addDaysISO(today, 2)) return `Day after tomorrow (${dateISO})`;

  const [y, m, d] = dateISO.split('-').map(Number);
  if (!y || !m || !d) return dateISO;
  const dt = new Date(Date.UTC(y, m - 1, d, 7, 0, 0));
  const formatted = new Intl.DateTimeFormat('en-PK', {
    timeZone: 'Asia/Karachi',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  }).format(dt);
  return dateISO < today ? `${formatted} • Past` : formatted;
}

function showAuthError(msg) {
  if (!msg) {
    el.authError.classList.add('hidden');
    el.authError.textContent = '';
    return;
  }
  el.authError.textContent = msg;
  el.authError.classList.remove('hidden');
}

function showVoiceError(msg) {
  if (!msg) {
    el.voiceError.classList.add('hidden');
    el.voiceError.textContent = '';
    return;
  }
  el.voiceError.textContent = msg;
  el.voiceError.classList.remove('hidden');
}

function showInAppTimerAlert(task) {
  state.activeTimerAlertId = task.id;
  el.timerAlertTask.textContent = task.title || 'Tumhara reminder';
  el.timerAlert.classList.remove('hidden');
}

function hideInAppTimerAlert() {
  el.timerAlert.classList.add('hidden');
  state.activeTimerAlertId = '';
}

async function markTimerTaskDone(taskId) {
  if (!state.user || !taskId) return;
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task) return;
  try {
    if (!task.done) await toggleTaskDone(state.user.uid, taskId, true);
    hideInAppTimerAlert();
    if ('serviceWorker' in navigator) {
      const registration = await navigator.serviceWorker.getRegistration();
      if (registration) {
        const notifications = await registration.getNotifications({ tag: `kaptaan-timer-${taskId}` });
        notifications.forEach((notification) => notification.close());
      }
    }
  } catch (error) {
    showVoiceError(`Reminder complete nahi ho saka: ${error?.message || 'Dobara try karein.'}`);
  }
}

async function applyPendingTimerDone(tasks = state.tasks) {
  const taskId = state.pendingTimerDoneId;
  if (!taskId || !state.user) return;
  const task = tasks.find((item) => item.id === taskId);
  if (!task) return;
  state.pendingTimerDoneId = '';
  const url = new URL(window.location.href);
  url.searchParams.delete('timerDone');
  window.history.replaceState({}, '', url);
  if (!task.done) await markTimerTaskDone(taskId);
}

function timerNoticeKey(taskId) {
  return `kaptaan-timer-fired:${state.user?.uid || 'guest'}:${taskId}`;
}

async function registerTimerServiceWorker() {
  if (!('serviceWorker' in navigator)) return null;
  try {
    const workerUrl = state.vapidKey ? '/firebase-messaging-sw.js' : '/sw.js';
    state.notificationRegistration = await navigator.serviceWorker.register(workerUrl);
    return await navigator.serviceWorker.ready;
  } catch (error) {
    console.warn('[Timer] Service worker registration failed:', error);
    return null;
  }
}

function updateNotificationControls() {
  if (!('Notification' in window)) {
    el.enableNotificationsBtn?.classList.add('hidden');
    if (el.notificationStatus) el.notificationStatus.textContent = 'Is browser mein notifications supported nahi hain.';
    return;
  }
  if (Notification.permission === 'granted') {
    if (el.notificationStatus) el.notificationStatus.textContent = 'Timer alerts on hain. Countdown ke dauran Kaptaan khula rakhein.';
    if (el.enableNotificationsBtn) {
      el.enableNotificationsBtn.textContent = '✓ Timer alerts on';
      el.enableNotificationsBtn.disabled = true;
    }
  } else if (Notification.permission === 'denied') {
    if (el.notificationStatus) el.notificationStatus.textContent = 'Browser settings mein Kaptaan notifications allow karein.';
    if (el.enableNotificationsBtn) {
      el.enableNotificationsBtn.textContent = '🔔 Allow in browser settings';
      el.enableNotificationsBtn.disabled = true;
    }
  }
}

async function enableTimerNotifications() {
  if (!('Notification' in window)) {
    updateNotificationControls();
    return;
  }
  try {
    const permission = Notification.permission === 'default'
      ? await Notification.requestPermission()
      : Notification.permission;
    if (permission === 'granted') {
      await registerTimerServiceWorker();
      el.notificationStatus.textContent = 'Timer alerts on hain. Countdown ke dauran Kaptaan khula rakhein.';
      syncTimerNotifications(state.tasks);
    }
    updateNotificationControls();
  } catch (error) {
    console.warn('[Timer] Notification permission error:', error);
    if (el.notificationStatus) el.notificationStatus.textContent = 'Notifications on nahi ho sakin. Browser settings check karein.';
  }
}

async function fireTimerNotification(task) {
  const key = timerNoticeKey(task.id);
  if (localStorage.getItem(key) || task.done) return;
  localStorage.setItem(key, '1');
  showInAppTimerAlert(task);
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  const body = /pani|water/i.test(task.title || '')
    ? 'Pani ka time!'
    : `${task.title || 'Tumhara reminder'} ka time!`;
  const options = {
    body,
    icon: '/icon.svg',
    badge: '/icon.svg',
    tag: `kaptaan-timer-${task.id}`,
    vibrate: [250, 120, 250],
    data: { taskId: task.id },
    actions: [{ action: 'done', title: 'Stop & done' }],
  };
  try {
    const registration = await registerTimerServiceWorker();
    if (registration) await registration.showNotification('Kaptaan Timer ⏰', options);
    else {
      const { actions, ...basicOptions } = options;
      new Notification('Kaptaan Timer ⏰', basicOptions);
    }
  } catch (error) {
    console.warn('[Timer] Could not display notification:', error);
  }
}

function syncTimerNotifications(tasks) {
  const activeTasksById = new Map((tasks || [])
    .filter((task) => task.isTimer && task.timerDueAt && !task.done)
    .map((task) => [`${state.user?.uid || 'guest'}:${task.id}`, task]));
  for (const [key, timer] of state.timerHandles) {
    const currentTask = activeTasksById.get(key);
    if (!currentTask || currentTask.timerDueAt !== timer.dueAt) {
      clearTimeout(timer.handle);
      state.timerHandles.delete(key);
    }
  }
  (tasks || []).forEach((task) => {
    if (!task.isTimer || !task.timerDueAt || task.done || localStorage.getItem(timerNoticeKey(task.id))) return;
    const key = `${state.user?.uid || 'guest'}:${task.id}`;
    if (state.timerHandles.has(key)) return;
    const dueAt = Date.parse(task.timerDueAt);
    if (!Number.isFinite(dueAt)) return;
    const remaining = dueAt - Date.now();
    if (remaining < -30 * 60_000) {
      localStorage.setItem(timerNoticeKey(task.id), '1');
      return;
    }
    const scheduleNext = (waitMs) => {
      const nextWait = Math.min(Math.max(0, waitMs), 2_000_000_000);
      const handle = setTimeout(() => {
        state.timerHandles.delete(key);
        const left = dueAt - Date.now();
        if (left > 1000) {
          scheduleNext(left);
        } else {
          fireTimerNotification(task);
        }
      }, nextWait);
      state.timerHandles.set(key, { handle, dueAt: task.timerDueAt });
    };
    scheduleNext(remaining);
  });
}

// Screen & Tab Switching
function showScreen(name) {
  el.splash.classList.toggle('hidden', name !== 'splash');
  el.authScreen.classList.toggle('hidden', name !== 'auth');
  el.mainScreen.classList.toggle('hidden', name !== 'main');
}

function setSignInLoading(loading) {
  el.googleSigninBtn.disabled = loading;
  el.googleSigninSpinner.classList.toggle('hidden', !loading);
  el.googleSigninLabel.textContent = loading ? 'Signing you in…' : 'Continue with Google';
}

function switchTab(tabName) {
  state.activeTab = tabName;
  el.homeView.classList.toggle('hidden', tabName !== 'home');
  el.chatView.classList.toggle('hidden', tabName !== 'chat');
  el.tasksView.classList.toggle('hidden', tabName !== 'tasks');
  el.navTabs.forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });
}

// Rendering Task Cards
function renderTaskCardHTML(task, showActions = true) {
  const titleClass = hasUrduScript(task.title) ? 'task-title urdu-script' : 'task-title';
  const typeKey = TYPE_ICONS[task.type] ? task.type : 'personal';
  const typeLabel = TYPE_ICONS[typeKey];
  const timeText = formatTime12h(task.time);

  return `
    <article class="task-card ${task.done ? 'done' : ''}" data-task-id="${escapeHtml(task.id)}">
      <button
        type="button"
        class="task-check-btn"
        data-action="toggle"
        data-id="${escapeHtml(task.id)}"
        aria-label="${task.done ? 'Mark incomplete' : 'Mark done'}"
      >
        <span class="check-box-visual">
          ${
            task.done
              ? '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>'
              : ''
          }
        </span>
      </button>

      <div class="task-body">
        <h3 class="${titleClass}" dir="auto">${escapeHtml(task.title)}</h3>
        <div class="task-meta-row">
          <span class="type-badge type-${escapeHtml(typeKey)}">${escapeHtml(typeLabel)}</span>
          ${task.isTimer && Number(task.timerMinutes) > 0 && !task.time ? `<span class="timer-duration">⏳ ${escapeHtml(task.timerMinutes)} min timer</span>` : ''}
          ${timeText ? `<span>🕒 ${escapeHtml(timeText)}</span>` : ''}
          ${showActions && task.date ? `<span>📅 ${escapeHtml(formatDateHeading(task.date))}</span>` : ''}
        </div>
      </div>

      ${
        showActions
          ? `
        <div class="task-actions">
          <button type="button" class="task-action-btn" data-action="edit" data-id="${escapeHtml(task.id)}" aria-label="Edit task" title="Edit">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
              <path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>
            </svg>
          </button>
          <button type="button" class="task-action-btn delete" data-action="delete" data-id="${escapeHtml(task.id)}" aria-label="Delete task" title="Delete">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
            </svg>
          </button>
        </div>
      `
          : ''
      }
    </article>
  `;
}

function renderAllViews() {
  const today = state.pktToday || computeClientPKTToday();

  // 1. Update Pending Badge on Nav
  const totalPending = state.tasks.filter((t) => !t.done).length;
  if (totalPending > 0) {
    el.navPendingBadge.textContent = String(totalPending);
    el.navPendingBadge.classList.remove('hidden');
  } else {
    el.navPendingBadge.classList.add('hidden');
  }

  // 2. Render Home -> "Aaj ke tasks" Preview
  const todayTasks = state.tasks.filter((t) => t.date === today);
  const todayRemaining = todayTasks.filter((t) => !t.done).length;
  el.todayCountBadge.textContent =
    todayTasks.length === 0
      ? '0'
      : todayRemaining === 0
        ? 'Sab Done!'
        : `${todayRemaining} baqi`;

  if (todayTasks.length === 0) {
    el.todayTasksList.innerHTML = `
      <div class="empty-state">
        <div class="empty-emoji">🌤️</div>
        <p class="empty-title">Aaj ke liye abhi koi task nahi</p>
        <p class="empty-sub">Upar mic daba kar bolein — maslan "Aaj shaam ko OS assignment karni hai"</p>
      </div>
    `;
  } else {
    el.todayTasksList.innerHTML = todayTasks.map((t) => renderTaskCardHTML(t, false)).join('');
  }

  // 3. Render All Tasks Screen
  let filtered = state.tasks;
  if (state.taskFilter === 'pending') {
    filtered = state.tasks.filter((t) => !t.done);
  } else if (state.taskFilter === 'done') {
    filtered = state.tasks.filter((t) => t.done);
  }

  if (filtered.length === 0) {
    el.allTasksList.innerHTML = `
      <div class="empty-state">
        <div class="empty-emoji">📋</div>
        <p class="empty-title">${
          state.taskFilter === 'done'
            ? 'Abhi koi completed task nahi'
            : state.taskFilter === 'pending'
              ? 'Koi pending task baqi nahi — shabash!'
              : 'Aap ki task list khali hai'
        }</p>
        <p class="empty-sub">Home screen par mic daba kar naya task bolein.</p>
      </div>
    `;
    return;
  }

  // Group by date for clean scanning
  const groups = new Map();
  for (const task of filtered) {
    const key = task.date || '';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(task);
  }

  const sectionsHtml = [];
  for (const [dateKey, groupTasks] of groups.entries()) {
    sectionsHtml.push(`
      <div class="date-group-heading">
        <span>${escapeHtml(formatDateHeading(dateKey))}</span>
        <span>${groupTasks.length}</span>
      </div>
      ${groupTasks.map((t) => renderTaskCardHTML(t, true)).join('')}
    `);
  }
  el.allTasksList.innerHTML = sectionsHtml.join('');
}

// Mic UI State Helpers
function setMicVisualState(mode) {
  // mode: 'idle' | 'recording' | 'processing'
  el.micWrapper.classList.toggle('recording', mode === 'recording');
  el.micBtn.classList.toggle('recording', mode === 'recording');
  el.micBtn.classList.toggle('processing', mode === 'processing');
  el.micBtn.disabled = mode === 'processing';

  el.micIconIdle.classList.toggle('hidden', mode !== 'idle');
  el.micIconStop.classList.toggle('hidden', mode !== 'recording');
  el.micSpinner.classList.toggle('hidden', mode !== 'processing');
  el.micTimer.classList.toggle('hidden', mode !== 'recording');

  if (mode === 'idle') {
    el.micStatus.textContent = 'Tap mic & speak in Urdu / English';
  } else if (mode === 'recording') {
    el.micStatus.textContent = 'Sun raha hoon... rukne ke liye dobara tap karein';
  } else if (mode === 'processing') {
    el.micStatus.textContent = 'Kaptaan samajh kar save kar raha hai...';
  }
}

function startRecordingTimer() {
  state.recordingSeconds = 0;
  el.micTimer.textContent = '00:00';
  clearInterval(state.recordingInterval);
  state.recordingInterval = setInterval(() => {
    state.recordingSeconds += 1;
    const mins = String(Math.floor(state.recordingSeconds / 60)).padStart(2, '0');
    const secs = String(state.recordingSeconds % 60).padStart(2, '0');
    el.micTimer.textContent = `${mins}:${secs}`;
    // Auto-stop at 55 seconds to keep voice note crisp & fast
    if (state.recordingSeconds >= 55 && recorder.isRecording) {
      handleMicTap();
    }
  }, 1000);
}

function stopRecordingTimer() {
  clearInterval(state.recordingInterval);
  state.recordingInterval = null;
}

// Send Voice or Quick Text to Server Gemini Flash -> Save to Firestore -> Show Confirmation
async function processAndSaveInput({ audioBase64 = '', mimeType = '', text = '' }) {
  if (!state.user) return;
  showVoiceError('');
  state.isProcessingVoice = true;
  setMicVisualState('processing');

  try {
    const res = await fetch('/api/voice-task', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ audioBase64, mimeType, text, fcmToken: state.fcmToken, existingTasks: state.tasks }),
    });

    const data = await res.json();
    if (!res.ok) {
      throw new Error(data?.error || 'Gemini se response nahi mila.');
    }

    if (data.pktToday) {
      state.pktToday = data.pktToday;
    }

    if (!data.understood || !Array.isArray(data.tasks) || data.tasks.length === 0) {
      showVoiceError(
        data.confirmationMessage ||
          'Koi clear task samajh nahi aaya — maslan bolein: "Kal subah 9 baje quiz hai".'
      );
      return;
    }

    if (data.conflict && data.conflict.hasConflict) {
      // Show conflict UI, do NOT save yet
      state.pendingConflict = {
        proposedTasks: data.conflict.proposedTasks || data.tasks,
        transcript: data.transcript || text
      };
      el.confirmationBadge.textContent = '⚠️ Time Clash Detected';
      el.confirmationBadge.style.color = 'var(--accent)';
      el.confirmationMsg.textContent = data.conflict.message;
      el.conflictActions.classList.remove('hidden');
      el.dismissConfirmationBtn.classList.add('hidden');
    } else {
      // Save directly
      await completeTaskSave(data.tasks, data.transcript || text, data.confirmationMessage);
    }

    if (data.transcript) {
      el.confirmationTranscript.textContent = `🎙️ "${data.transcript}"`;
      el.confirmationTranscript.classList.remove('hidden');
    } else {
      el.confirmationTranscript.classList.add('hidden');
    }
    
    el.confirmationCard.classList.remove('hidden');

  } catch (err) {
    console.error('[Process Voice Task Error]:', err);
    showVoiceError(err?.message || 'Task save karne mein masla aaya.');
  } finally {
    state.isProcessingVoice = false;
    setMicVisualState('idle');
  }
}

async function completeTaskSave(tasksToSave, transcript, confirmMsg) {
  const savedTasks = await saveExtractedTasks(
    state.user.uid,
    tasksToSave,
    transcript
  );

  el.confirmationBadge.textContent = '✨ Saved by Kaptaan';
  el.confirmationBadge.style.color = '#065f46';
  el.confirmationMsg.textContent = confirmMsg || `${savedTasks.length} task save ho gaya!`;
  el.conflictActions.classList.add('hidden');
  el.dismissConfirmationBtn.classList.remove('hidden');

  el.confirmationTasks.innerHTML = savedTasks
    .map((t) => {
      const timeFormatted = formatTime12h(t.time);
      return `
        <div class="saved-mini-item">
          <span class="saved-mini-title" dir="auto">${escapeHtml(t.title)}</span>
          <span class="saved-mini-meta">${escapeHtml(formatDateHeading(t.date))}${timeFormatted ? ` • ${escapeHtml(timeFormatted)}` : ''}${t.isTimer ? ` • ${t.timerMinutes} min timer` : ''}</span>
        </div>
      `;
    })
    .join('');
  syncTimerNotifications([...state.tasks, ...savedTasks]);
  if (savedTasks.some((task) => task.isTimer) && 'Notification' in window && Notification.permission !== 'granted') {
    el.notificationStatus.textContent = 'Timer save ho gaya. Ring/alert ke liye “Turn on timer alerts” tap karein.';
  }
}

async function handleMicTap() {
  if (state.isProcessingVoice) return;
  showVoiceError('');

  if (!recorder.isRecording) {
    try {
      await recorder.start();
      setMicVisualState('recording');
      startRecordingTimer();
    } catch (err) {
      showVoiceError(
        err?.name === 'NotAllowedError'
          ? 'Microphone permission block hai — browser address bar se Mic Allow karein.'
          : err?.message || 'Microphone on nahi ho saka.'
      );
      setMicVisualState('idle');
    }
  } else {
    stopRecordingTimer();
    try {
      const { audioBase64, mimeType } = await recorder.stop();
      await processAndSaveInput({ audioBase64, mimeType });
    } catch (err) {
      setMicVisualState('idle');
      showVoiceError(err?.message || 'Recording mukammal nahi ho saki.');
    }
  }
}

// Edit Modal Handlers
function openEditModal(task) {
  el.editTaskId.value = task.id;
  el.editTaskTitle.value = task.title || '';
  el.editTaskDate.value = task.date || state.pktToday || computeClientPKTToday();
  el.editTaskTime.value = task.time || '';
  el.editTaskType.value = TYPE_ICONS[task.type] ? task.type : 'personal';
  el.editModal.classList.remove('hidden');
  el.editTaskTitle.focus();
}

function closeEditModal() {
  el.editModal.classList.add('hidden');
}

// Missed Tasks Checker
function checkMissedTasks() {
  if (state.hasCheckedMissedTasks || !state.pktToday) return;
  state.hasCheckedMissedTasks = true;

  const missed = state.tasks.filter(t => !t.done && t.date && t.date < state.pktToday);
  if (missed.length > 0) {
    el.missedTasksList.innerHTML = missed.map(t => `
      <div class="task-card" style="flex-direction:column; padding:10px;">
        <div class="task-title" style="margin-bottom:8px;">${escapeHtml(t.title)} <span style="font-size:0.75rem;color:var(--danger)">(${escapeHtml(formatDateHeading(t.date))})</span></div>
        <div class="missed-task-actions">
          <button type="button" class="missed-action-btn" data-action="missed-today" data-id="${escapeHtml(t.id)}">Aaj karunga</button>
          <button type="button" class="missed-action-btn" data-action="missed-tomorrow" data-id="${escapeHtml(t.id)}">Kal</button>
          <button type="button" class="missed-action-btn" data-action="missed-done" data-id="${escapeHtml(t.id)}">Done ho gaya</button>
        </div>
      </div>
    `).join('');
    el.missedModal.classList.remove('hidden');
  }
}

function appendChatMessage(role, text, { loading = false, error = false } = {}) {
  const row = document.createElement('div');
  row.className = `chat-message ${role}`;
  const avatar = role === 'bot' ? document.createElement('span') : document.createElement('img');
  avatar.className = role === 'bot' ? 'chat-avatar bot-avatar' : 'chat-avatar user-chat-avatar';
  if (role === 'bot') {
    avatar.textContent = '🤖';
    avatar.setAttribute('aria-hidden', 'true');
  } else if (state.user?.photoURL) {
    avatar.src = state.user.photoURL;
    avatar.alt = state.user.displayName || 'Your profile';
    avatar.referrerPolicy = 'no-referrer';
  } else {
    const fallback = document.createElement('span');
    fallback.className = 'chat-avatar user-chat-fallback';
    fallback.textContent = (state.user?.displayName || 'Y').trim().charAt(0).toUpperCase();
    fallback.setAttribute('aria-label', 'Your profile');
    row.appendChild(fallback);
  }

  const bubble = document.createElement('div');
  bubble.className = `chat-bubble ${role}${loading ? ' loading-bubble' : ''}${error ? ' error-bubble' : ''}`;
  bubble.dir = 'auto';
  if (loading) {
    bubble.textContent = 'Ruko, tumhare tasks jama kar raha hoon';
    const dots = document.createElement('span');
    dots.className = 'typing-dots';
    dots.setAttribute('aria-hidden', 'true');
    dots.innerHTML = '<i></i><i></i><i></i>';
    bubble.appendChild(dots);
  } else {
    bubble.textContent = text;
  }
  if (role === 'bot') row.append(avatar, bubble);
  else {
    if (avatar instanceof HTMLImageElement) row.appendChild(avatar);
    row.appendChild(bubble);
  }
  el.chatMessages.appendChild(row);
  el.chatMessages.scrollTop = el.chatMessages.scrollHeight;
  return row;
}

// Send Chat Message
async function handleChatSubmit(e) {
  e.preventDefault();
  const text = el.chatInput.value.trim();
  if (!text) return;

  el.chatInput.value = '';
  
  appendChatMessage('user', text);
  const loadingRow = appendChatMessage('bot', '', { loading: true });

  try {
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, tasks: state.tasks }),
    });

    const data = await res.json();
    loadingRow.remove();

    if (!res.ok) throw new Error(data.error || 'Chat fail.');
    appendChatMessage('bot', data.reply || 'Tumhara schedule abhi nahi mil saka.');
  } catch (err) {
    loadingRow.remove();
    appendChatMessage('bot', err.message || 'Kaptaan abhi jawab nahi de saka. Dobara try karein.', { error: true });
  }
}

// Delegated Task Actions (Toggle Done, Edit, Delete)
async function handleTaskListClick(event) {
  const btn = event.target.closest('[data-action]');
  if (!btn || !state.user) return;

  const action = btn.dataset.action;
  const taskId = btn.dataset.id;
  const task = state.tasks.find((t) => t.id === taskId);
  if (!task) return;

  try {
    if (action === 'toggle') {
      await toggleTaskDone(state.user.uid, taskId, !task.done);
    } else if (action === 'edit') {
      openEditModal(task);
    } else if (action === 'delete') {
      const ok = window.confirm(`"${task.title}" ko delete kar dein?`);
      if (ok) {
        await deleteTaskById(state.user.uid, taskId);
      }
    } else if (action === 'missed-today') {
      await updateTaskFields(state.user.uid, taskId, { date: state.pktToday });
      btn.closest('.task-card').style.display = 'none';
    } else if (action === 'missed-tomorrow') {
      await updateTaskFields(state.user.uid, taskId, { date: addDaysISO(state.pktToday, 1) });
      btn.closest('.task-card').style.display = 'none';
    } else if (action === 'missed-done') {
      await toggleTaskDone(state.user.uid, taskId, true);
      btn.closest('.task-card').style.display = 'none';
    }
  } catch (err) {
    showVoiceError(`Firestore update error: ${err?.message || 'Dobara try karein.'}`);
  }
}

// Bind Static Event Listeners
function bindEvents(serverFirebaseDefaults) {
  // Save Firebase Web Config from setup card if needed
  el.saveConfigBtn.addEventListener('click', () => {
    showAuthError('');
    const parsed = parseFirebaseSnippet(el.configInput.value, serverFirebaseDefaults);
    if (!parsed) {
      showAuthError(
        'Valid Firebase apiKey ("AIza...") nahi mili. Firebase Console -> Project Settings -> Web app se firebaseConfig copy kar ke paste karein.'
      );
      return;
    }
    saveCustomFirebaseConfig(parsed);
    window.location.reload();
  });

  // Google Sign-In
  el.googleSigninBtn.addEventListener('click', async () => {
    showAuthError('');
    setSignInLoading(true);
    el.splashSubtitle.textContent = 'Google account verify kar rahe hain…';
    showScreen('splash');
    try {
      await signInWithGoogle();
    } catch (err) {
      console.error('[Google Sign-In Error]:', err);
      localStorage.removeItem('kaptaan_auth_redirect_pending_v1');
      setSignInLoading(false);
      showScreen('auth');
      if (err?.code === 'auth/popup-closed-by-user') return;
      if (err?.code === 'auth/unauthorized-domain') {
        showAuthError(
          `Firebase Auth mein "${window.location.hostname}" domain authorized nahi hai. Firebase Console -> Authentication -> Settings -> Authorized domains mein add karein.`
        );
        return;
      }
      showAuthError(err?.message || 'Google Sign-In mein masla aaya.');
    }
  });

  // Sign Out
  el.signoutBtn.addEventListener('click', async () => {
    recorder.cancel();
    stopRecordingTimer();
    await signOutUser();
  });

  // Mic Tap
  el.micBtn.addEventListener('click', handleMicTap);

  // Quick Text Form Fallback
  el.quickTextForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = el.quickTextInput.value.trim();
    if (!text || state.isProcessingVoice) return;
    el.quickTextInput.value = '';
    await processAndSaveInput({ text });
  });

  // Confirmation Dismiss
  el.dismissConfirmationBtn.addEventListener('click', () => {
    el.confirmationCard.classList.add('hidden');
  });

  // Navigation
  el.seeAllTasksLink.addEventListener('click', () => switchTab('tasks'));
  el.navTabs.forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  // Conflict actions
  el.conflictCancelBtn.addEventListener('click', () => {
    state.pendingConflict = null;
    el.confirmationCard.classList.add('hidden');
  });
  el.conflictConfirmBtn.addEventListener('click', async () => {
    if (state.pendingConflict) {
      await completeTaskSave(state.pendingConflict.proposedTasks, state.pendingConflict.transcript, 'Done! Rescheduled & saved.');
      state.pendingConflict = null;
    }
  });

  // Chat Form
  el.chatForm.addEventListener('submit', handleChatSubmit);
  el.chatSuggestions?.addEventListener('click', (event) => {
    const button = event.target.closest('[data-chat-prompt]');
    if (!button) return;
    el.chatInput.value = button.dataset.chatPrompt;
    el.chatForm.requestSubmit();
  });
  el.enableNotificationsBtn?.addEventListener('click', enableTimerNotifications);
  el.timerAlertStopBtn.addEventListener('click', () => markTimerTaskDone(state.activeTimerAlertId));
  el.timerAlertDismissBtn.addEventListener('click', hideInAppTimerAlert);
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', (event) => {
      if (event.data?.type !== 'kaptaan-timer-done' || !event.data.taskId) return;
      state.pendingTimerDoneId = event.data.taskId;
      applyPendingTimerDone();
    });
  }
  updateNotificationControls();

  // Filter Chips
  el.filterChips.forEach((chip) => {
    chip.addEventListener('click', () => {
      state.taskFilter = chip.dataset.filter;
      el.filterChips.forEach((c) => c.classList.toggle('active', c === chip));
      renderAllViews();
    });
  });

  // Task Lists Event Delegation
  el.todayTasksList.addEventListener('click', handleTaskListClick);
  el.allTasksList.addEventListener('click', handleTaskListClick);
  el.missedTasksList.addEventListener('click', handleTaskListClick);

  // Missed tasks modal
  el.closeMissedModalBtn.addEventListener('click', () => el.missedModal.classList.add('hidden'));
  el.dismissMissedBtn.addEventListener('click', () => el.missedModal.classList.add('hidden'));

  // Edit Modal
  el.closeEditModalBtn.addEventListener('click', closeEditModal);
  el.cancelEditBtn.addEventListener('click', closeEditModal);
  el.editModal.addEventListener('click', (e) => {
    if (e.target === el.editModal) closeEditModal();
  });

  el.editTaskForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.user) return;
    const taskId = el.editTaskId.value;
    const title = el.editTaskTitle.value.trim();
    const date = el.editTaskDate.value;
    const time = el.editTaskTime.value;
    const type = el.editTaskType.value;
    const task = state.tasks.find((item) => item.id === taskId);

    if (!title || !date) return;
    try {
      const updates = { title, date, time, type };
      if (task?.isTimer && (task.date !== date || task.time !== time)) {
        updates.timerDueAt = time
          ? new Date(`${date}T${time}:00+05:00`).toISOString()
          : new Date(Date.now() + Math.max(1, Number(task.timerMinutes) || 1) * 60_000).toISOString();
        localStorage.removeItem(timerNoticeKey(taskId));
      }
      await updateTaskFields(state.user.uid, taskId, updates);
      closeEditModal();
    } catch (err) {
      showVoiceError(`Task update nahi ho saka: ${err?.message || ''}`);
    }
  });
}

// Bootstrap Application
async function bootstrap() {
  try {
    const cfgRes = await fetch('/api/client-config', {
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    });
    if (!cfgRes.ok) {
      throw new Error(`Backend config request failed (${cfgRes.status}). Vercel API route check karein.`);
    }
    if (!(cfgRes.headers.get('content-type') || '').includes('application/json')) {
      throw new Error('Backend se JSON config nahi mili. Vercel API routes check karein.');
    }
    const serverData = await cfgRes.json();

    state.pktToday = serverData.pktToday || computeClientPKTToday();
    state.pktWeekday = serverData.pktWeekday || '';
    el.pktDateLabel.textContent = `${state.pktWeekday ? state.pktWeekday.split(' ')[0] + ' • ' : ''}${state.pktToday}`;

    const serverFirebaseDefaults = serverData.firebaseConfig || {};
    state.vapidKey = serverFirebaseDefaults.vapidKey || '';
    bindEvents(serverFirebaseDefaults);

    const { config, source } = resolveActiveFirebaseConfig(serverFirebaseDefaults);

    if (source === 'missing') {
      // Show Sign-In screen with inline 1-step Firebase Web Config paste helper
      el.setupBox.classList.remove('hidden');
      el.googleSigninBtn.disabled = true;
      el.googleSigninBtn.style.opacity = '0.5';
      showScreen('auth');
      return;
    }

    const fb = initFirebase(config);
    if (!fb.ready) {
      el.setupBox.classList.remove('hidden');
      showScreen('auth');
      return;
    }

    watchAuth(async (user) => {
      state.user = user || null;

      if (state.unsubscribeTasks) {
        state.unsubscribeTasks();
        state.unsubscribeTasks = null;
      }

      if (!user) {
        state.tasks = [];
        if (localStorage.getItem('kaptaan_auth_redirect_pending_v1') === '1') {
          el.splashSubtitle.textContent = 'Bas, Google sign-in mukammal kar rahe hain…';
          showScreen('splash');
          if (!state.authRestoreTimer) {
            state.authRestoreTimer = setTimeout(() => {
              state.authRestoreTimer = null;
              if (!state.user) {
                localStorage.removeItem('kaptaan_auth_redirect_pending_v1');
                setSignInLoading(false);
                showScreen('auth');
              }
            }, 15000);
          }
          return;
        }
        if (state.authRestoreTimer) {
          clearTimeout(state.authRestoreTimer);
          state.authRestoreTimer = null;
        }
        setSignInLoading(false);
        showScreen('auth');
        return;
      }

      localStorage.removeItem('kaptaan_auth_redirect_pending_v1');
      if (state.authRestoreTimer) {
        clearTimeout(state.authRestoreTimer);
        state.authRestoreTimer = null;
      }
      setSignInLoading(false);

      // Initialize FCM and request token
      if (state.vapidKey) {
        state.fcmToken = await requestFCMToken(state.vapidKey);
      }
      if ('Notification' in window && Notification.permission === 'granted') {
        await registerTimerServiceWorker();
      }

      // Update user greeting & avatar
      const firstName = (user.displayName || '').split(' ')[0] || 'Dost';
      el.micGreeting.textContent = `Assalam-o-Alaikum, ${firstName}! Bol kar task add karein`;

      if (user.photoURL) {
        el.userAvatar.src = user.photoURL;
        el.userAvatar.classList.remove('hidden');
      } else {
        el.userAvatar.classList.add('hidden');
      }

      showScreen('main');
      renderAllViews();

      // Subscribe to real-time Firestore tasks
      state.unsubscribeTasks = subscribeToUserTasks(
        user.uid,
        (items) => {
          state.tasks = items;
          syncTimerNotifications(items);
          renderAllViews();
          checkMissedTasks();
          applyPendingTimerDone(items);
        },
        (err) => {
          showVoiceError(
            `Firestore read error (${err?.code || 'unknown'}): Check Firestore Rules for project kaptaan-516512.`
          );
        }
      );
    });
  } catch (err) {
    console.error('[Bootstrap Error]:', err);
    showAuthError(err?.message || 'App load karne mein masla aaya — page refresh karein.');
    showScreen('auth');
  }
}

bootstrap();
