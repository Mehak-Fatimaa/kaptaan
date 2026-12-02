/**
 * Computes accurate Asia/Karachi (PKT, UTC+5) calendar context so Gemini Flash
 * resolves Urdu/Roman-Urdu relative dates ("kal", "parson", "agle jume tak",
 * "is hafte ke aakhir tak", "mahine ki 15 tareekh", "subah 9 baje", "shaam ko")
 * without calendar arithmetic errors.
 */

const URDU_WEEKDAYS = [
  'Itwar (Sunday)',
  'Peer (Monday)',
  'Mangal (Tuesday)',
  'Budh (Wednesday)',
  'Jumerat (Thursday)',
  'Juma (Friday)',
  'Hafta (Saturday)',
];

/**
 * Format a Date object into YYYY-MM-DD in Asia/Karachi timezone.
 */
export function formatPKTDate(date) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Karachi',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const year = parts.find((p) => p.type === 'year').value;
  const month = parts.find((p) => p.type === 'month').value;
  const day = parts.find((p) => p.type === 'day').value;
  return `${year}-${month}-${day}`;
}

export function getPKTNowContext(referenceDate = new Date()) {
  const pktFormatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Karachi',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
    weekday: 'long',
  });

  const parts = pktFormatter.formatToParts(referenceDate);
  const get = (type) => parts.find((p) => p.type === type)?.value || '';

  const year = Number(get('year'));
  const month = Number(get('month'));
  const day = Number(get('day'));
  const hour = get('hour');
  const minute = get('minute');

  const todayISO = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const currentTime24 = `${hour}:${minute}`;

  // Construct an anchor timestamp at noon PKT (07:00 UTC) so +N day shifts never cross DST/midnight boundaries
  const anchorUTC = new Date(Date.UTC(year, month - 1, day, 7, 0, 0));
  const todayWeekdayIndex = anchorUTC.getUTCDay(); // 0 = Sunday .. 6 = Saturday

  const addDays = (days) => {
    const d = new Date(anchorUTC.getTime() + days * 86400000);
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(d.getUTCDate()).padStart(2, '0');
    const wIdx = d.getUTCDay();
    return {
      iso: `${y}-${m}-${dd}`,
      weekdayIdx: wIdx,
      weekdayLabel: URDU_WEEKDAYS[wIdx],
    };
  };

  const upcoming14Days = [];
  for (let i = 0; i <= 14; i++) {
    const info = addDays(i);
    let tag = '';
    if (i === 0) tag = ' <-- AAJ (Today)';
    else if (i === 1) tag = ' <-- KAL (Tomorrow)';
    else if (i === 2) tag = ' <-- PARSON (Day after tomorrow)';
    else if (i === 3) tag = ' <-- TARSON (+3 days)';
    upcoming14Days.push(`+${i}d: ${info.iso} — ${info.weekdayLabel}${tag}`);
  }

  // End of this week ("is hafte ke aakhir tak"): upcoming Sunday (Itwar) of current Mon-Sun week
  const daysUntilSunday = todayWeekdayIndex === 0 ? 0 : 7 - todayWeekdayIndex;
  const endOfThisWeek = addDays(daysUntilSunday).iso;

  // Last day of current month ("mahine ke aakhir tak")
  const lastDayDate = new Date(Date.UTC(year, month, 0, 7, 0, 0));
  const endOfMonthISO = `${lastDayDate.getUTCFullYear()}-${String(lastDayDate.getUTCMonth() + 1).padStart(2, '0')}-${String(lastDayDate.getUTCDate()).padStart(2, '0')}`;

  return {
    todayISO,
    currentTime24,
    todayWeekdayLabel: URDU_WEEKDAYS[todayWeekdayIndex],
    endOfThisWeek,
    endOfMonthISO,
    calendarBlock: upcoming14Days.join('\n'),
  };
}
