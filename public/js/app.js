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
  if (!dateISO) return 'Bina Tareekh (No Date)';
  if (dateISO === today) return `Aaj (${dateISO})`;
  if (dateISO === addDaysISO(today, 1)) return `Kal (${dateISO})`;
  if (dateISO === addDaysISO(today, 2)) return `Parson (${dateISO})`;

  const [y, m, d] = dateISO.split('-').map(Number);
  if (!y || !m || !d) return dateISO;
  const dt = new Date(Date.UTC(y, m - 1, d, 7, 0, 0));
  const formatted = new Intl.DateTimeFormat('en-PK', {
    timeZone: 'Asia/Karachi',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  }).format(dt);
  return dateISO < today ? `${formatted} • Guzra hua` : formatted;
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

// Screen & Tab Switching
function showScreen(name) {
  el.splash.classList.toggle('hidden', name !== 'splash');
  el.authScreen.classList.toggle('hidden', name !== 'auth');
  el.mainScreen.classList.toggle('hidden', name !== 'main');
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
          ${timeText ? `<span>🕒 ${escapeHtml(timeText)}</span>` : ''}
          ${showActions && task.date ? `<span>📅 ${escapeHtml(task.date)}</span>` : ''}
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
          <span class="saved-mini-meta">${escapeHtml(t.date)}${timeFormatted ? ` • ${escapeHtml(timeFormatted)}` : ''}</span>
        </div>
      `;
    })
    .join('');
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
        <div class="task-title" style="margin-bottom:8px;">${escapeHtml(t.title)} <span style="font-size:0.75rem;color:var(--danger)">(${escapeHtml(t.date)})</span></div>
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

// Send Chat Message
async function handleChatSubmit(e) {
  e.preventDefault();
  const text = el.chatInput.value.trim();
  if (!text) return;

  el.chatInput.value = '';
  
  // Add user bubble
  el.chatMessages.innerHTML += `
    <div class="chat-bubble user" dir="auto">${escapeHtml(text)}</div>
  `;
  el.chatMessages.scrollTop = el.chatMessages.scrollHeight;

  // Add temp loading bubble
  const loadingId = 'loading-' + Date.now();
  el.chatMessages.innerHTML += `
    <div id="${loadingId}" class="chat-bubble bot">Typing...</div>
  `;
  el.chatMessages.scrollTop = el.chatMessages.scrollHeight;

  try {
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, tasks: state.tasks }),
    });

    const data = await res.json();
    document.getElementById(loadingId).remove();

    if (!res.ok) throw new Error(data.error || 'Chat fail.');

    el.chatMessages.innerHTML += `
      <div class="chat-bubble bot" dir="auto">${escapeHtml(data.reply)}</div>
    `;
  } catch (err) {
    document.getElementById(loadingId).remove();
    el.chatMessages.innerHTML += `
      <div class="chat-bubble bot" style="color:red;" dir="auto">Error: ${escapeHtml(err.message)}</div>
    `;
  }
  el.chatMessages.scrollTop = el.chatMessages.scrollHeight;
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
    try {
      await signInWithGoogle();
    } catch (err) {
      console.error('[Google Sign-In Error]:', err);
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

    if (!title || !date) return;
    try {
      await updateTaskFields(state.user.uid, taskId, { title, date, time, type });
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
        showScreen('auth');
        return;
      }

      // Initialize FCM and request token
      if (state.vapidKey) {
        state.fcmToken = await requestFCMToken(state.vapidKey);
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
          renderAllViews();
          checkMissedTasks();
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
