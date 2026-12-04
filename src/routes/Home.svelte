<script>
  import { onMount } from "svelte";
  import { fade, fly } from "svelte/transition";
  import { navigate } from "svelte-routing";
  import { base, isAdmin, currentUser } from "../lib/store.js";
  import { api } from "../lib/api.js";
  import { formatDate, parseDate, kstNow } from "../lib/utils.js";
  import { readCache, writeCache } from "../lib/cache.js";
  import { toast } from "../lib/feedback.js";
  import { openRecapYear } from "../lib/recap.js";
  import { sumLabel } from "../lib/ledger.js";
  let isButlerOpen = false;
  // The butler pulls in marked + DOMPurify; load it on first open
  let FamilyButlerModal = null;
  async function openButler() {
    try {
      FamilyButlerModal ??= (await import("../lib/components/FamilyButlerModal.svelte")).default;
      isButlerOpen = true;
    } catch {
      toast("AI 집사를 불러오지 못했습니다. 새로고침 후 다시 시도해주세요.", "error");
    }
  }

  let monthlyEvents = [];
  let isLoading = true;
  let hasEvents = false; // this month's events are known, from a saved copy or the server
  // The requests have come back, well or badly: what is still unknown after that could not be loaded
  let isDone = false;
  let isStockDone = false;
  let showPast = false;
  $: userName = $currentUser || "가족";
  const makeTodayLabel = () =>
    new Date().toLocaleDateString("ko-KR", {
      month: "long",
      day: "numeric",
      weekday: "long",
    });
  let todayLabel = makeTodayLabel();
  let loadedDay = formatDate(kstNow());

  // The app can sit in the background past midnight; yesterday's check-in and D-Day must not carry over
  function handleVisibility() {
    const day = formatDate(kstNow());
    if (document.hidden || day === loadedDay) return;
    loadedDay = day;
    todayLabel = makeTodayLabel();
    load();
  }

  // What is still to come goes first; what has passed waits behind a tap
  $: upcomingEvents = monthlyEvents.filter((e) => e.date.slice(0, 10) >= loadedDay);
  $: pastEvents = monthlyEvents.filter((e) => e.date.slice(0, 10) < loadedDay).reverse();
  $: shownEvents = showPast ? [...upcomingEvents, ...pastEvents] : upcomingEvents;
  $: todayEventCount = monthlyEvents.filter((e) => e.date.slice(0, 10) === loadedDay).length;
  const daysUntil = (date, from) => Math.round((parseDate(date.slice(0, 10)) - parseDate(from)) / 86400000);

  // AI Knowledge custom notes (Admin only management)
  let aiKnowledgeList = [];
  let newKnowledgeText = "";
  let isAddingKnowledge = false;

  // Stock summary widget
  let stockCount = 0;
  let stockTotalAmount = 0;
  let hasDollarStocks = false;
  let stockLoaded = false;

  let dDayEvent = null;
  let dDayDiff = null;

  // Attendance widget state
  let todayCheckedIn = false;
  let attendanceStreak = 0;
  let attendanceLoaded = false;

  // One-off allowance rewards handed to this user and not yet drawn for: [{ id, note }].
  // Kept per user: the saved copies outlive a logout, and these are nobody else's
  let waitingRewards = [];
  const rewardsKey = () => `rewards_${$currentUser}`;

  function openReward() {
    navigate(`${base}/card-pick`, { state: { grant: waitingRewards[0] } });
  }

  // Year-end recap card: the year it covers while it is on show, and the days attended in it
  let recapYear = null;
  let recapDays = 0;



  onMount(load);

  async function load() {
    isDone = false;
    isStockDone = false;
    recapYear = openRecapYear(kstNow());
    // 1. D-Day Check


    const storedDDay = localStorage.getItem("dDayEvent");
    let event = null;
    if (storedDDay) {
      try {
        event = JSON.parse(storedDDay);
      } catch {
        // 손상된 값이 onMount 전체를 중단시키지 않도록 제거
        localStorage.removeItem("dDayEvent");
      }
    }
    if (event) {
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      const target = new Date(event.date);
      target.setHours(0, 0, 0, 0);

      const diffTime = target - today;
      const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

      if (diffDays >= 0) {
        dDayEvent = event;
        dDayDiff = diffDays;
      } else {
        localStorage.removeItem("dDayEvent"); // Clean up expired
        dDayEvent = null;
        dDayDiff = null;
      }
    }

    // 2. 캐시 먼저 렌더 (SWR)
    const cachedEvents = readCache("events");
    if (cachedEvents) {
      applyEvents(cachedEvents);
      isLoading = false;
    }
    const cachedAttendance = readCache("attendance");
    if (cachedAttendance) {
      applyAttendance(cachedAttendance);
      attendanceLoaded = true;
    }
    const cachedLedger = readCache("ledger");
    if (cachedLedger) applyLedger(cachedLedger);
    waitingRewards = readCache(rewardsKey()) ?? [];

    const cachedStocks = readCache("stocks");
    if (cachedStocks) applyStocks(cachedStocks);

    // AI 맞춤 지식 캐시 먼저 렌더 (SWR)
    const cachedKnowledge = readCache("ai_knowledge");
    if (cachedKnowledge && Array.isArray(cachedKnowledge)) {
      aiKnowledgeList = cachedKnowledge;
    }

    // AI 맞춤 지식 비동기 갱신
    api.getManagement("ai_knowledge").then((res) => {
      if (res && res.success && Array.isArray(res.data)) {
        aiKnowledgeList = res.data.map((item) => (typeof item === "string" ? item : item.value)).filter(Boolean);
        writeCache("ai_knowledge", aiKnowledgeList);
      }
    }).catch(() => {});

    // 주식 데이터 비동기 갱신
    api.getStocks().then((res) => {
      if (res && res.success) {
        writeCache("stocks", res.stocks || []);
        applyStocks(res.stocks || []);
      }
    }).catch(() => {}).finally(() => (isStockDone = true));

    // 3. 일정+출석+장부를 한 번의 왕복으로 갱신
    try {
      const res = await api.bootstrap();
      if (res.success) {
        writeCache("events", res.events || []);
        writeCache("attendance", res.attendance || []);
        writeCache("ledger", res.ledger || []);
        waitingRewards = res.rewards || [];
        writeCache(rewardsKey(), waitingRewards);
        applyEvents(res.events || []);
        applyAttendance(res.attendance || []);
        attendanceLoaded = true;
        applyLedger(res.ledger || []);
      } else {
        // GAS에 bootstrap 액션이 아직 없으면 개별 호출로 폴백
        const [evRes, attRes] = await Promise.all([
          api.getEvents(),
          api.getAttendance(),
        ]);
        if (evRes.success) {
          writeCache("events", evRes.events || []);
          applyEvents(evRes.events || []);
        }
        if (attRes.success) {
          writeCache("attendance", attRes.attendance || []);
          applyAttendance(attRes.attendance || []);
          attendanceLoaded = true;
        }
      }
    } catch (e) {
      console.error("데이터 로드 실패:", e);
    } finally {
      isLoading = false;
      isDone = true;
    }
  }

  function applyStocks(stocks) {
    if (!stocks || !Array.isArray(stocks)) return;
    const uniqueNames = new Set(stocks.map((s) => s.stock_name));
    stockCount = uniqueNames.size;
    // Won only, like the stock page's own total: a dollar price is not an amount in won
    stockTotalAmount = stocks
      .filter((s) => s.currency !== "USD")
      .reduce((sum, s) => sum + (Number(s.price) * Number(s.quantity) || 0), 0);
    hasDollarStocks = stocks.some((s) => s.currency === "USD");
    stockLoaded = true;
  }

  function applyEvents(events) {
    hasEvents = true;

    const today = new Date();
    const currentYear = today.getFullYear();
    const currentMonth = today.getMonth();

    monthlyEvents = events
      .filter((event) => {
        const eventDate = new Date(event.date);
        return (
          eventDate.getFullYear() === currentYear &&
          eventDate.getMonth() === currentMonth
        );
      })
      .sort((a, b) => a.date.localeCompare(b.date)); // Use string sort for consistency
  }

  let monthCount = 0;
  let monthUnsettledCount = 0;
  let monthUnsettledAmount = 0;
  let monthUnsettledLabel = "";
  let monthTotalAmount = 0;
  let monthUnsettledItems = [];
  let ledgerLoaded = false;

  function applyLedger(ledger) {
    const ym = formatDate(new Date()).slice(0, 7);
    const monthItems = (ledger || []).filter((i) => String(i.date).startsWith(ym));
    monthCount = monthItems.length;
    const unsettled = monthItems.filter(
      (i) => !i.is_settled || i.is_settled === "FALSE",
    );
    monthUnsettledCount = unsettled.length;
    monthUnsettledAmount = unsettled.reduce(
      (sum, i) => sum + (parseFloat(String(i.amount).replace(/[^\d.-]/g, "")) || 0),
      0,
    );
    monthTotalAmount = monthItems.reduce(
      (sum, i) => sum + (parseFloat(String(i.amount).replace(/[^\d.-]/g, "")) || 0),
      0,
    );
    monthUnsettledLabel = sumLabel(unsettled);
    monthUnsettledItems = unsettled.map((i) => ({
      title: i.title,
      amount: i.amount,
      isMarketPrice: i.isMarketPrice,
      giver: i.giver,
      receiver: i.receiver,
      date: i.date,
    }));
    ledgerLoaded = true;
  }

  function applyAttendance(attendance) {
    const user = $currentUser || "가족";
    const dates = new Set(
      attendance.filter((a) => a.user_name === user).map((a) => a.date),
    );
    const day = kstNow();
    todayCheckedIn = dates.has(formatDate(day));
    recapDays = [...dates].filter((date) => date.startsWith(`${recapYear}-`)).length;

    // Streak calc. Today is still open: an unchecked today must not zero the streak
    if (!todayCheckedIn) day.setDate(day.getDate() - 1);
    let streak = 0;
    while (dates.has(formatDate(day))) {
      streak++;
      day.setDate(day.getDate() - 1);
    }
    attendanceStreak = streak;
  }

  async function handleAddKnowledge() {
    const text = newKnowledgeText.trim();
    if (!text || isAddingKnowledge) return;
    isAddingKnowledge = true;

    // Shown at once; taken back, with the text returned to the box, if the server does not keep it
    const before = aiKnowledgeList;
    aiKnowledgeList = [...before, text];
    writeCache("ai_knowledge", aiKnowledgeList);
    newKnowledgeText = "";

    const res = await api.addManagement("ai_knowledge", text);
    if (!res.success) {
      aiKnowledgeList = before;
      writeCache("ai_knowledge", before);
      newKnowledgeText = text;
      toast("메모를 저장하지 못했습니다. 다시 시도해주세요.", "error");
    }
    isAddingKnowledge = false;
  }

  async function handleDeleteKnowledge(itemToDelete) {
    const before = aiKnowledgeList;
    aiKnowledgeList = before.filter((item) => item !== itemToDelete);
    writeCache("ai_knowledge", aiKnowledgeList);

    const res = await api.deleteManagement("ai_knowledge", itemToDelete);
    if (!res.success) {
      aiKnowledgeList = before;
      writeCache("ai_knowledge", before);
      toast("메모를 삭제하지 못했습니다. 다시 시도해주세요.", "error");
    }
  }

  function navigateTo(page) {
    navigate(`${base}/${page}`);
  }

  function getDay(dateString) {
    return new Date(dateString).getDate();
  }
