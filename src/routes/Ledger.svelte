<script>
  import { onMount } from "svelte";
  import { api } from "../lib/api.js";
  import { toast, confirmDialog } from "../lib/feedback.js";
  import { formatDate, onResume } from "../lib/utils.js";
  import { readCache, writeCache } from "../lib/cache.js";
  import { currentUser, isAdmin } from "../lib/store.js";
  import { MARKET_PRICE, amountLabel, sumLabel } from "../lib/ledger.js";
  import Spinner from "../lib/components/Spinner.svelte";
  import LoadError from "../lib/components/LoadError.svelte";
  import Modal from "../lib/components/Modal.svelte";


  let ledgerItems = [];
  let isLoading = true;
  let showForm = false;
  let isSubmitting = false;

  const USERS = ["아빠", "엄마", "현구", "범수"];
  const TYPES = ["이체", "지출", "수입"];

  // A new entry starts out from whoever is filling it in, to someone else
  function blankForm() {
    const giver = USERS.includes($currentUser) ? $currentUser : USERS[0];
    return {
      id: null,
      date: formatDate(new Date()),
      type: "이체",
      title: "",
      giver,
      receiver: USERS.find((u) => u !== giver),
      is_settled: false,
      isMarketPrice: false,
    };
  }

  // Form State
  let formData = blankForm();
  let amountText = ""; // the amount as typed: digits with thousands separators

  // Loading failed and there is no saved copy to show instead
  let hasFailed = false;
  const byDate = (a, b) => new Date(a.date) - new Date(b.date);

  async function loadLedger() {
    const cached = readCache("ledger");
    if (cached) {
      ledgerItems = cached.sort(byDate);
      isLoading = false;
    } else {
      isLoading = true;
    }

    const res = await api.getLedger();
    if (res.success) {
      ledgerItems = res.ledger.sort(byDate);
      writeCache("ledger", ledgerItems);
    } else if (!cached) {
      toast("장부 불러오기 실패: " + (res.message || "알 수 없는 오류"), "error");
    }
    hasFailed = !res.success && !cached;
    isLoading = false;
  }

  let viewAsUser = USERS.includes($currentUser) ? $currentUser : "현구";
  let showOnlyMine = false;
  let showOnlyUnsettled = false;


  // Fixed Rules State
  let rules = [];
  let isRulesLoading = false;
  let showRuleModal = false;
  let isRuleSubmitting = false;
  let isBatchSubmitting = false;
  let newRuleDay = 25;
  let newRuleTitle = "범수 정기입금(생활비 + 투자)";
  let newRuleAmount = "";
  let newRuleGiver = "범수";
  let newRuleReceiver = "엄마";

  // Async Action Loading Feedback States
  let settlingId = null;
  let isDeleting = false;
  let deletingRuleId = null;

  onMount(() => {
    loadLedger();
    // 헤더의 '고정 이체 (N)' 개수를 바로 보여주기 위해 미리 로드
    if ($isAdmin) loadRules();
    return onResume(loadLedger);
  });

  async function loadRules() {
    isRulesLoading = true;
    const res = await api.getRules();
    if (res.success) rules = res.rules;
    isRulesLoading = false;
  }

  function openRuleModal() {
    if (!$isAdmin) return toast("관리자만 접근할 수 있습니다.", "info");
    showRuleModal = true;
    loadRules();
  }

  function addRuleAmount(val) {
    newRuleAmount = (cleanAmount(newRuleAmount) + val).toLocaleString();
  }


  async function handleAddRule() {
    const ruleAmount = cleanAmount(newRuleAmount);
    if (!newRuleTitle.trim() || !ruleAmount)
      return toast("내역 이름과 금액을 모두 입력해주세요.", "info");
    const ruleDay = parseInt(newRuleDay);
    if (!(ruleDay >= 1 && ruleDay <= 31)) return toast("이체일은 1~31 사이로 입력해주세요.", "info");
    if (newRuleGiver === newRuleReceiver) return toast("보내는 사람과 받는 사람이 같습니다.", "info");

    isRuleSubmitting = true;
    const payload = {
      day: ruleDay,
      title: newRuleTitle.trim(),
      amount: ruleAmount,
      giver: newRuleGiver,
      receiver: newRuleReceiver,
      type: "이체",
    };

    const res = await api.addRule(payload);
    if (res.success) {
      newRuleTitle = "범수 정기입금(생활비 + 투자)";
      newRuleAmount = "";
      const r = await api.getRules();
      if (r.success) rules = r.rules;
    } else {
      toast("고정 규칙 등록 실패: " + res.message, "error");
    }
    isRuleSubmitting = false;
  }


  async function handleDeleteRule(id) {
    if (!(await confirmDialog("고정 내역을 삭제하시겠습니까?", { danger: true }))) return;
    deletingRuleId = id;
    try {
      const res = await api.deleteRule(id);
      if (res.success) {
        const r = await api.getRules();
        if (r.success) rules = r.rules;
      } else {
        toast("삭제 실패: " + res.message, "error");
      }
    } catch (e) {
      toast("삭제 중 오류가 발생했습니다.", "error");
    } finally {
      deletingRuleId = null;
    }
  }

  async function applyRulesToMonth() {
    if (rules.length === 0) return toast("등록된 고정 내역 규칙이 없습니다.", "info");
    if (
      !(await confirmDialog(
        `${displayMonth}월 장부에 ${rules.length}개의 고정 이체 내역을 일괄 추가하시겠습니까?`,
      ))
    )
      return;

    isBatchSubmitting = true;

    const newItems = [];
    rules.forEach((rule) => {
      const y = displayYear;
      const m = String(displayMonth).padStart(2, "0");
      const lastDay = new Date(displayYear, displayMonth, 0).getDate();
      const dayNum = Math.min(parseInt(rule.day || 1), lastDay);
      const d = String(dayNum).padStart(2, "0");

      const alreadyExists = ledgerItems.some(
        (item) =>
          item.title === rule.title &&
          String(item.date).startsWith(`${y}-${m}`) &&
          item.giver === rule.giver &&
          item.receiver === rule.receiver,
      );
      if (alreadyExists) return;

      newItems.push({
        date: `${y}-${m}-${d}`,
        day: dayNum,
        type: rule.type || "이체",
        title: rule.title,
        amount: cleanAmount(rule.amount),
        giver: rule.giver,
        receiver: rule.receiver,
        is_settled: false,
      });
    });

    if (newItems.length === 0) {
      isBatchSubmitting = false;
      return toast(
        "이번 달에 추가할 내역이 없습니다. (이미 추가된 내역은 중복 방지를 위해 건너뛰었습니다)",
        "info",
      );
    }

    const res = await api.batchAddLedger(newItems);
    if (res.success) {
      toast(`총 ${newItems.length}건이 성공적으로 추가되었습니다!`, "success");
      showRuleModal = false;
      loadLedger();
    } else {
      toast("일괄 추가 실패: " + res.message, "error");
    }
    isBatchSubmitting = false;
  }

  function openAddForm() {
    formData = blankForm();
    amountText = "";
    showForm = true;
  }

  function openEditForm(item) {
    formData = { ...item };
    amountText = item.amount ? item.amount.toLocaleString() : "";
    showForm = true;
  }

  // An amount field only ever holds digits, shown with thousands separators.
  // Anything else typed into it ("5만원", "오천") is dropped on the spot rather than
  // being cut down to a wrong number when saving.
  function formatDigits(value) {
    const digits = value.replace(/\D/g, "").replace(/^0+/, "").slice(0, 10);
    return digits ? Number(digits).toLocaleString() : "";
  }

  function onAmountInput(e) {
    amountText = e.target.value = formatDigits(e.target.value);
  }

  function onRuleAmountInput(e) {
    newRuleAmount = e.target.value = formatDigits(e.target.value);
  }

  const cleanAmount = (v) =>
    parseFloat(String(v).replace(/[^\d.-]/g, "")) || 0;

  async function handleSubmit() {
    const title = formData.title.trim();
    const amount = Number(amountText.replace(/\D/g, ""));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(formData.date)) return toast("날짜를 선택해주세요.", "info");
    if (!title) return toast("내용을 입력해주세요.", "info");
    if (!formData.isMarketPrice && !amount) return toast("금액을 숫자로 입력해주세요.", "info");
    if (!USERS.includes(formData.giver) || !USERS.includes(formData.receiver))
      return toast("누가, 누구에게를 선택해주세요.", "info");
    if (formData.type === "이체" && formData.giver === formData.receiver)
      return toast("주는 사람과 받는 사람이 같습니다.", "info");

    isSubmitting = true;
    let res;

    // The server takes the word itself as the amount of an entry at the going rate
    const { isMarketPrice, ...entry } = formData;
    const payload = { ...entry, title, amount: isMarketPrice ? MARKET_PRICE : amount };

    if (payload.date) {
      payload.day = new Date(payload.date).getDate();
    }

    if (formData.id) {
      res = await api.updateLedger(payload);
    } else {
      res = await api.addLedger(payload);
    }

    if (res.success) {
      showForm = false;
      loadLedger();
    } else {
      toast("저장 실패: " + res.message, "error");
    }
    isSubmitting = false;
  }

  async function handleDelete(id) {
    if (!(await confirmDialog("정말 삭제하시겠습니까?", { danger: true }))) return;

    isDeleting = true;
    try {
      const res = await api.deleteLedger(id);
      if (res.success) {
        showForm = false;
        await loadLedger();
      } else {
        toast("삭제 실패: " + res.message, "error");
      }
    } catch (e) {
      toast("삭제 중 오류가 발생했습니다.", "error");
    } finally {
      isDeleting = false;
    }
  }

  async function toggleSettle(item) {
    if (settlingId) return;
    settlingId = item.id;
    try {
      const res = await api.settleLedger({
        id: item.id,
        is_settled: !item.is_settled,
      });

      if (res.success) {
        await loadLedger();
      } else {
        toast("정산 처리 실패: " + (res.message || "알 수 없는 오류"), "error");
      }
    } catch (e) {
      toast("정산 처리 중 오류가 발생했습니다.", "error");
    } finally {
      settlingId = null;
    }
  }

  function formatAmount(amt) {
    const num = parseFloat(amt);
    if (!isNaN(num) && String(amt).match(/^[\d\.\-]+$/)) {
      return num.toLocaleString();
    }
    return amt;
  }

  let currentDate = new Date();
  $: displayYear = currentDate.getFullYear();
  $: displayMonth = currentDate.getMonth() + 1;

  function prevMonth() {
    currentDate = new Date(
      currentDate.getFullYear(),
      currentDate.getMonth() - 1,
      1,
    );
  }

  function nextMonth() {
    currentDate = new Date(
      currentDate.getFullYear(),
      currentDate.getMonth() + 1,
      1,
    );
  }

  // The month on screen, for the chosen person if asked: what the totals are counted over
  $: monthItems = ledgerItems.filter((item) => {
    const d = new Date(item.date);
    const isMonthMatch =
      d.getFullYear() === displayYear && d.getMonth() + 1 === displayMonth;
    if (!isMonthMatch) return false;

    if (showOnlyMine) {
      return item.giver === viewAsUser || item.receiver === viewAsUser;
    }
    return true;
  });

  $: unsettledItems = monthItems.filter((i) => !i.is_settled);
  // What the list shows
  // What still needs settling comes first, and within each group the latest
  const forList = (a, b) => a.is_settled - b.is_settled || new Date(b.date) - new Date(a.date);
  $: filteredItems = [...(showOnlyUnsettled ? unsettledItems : monthItems)].sort(forList);
  $: unsettledAmount = unsettledItems.reduce(
    (sum, item) => sum + cleanAmount(item.amount),
    0,
  );
  $: hasUnsettledMarketPrice = unsettledItems.some((item) => item.isMarketPrice);

  // Nudge Push State
  let showNudgeModal = false;
  let isSendingNudge = {};
  let isBatchSendingNudge = false;

  // Only unsettled items with type === "이체"
  $: unsettledTransfers = unsettledItems.filter((i) => i.type === "이체");

  // Group unsettled transfers by 'giver' (주는 사람)
  $: debtorsList = Object.values(
    unsettledTransfers.reduce((acc, item) => {
      const giver = item.giver || "미지정";
      if (!acc[giver]) {
        acc[giver] = {
          giver,
          items: [],
        };
      }
      acc[giver].items.push(item);
      return acc;
    }, {}),
  );

  function openNudgeModal() {
    if (!$isAdmin) return toast("관리자만 독촉할 수 있습니다.", "info");
    if (debtorsList.length === 0) {
      return toast("현재 미정산된 이체 내역이 없습니다! 🎉", "info");
    }
    showNudgeModal = true;
  }

  async function sendNudgePush(debtor) {
    isSendingNudge = { ...isSendingNudge, [debtor.giver]: true };

    const title = `[${displayMonth}월 장부 이체 알림] 💸`;
    const body = `${debtor.giver}님, ${displayMonth}월 미정산 이체 ${sumLabel(debtor.items)}(${debtor.items.length}건)이 있습니다. 확인 후 정산해주세요! 🙏`;

    try {
      const res = await api.sendPushNotification({
        target_user: debtor.giver,
        title,
        body,
        url: `${window.location.origin}${window.location.pathname}#/ledger`,
      });

      if (res && res.success) {
        toast(`${debtor.giver}님에게 푸쉬 알림을 성공적으로 보냈습니다! 🚀`, "success");
      } else {
        toast(
          `[알림 발송 상태]\n서버 응답: ${res?.message || "기기 미등록"}\n\n※ ${debtor.giver}님의 기기에서 '설정' ➔ '알림 권한 허용 및 기기 등록'을 완료했는지 확인해주세요!`,
          "error",
        );
      }
    } catch (e) {
      toast("푸쉬 발송 중 오류가 발생했습니다: " + e.message, "error");
    } finally {
      isSendingNudge = { ...isSendingNudge, [debtor.giver]: false };
    }
  }

  async function sendAllNudgePush() {
    if (
      !(await confirmDialog(
        `미정산 이체가 있는 모든 가족(${debtorsList.length}명)에게 푸쉬 알림을 보낼까요?`,
      ))
    )
      return;
    isBatchSendingNudge = true;

    let successCount = 0;
    let serverMessages = [];

    for (const debtor of debtorsList) {
      const title = `[${displayMonth}월 장부 이체 알림] 💸`;
      const body = `${debtor.giver}님, ${displayMonth}월 미정산 이체 ${sumLabel(debtor.items)}(${debtor.items.length}건)이 있습니다. 확인 후 정산해주세요! 🙏`;

      try {
        const res = await api.sendPushNotification({
          target_user: debtor.giver,
          title,
          body,
          url: `${window.location.origin}${window.location.pathname}#/ledger`,
        });
        if (res && res.success) {
          successCount++;
        } else if (res && res.message) {
          serverMessages.push(`${debtor.giver}: ${res.message}`);
        }
      } catch (e) {
        serverMessages.push(`${debtor.giver}: ${e.message}`);
      }
    }

    isBatchSendingNudge = false;

    if (serverMessages.length > 0 && successCount === 0) {
      toast(
        `[알림 발송 상태]\n서버 응답: ${serverMessages[0]}\n\n※ 상대방 기기가 '설정' 화면에서 '알림 허용 및 기기 등록'을 완료했는지 확인해주세요!`,
        "error",
      );
    } else {
      toast(
        `총 ${debtorsList.length}명 중 ${successCount}명에게 푸쉬 알림 발송 완료! 🚀`,
        "success",
      );
    }
  }

