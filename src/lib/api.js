
import { writable } from 'svelte/store';
import { GAS_URL, APP_SECRET, signOut } from './store.js';
import { MARKET_PRICE } from './ledger.js';

// ==========================================
// 시간 기반 토큰 생성 (TOTP 방식)
// ==========================================
function generateAppToken() {
    const timeSlice = Math.floor(Date.now() / 60000); // 1분 단위
    const raw = APP_SECRET + timeSlice;
    let hash = 0;
    for (let i = 0; i < raw.length; i++) {
        hash = ((hash << 5) - hash) + raw.charCodeAt(i);
        hash |= 0;
    }
    return hash.toString(16);
}

// A sheet cell comes back as whatever type the sheet made of it: a title of "1225" is a
// number, a settled flag may be the word "FALSE", an amount may be text with commas.
// The pages call string methods on titles and add amounts up, so the shapes are fixed
// here, once, for all of them.
const text = (v) => (v == null ? "" : String(v));
const toAmount = (v) => (typeof v === "number" ? v : Number(String(v).replace(/[^\d.-]/g, "")) || 0);
const isTrue = (v) => v === true || String(v).toUpperCase() === "TRUE";
const withText = (item, keys) => ({ ...item, ...Object.fromEntries(keys.map((k) => [k, text(item[k])])) });

const SHAPES = {
    ledger: (item) => ({
        ...withText(item, ["type", "title", "giver", "receiver"]),
        amount: toAmount(item.amount),
        isMarketPrice: item.amount === MARKET_PRICE,
        is_settled: isTrue(item.is_settled),
    }),
    events: (item) => withText(item, ["title", "category"]),
    attendance: (item) => withText(item, ["user_name", "message"]),
    posts: (item) => withText(item, ["author", "category", "title", "content", "image_url"]),
    comments: (item) => withText(item, ["author", "content"]),
    stocks: (item) => withText(item, ["stock_name", "owner", "currency", "memo"]),
    rewards: (item) => withText(item, ["receiver", "note", "status", "amount"]),
};

function normalize(result) {
    if (!result?.success) return result;
    for (const [key, shape] of Object.entries(SHAPES)) {
        if (Array.isArray(result[key])) result[key] = result[key].map(shape);
    }
    return result;
}

// How many requests are on their way. Pages show their saved copy at once and swap in the
// server's answer seconds later; the bar at the top of the screen is the sign of that wait.
export const pendingRequests = writable(0);

async function post(action, payload) {
    pendingRequests.update((n) => n + 1);
    try {
        const response = await fetch(GAS_URL, {
            method: "POST",
            mode: "cors",
            headers: {
                "Content-Type": "text/plain;charset=utf-8",
            },
            body: JSON.stringify({
                action,
                app_token: generateAppToken(),  // 모든 요청에 토큰 포함
                ...payload
            }),
        });
        return await response.json();
    } catch (error) {
        console.error(`API Error (${action}):`, error);
        return { success: false, message: error.message };
    } finally {
        pendingRequests.update((n) => n - 1);
    }
}

// Who is asking. A device keeps the session token the server signed at login, never the
// access code: only login accepts a code, and login is where wrong guesses are counted.
// A device that logged in before tokens existed still holds its code and trades it in here.
let upgrade = null;
async function credentials() {
    const session = localStorage.getItem("session");
    if (session) return { session };
    const accessCode = localStorage.getItem("accessCode");
    if (!accessCode) return {};

    const result = await (upgrade ??= post("login", { password: accessCode }));
    if (result.session) {
        localStorage.setItem("session", result.session);
        localStorage.removeItem("accessCode");
        return { session: result.session };
    }
    if (result.reason === "invalid_code") signOut();
    // Locked out of login or offline: ask again with the next request
    if (!result.success) upgrade = null;
    // TODO(backend redeploy): a backend from before tokens still takes the code; drop this once the new one is live
    return { access_code: accessCode };
}

async function fetchFromGAS(action, payload = {}) {
    const who = action === "login" ? {} : await credentials();
    const result = await post(action, { ...who, ...payload });
    // The code behind this token was changed or switched off
    if (who.session && result.reason === "invalid_session") signOut();
    return normalize(result);
}

export const api = {
    // Auth
    login: (password) => fetchFromGAS('login', { password }),

    // 자주 쓰는 데이터(일정+출석+장부)와 내 앞으로 온 보상을 한 번의 왕복으로
    bootstrap: () => fetchFromGAS('bootstrap'),

    // Ledger
    getLedger: () => fetchFromGAS('getLedger'),
    addLedger: (data) => fetchFromGAS('addLedger', data),
    updateLedger: (data) => fetchFromGAS('updateLedger', data),
    settleLedger: (data) => fetchFromGAS('settleLedger', data), // is_settled만 변경 (멤버 허용)
    deleteLedger: (id) => fetchFromGAS('deleteLedger', { id }),
    batchAddLedger: (items) => fetchFromGAS('batchAddLedger', { items }),

    // One-off allowance rewards: an admin hands one over, its receiver takes it by drawing a card
    getRewards: () => fetchFromGAS('getRewards'),
    addReward: (data) => fetchFromGAS('addReward', data),
    deleteReward: (id) => fetchFromGAS('deleteReward', { id }),
    claimReward: (data) => fetchFromGAS('claimReward', data),

    // Events
    getEvents: () => fetchFromGAS('getEvents'),
    addEvent: (data) => fetchFromGAS('addEvent', data),
    updateEvent: (data) => fetchFromGAS('updateEvent', data),
    deleteEvent: (id) => fetchFromGAS('deleteEvent', { id }),


    // Rules
    getRules: () => fetchFromGAS('getRules'),
    addRule: (data) => fetchFromGAS('addRule', data),
    deleteRule: (id) => fetchFromGAS('deleteRule', { id }),

    // Board - Posts
    getPosts: () => fetchFromGAS('getPosts'),
    addPost: (data) => fetchFromGAS('addPost', data),
    updatePost: (data) => fetchFromGAS('updatePost', data),
    deletePost: (id) => fetchFromGAS('deletePost', { id }),
    incrementPostView: (id) => fetchFromGAS('incrementPostView', { id }),

    // Board - Comments
    getComments: (post_id) => fetchFromGAS('getComments', { post_id }),
    addComment: (data) => fetchFromGAS('addComment', data),
    deleteComment: (id) => fetchFromGAS('deleteComment', { id }),

    // Stocks
    getStocks: () => fetchFromGAS('getStocks'),
    addStock: (data) => fetchFromGAS('addStock', data),
    batchAddStock: (items) => fetchFromGAS('batchAddStock', { items }),
    deleteStock: (id) => fetchFromGAS('deleteStock', { id }),

    // Management (Roulette 등)
    getManagement: (section) => fetchFromGAS('getManagement', { section }),
    addManagement: (section, value) => fetchFromGAS('addManagement', { section, value }),
    deleteManagement: (section, value) => fetchFromGAS('deleteManagement', { section, value }),

    // Attendance
    getAttendance: () => fetchFromGAS('getAttendance'),
    addAttendance: (data) => fetchFromGAS('addAttendance', data),

    // AI Config
    getAiConfig: () => fetchFromGAS('getAiConfig'),

    // Push Notifications
    savePushDevice: (data) => fetchFromGAS('savePushDevice', data),
    sendPushNotification: (data) => fetchFromGAS('sendPushNotification', data),
    // Members may call this one: the server sends a fixed message to admins only
    notifyReward: (data) => fetchFromGAS('notifyReward', data),
};



