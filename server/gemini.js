import { getPKTNowContext } from './dateContext.js';

const TASK_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    understood: {
      type: 'BOOLEAN',
      description:
        'True if at least one actionable task, class, exam, reminder, or event was heard/read; false if audio was silent/noise or unrelated.',
    },
    transcript: {
      type: 'STRING',
      description:
        'Clean transcription of what the user said (preserve Roman Urdu / English / Urdu script naturally).',
    },
    confirmationMessage: {
      type: 'STRING',
      description:
        'Short, warm confirmation in natural Pakistani student Roman Urdu/English mix (1 sentence, e.g., "Set hai! Kal subah 9:00 AM ka Calculus quiz save ho gaya."). If understood=false, politely ask them to speak again.',
    },
    conflict: {
      type: 'OBJECT',
      description: 'Check if the new tasks clash with existingTasks. If yes, suggest an alternative.',
      properties: {
        hasConflict: { type: 'BOOLEAN', description: 'True if there is a time clash with existing tasks.' },
        message: { type: 'STRING', description: 'e.g., "Is waqt pehle se DBMS class hai, subah 8 baje kar doon?"' },
        proposedTasks: {
          type: 'ARRAY',
          description: 'The extracted tasks with the suggested alternative time.',
          items: {
            type: 'OBJECT',
            properties: {
              title: { type: 'STRING' },
              date: { type: 'STRING' },
              time: { type: 'STRING' },
              type: { type: 'STRING' },
              isTimer: { type: 'BOOLEAN' },
              timerMinutes: { type: 'NUMBER' },
            }
          }
        }
      }
    },
    tasks: {
      type: 'ARRAY',
      description: 'Extracted structured tasks.',
      items: {
        type: 'OBJECT',
        properties: {
          title: {
            type: 'STRING',
            description:
              'Concise, clear task/event title (e.g., "Calculus Assignment Submit", "Ammi ko call karni hai", "Physics Quiz").',
          },
          date: {
            type: 'STRING',
            description: 'Resolved date in YYYY-MM-DD format in Asia/Karachi timezone.',
          },
          time: {
            type: 'STRING',
            description:
              'Resolved 24-hour time in HH:MM format (e.g., "09:00", "18:00", or "" if no time mentioned or implied).',
          },
          isTimer: {
            type: 'BOOLEAN',
            description: 'True if the user is asking to set a short-term countdown timer (e.g., "10 min baad batana", "5 minute ka timer").',
          },
          timerMinutes: {
            type: 'NUMBER',
            description: 'The number of minutes for the countdown timer, if isTimer is true. (e.g. 10)',
          },
          type: {
            type: 'STRING',
            enum: ['study', 'assignment', 'exam', 'class', 'personal', 'reminder'],
            description: 'Category of the task for a student.',
          },
        },
        required: ['title', 'date', 'time', 'type'],
      },
    },
  },
  required: ['understood', 'transcript', 'confirmationMessage', 'tasks'],
};

const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);

function parseGeminiJson(rawText) {
  const raw = String(rawText || '').replace(/^\uFEFF/, '').trim();
  const candidates = [raw];
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fenced?.[1]) candidates.unshift(fenced[1].trim());
  const firstBrace = raw.indexOf('{');
  const lastBrace = raw.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    candidates.push(raw.slice(firstBrace, lastBrace + 1));
  }

  let lastError;
  for (const candidate of [...new Set(candidates)]) {
    try {
      return JSON.parse(candidate);
    } catch (error) {
      lastError = error;
      // Gemini occasionally emits JavaScript-style unquoted keys or trailing commas.
      const repaired = candidate
        .replace(/([{,]\s*)([A-Za-z_$][\w$]*)(\s*:)/g, '$1"$2"$3')
        .replace(/,\s*([}\]])/g, '$1');
      if (repaired !== candidate) {
        try {
          return JSON.parse(repaired);
        } catch (repairError) {
          lastError = repairError;
        }
      }
    }
  }

  console.error('[Gemini] Could not parse task JSON:', lastError?.message, raw.slice(0, 500));
  throw new Error('AI ka jawab theek format mein nahi aaya. Dobara bol kar try karein.');
}