</script>

<div class="space-y-6 max-w-md mx-auto relative">
  <h1 class="sr-only">가족 장부</h1>
  <!-- Header Card -->
  <header
    class="relative overflow-hidden rounded-[2.5rem] bg-gradient-to-br from-indigo-600 via-indigo-700 to-purple-800 p-7 text-white shadow-xl space-y-5"
  >
    <div class="relative z-10 space-y-4">
      <!-- Tier 1: Month Nav & Nudge Button -->
      <div class="flex flex-wrap justify-between items-center gap-2">
        <div class="flex items-center gap-1 bg-black/20 rounded-2xl px-3 py-1.5 backdrop-blur-md">
          <button
            type="button"
            on:click={prevMonth}
            class="w-10 h-10 -my-2 flex items-center justify-center text-indigo-200 hover:text-white active:scale-75 transition-all"
            aria-label="이전 달"
          >
            <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M15 19l-7-7 7-7" />
            </svg>
          </button>
          <span class="text-white font-black text-sm tracking-wider whitespace-nowrap">
            {displayYear}.{String(displayMonth).padStart(2, "0")}
          </span>
          <button
            type="button"
            on:click={nextMonth}
            class="w-10 h-10 -my-2 flex items-center justify-center text-indigo-200 hover:text-white active:scale-75 transition-all"
            aria-label="다음 달"
          >
            <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M9 5l7 7-7 7" />
            </svg>
          </button>
        </div>

        {#if $isAdmin}
          <button
            type="button"
            on:click={openNudgeModal}
            class="shrink-0 whitespace-nowrap text-xs bg-white/20 hover:bg-white/30 text-white px-3 py-2.5 rounded-2xl font-bold backdrop-blur-md active:scale-95 transition-all flex items-center gap-1.5 border border-white/20"
          >
            <span>📢</span> 독촉하기
          </button>
        {/if}
      </div>

      <!-- Tier 2: Unsettled Big Hero -->
      <div class="text-center py-2 space-y-1">
        <span class="text-indigo-200 text-xs font-bold uppercase tracking-widest block">
          {displayMonth}월 미정산 금액
        </span>

        <div class="flex items-baseline justify-center gap-1">
          {#if hasUnsettledMarketPrice && unsettledAmount === 0}
            <p class="text-4xl font-black tracking-tight text-white">{MARKET_PRICE}</p>
          {:else}
            <p class="text-4xl font-black tracking-tight text-white">
              {hasFailed ? "-" : unsettledAmount.toLocaleString()}
            </p>
            <span class="text-lg font-bold text-indigo-200 whitespace-nowrap">
              원{hasUnsettledMarketPrice ? ` + ${MARKET_PRICE}` : ""}
            </span>
          {/if}
        </div>
        <p class="text-xs text-indigo-300 font-medium">
          {#if hasFailed}
            불러오지 못해 금액을 알 수 없습니다
          {:else}
            총 이체 예정 {sumLabel(monthItems)} · 미정산 {unsettledItems.length}건
          {/if}
        </p>
      </div>

      <!-- Tier 3: Filters & Rules Button -->
      <div class="pt-2 border-t border-white/15">
        <div class="flex items-center gap-1.5">
          <select
            bind:value={viewAsUser}
            aria-label="기준 사용자"
            disabled={!$isAdmin}
            class="bg-black/25 text-indigo-100 text-xs font-bold py-2.5 px-2.5 rounded-xl border-none outline-none backdrop-blur-md"
          >
            {#each USERS as u}<option value={u}>{u}</option>{/each}
          </select>
          <button
            type="button"
            on:click={() => (showOnlyMine = !showOnlyMine)}
            aria-pressed={showOnlyMine}
            class="text-xs font-bold px-2.5 py-2.5 rounded-xl transition-all border {showOnlyMine
              ? 'bg-white text-indigo-700 border-white shadow-sm'
              : 'bg-black/20 text-indigo-200 border-transparent hover:bg-black/30'}"
          >
            내 내역만
          </button>
          <button
            type="button"
            on:click={() => (showOnlyUnsettled = !showOnlyUnsettled)}
            aria-pressed={showOnlyUnsettled}
            class="text-xs font-bold px-2.5 py-2.5 rounded-xl transition-all border {showOnlyUnsettled
              ? 'bg-white text-indigo-700 border-white shadow-sm'
              : 'bg-black/20 text-indigo-200 border-transparent hover:bg-black/30'}"
          >
            미정산만
          </button>
        </div>
      </div>
    </div>

    <!-- Decor -->
    <div class="absolute -right-10 -top-10 w-40 h-40 bg-white/10 rounded-full blur-2xl"></div>
    <div class="absolute -left-10 -bottom-10 w-40 h-40 bg-purple-400/20 rounded-full blur-2xl"></div>
  </header>

  {#if $isAdmin}
    <div class="flex gap-2">
      <button
        type="button"
        on:click={openAddForm}
        class="flex-1 py-4 rounded-3xl font-black text-sm text-white bg-indigo-600 hover:bg-indigo-700 shadow-md active:scale-[0.98] transition-all"
      >
        ➕ 새 내역 추가
      </button>
      <button
        type="button"
        on:click={openRuleModal}
        class="shrink-0 px-5 py-4 rounded-3xl font-black text-sm text-indigo-700 dark:text-indigo-200 bg-white dark:bg-gray-800 border border-indigo-100 dark:border-gray-700 shadow-sm active:scale-[0.98] transition-all"
      >
        📌 고정 이체 <span class="text-indigo-400 dark:text-indigo-400">{rules.length}</span>
      </button>
    </div>
  {/if}

  <!-- Items List -->
  <div class="space-y-3">
    {#if isLoading}
      <div class="flex flex-col items-center justify-center py-16">
        <Spinner label="장부를 불러오는 중..." />
      </div>
    {:else if hasFailed}
      <LoadError message="장부를 불러오지 못했습니다." on:retry={loadLedger} />
    {:else if filteredItems.length === 0}
      <div class="bg-white dark:bg-gray-800 rounded-3xl p-10 text-center shadow-sm border border-gray-100 dark:border-gray-700 text-gray-500 dark:text-gray-400">
        <span class="text-4xl block mb-2">💸</span>
        <p class="text-sm font-bold text-gray-600 dark:text-gray-300">
          {showOnlyUnsettled ? "미정산 내역이 없습니다." : "내역이 없습니다."}
        </p>
        {#if $isAdmin && !showOnlyUnsettled}
          <p class="text-xs text-gray-500 dark:text-gray-400 mt-1">위의 '새 내역 추가' 버튼으로 추가해보세요!</p>
        {/if}
      </div>
    {:else}
      {#each filteredItems as item (item.id)}
        <div
          class="bg-white dark:bg-gray-800 rounded-3xl p-4 shadow-sm border border-gray-100 dark:border-gray-700 flex justify-between items-center gap-3 active:scale-[0.99] transition-all relative overflow-hidden group"
        >
          <!-- Left Color Bar -->
          <div
            class="absolute left-0 top-0 bottom-0 w-1.5 {item.is_settled
              ? 'bg-gray-200 dark:bg-gray-700'
              : 'bg-rose-500'}"
          ></div>

          <!-- Item Details -->
          <svelte:element
            this={$isAdmin ? "button" : "div"}
            type={$isAdmin ? "button" : undefined}
            class="pl-2 flex-1 min-w-0 text-left {$isAdmin ? 'cursor-pointer' : ''}"
            on:click={() => $isAdmin && openEditForm(item)}
            role={$isAdmin ? undefined : "presentation"}
          >
            <div class="flex items-center gap-2 mb-1">
              <span class="text-xs font-black px-2 py-0.5 rounded-md bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300">
                {new Date(item.date).getDate()}일
              </span>
              <span class="text-xs font-bold text-indigo-600 dark:text-indigo-400">
                {item.type}
              </span>
            </div>

            <h3
              class="font-black text-sm text-gray-900 dark:text-white {item.is_settled
                ? 'line-through opacity-50'
                : ''}"
            >
              {item.title}
            </h3>

            <div class="flex items-center gap-1.5 text-xs font-bold text-gray-500 dark:text-gray-400 mt-0.5">
              <span>{item.giver}</span>
              <span class="text-gray-400 dark:text-gray-500">→</span>
              <span>{item.receiver}</span>
              {#if $isAdmin}
                <span class="text-xs text-indigo-400 ml-1">✏️ 수정</span>
              {/if}
            </div>
          </svelte:element>

          <!-- Amount & Settle Toggle -->
          <div class="flex flex-col items-end gap-1.5 text-right">
            <span
              class="font-black text-base {item.is_settled
                ? 'text-gray-500 dark:text-gray-400'
                : 'text-gray-900 dark:text-white'}"
            >
              {#if item.isMarketPrice}
                {MARKET_PRICE}
              {:else}
                {formatAmount(item.amount)}<span class="text-xs font-normal">원</span>
              {/if}
            </span>

            <button
              type="button"
              disabled={settlingId === item.id}
              on:click|stopPropagation={() => toggleSettle(item)}
              class="inline-flex items-center justify-center min-w-[84px] min-h-[40px] text-xs font-bold px-3.5 py-2 rounded-full border transition-all active:scale-90 {settlingId === item.id ? 'opacity-60 cursor-not-allowed' : ''} {item.is_settled
                ? 'border-gray-200 text-gray-400 bg-gray-50 dark:bg-gray-700/50 dark:border-gray-600'
                : 'border-rose-200 text-rose-600 bg-rose-50 hover:bg-rose-100 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800'}"
            >
              {#if settlingId === item.id}
                <svg class="animate-spin -ml-0.5 mr-1 h-3 w-3 text-current" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                  <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
                  <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z"></path>
                </svg>
                <span>처리중</span>
              {:else}
                <span>{item.is_settled ? "✓ 정산완료" : "⏳ 미정산"}</span>
              {/if}
            </button>
          </div>
        </div>
      {/each}
    {/if}
  </div>

  <!-- Add/Edit Modal -->
  {#if showForm}
    <Modal
      label={formData.id ? "내역 수정" : "새로운 내역 등록"}
      on:close={() => (showForm = false)}
    >
      <div class="flex justify-between items-center">
        <h2 class="text-lg font-black text-gray-900 dark:text-white">
          {formData.id ? "내역 수정" : "새로운 내역 등록"}
        </h2>
        {#if formData.id}
          <button
            type="button"
            disabled={isDeleting || isSubmitting}
            on:click={() => handleDelete(formData.id)}
            class="text-rose-500 hover:text-rose-600 disabled:opacity-40 text-xs font-bold p-1 flex items-center gap-1"
          >
            {#if isDeleting}
              <svg class="animate-spin h-3 w-3 text-current" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
                <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z"></path>
              </svg>
              <span>삭제 중...</span>
            {:else}
              <span>삭제</span>
            {/if}
          </button>
        {/if}
      </div>

      <div class="space-y-3">
        <div class="grid grid-cols-2 gap-2">
          <div>
            <label for="ledger-date" class="text-xs font-bold text-gray-500 dark:text-gray-400 block mb-1">날짜</label>
            <input
              id="ledger-date"
              type="date"
              bind:value={formData.date}
              class="w-full bg-gray-50 dark:bg-gray-900 text-gray-900 dark:text-white rounded-xl px-3 py-2.5 text-xs font-bold outline-none border border-gray-200 dark:border-gray-700"
            />
          </div>
          <div>
            <label for="ledger-type" class="text-xs font-bold text-gray-500 dark:text-gray-400 block mb-1">분류</label>
            <select
              id="ledger-type"
              bind:value={formData.type}
              class="w-full bg-gray-50 dark:bg-gray-900 text-gray-900 dark:text-white rounded-xl px-3 py-2.5 text-xs font-bold outline-none border border-gray-200 dark:border-gray-700"
            >
              {#each TYPES as t}<option value={t}>{t}</option>{/each}
            </select>
          </div>
        </div>

        <div>
          <label for="ledger-title" class="text-xs font-bold text-gray-500 dark:text-gray-400 block mb-1">내용</label>
          <input
            id="ledger-title"
            type="text"
            bind:value={formData.title}
            placeholder="예: 마트 장보기, 용돈 등"
            class="w-full bg-gray-50 dark:bg-gray-900 text-gray-900 dark:text-white rounded-xl px-3.5 py-3 font-bold text-sm outline-none border border-gray-200 dark:border-gray-700"
          />
        </div>

        <div>
          <div class="flex items-center justify-between mb-1">
            <label for="ledger-amount" class="text-xs font-bold text-gray-500 dark:text-gray-400">금액 (원)</label>
            <!-- For an amount not known yet: the entry then reads 싯가 in place of a number -->
            <label class="flex items-center gap-1.5 py-1 text-xs font-bold text-gray-700 dark:text-gray-300 cursor-pointer">
              <input
                type="checkbox"
                bind:checked={formData.isMarketPrice}
                class="w-4 h-4 text-indigo-600 rounded"
              />
              {MARKET_PRICE}
            </label>
          </div>
          <input
            id="ledger-amount"
            type="text"
            inputmode="numeric"
            autocomplete="off"
            value={formData.isMarketPrice ? MARKET_PRICE : amountText}
            on:input={onAmountInput}
            disabled={formData.isMarketPrice}
            placeholder="0"
            class="w-full bg-gray-50 dark:bg-gray-900 text-gray-900 dark:text-white rounded-xl px-3.5 py-3 text-lg font-black outline-none border border-gray-200 dark:border-gray-700 disabled:text-gray-500 dark:disabled:text-gray-400"
          />
        </div>

        <div class="grid grid-cols-[1fr_auto_1fr] gap-2 items-center">
          <div>
            <label for="ledger-giver" class="text-xs font-bold text-gray-500 dark:text-gray-400 block mb-1">누가</label>
            <select
              id="ledger-giver"
              bind:value={formData.giver}
              class="w-full bg-gray-50 dark:bg-gray-900 text-gray-900 dark:text-white rounded-xl px-3 py-2.5 text-xs font-bold outline-none border border-gray-200 dark:border-gray-700"
            >
              {#each USERS as u}<option value={u}>{u}</option>{/each}
            </select>
          </div>
          <span class="text-gray-500 dark:text-gray-400 font-bold mt-5">→</span>
          <div>
            <label for="ledger-receiver" class="text-xs font-bold text-gray-500 dark:text-gray-400 block mb-1">누구에게</label>
            <select
              id="ledger-receiver"
              bind:value={formData.receiver}
              class="w-full bg-gray-50 dark:bg-gray-900 text-gray-900 dark:text-white rounded-xl px-3 py-2.5 text-xs font-bold outline-none border border-gray-200 dark:border-gray-700"
            >
              {#each USERS as u}<option value={u}>{u}</option>{/each}
            </select>
          </div>
        </div>

        <label
          class="flex items-center gap-2 p-3 bg-gray-50 dark:bg-gray-900 rounded-2xl cursor-pointer border border-gray-200 dark:border-gray-700"
        >
          <input
            type="checkbox"
            bind:checked={formData.is_settled}
            class="w-4 h-4 text-indigo-600 rounded"
          />
          <span class="text-xs font-bold text-gray-700 dark:text-gray-300">정산 완료 처리</span>
        </label>
      </div>

      <div class="flex gap-2 pt-2">
        <button
          type="button"
          on:click={() => (showForm = false)}
          class="flex-1 py-3.5 font-bold text-xs text-gray-500 bg-gray-100 dark:bg-gray-700 rounded-2xl active:scale-95 transition-all"
        >
          취소
        </button>
        <button
          type="button"
          on:click={handleSubmit}
          disabled={isSubmitting}
          class="flex-1 py-3.5 font-black text-xs text-white bg-indigo-600 hover:bg-indigo-700 rounded-2xl shadow-md active:scale-95 transition-all disabled:opacity-40"
        >
          {isSubmitting ? "저장 중..." : "저장하기"}
        </button>
      </div>
    </Modal>
  {/if}

  <!-- Simplified Fixed Rules Modal -->
  {#if showRuleModal}
    <Modal
      label="매월 고정 이체 관리"
      class="max-w-sm p-6 space-y-4"
      on:close={() => (showRuleModal = false)}
    >
      <div class="flex justify-between items-center">
        <div>
          <h2 class="text-lg font-black text-gray-900 dark:text-white flex items-center gap-1.5">
            📌 매월 고정 이체 관리
          </h2>
          <p class="text-xs text-gray-500 dark:text-gray-400">용돈/관리비 등 매달 반복되는 이체 내역</p>
        </div>
        <button
          type="button"
          on:click={() => (showRuleModal = false)}
          class="w-10 h-10 shrink-0 flex items-center justify-center bg-gray-100 dark:bg-gray-700 text-gray-500 dark:text-gray-300 rounded-full text-sm font-bold"
          aria-label="닫기"
        >
          ✕
        </button>
      </div>

      <!-- 1-Click Batch Apply Button -->
      <div class="bg-indigo-50 dark:bg-indigo-950/40 p-4 rounded-2xl border border-indigo-100 dark:border-indigo-800 space-y-2">
        <div class="flex justify-between items-center text-xs font-bold text-indigo-950 dark:text-indigo-200">
          <span>{displayMonth}월 장부로 일괄 가져오기</span>
          <span class="text-indigo-600 dark:text-indigo-400">{rules.length}개 규칙</span>
        </div>
        <button
          type="button"
          on:click={applyRulesToMonth}
          disabled={isBatchSubmitting || rules.length === 0}
          class="w-full py-3 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-black shadow-md active:scale-95 transition-all disabled:opacity-40"
        >
          {isBatchSubmitting ? "추가하는 중..." : `📋 ${displayMonth}월 장부에 즉시 등록하기`}
        </button>
      </div>

      <!-- Rules List: all of it, the pop-up itself scrolls -->
      <div class="space-y-2">
        {#if isRulesLoading && rules.length === 0}
          <Spinner label="고정 이체 불러오는 중..." />
        {:else if rules.length === 0}
          <div class="text-center py-6 text-gray-500 dark:text-gray-400 text-xs bg-gray-50 dark:bg-gray-900 rounded-2xl">
            아직 등록된 고정 이체 규칙이 없습니다.<br />아래 폼에서 규칙을 등록해보세요!
          </div>
        {:else}
          {#each rules as rule}
            <div class="bg-gray-50 dark:bg-gray-900 p-3.5 rounded-2xl flex justify-between items-center gap-2 border border-gray-100 dark:border-gray-700">
              <div class="min-w-0">
                <div class="flex items-start gap-1.5">
                  <span class="shrink-0 whitespace-nowrap text-xs bg-indigo-100 dark:bg-indigo-900/60 text-indigo-700 dark:text-indigo-300 font-black px-1.5 py-0.5 rounded">
                    매월 {rule.day}일
                  </span>
                  <span class="font-bold text-xs text-gray-900 dark:text-white">
                    {rule.title}
                  </span>
                </div>
                <p class="text-xs font-black text-indigo-600 dark:text-indigo-400 mt-1">
                  {formatAmount(rule.amount)}원 <span class="text-xs text-gray-500 dark:text-gray-400 font-normal">({rule.giver} → {rule.receiver})</span>
                </p>
              </div>
              <button
                type="button"
                disabled={deletingRuleId === rule.id}
                on:click={() => handleDeleteRule(rule.id)}
                class="w-10 h-10 shrink-0 text-gray-500 dark:text-gray-400 hover:text-rose-500 dark:hover:text-rose-500 disabled:opacity-40 transition-colors text-sm flex items-center justify-center"
                aria-label="고정 이체 삭제"
              >
                {#if deletingRuleId === rule.id}
                  <svg class="animate-spin h-3.5 w-3.5 text-rose-500" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                    <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
                    <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z"></path>
                  </svg>
                {:else}
                  🗑️
                {/if}
              </button>
            </div>
          {/each}
        {/if}
      </div>

      <!-- Add New Fixed Rule Form -->
      <div class="p-4 bg-gray-50 dark:bg-gray-900 rounded-2xl space-y-3 border border-gray-100 dark:border-gray-700">
        <span class="text-xs font-black text-gray-800 dark:text-gray-200 block">
          ➕ 새 고정 이체 규칙 등록
        </span>

        <!-- Day & Title -->
        <div class="flex gap-2">
          <div class="flex items-center gap-1 bg-white dark:bg-gray-800 px-2.5 py-2 rounded-xl border border-gray-200 dark:border-gray-700 shrink-0">
            <span class="text-xs text-gray-500 dark:text-gray-400 font-bold">매월</span>
            <input
              type="number"
              min="1"
              max="31"
              bind:value={newRuleDay}
              aria-label="매월 이체일"
              class="w-7 text-center text-xs font-black bg-transparent text-gray-900 dark:text-white outline-none"
            />
            <span class="text-xs text-gray-500 dark:text-gray-400 font-bold">일</span>
          </div>
          <input
            type="text"
            bind:value={newRuleTitle}
            aria-label="내역 이름"
            placeholder="내역 이름 (예: 범수 정기입금)"
            class="flex-1 min-w-0 bg-white dark:bg-gray-800 text-gray-900 dark:text-white px-3 py-2 rounded-xl text-xs font-bold outline-none border border-gray-200 dark:border-gray-700"
          />
        </div>

        <!-- Amount + Quick Buttons -->
        <div class="space-y-1.5">
          <div class="relative">
            <input
              type="text"
              inputmode="numeric"
              autocomplete="off"
              value={newRuleAmount}
              on:input={onRuleAmountInput}
              aria-label="이체 금액"
              placeholder="이체 금액 입력"
              class="w-full bg-white dark:bg-gray-800 text-gray-900 dark:text-white px-3 py-2.5 rounded-xl text-xs font-black outline-none border border-gray-200 dark:border-gray-700 pr-8"
            />
            <span class="absolute right-3 top-2.5 text-xs text-gray-500 dark:text-gray-400 font-bold">원</span>
          </div>
          <div class="flex gap-1">
            <button
              type="button"
              on:click={() => addRuleAmount(100000)}
              class="flex-1 py-2 bg-white dark:bg-gray-800 text-xs font-bold text-gray-600 dark:text-gray-300 rounded-lg border border-gray-200 dark:border-gray-700 active:scale-95"
            >
              +10만
            </button>
            <button
              type="button"
              on:click={() => addRuleAmount(300000)}
              class="flex-1 py-2 bg-white dark:bg-gray-800 text-xs font-bold text-gray-600 dark:text-gray-300 rounded-lg border border-gray-200 dark:border-gray-700 active:scale-95"
            >
              +30만
            </button>
            <button
              type="button"
              on:click={() => addRuleAmount(500000)}
              class="flex-1 py-2 bg-white dark:bg-gray-800 text-xs font-bold text-gray-600 dark:text-gray-300 rounded-lg border border-gray-200 dark:border-gray-700 active:scale-95"
            >
              +50만
            </button>
            <button
              type="button"
              on:click={() => addRuleAmount(1000000)}
              class="flex-1 py-2 bg-white dark:bg-gray-800 text-xs font-bold text-gray-600 dark:text-gray-300 rounded-lg border border-gray-200 dark:border-gray-700 active:scale-95"
            >
              +100만
            </button>
          </div>
        </div>

        <!-- Giver -> Receiver -->
        <div class="grid grid-cols-[1fr_auto_1fr] gap-1.5 items-center">
          <div class="space-y-0.5">
            <span class="text-xs font-bold text-gray-500 dark:text-gray-400 pl-1">보내는 사람</span>
            <select
              bind:value={newRuleGiver}
              aria-label="보내는 사람"
              class="w-full bg-white dark:bg-gray-800 text-gray-900 dark:text-white px-2.5 py-1.5 rounded-xl text-xs font-bold outline-none border border-gray-200 dark:border-gray-700"
            >
              {#each USERS as u}<option value={u}>{u}</option>{/each}
            </select>
          </div>
          <span class="text-gray-500 dark:text-gray-400 text-xs font-bold pt-3">➔</span>
          <div class="space-y-0.5">
            <span class="text-xs font-bold text-gray-500 dark:text-gray-400 pl-1">받는 사람</span>
            <select
              bind:value={newRuleReceiver}
              aria-label="받는 사람"
              class="w-full bg-white dark:bg-gray-800 text-gray-900 dark:text-white px-2.5 py-1.5 rounded-xl text-xs font-bold outline-none border border-gray-200 dark:border-gray-700"
            >
              {#each USERS as u}<option value={u}>{u}</option>{/each}
            </select>
          </div>
        </div>

        <!-- Submit Button -->
        <button
          type="button"
          on:click={handleAddRule}
          disabled={isRuleSubmitting}
          class="w-full py-3 bg-gray-900 hover:bg-black dark:bg-white dark:text-gray-900 text-white rounded-xl text-xs font-black active:scale-95 transition-all shadow-sm disabled:opacity-40"
        >
          {isRuleSubmitting ? "등록 중..." : "고정 이체 규칙 저장하기"}
        </button>
      </div>
    </Modal>
  {/if}



  <!-- Nudge Push Modal (이체 기록 한정, 주는 사람별 선택 푸쉬) -->
  {#if showNudgeModal}
    <Modal
      label="이체 독촉 푸쉬 발송"
      class="max-w-sm p-6 space-y-4 flex flex-col"
      on:close={() => (showNudgeModal = false)}
    >
      <div class="flex justify-between items-center shrink-0">
        <div>
          <h2 class="text-lg font-black text-gray-900 dark:text-white flex items-center gap-1.5">
            📢 이체 독촉 푸쉬 발송
          </h2>
          <p class="text-xs text-gray-500 dark:text-gray-400">
            미정산 이체 내역이 있는 '주는 사람'에게 푸쉬를 보냅니다.
          </p>
        </div>
        <button
          type="button"
          on:click={() => (showNudgeModal = false)}
          class="w-10 h-10 shrink-0 flex items-center justify-center bg-gray-100 dark:bg-gray-700 text-gray-500 dark:text-gray-300 rounded-full text-sm font-bold"
          aria-label="닫기"
        >
          ✕
        </button>
      </div>

      <!-- All Givers Batch Send Button -->
      {#if debtorsList.length > 1}
        <button
          type="button"
          on:click={sendAllNudgePush}
          disabled={isBatchSendingNudge}
          class="w-full py-3 bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-700 hover:to-purple-700 text-white rounded-2xl font-black text-xs shadow-md active:scale-95 transition-all disabled:opacity-40 flex items-center justify-center gap-2"
        >
          <span>⚡</span>
          <span>{isBatchSendingNudge ? "일괄 발송 중..." : `모두에게 한 번에 푸쉬 보내기 (${debtorsList.length}명)`}</span>
        </button>
      {/if}

      <!-- Debtors List -->
      <div class="flex-1 overflow-y-auto space-y-3 pr-1">
        {#each debtorsList as debtor}
          <div class="bg-gray-50 dark:bg-gray-900 p-4 rounded-2xl border border-gray-100 dark:border-gray-700 space-y-3">
            <!-- Giver Header -->
            <div class="flex justify-between items-center">
              <div class="flex items-center gap-2">
                <span class="text-xl p-1.5 bg-white dark:bg-gray-800 rounded-xl leading-none shadow-sm">
                  {debtor.giver === "엄마" ? "👩" : debtor.giver === "아빠" ? "👨" : debtor.giver === "범수" ? "👦" : "🧑"}
                </span>
                <div>
                  <p class="text-xs font-black text-gray-900 dark:text-white leading-tight">
                    {debtor.giver} (주는 사람)
                  </p>
                  <p class="text-xs text-gray-500 dark:text-gray-400">
                    미정산 이체 {debtor.items.length}건
                  </p>
                </div>
              </div>

              <span class="text-sm font-black text-rose-600 dark:text-rose-400">
                {sumLabel(debtor.items)}
              </span>
            </div>

            <!-- Unsettled items preview -->
            <div class="space-y-1 bg-white dark:bg-gray-800 p-2.5 rounded-xl border border-gray-100 dark:border-gray-700 text-xs">
              {#each debtor.items as it}
                <div class="flex justify-between items-center text-gray-600 dark:text-gray-300">
                  <span class="truncate max-w-[170px]">• {it.title} ({new Date(it.date).getDate()}일)</span>
                  <span class="font-bold text-gray-800 dark:text-gray-200">
                    {amountLabel(it)}
                  </span>
                </div>
              {/each}
            </div>

            <!-- Send Button -->
            <button
              type="button"
              on:click={() => sendNudgePush(debtor)}
              disabled={isSendingNudge[debtor.giver]}
              class="w-full py-2.5 bg-rose-500 hover:bg-rose-600 disabled:opacity-40 text-white rounded-xl text-xs font-bold active:scale-95 transition-all shadow-sm flex items-center justify-center gap-1.5"
            >
              <span>🔔</span>
              <span>{isSendingNudge[debtor.giver] ? "푸쉬 발송 중..." : `${debtor.giver}에게 푸쉬 알림 발송`}</span>
            </button>
          </div>
        {/each}
      </div>
    </Modal>
  {/if}

</div>
