# Kaptaan (کپتان) — Voice-First AI Time-Management Agent for Pakistani Students

**Kaptaan** is a mobile-first, bilingual (Urdu / Roman Urdu / English) voice-first AI productivity agent built for Pakistani university and college students.

Students speak naturally in mixed Roman Urdu & English (*"Kal subah 9 baje DBMS quiz hai"*, *"10 min baad pani peene ko bata dena"*, *"Aaj kya hai?"*) and Kaptaan understands Pakistan-local date/time expressions (`Asia/Karachi`), detects schedule clashes, saves tasks to Firestore, sends push timer notifications, and follows up on missed tasks.

---

## Core Features

1. **Google Sign-In (Firebase Auth):** Works with any Google/university email (no test-user limit).
2. **Voice-First Home Screen:** Center microphone button + `"Aaj ke tasks"` live preview + quick text fallback for quiet spaces like libraries.
3. **Urdu / Roman Urdu Date & Time Resolution (`Asia/Karachi`):** Resolves *"kal"*, *"parson"*, *"agle jume tak"*, *"is hafte ke aakhir tak"*, *"mahine ki 15 tareekh"*, *"subah 9 baje"*, *"shaam ko"* via server-side Gemini Flash (`server/dateContext.js` + `server/gemini.js`) with automatic Flash model fallback.
4. **Conflict Detection:** Checks existing Firestore tasks and asks before saving when a new task clashes within 1 hour, offering an alternative time slot.
5. **All Tasks Management:** Filter (`Sab` / `Baqi` / `Done`), check off, edit, or delete tasks grouped by date in real time.
6. **Agentic Chat (`"Aaj kya hai?"`):** Reads the user's Firestore tasks and responds in Roman Urdu/English text with today's plan and upcoming days.
7. **Smart Countdown Timers (FCM):** Extracts timer durations (e.g., `"10 min baad pani peene ko bata dena"`) and triggers Firebase Cloud Messaging web push notifications.
8. **Missed Tasks Follow-Up:** Automatically detects overdue pending tasks on app open and offers 1-tap rescheduling (*Aaj karunga*, *Kal*, *Done ho gaya*).

---

## Architecture & Security

- **Frontend:** Vanilla HTML5, CSS3 (mobile-first, RTL-friendly with `Noto Nastaliq Urdu` & `Plus Jakarta Sans`), modular ES JavaScript (`public/`).
- **Backend:** Zero-dependency Node.js 22 HTTP server + `firebase-admin` (`server/index.js`, `server/gemini.js`, `server/dateContext.js`).
- **Security:** `GEMINI_API_KEY` is stored exclusively in server-side environment variables and is never exposed to client code.
- **Hosting / Deployment:** Containerized for **Google Cloud Run** (`--min-instances 0`) with optional **Firebase Hosting** rewrite (`firebase.json`).

---

## Local Setup

1. Copy `.env.example` to `.env` and fill in your `GEMINI_API_KEY` and Firebase Web configuration (`FIREBASE_API_KEY`, `FIREBASE_MESSAGING_SENDER_ID`, `FIREBASE_APP_ID`, `FIREBASE_VAPID_KEY`).
2. Install dependencies and start the server:
   ```bash
   npm install
   npm run dev
   ```
3. Open `http://localhost:8080`.

---

## Cloud Run Deployment

```bash
gcloud run deploy kaptaan \
  --source . \
  --region asia-south1 \
  --allow-unauthenticated \
  --min-instances 0 \
  --port 8080
```

Set the environment variables listed in `.env.example` on the Cloud Run service.