function buildEndpointUrl(apiKey, model) {
  return `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
}

async function callGeminiWithFallback(payload) {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is missing in server environment variables.');
  }

  const primary = (process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim();
  // Try the fast, cost-efficient stable model first, even if an older preview
  // model remains configured in the deployment environment.
  const candidates = [...new Set([
    'gemini-3.5-flash-lite',
    'gemini-3.5-flash',
    'gemini-flash-latest',
    primary,
  ])];

  let lastError = null;
  for (const model of candidates) {
    const url = buildEndpointUrl(apiKey, model);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(12000),
      });

      if (res.ok) {
        return await res.json();
      }

      const errBody = await res.text();
      lastError = new Error(`Gemini API HTTP ${res.status} (${model}): ${errBody.slice(0, 300)}`);

      if (!RETRYABLE_STATUS.has(res.status)) {
        throw lastError;
      }
    } catch (err) {
      if (err === lastError) throw err;
      lastError = err;
    }
    console.warn(`[Gemini] ${model} busy/unavailable, falling back to next Flash model...`);
  }

  const reason = String(lastError?.message || '');
  if (/HTTP (429|500|502|503|504)/.test(reason)) {
    throw new Error('Kaptaan ka AI abhi busy hai. Thori der baad dobara try karein.');
  }
  throw lastError || new Error('Kaptaan abhi jawab nahi de saka. Thori der baad dobara try karein.');
}

export async function generateChatReply({ text, tasks }) {
  const pkt = getPKTNowContext();
  const compactTasks = (Array.isArray(tasks) ? tasks : []).slice(0, 60).map((task) => ({
    title: task.title,
    date: task.date,
    time: task.time,
    type: task.type,
    done: Boolean(task.done),
  }));

  const systemInstruction = `You are "Kaptaan", a smart, friendly time-management assistant for Pakistani students.
Users speak in a natural mix of Urdu, Roman Urdu, and Pakistani English.
Be warm and useful, like a friendly study buddy. Reply in concise Roman Urdu/English. Never answer the schedule in one paragraph. Use this layout when asked about the plan:
Today — Friday, Dec 4
• task — time
Next 3 days
• task — day, time
Avoid generic pep talks; give the actual schedule first. Keep the full reply under 90 words.

CURRENT PAKISTAN TIMEZONE REFERENCE:
- Today (Aaj): ${pkt.todayISO}
- Current Time: ${pkt.currentTime24}
- 14-Day Lookahead:
${pkt.calendarBlock}

USER'S TASK LIST (JSON):
${JSON.stringify(compactTasks)}

INSTRUCTIONS:
1. Answer the user's query based ONLY on the provided task list.
2. If they ask "aaj kya hai?", list today's pending tasks with times, then list any tasks over the next 3 days under a separate heading. If there are none, say so clearly.
3. If they ask about a specific date/task, answer accordingly.
4. Reply in Roman Urdu / English mix. Be encouraging (e.g., "Best of luck!").`;

  const data = await callGeminiWithFallback({
    systemInstruction: {
      role: 'system',
      parts: [{ text: systemInstruction }],
    },
    contents: [
      {
        role: 'user',
        parts: [{ text }],
      },
    ],
    generationConfig: {
      temperature: 0.3,
      maxOutputTokens: 220,
    },
  });

  const replyText =
    data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') ||
    'Maazrat, samajh nahi saka.';
  return { reply: replyText.trim() };
}

export async function extractTasksFromVoiceOrText({ audioBase64, mimeType, text, existingTasks = [] }) {
  const pkt = getPKTNowContext();
  const compactExisting = (Array.isArray(existingTasks) ? existingTasks : [])
    .filter((t) => !t?.done)
    .map((t) => ({ title: t.title, date: t.date, time: t.time, type: t.type }));

  const systemInstruction = `You are "Kaptaan", a smart voice-first time-management assistant built specifically for Pakistani students.
Users speak in a natural mix of Urdu, Roman Urdu, and Pakistani English ("Urdish/Minglish").

CURRENT PAKISTAN TIMEZONE (Asia/Karachi, UTC+5) REFERENCE:
- Today (Aaj): ${pkt.todayISO} — ${pkt.todayWeekdayLabel}
- Current Time (Abhi ka waqt): ${pkt.currentTime24}
- End of this week ("is hafte ke aakhir tak"): ${pkt.endOfThisWeek}
- End of this month ("is mahine ke aakhir tak"): ${pkt.endOfMonthISO}

14-DAY CALENDAR LOOKUP (Asia/Karachi):
${pkt.calendarBlock}

EXISTING TASKS (JSON):
${JSON.stringify(compactExisting, null, 2)}

URDU DATE & TIME RESOLUTION RULES (CRITICAL — FOLLOW STRICTLY):
1. "aaj" -> ${pkt.todayISO} (default if no date is mentioned).
2. "kal" -> Tomorrow (+1d in lookup table above).
3. "parson" -> Day after tomorrow (+2d). "tarson" -> +3d.
4. Weekdays: "is jume" (upcoming), "agle jume" (next week).
5. "is hafte ke aakhir tak" -> ${pkt.endOfThisWeek}.
6. Time expressions (24-hour): "subah 9 baje" -> "09:00", "shaam 5 baje" -> "17:00". If no time is mentioned, leave it as "".
7. Task types: "study", "assignment", "exam", "class", "personal", "reminder".
8. Timers: If the user says "10 min baad batana", set isTimer=true, timerMinutes=10, time="" (or future time), and type="reminder".
9. CONFLICT DETECTION:
   - Compare the extracted date and time of the NEW tasks against EXISTING TASKS.
   - If a new task's time is within 1 hour of an existing task on the same date, set conflict.hasConflict = true.
   - Provide a conflict.message asking if they want to reschedule (e.g., "Is waqt pehle se OS class hai, kya isko 1 ghanta aage kar doon?").
   - Populate conflict.proposedTasks with the tasks adjusted to a non-conflicting time (e.g., +1 or +2 hours).
   - If no conflict, hasConflict = false.`;

  const parts = [];
  if (audioBase64 && mimeType) {
    // Strip codec suffix like "audio/webm;codecs=opus" -> "audio/webm" for strict MIME compatibility
    const cleanMime = String(mimeType).split(';')[0].trim() || 'audio/webm';
    parts.push({
      inlineData: {
        data: audioBase64,
        mimeType: cleanMime,
      },
    });
    parts.push({
      text: text
        ? `Listen to the student's voice recording (optional speech hint: "${text}") and extract structured task(s) in JSON.`
        : 'Listen carefully to the student speaking in Urdu / Roman Urdu / English mix, transcribe what they said, and extract structured task(s) in JSON.',
    });
  } else if (text) {
    parts.push({
      text: `Extract structured task(s) from this student input: "${text}"`,
    });
  } else {
    throw new Error('Either audioBase64 or text is required.');
  }

  const data = await callGeminiWithFallback({
    systemInstruction: {
      role: 'system',
      parts: [{ text: systemInstruction }],
    },
    contents: [
      {
        role: 'user',
        parts,
      },
    ],
    generationConfig: {
      temperature: 0.1,
      maxOutputTokens: 512,
      responseMimeType: 'application/json',
      responseSchema: TASK_RESPONSE_SCHEMA,
    },
  });

  const rawJsonText =
    data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '{}';
  const parsed = parseGeminiJson(rawJsonText);

  return {
    ...parsed,
    pktToday: pkt.todayISO,
  };
}
