// src/lib/notification.js
import { api } from "./api.js";

// VAPID 공개키 (W3C Web Push 표준 구독용)
export const VAPID_PUBLIC_KEY =
  "BGeGiyayCG4MhCDeb_iPDzfgXb4D8E9pDLNsQREuq0bvCjcyphhTuaqaFuSSnpC0Uc7pRlGnk5QBKyjClRIFVqo";


// URL-safe Base64를 Uint8Array로 변환
function urlBase64ToUint8Array(base64String) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

// 브라우저의 알림 API 지원 여부 확인
export function isNotificationSupported() {
  return (
    typeof window !== "undefined" &&
    "Notification" in window &&
    "serviceWorker" in navigator &&
    "PushManager" in window
  );
}

// 현재 알림 권한 상태 ('granted', 'denied', 'default', 'unsupported')
export function getNotificationPermission() {
  if (!isNotificationSupported()) return "unsupported";
  return Notification.permission;
}

// Raised whenever every device has to send its address to the server again
export const REGISTRATION_VERSION = "v4_2026_12_03";

// 알림 권한 요청 및 구글 시트에 기기 푸시 주소 등록
export async function registerPushDevice(customUserName = null) {
  if (!isNotificationSupported()) {
    throw new Error("이 브라우저는 웹 푸시 알림(Push API)을 지원하지 않습니다.");
  }

  // 1. 브라우저 권한 요청
  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    return { success: false, permission, message: "알림 권한이 허용되지 않았습니다." };
  }

  // 2. 이 기기의 푸시 구독. A subscription made with the current key is kept: making a new one
  // each time would strand the address the server already holds. One made with an older key
  // can no longer be reached, so it is replaced.
  const registration = await navigator.serviceWorker.ready;
  const key = urlBase64ToUint8Array(VAPID_PUBLIC_KEY);
  let subscription = await registration.pushManager.getSubscription();
  if (subscription) {
    const used = new Uint8Array(subscription.options?.applicationServerKey || []);
    const isCurrent = used.length === key.length && used.every((byte, i) => byte === key[i]);
    if (!isCurrent) {
      await subscription.unsubscribe().catch(() => {});
      subscription = null;
    }
  }
  subscription ??= await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: key,
  });

  const userName =
    customUserName || localStorage.getItem("currentUser") || "가족";

  // 3. 구글 앱스 스크립트(GAS)로 기기 정보 전송 및 저장
  const res = await api.savePushDevice({
    user_name: userName,
    subscription: subscription.toJSON ? subscription.toJSON() : subscription,
  });

  if (res && res.success) {
    // Done only once the server keeps a row per device. A backend from before that keeps one row
    // per person, where another device may overwrite this one, so the address is sent again next visit.
    // TODO(backend redeploy): store "true" outright once the per-device backend is live
    localStorage.setItem("isPushRegistered", String(res.per_device === true));
    localStorage.setItem("lastPushUser", userName);
    localStorage.setItem("push_vapid_version", REGISTRATION_VERSION);
    return { success: true, permission: "granted", message: "기기 등록 완료" };
  } else {
    throw new Error(res?.message || "구글 시트에 기기 등록 실패");
  }
}

// 이미 권한이 허용된 경우 백그라운드 자동 기기 등록 (페이지 로드 시 호출)
export async function autoRegisterPushIfGranted() {
  if (!isNotificationSupported()) return;
  if (Notification.permission !== "granted") return;

  const isRegistered = localStorage.getItem("isPushRegistered");
  const currentUser = localStorage.getItem("currentUser") || "가족";
  const lastUser = localStorage.getItem("lastPushUser");
  const storedVersion = localStorage.getItem("push_vapid_version");

  // 이미 현재 버전으로 등록되었고 사용자가 동일하면 중복 요청 생략
  if (isRegistered === "true" && lastUser === currentUser && storedVersion === REGISTRATION_VERSION) return;

  try {
    await registerPushDevice(currentUser);
  } catch (e) {
    console.debug("백그라운드 푸시 자동 갱신 등록 시도 중:", e.message);
  }
}

// A test that goes the whole way: this device's address is registered afresh, then the server
// is asked to push to this account. The answer is the server's own count of what went out.
export async function sendTestPush(userName) {
  await registerPushDevice(userName);
  return api.sendPushNotification({
    target_user: userName,
    title: "가족의 공간 🔔",
    body: "서버에서 보낸 테스트 알림이에요. 이 알림이 보이면 푸시가 정상입니다 ✨",
    url: window.location.origin + window.location.pathname,
  });
}
