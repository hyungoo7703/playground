// The year-end recap: one year of the family's records, counted on the device from what
// the home screen has already loaded.
import { parseDate } from "./utils.js";
import { calcEarned } from "./attendanceReward.js";

// The year whose recap is on the home screen: from Christmas to the end of January's first week
export function openRecapYear(now) {
  if (now.getMonth() === 11 && now.getDate() >= 25) return now.getFullYear();
  if (now.getMonth() === 0 && now.getDate() <= 7) return now.getFullYear() - 1;
  return null;
}

const DAY_MS = 86400000;

// [{ name, value }], largest first
function tally(items, nameOf, valueOf = () => 1) {
  const totals = new Map();
  for (const item of items) totals.set(nameOf(item), (totals.get(nameOf(item)) ?? 0) + valueOf(item));
  return [...totals].map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value);
}

function longestRun(sortedDates) {
  let longest = 0;
  let run = 0;
  let prev = null;
  for (const date of sortedDates) {
    const day = parseDate(date);
    run = prev && Math.round((day - prev) / DAY_MS) === 1 ? run + 1 : 1;
    longest = Math.max(longest, run);
    prev = day;
  }
  return longest;
}

// posts is null while the board has not been loaded: its figures are then left out
export function buildRecap({ attendance, ledger, events, posts }, year, user) {
  const isInYear = (item) => String(item.date).startsWith(`${year}-`);

  // One day counts once however many rows it has
  const days = new Map();
  for (const a of attendance.filter(isInYear)) {
    if (!days.has(a.user_name)) days.set(a.user_name, new Set());
    days.get(a.user_name).add(a.date);
  }
  const myDates = [...(days.get(user) ?? [])].sort();
  const perMonth = tally(myDates, (date) => Number(date.slice(5, 7)));

  const yearLedger = ledger.filter(isInYear);
  // The 100-day milestone row carries no money; an entry still at the going rate does
  const money = yearLedger.filter((item) => item.amount > 0 || item.isMarketPrice);
  const transfers = money.filter((item) => item.type === "이체");
  const sent = new Map(tally(transfers, (i) => i.giver, (i) => i.amount).map((p) => [p.name, p.value]));
  const received = new Map(tally(transfers, (i) => i.receiver, (i) => i.amount).map((p) => [p.name, p.value]));
  const myDraws = money.filter((i) => i.receiver === user && i.title.startsWith("카드뽑기 당첨"));

  const yearPosts = posts?.filter(isInYear);
  const mostViewed = yearPosts?.reduce((top, p) => (Number(p.view_count) > Number(top?.view_count ?? 0) ? p : top), null);

  const yearEvents = events.filter(isInYear);

  return {
    me: {
      days: myDates.length,
      longestRun: longestRun(myDates),
      perfectMonths: perMonth.filter((m) => m.value === new Date(year, m.name, 0).getDate()).length,
      earned: calcEarned(myDates.map((date) => ({ date })), user),
      hasReached100: yearLedger.some((i) => i.receiver === user && i.title.includes("100일 연속 출석")),
      drawWinnings: myDraws.reduce((sum, i) => sum + i.amount, 0),
      posts: yearPosts?.filter((p) => p.author === user).length,
    },
    attendance: [...days].map(([name, dates]) => ({ name, value: dates.size })).sort((a, b) => b.value - a.value),
    ledger: {
      count: money.length,
      total: money.reduce((sum, i) => sum + i.amount, 0),
      biggest: money.reduce((top, i) => (i.amount > (top?.amount ?? 0) ? i : top), null),
      busiestMonth: tally(money, (i) => Number(String(i.date).slice(5, 7)))[0] ?? null,
      people: [...new Set([...sent.keys(), ...received.keys()])]
        .map((name) => ({ name, sent: sent.get(name) ?? 0, received: received.get(name) ?? 0 }))
        .sort((a, b) => b.sent + b.received - (a.sent + a.received)),
    },
    posts: yearPosts && {
      count: yearPosts.length,
      authors: tally(yearPosts, (p) => p.author),
      mostViewed,
    },
    events: {
      count: yearEvents.length,
      categories: tally(yearEvents, (e) => e.category || "기타").slice(0, 4),
    },
  };
}