</script>

<svelte:document on:visibilitychange={handleVisibility} />

<div class="space-y-6 max-w-md mx-auto">

  <header
    in:fade={{ duration: 800 }}
    class="relative overflow-hidden rounded-[2.5rem] bg-gray-900 p-6 text-white shadow-2xl"
  >
    <div class="relative z-10">
      <span class="text-indigo-400 font-bold text-sm tracking-widest"
        >{todayLabel}</span
      >
      <h1 class="text-3xl font-black mt-1 leading-tight">
        {userName}님,<br />오늘도 반갑습니다!
      </h1>

      <!-- Today at a glance. The row keeps its height while loading, so nothing below jumps -->
      <div class="flex flex-wrap items-center gap-1.5 mt-4 min-h-[40px]">
        {#if hasEvents}
          <button
            type="button"
            on:click={() => navigateTo("events")}
            class="inline-flex items-center min-h-[40px] px-3 rounded-full text-xs font-bold whitespace-nowrap border active:scale-95 transition-all {todayEventCount > 0
              ? 'bg-indigo-500/40 border-indigo-300/40 text-white'
              : 'bg-white/10 border-white/15 text-white/70'}"
          >
            📅 {todayEventCount > 0 ? `오늘 일정 ${todayEventCount}개` : "오늘 일정 없음"}
          </button>
        {:else if !isDone}
          <span class="h-10 w-28 rounded-full bg-white/10 animate-pulse"></span>
        {/if}
        {#if ledgerLoaded}
          <button
            type="button"
            on:click={() => navigateTo("ledger")}
            class="inline-flex items-center min-h-[40px] px-3 rounded-full text-xs font-bold whitespace-nowrap border active:scale-95 transition-all {monthUnsettledCount > 0
              ? 'bg-rose-500/40 border-rose-300/40 text-white'
              : 'bg-white/10 border-white/15 text-white/70'}"
          >
            💰 {monthUnsettledCount > 0 ? `미정산 ${monthUnsettledCount}건` : "미정산 없음"}
          </button>
        {:else if !isDone}
          <span class="h-10 w-24 rounded-full bg-white/10 animate-pulse"></span>
        {/if}
      </div>
    </div>

    <!-- In the header's free corner: floating over the page, it sat on top of whatever was under it -->
    <button
      type="button"
      on:click={openButler}
      class="absolute z-10 top-5 right-5 w-14 h-14 flex flex-col items-center justify-center gap-0.5 rounded-2xl bg-gradient-to-br from-indigo-500 to-purple-600 border border-white/20 shadow-lg active:scale-95 transition-all"
      aria-label="우리집 AI 집사 열기"
    >
      <span class="text-xl leading-none">🤖</span>
      <span class="text-[11px] font-black leading-none whitespace-nowrap">AI 집사</span>
      <span class="absolute -top-1 -right-1 flex h-2.5 w-2.5">
        <span class="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
        <span class="relative inline-flex rounded-full h-2.5 w-2.5 bg-emerald-400"></span>
      </span>
    </button>
    <div
      class="absolute -right-10 -top-10 w-40 h-40 bg-indigo-600/20 rounded-full blur-3xl"
    ></div>
  </header>

  <!-- A reward waiting to be drawn for: the one thing on this page that is money to collect -->
  {#if waitingRewards.length > 0}
    <button
      in:fly={{ y: -20, duration: 500 }}
      on:click={openReward}
      class="w-full relative flex items-center justify-between gap-3 p-5 rounded-[2rem] text-left text-amber-950 shadow-lg overflow-hidden bg-gradient-to-r from-amber-300 to-yellow-400 active:scale-[0.98] transition-all"
    >
      <div class="relative z-10 min-w-0">
        <h3 class="font-black text-lg leading-tight">용돈 보상이 생겼어요</h3>
        <!-- A long note gives way; how many more there are does not -->
        <p class="flex text-xs font-bold text-amber-900 mt-1">
          <span class="truncate">{waitingRewards[0].note}</span>
          {#if waitingRewards.length > 1}
            <span class="shrink-0 whitespace-pre"> 외 {waitingRewards.length - 1}개</span>
          {/if}
        </p>
        <p class="text-xs text-amber-900 mt-0.5">눌러서 카드를 뽑아보세요</p>
      </div>
      <div class="relative z-10 shrink-0 bg-white/40 p-2 rounded-xl">
        <span class="text-2xl">🎁</span>
      </div>
      <div class="absolute -right-6 -top-6 w-24 h-24 bg-white/30 rounded-full blur-2xl"></div>
    </button>
  {/if}

  <!-- Year-end recap: from Christmas to the end of January's first week -->
  {#if recapYear}
    <button
      in:fly={{ y: -20, duration: 500 }}
      on:click={() => navigateTo("year-recap")}
      class="w-full relative flex items-center justify-between gap-3 p-5 rounded-[2rem] text-left text-white shadow-lg overflow-hidden bg-gradient-to-r from-slate-900 via-indigo-950 to-fuchsia-900 active:scale-[0.98] transition-all"
    >
      <div class="relative z-10 min-w-0">
        <span class="text-amber-300 text-xs font-black tracking-widest">{recapYear}</span>
        <h3 class="font-black text-lg leading-tight">가족 연말 결산 🎊</h3>
        <p class="text-xs text-white/70 mt-1">
          {attendanceLoaded && recapDays > 0
            ? `${recapDays}일 출석한 한 해 돌아보기`
            : "우리 가족의 한 해 돌아보기"}
        </p>
      </div>
      <div class="relative z-10 shrink-0 bg-white/15 p-2 rounded-xl backdrop-blur-md">
        <span class="text-2xl">✨</span>
      </div>
      <div class="absolute -right-6 -top-6 w-24 h-24 bg-amber-400/20 rounded-full blur-2xl"></div>
    </button>
  {/if}

  <!-- D-Day Banner -->


  {#if dDayEvent}
    {@const [dDayMain, ...dDaySubs] = dDayEvent.title.split("(")}
    <button
      in:fly={{ y: -20, duration: 500 }}
      class="w-full relative bg-gradient-to-r from-pink-500 to-rose-500 rounded-[2rem] p-6 text-white shadow-lg overflow-hidden flex justify-between items-center group cursor-pointer text-left"
      on:click={() => navigateTo("events")}
    >
      <div class="relative z-10">
        <span
          class="text-pink-200 text-xs font-bold uppercase tracking-wider mb-1 block"
          >Coming Up</span
        >
        <h3 class="font-black text-xl leading-tight text-white">
          {dDayMain.trim()}
          {#if dDaySubs.length > 0}
            <span class="block text-sm font-bold text-pink-200 mt-1 opacity-90">
              {dDaySubs.map((s) => s.replace(")", "").trim()).join(" ")}
            </span>
          {/if}
        </h3>
        <p class="text-xs text-white/80 mt-1">{dDayEvent.date}</p>
      </div>
      <div
        class="relative z-10 flex flex-col items-center justify-center bg-white/20 backdrop-blur-md rounded-2xl w-16 h-16 shadow-inner border border-white/30"
      >
        <span class="text-xs font-bold text-white/90">D-Day</span>
        <span class="text-2xl font-black leading-none"
          >{dDayDiff === 0 ? "DAY" : dDayDiff}</span
        >
      </div>
      <!-- Deco -->
      <div
        class="absolute -left-4 -bottom-4 w-24 h-24 bg-white/10 rounded-full blur-2xl group-hover:bg-white/20 transition-all"
      ></div>
    </button>
  {:else}
    <button
      on:click={() => navigateTo("events")}
      class="w-full p-4 rounded-[2rem] border-2 border-dashed border-gray-200 dark:border-gray-700 text-gray-500 dark:text-gray-400 text-sm font-bold active:scale-[0.98] transition-all"
    >
      🎉 기다려지는 날이 있나요?<br />일정에서 D-Day를 설정해보세요
    </button>
  {/if}

  <!-- Attendance Widget -->
  <section in:fly={{ y: 20, duration: 400 }}>
    <button
      on:click={() => navigateTo("attendance")}
      class="w-full flex items-center justify-between p-5 rounded-[2rem] shadow-lg active:scale-[0.98] transition-all overflow-hidden relative
        {!attendanceLoaded
        ? 'bg-gray-200 dark:bg-gray-700 text-gray-400'
        : todayCheckedIn
          ? 'bg-gradient-to-r from-emerald-500 to-teal-500 text-white'
          : 'bg-gradient-to-r from-amber-500 to-orange-500 text-white'}"
    >
      <div class="relative z-10 text-left">
        {#if !attendanceLoaded}
          <h3 class="font-black text-lg text-gray-500 dark:text-gray-300">
            출석체크 📅
          </h3>
          <p class="text-xs text-gray-500 dark:text-gray-400">
            {isDone ? "출석 여부를 확인하지 못했어요. 눌러서 확인하기" : "확인 중..."}
          </p>
        {:else if todayCheckedIn}
          <h3 class="font-black text-lg">오늘 출석 완료! ✅</h3>
          <p class="text-xs opacity-80">
            {attendanceStreak > 0
              ? `🔥 ${attendanceStreak}일 연속 출석 중!`
              : "내일도 잊지 마세요~"}
          </p>
        {:else}
          <h3 class="font-black text-lg">출석체크 하러가기 👋</h3>
          <p class="text-xs opacity-80">터치하여 오늘의 출석을 남겨보세요!</p>
        {/if}
      </div>
      <div class="relative z-10 bg-white/20 p-2 rounded-xl backdrop-blur-md">
        <span class="text-2xl"
          >{!attendanceLoaded ? (isDone ? "📡" : "⏳") : todayCheckedIn ? "🏅" : "📅"}</span
        >
      </div>
      <div
        class="absolute -right-4 -bottom-4 w-20 h-20 bg-white/10 rounded-full blur-xl"
      ></div>
    </button>
  </section>

  <!-- 자주 쓰는 액션: 출석 바로 아래 배치 -->
  <section in:fly={{ x: -20, delay: 200 }} class="relative">
    <button
      on:click={() => navigateTo("food-spinner")}
      class="w-full flex items-center justify-between p-5 bg-gradient-to-r from-indigo-500 to-purple-600 rounded-[2rem] text-white shadow-lg active:scale-[0.98] transition-all overflow-hidden"
    >
      <div class="relative z-10 text-left">
        <h3 class="font-black text-lg">오늘 뭐 먹지? 🎰</h3>
        <p class="text-xs opacity-80">고민될 땐 룰렛을 돌려보세요!</p>
      </div>
      <div class="relative z-10 bg-white/20 p-2 rounded-xl backdrop-blur-md">
        <span class="text-2xl">🍽️</span>
      </div>
      <div
        class="absolute -right-4 -bottom-4 w-20 h-20 bg-white/10 rounded-full blur-xl"
      ></div>
    </button>
  </section>

  <!-- 우리 가족 주식 요약 위젯 -->
  <section in:fly={{ y: 20, delay: 350 }}>
    <button
      on:click={() => navigateTo("stock")}
      class="w-full flex items-center justify-between p-5 bg-gradient-to-r from-emerald-50 to-teal-50 dark:from-emerald-950/30 dark:to-teal-950/30 rounded-[2rem] shadow-sm border border-emerald-100 dark:border-emerald-800/40 active:scale-[0.98] transition-all"
    >
      <div class="text-left">
        <h3
          class="font-black text-gray-900 dark:text-white flex items-center gap-2"
        >
          <span class="w-1.5 h-5 bg-emerald-500 rounded-full"></span>
          우리 가족 주식
        </h3>
        {#if stockLoaded}
          <p class="text-xs text-emerald-700 dark:text-emerald-300 font-bold mt-1">
            {stockCount > 0
              ? `총 ${stockCount}개 종목 · ${stockTotalAmount.toLocaleString()}원 투자 중${hasDollarStocks ? " (달러 종목 제외)" : ""} 📈`
              : "아직 주식 내역이 없습니다. 시작해보세요! 🚀"}
          </p>
        {:else}
          <p class="text-xs text-gray-500 dark:text-gray-400 mt-1 {isStockDone ? '' : 'animate-pulse'}">
            {isStockDone ? "주식 현황을 불러오지 못했습니다." : "주식 현황 확인 중..."}
          </p>
        {/if}
      </div>
      <span class="text-2xl p-2 bg-white dark:bg-gray-800 rounded-2xl shadow-sm">📈</span>
    </button>
  </section>

  <!-- 이번 달 일정 -->
  <section
    in:fly={{ y: 20, delay: 400 }}
    class="p-6 bg-white dark:bg-gray-800 rounded-[2.5rem] shadow-sm border border-gray-50 dark:border-gray-700"
  >
    <div class="flex justify-between items-center mb-6">
      <h2
        class="text-xl font-black text-gray-900 dark:text-white flex items-center gap-2"
      >
        <span class="w-1.5 h-5 bg-indigo-600 rounded-full"></span>
        이번 달 일정
      </h2>
      <button
        on:click={() => navigateTo("events")}
        class="text-xs font-bold text-indigo-600 dark:text-indigo-400 px-2 py-2 -my-2 -mr-2">전체보기</button
      >
    </div>

    <div class="space-y-4">
      {#if isLoading}
        <div class="animate-pulse flex flex-col gap-3">
          <div class="h-16 bg-gray-50 dark:bg-gray-700/30 rounded-2xl"></div>
        </div>
      {:else if isDone && !hasEvents}
        <div class="text-center py-6">
          <p class="text-sm font-bold text-gray-700 dark:text-gray-200">📡 일정을 불러오지 못했습니다.</p>
          <p class="text-xs text-gray-500 dark:text-gray-400 mt-1">연결을 확인하고 다시 시도해주세요.</p>
          <button
            type="button"
            on:click={load}
            class="mt-3 px-5 py-3 rounded-2xl text-sm font-black text-white bg-indigo-600 active:scale-95 transition-all"
          >
            다시 시도
          </button>
        </div>
      {:else if monthlyEvents.length > 0}
        {#if upcomingEvents.length === 0}
          <p class="text-center text-sm text-gray-500 dark:text-gray-400 py-2">이번 달 남은 일정이 없습니다. ☕</p>
        {/if}
        <ul class="space-y-3 list-none p-0 m-0">
          {#each shownEvents as event (event.id)}
            {@const [mainTitle, ...subTitles] = event.title.split("(")}
            <li
              class="flex items-center gap-4 p-4 bg-gray-50 dark:bg-gray-700/30 rounded-2xl {event.date.slice(0, 10) < loadedDay ? 'opacity-50' : ''}"
            >
              <div
                class="flex flex-col items-center justify-center min-w-[3rem] h-12 bg-white dark:bg-gray-800 rounded-xl shadow-sm"
              >
                <span class="text-xs font-bold text-gray-500 dark:text-gray-400 uppercase"
                  >{new Date().toLocaleString("en-US", {
                    month: "short",
                  })}</span
                >
                <span class="text-lg font-black text-indigo-600 dark:text-indigo-400 leading-none"
                  >{getDay(event.date)}</span
                >
              </div>
              <div class="flex-1 overflow-hidden">
                <p
                  class="text-xs font-bold text-indigo-400 truncate uppercase"
                >
                  {event.category}
                </p>
                <p
                  class="font-bold text-gray-800 dark:text-gray-200 truncate text-left"
                >
                  {mainTitle.trim()}
                </p>
                {#if subTitles.length > 0}
                  <p
                    class="text-xs font-medium text-gray-500 dark:text-gray-400 truncate mt-0.5"
                  >
                    {subTitles.map((s) => s.replace(")", "").trim()).join(" ")}
                  </p>
                {/if}
              </div>
              {#if event.date.slice(0, 10) >= loadedDay}
                {@const left = daysUntil(event.date, loadedDay)}
                <span
                  class="shrink-0 whitespace-nowrap text-xs font-black px-2 py-0.5 rounded-full {left === 0
                    ? 'bg-rose-100 text-rose-700 dark:bg-rose-900/60 dark:text-rose-200'
                    : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300'}"
                >
                  {left === 0 ? "오늘" : `D-${left}`}
                </span>
              {/if}
            </li>
          {/each}
        </ul>
        {#if pastEvents.length > 0}
          <button
            type="button"
            on:click={() => (showPast = !showPast)}
            class="w-full py-3 text-xs font-bold text-gray-500 dark:text-gray-400 active:scale-95 transition-all"
          >
            {showPast ? "지난 일정 접기 ▲" : `지난 일정 ${pastEvents.length}개 보기 ▼`}
          </button>
        {/if}
      {:else}
        <div class="text-center py-8">
          <p class="text-sm text-gray-500 dark:text-gray-400">예정된 일정이 없습니다. ☕</p>
        </div>
      {/if}
    </div>
  </section>

  <!-- 이번 달 장부 요약: 하단 탭 바로 위에서 장부로 연결 -->
  <section in:fly={{ y: 20, delay: 500 }}>
    <button
      on:click={() => navigateTo("ledger")}
      class="w-full flex items-center justify-between p-5 bg-white dark:bg-gray-800 rounded-[2rem] shadow-sm border border-gray-50 dark:border-gray-700 active:scale-[0.98] transition-all"
    >
      <div class="text-left">
        <h3

          class="font-black text-gray-900 dark:text-white flex items-center gap-2"
        >
          <span class="w-1.5 h-5 bg-yellow-400 rounded-full"></span>
          이번 달 장부
        </h3>
        {#if ledgerLoaded}
          <p class="text-xs text-gray-500 dark:text-gray-400 mt-1">
            {monthCount === 0
              ? "이번 달에는 아직 기록이 없습니다."
              : `총 ${monthCount}건${
                  monthUnsettledCount > 0
                    ? ` · 미정산 ${monthUnsettledCount}건 (${monthUnsettledLabel})`
                    : " · 모두 정산 완료 ✨"
                }`}
          </p>
        {:else}
          <p class="text-xs text-gray-500 dark:text-gray-400 mt-1 {isDone ? '' : 'animate-pulse'}">
            {isDone ? "장부를 불러오지 못했습니다." : "확인 중..."}
          </p>
        {/if}
      </div>
      <span class="text-2xl">💰</span>
    </button>
    <p
      class="text-center text-xs text-gray-500 dark:text-gray-400 font-bold mt-3"
    >
      장부 · 일정 · 게시판은 아래 탭에서 언제든지 👇
    </p>
  </section>

  <!-- Admin Only: AI Custom Knowledge Management -->
  {#if $isAdmin}
    <section class="p-5 bg-gradient-to-br from-indigo-50/90 via-purple-50/60 to-pink-50/40 dark:from-gray-800/90 dark:via-indigo-950/40 dark:to-gray-900 rounded-[2rem] border border-indigo-100 dark:border-indigo-900/50 shadow-sm">
      <div class="flex items-center justify-between gap-2 mb-2">
        <div class="flex items-center gap-2">
          <span class="text-base">🔒</span>
          <h3 class="font-black text-xs sm:text-sm text-indigo-950 dark:text-indigo-200">
            AI 집사용 가족 메모
          </h3>
        </div>
        <span class="shrink-0 whitespace-nowrap text-xs bg-indigo-100 dark:bg-indigo-900/80 text-indigo-700 dark:text-indigo-300 font-bold px-2 py-0.5 rounded-full">
          {aiKnowledgeList.length}개 저장됨
        </span>
      </div>
      <p class="text-xs text-gray-500 dark:text-gray-400 mb-3 leading-relaxed">
        가족 취향(엄마 매운거 X), TMI, 집 규칙을 적어두면 AI가 답변할 때 기억하고 맞춤 대답해줘요!
      </p>

      <!-- Knowledge Tag Chips List -->
      <div class="flex flex-wrap gap-1.5 mb-3">
        {#if aiKnowledgeList.length === 0}
          <p class="text-xs text-gray-500 dark:text-gray-400 py-1">등록된 맞춤 메모가 없습니다. 아래에서 추가해보세요!</p>
        {:else}
          {#each aiKnowledgeList as item}
            <div class="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white dark:bg-gray-800 text-gray-800 dark:text-gray-200 text-xs font-bold rounded-xl border border-indigo-100 dark:border-indigo-800/60 shadow-sm">
              <span>💡 {item}</span>
              <button
                type="button"
                on:click={() => handleDeleteKnowledge(item)}
                class="w-10 h-10 -my-3 -mr-3 flex items-center justify-center text-gray-500 dark:text-gray-400 hover:text-red-500 dark:hover:text-red-500 transition-colors rounded-full"
                aria-label="메모 삭제"
              >
                ✕
              </button>
            </div>
          {/each}
        {/if}
      </div>

      <!-- Add Input Form -->
      <form on:submit|preventDefault={handleAddKnowledge} class="flex gap-2">
        <input
          type="text"
          bind:value={newKnowledgeText}
          aria-label="AI 집사용 가족 메모"
          placeholder="예: 엄마 매운음식 못드심, 분리수거 화요일"
          class="flex-1 min-w-0 px-3.5 py-2.5 bg-white dark:bg-gray-900 text-gray-900 dark:text-white rounded-xl text-xs sm:text-sm border border-indigo-100 dark:border-indigo-900/60 focus:outline-none focus:ring-2 focus:ring-indigo-500 transition-all shadow-inner"
        />
        <button
          type="submit"
          disabled={!newKnowledgeText.trim() || isAddingKnowledge}
          class="px-4 py-2.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white rounded-xl text-xs sm:text-sm font-black shadow-md active:scale-95 transition-all shrink-0"
        >
          {isAddingKnowledge ? "저장 중..." : "추가"}
        </button>
      </form>
    </section>
  {/if}

  <!-- Family Butler Modal -->
  <svelte:component
    this={FamilyButlerModal}
    isOpen={isButlerOpen}
    onClose={() => (isButlerOpen = false)}
    {userName}
    {monthlyEvents}
    {dDayEvent}
    {dDayDiff}
    {monthCount}
    {monthUnsettledCount}
    {monthUnsettledAmount}
    {monthTotalAmount}
    {monthUnsettledItems}
    {todayCheckedIn}
    {attendanceStreak}
    {stockCount}
    {stockTotalAmount}
    {aiKnowledgeList}
  />
</div>

