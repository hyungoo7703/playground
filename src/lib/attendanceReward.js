// What attendance is worth. A balance is recounted from the records every time it is shown,
// so a day or a month already earned has to keep giving the same amount: the older ways of
// picking stay in here for the dates they were used on.
import { parseDate, kstNow } from "./utils.js";

const DAILY_REWARDS = [50, 100, 200, 300]; // a quarter each
// Perfect-month bonus, a third each
const PERFECT_REWARDS_UNTIL_2026_11 = [500, 900, 1400];
const PERFECT_REWARDS = [300, 500, 800]; // from the perfect month of December 2026

function hashStr(str) {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = (hash << 5) - hash + str.charCodeAt(i);
    hash |= 0;
  }
  return Math.abs(hash);
}

// Until this date everyone got the same amount on the same day
const PER_USER_FROM = "2026-03-03";

export function getGachaReward(dateStr, userName) {
  if (dateStr < PER_USER_FROM) return DAILY_REWARDS[hashStr(dateStr + userName) % 4];
  let seed = "";
  const maxLen = Math.max(dateStr.length, userName.length);
  for (let i = 0; i < maxLen; i++) {
    if (i < userName.length) seed += userName[i];
    if (i < dateStr.length) seed += dateStr[i];
  }
  return DAILY_REWARDS[hashStr(seed) % 4];
}

// month is 0-based: 11 is December
export function getPerfectBonus(year, month, userName) {
  const rewards = year > 2026 || (year === 2026 && month >= 11) ? PERFECT_REWARDS : PERFECT_REWARDS_UNTIL_2026_11;
  // The older seed, for months before March 2026
  if (year < 2026 || (year === 2026 && month < 2)) {
    return rewards[hashStr(`perfect-${year}-${month}-${userName}`) % 3];
  }
  return rewards[hashStr(`${userName}-perfect-${year}-${month}-${userName}`) % 3];
}

// Everything one person's records have earned: each day's amount, plus the bonus of every
// month attended in full. The month still running has no bonus yet.
export function calcEarned(records, userName) {
  const now = kstNow();
  const months = {};
  for (const { date } of records) {
    const d = parseDate(date);
    const month = (months[date.slice(0, 7)] ??= { year: d.getFullYear(), month: d.getMonth(), dates: new Set() });
    month.dates.add(date);
  }

  let total = 0;
  for (const { year, month, dates } of Object.values(months)) {
    for (const date of dates) total += getGachaReward(date, userName);
    const isOver = year !== now.getFullYear() || month !== now.getMonth();
    if (isOver && dates.size === new Date(year, month + 1, 0).getDate()) total += getPerfectBonus(year, month, userName);
  }
  return total;
}
