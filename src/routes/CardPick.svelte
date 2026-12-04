<script>
    import { onMount } from "svelte";
    import { fade, scale } from "svelte/transition";
    import { flip } from "svelte/animate";
    import { navigate } from "svelte-routing";
    import { isAdmin, base, currentUser } from "../lib/store.js";
    import { api } from "../lib/api.js";
    import { toast, confirmDialog } from "../lib/feedback.js";
    import { readCache, writeCache } from "../lib/cache.js";
    import { formatDate } from "../lib/utils.js";
    import { REWARD_LABELS, REWARD_WAITING, hasDrawn } from "../lib/rewards.js";

    // --- 상태 관리 ---
    let amounts = []; // 구글 시트에서 가져온 금액 리스트
    let isLoading = true;

    // 카드 상태
    let cards = [];
    let shuffling = false;
    let selectedCard = null;
    let revealed = false;
    let revealedAmount = "";

    // 관리자
    let newAmount = "";
    let isAdding = false;

    /** 금액 리스트 가져오기 */
    async function fetchAmounts() {
        // 캐시 먼저 그리고, 뒤에서 갱신 (SWR)
        const cached = readCache("cardpick_amounts");
        if (cached) {
            amounts = cached;
            initializeCards();
            isLoading = false;
        } else {
            isLoading = true;
        }

        try {
            const data = await api.getManagement("cardpick");
            if (data.success) {
                const fresh = data.data.map((item) => item.value);
                writeCache("cardpick_amounts", fresh);
                // 값이 바뀐 경우에만 재배치 (진행 중인 판 리셋 방지)
                if (JSON.stringify(fresh) !== JSON.stringify(amounts)) {
                    amounts = fresh;
                    initializeCards();
                }
            }
        } catch (e) {
            console.error("데이터 로드 실패:", e);
            // 기본값 (캐시로 이미 깔린 판은 유지)
            if (amounts.length === 0) {
                amounts = ["5,000원", "10,000원", "15,000원", "20,000원"];
                initializeCards();
            }
        } finally {
            isLoading = false;
        }
    }

    /** 관리자 금액 추가 */
    async function addAmount() {
        if (!newAmount.trim() || isAdding) return;
        isAdding = true;

        try {
            const data = await api.addManagement("cardpick", newAmount);
            if (data.success) {
                newAmount = "";
                await fetchAmounts();
            }
        } catch (e) {
            toast("추가 중 오류가 발생했습니다.", "error");
        } finally {
            isAdding = false;
        }
    }

    // --- Admin: one-off rewards handed to a family member ---
    // Shown from the copy saved last time, so the form has its names before the server answers
    const savedRewards = readCache("reward_admin");
    let rewards = savedRewards?.rewards ?? []; // those waiting, then the last few taken
    let members = savedRewards?.members ?? []; // who one can go to, the admin included
    // The admin is on the list to try a reward out on themselves, but is rarely who it is for
    const firstOther = () => members.find((member) => member !== $currentUser) ?? members[0] ?? "";
    let rewardTo = firstOther();
    let rewardNote = "";
    let isSendingReward = false;
    let rewardsFailed = false;

    async function fetchRewards() {
        const res = await api.getRewards();
        rewardsFailed = !res.success;
        if (!res.success) return;
        rewards = res.rewards || [];
        members = res.members || [];
        writeCache("reward_admin", { rewards, members });
        if (!members.includes(rewardTo)) rewardTo = firstOther();
    }

    async function sendReward() {
        const receiver = rewardTo;
        const note = rewardNote.trim();
        if (!receiver || !note || isSendingReward) return;
        isSendingReward = true;
        const res = await api.addReward({ receiver, note });
        isSendingReward = false;
        if (!res.success) return toast(res.message || "보상을 전달하지 못했습니다.", "error");

        rewardNote = "";
        toast(`${receiver}님에게 보상을 전달했어요.`, "success");
        fetchRewards();
        // The reward shows on the receiver's home either way; the push only says so sooner
        const push = await api.sendPushNotification({
            target_user: receiver,
            title: "용돈 보상이 생겼어요 🎁",
            body: `${note} · 홈에서 카드를 뽑아보세요!`,
            url: `${window.location.origin}${base}/`,
        });
        if (!push.success) toast("알림은 보내지 못했어요. 받는 사람의 홈 화면에는 표시됩니다.", "info");
    }

    async function cancelReward(reward) {
        const sure = await confirmDialog(`${reward.receiver}님에게 준 「${reward.note}」 보상을 취소할까요?`, {
            danger: true,
            confirmText: "보상 취소",
        });
        if (!sure) return;
        const res = await api.deleteReward(reward.id);
        if (!res.success) toast(res.message || "보상을 취소하지 못했습니다.", "error");
        fetchRewards();
    }

    /** 카드 초기화 및 셔플 */
    function initializeCards() {
        cards = amounts.map((amount, i) => ({
            id: i,
            amount,
            // 모든 카드 뒷면 색상 통일 (예측 불가하도록)
            color: "from-indigo-500 to-purple-600",
            flipped: false,
            x: 0,
            y: 0,
        }));
        shuffleCards();
    }

    /** 셔플 애니메이션 */
    async function shuffleCards() {
        if (shuffling || cards.length === 0) return;
        // A reward visit gets exactly one draw
        if (isRewardVisit && pickLocked) return;

        shuffling = true;
        selectedCard = null;
        revealed = false;
        pickLocked = false;
        revealedAmount = "";

        // 카드 뒤집기 리셋
        cards = cards.map((c) => ({ ...c, flipped: false }));

        // 셔플 애니메이션 (여러 번 섞기)
        for (let round = 0; round < 5; round++) {
            await new Promise((r) => setTimeout(r, 150));

            // Fisher-Yates 셔플
            const newCards = [...cards];
            for (let i = newCards.length - 1; i > 0; i--) {
                const j = Math.floor(Math.random() * (i + 1));
                [newCards[i], newCards[j]] = [newCards[j], newCards[i]];
            }
            cards = newCards;
        }

        if (navigator.vibrate) navigator.vibrate([50, 30, 50]);
        shuffling = false;
    }

    /** 카드 선택 */
    let pickLocked = false; // 150ms 애니메이션 사이 연타로 당첨 카드가 바뀌는 것 방지

    let isSaving = false;
    // A handed-over reward that turns up a card with no money on it (꽝) is not put on the ledger
    let isDrawOnLedger = true;

    // Home shows its saved copy of the waiting rewards first: one that is gone must not come back from it
    function forgetGrant() {
        const key = `rewards_${$currentUser}`;
        writeCache(key, (readCache(key) ?? []).filter((reward) => reward.id !== grant.id));
    }

    // A reward draw goes into the ledger as money owed to the winner. For a handed-over reward
    // the server writes that entry itself, in the same step that takes the reward.
    // The title must not start with "보상지급": that prefix is counted as attendance reward spending.
    async function saveRewardDraw(amountText) {
        isSaving = true;
        const res = grant
            ? await api.claimReward({ id: grant.id, amount: amountText })
            : await api.addLedger({
                  date: formatDate(new Date()),
                  day: new Date().getDate(),
                  type: "이체",
                  title: `카드뽑기 당첨: ${amountText} (${REWARD_LABELS[rewardSource] ?? "보상"})`,
                  amount: parseInt(String(amountText).replace(/[^\d]/g, ""), 10) || 0,
                  giver: "현구",
                  receiver: $currentUser,
                  is_settled: false,
              });
        isSaving = false;
        if (res.reason === "gone") {
            // Drawn for on another device, or taken back by the admin
            forgetGrant();
            toast(res.message, "info");
            navigate(base || "/", { replace: true });
            return false;
        }
        if (!res.success) {
            // Only the server's own refusal is worth repeating: a request that never arrived
            // comes back with the browser's wording
            toast((res.reason === "cards_changed" && res.message) || "결과를 기록하지 못했습니다. 카드를 다시 눌러주세요.", "error");
            return false;
        }
        isDrawOnLedger = res.recorded !== false;
        if (grant) forgetGrant();
        // An admin drawing for a reward of their own has the list of rewards on this very page
        if (grant && $isAdmin) fetchRewards();
        // Spend the reward so a reload cannot draw again
        history.replaceState({ ...history.state, reward: null, grant: null }, "");
        return true;
    }

    async function selectCard(card) {
        if (shuffling || isSaving || isCheckingReward) return;

        // 이미 뒤집힌 카드면 무시
        if (card.flipped) return;

        // 첫 번째 선택인 경우 당첨 카드로 기록 (동기적으로 즉시 잠금)
        const isFirstPick = !pickLocked && !revealed;
        if (isFirstPick) {
            pickLocked = true;
            selectedCard = card.id;
            revealedAmount = card.amount;
            // A reward card is only turned over once its result is on record
            if (isRewardVisit && !(await saveRewardDraw(card.amount))) {
                pickLocked = false;
                selectedCard = null;
                return;
            }
        }

        // 선택한 카드 뒤집기 (기존 뒤집힌 카드는 유지)
        setTimeout(() => {
            cards = cards.map((c) => ({
                ...c,
                flipped: c.id === card.id ? true : c.flipped,
            }));

            if (isFirstPick) {
                revealed = true;
                if (navigator.vibrate)
                    navigator.vibrate([100, 50, 100, 50, 200]);
            } else {
                if (navigator.vibrate) navigator.vibrate(50);
            }
        }, 150);
    }

    /** 다시 뽑기 */
    function resetGame() {
        shuffleCards();
    }

    // Members may only arrive through a reward: attendance 100 days, or one an admin handed over.
    // Those links pass navigation state naming the reward; typing the address leaves none.
    // A reward this app no longer gives (an old history entry may still name one) opens nothing
    const rewardSource = REWARD_LABELS[history.state?.reward] ? history.state.reward : undefined;
    // A handed-over reward, as Home got it from the server: { id, note }
    const grant = history.state?.grant?.id ? history.state.grant : undefined;
    const isRewardVisit = Boolean(rewardSource || grant);
    // No card turns until the ledger has said this reward is still unspent
    let isCheckingReward = Boolean(rewardSource);

    async function checkRewardUnspent() {
        const res = await api.getLedger();
        if (!res.success || hasDrawn(res.ledger || [], $currentUser, rewardSource)) {
            toast(
                res.success
                    ? "이 보상은 이미 받았어요. 카드뽑기는 한 번만 할 수 있어요."
                    : "장부를 확인하지 못했어요. 잠시 후 다시 들어와 주세요.",
                "info",
            );
            return navigate(base || "/", { replace: true });
        }
        isCheckingReward = false;
        // Tell the admin a reward draw has started; the flag keeps a reload from sending it again
        if (!$isAdmin && !history.state.notified) {
            history.replaceState({ ...history.state, notified: true }, "");
            api.notifyReward({
                source: rewardSource,
                url: `${window.location.origin}${base}/`,
            });
        }
    }

    onMount(() => {
        if (!$isAdmin && !isRewardVisit) {
            toast("용돈 카드뽑기는 보상을 받았을 때만 열 수 있어요.", "info");
            return navigate(base || "/", { replace: true });
        }
        fetchAmounts();
        if (rewardSource) checkRewardUnspent();
        if ($isAdmin) fetchRewards();
    });
</script>

<div class="max-w-lg mx-auto space-y-6">

    <!-- 헤더 -->
    <div class="text-center mb-6">
        <!-- The emoji stays outside the gradient span: inside clipped transparent text it renders as a silhouette -->
        <h1 class="text-3xl md:text-4xl font-black">
            <span
                class="bg-gradient-to-r from-amber-500 via-orange-500 to-red-500 bg-clip-text text-transparent"
                >용돈 카드뽑기</span
            >
            🎴
        </h1>
        <p class="text-gray-500 dark:text-gray-400 mt-2 text-sm">
            카드를 골라 용돈을 받으세요!
        </p>
        {#if grant}
            <p class="inline-block mt-3 px-4 py-1.5 rounded-full bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-200 text-sm font-bold">
                🎁 {grant.note}
            </p>
        {/if}
    </div>

    {#if isLoading || isCheckingReward}
        <div class="text-center py-20">
            <div class="text-4xl animate-bounce">🎴</div>
            <p class="text-gray-500 dark:text-gray-400 mt-4 animate-pulse">카드 준비 중...</p>
        </div>
    {:else}
        <!-- 카드 영역 -->
        <div
            class="relative min-h-[320px] flex items-center justify-center mb-6"
        >
            <div class="flex flex-wrap justify-center gap-3 md:gap-4">
                {#each cards as card (card.id)}
                    <button
                        on:click={() => selectCard(card)}
                        disabled={shuffling || card.flipped || isSaving}
                        aria-label={card.flipped ? `열린 카드: ${card.amount}` : "카드 뒤집기"}
                        animate:flip={{ duration: 300 }}
                        class="relative w-20 h-28 md:w-24 md:h-32 rounded-xl shadow-xl transition-all duration-300 transform
                            {selectedCard === card.id
                            ? 'scale-110 z-10 ring-4 ring-yellow-400'
                            : 'hover:scale-105'}
                            {shuffling ? 'animate-pulse' : ''}
                            {card.flipped ? 'cursor-default' : ''}"
                        style="perspective: 1000px;"
                    >
                        <div
                            class="absolute inset-0 w-full h-full transition-transform duration-500 transform-gpu"
                            style="transform-style: preserve-3d; transform: {card.flipped
                                ? 'rotateY(180deg)'
                                : 'rotateY(0deg)'};"
                        >
                            <!-- 카드 뒷면 -->
                            <div
                                class="absolute inset-0 w-full h-full rounded-xl bg-gradient-to-br {card.color} flex items-center justify-center border-4 border-white/30 shadow-lg backface-hidden"
                                style="backface-visibility: hidden;"
                            >
                                <span class="text-4xl md:text-5xl opacity-80"
                                    >?</span
                                >
                            </div>

                            <!-- 카드 앞면 (뒤집기 전에는 스크린리더에도 숨김) -->
                            <div
                                aria-hidden={!card.flipped}
                                class="absolute inset-0 w-full h-full rounded-xl bg-gradient-to-br from-yellow-100 to-amber-200 dark:from-yellow-900/50 dark:to-amber-800/50 flex flex-col items-center justify-center border-4 border-yellow-400 shadow-lg"
                                style="backface-visibility: hidden; transform: rotateY(180deg);"
                            >
                                <span class="text-2xl mb-1">💰</span>
                                <span
                                    class="text-xs md:text-sm font-black text-amber-700 dark:text-amber-300 text-center px-1"
                                >
                                    {card.amount}
                                </span>
                            </div>
                        </div>
                    </button>
                {/each}
            </div>
        </div>

        <!-- 결과 표시 -->
        {#if revealed}
            <div
                class="mb-6 p-6 bg-gradient-to-br from-yellow-100 to-amber-100 dark:from-yellow-900/30 dark:to-amber-900/30 rounded-2xl text-center shadow-lg border-2 border-yellow-300 dark:border-yellow-700"
                transition:scale={{ duration: 300 }}
            >
                <div class="text-5xl mb-2">🎉</div>
                <p
                    class="text-sm text-amber-600 dark:text-amber-400 font-bold mb-1"
                >
                    당첨!
                </p>
                <div
                    class="text-3xl md:text-4xl font-black bg-gradient-to-r from-amber-600 to-orange-600 bg-clip-text text-transparent"
                >
                    {revealedAmount}
                </div>
            </div>
        {/if}

        <!-- 버튼 -->
        <div class="space-y-3">
            {#if isSaving}
                <p class="text-center text-sm font-bold text-amber-600 dark:text-amber-400 animate-pulse">
                    결과를 기록하는 중...
                </p>
            {:else if isRewardVisit && revealed}
                <p class="text-center text-sm font-bold text-gray-500 dark:text-gray-400">
                    {isDrawOnLedger ? "당첨 금액이 장부에 기록됐어요." : "꽝은 장부에 기록되지 않아요."} 보상 뽑기는 한 번만 할 수 있어요.
                </p>
            {:else}
                <button
                    on:click={resetGame}
                    disabled={shuffling}
                    class="w-full py-4 bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-600 hover:to-orange-600 text-white rounded-2xl font-bold text-xl shadow-lg transition-all disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                >
                    {#if shuffling}
                        <span class="animate-spin">🔄</span>
                        <span>섞는 중...</span>
                    {:else}
                        <span>🔀</span>
                        <span>{revealed ? "다시 뽑기" : "카드 섞기"}</span>
                    {/if}
                </button>
            {/if}

            <!-- 메인으로 버튼 (보상 받은 후) -->
            {#if revealed}
                <button
                    on:click={() => navigate(base || "/")}
                    class="w-full py-4 bg-gray-200 dark:bg-gray-700 hover:bg-gray-300 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-300 rounded-2xl font-bold text-lg transition-all flex items-center justify-center gap-2"
                >
                    🏠 메인으로
                </button>
            {/if}
        </div>

        <!-- 관리자 전용 -->
        {#if $isAdmin}
            <div
                class="mt-8 bg-amber-50 dark:bg-slate-800/50 p-5 rounded-2xl border border-amber-100 dark:border-slate-700"
                transition:fade
            >
                <h4
                    class="text-xs font-bold text-amber-600 dark:text-amber-400 uppercase tracking-widest mb-1"
                >
                    🎁 관리자: 1회성 용돈 보상 전달
                </h4>
                <p class="text-xs text-gray-600 dark:text-gray-400 mb-3">
                    받는 사람의 홈 화면에 카드뽑기 1회가 열립니다. 뽑은 금액은 장부에 기록돼요.
                </p>
                {#if rewardsFailed}
                    <div class="flex items-center justify-between gap-2">
                        <p class="text-xs text-gray-600 dark:text-gray-400">보상 목록을 불러오지 못했습니다.</p>
                        <button
                            type="button"
                            on:click={fetchRewards}
                            class="shrink-0 px-4 py-3 bg-amber-600 text-white rounded-xl font-bold text-xs"
                        >
                            다시 시도
                        </button>
                    </div>
                {:else}
                    <form on:submit|preventDefault={sendReward} class="space-y-2">
                        <div class="flex gap-2">
                            <select
                                bind:value={rewardTo}
                                aria-label="받을 사람"
                                class="shrink-0 px-3 py-3 rounded-xl border-none text-sm font-bold bg-white dark:bg-slate-900 dark:text-white shadow-sm focus:ring-2 focus:ring-amber-500"
                            >
                                {#each members as member}
                                    <option value={member}>{member}</option>
                                {:else}
                                    <option value="">불러오는 중...</option>
                                {/each}
                            </select>
                            <input
                                type="text"
                                bind:value={rewardNote}
                                maxlength="30"
                                aria-label="보상 내용"
                                placeholder="예: 심부름 보상"
                                class="flex-1 min-w-0 px-4 py-3 rounded-xl border-none text-sm bg-white dark:bg-slate-900 dark:text-white shadow-sm focus:ring-2 focus:ring-amber-500"
                            />
                        </div>
                        <button
                            type="submit"
                            disabled={isSendingReward || !rewardTo || !rewardNote.trim()}
                            class="w-full py-3 bg-amber-600 text-white rounded-xl font-bold text-sm disabled:bg-slate-400 transition-colors"
                        >
                            {isSendingReward ? "전달하는 중..." : "보상 전달하기"}
                        </button>
                    </form>

                    {#if rewards.length > 0}
                        <ul class="mt-4 space-y-2 list-none p-0">
                            {#each rewards as reward (reward.id)}
                                <li class="flex items-center gap-2 pl-3 pr-1 min-h-[44px] bg-white dark:bg-slate-900 rounded-xl text-xs">
                                    <span class="shrink-0 font-black text-gray-900 dark:text-white">{reward.receiver}</span>
                                    <span class="flex-1 min-w-0 truncate text-gray-700 dark:text-gray-300">{reward.note}</span>
                                    {#if reward.status === REWARD_WAITING}
                                        <span class="shrink-0 font-bold text-amber-700 dark:text-amber-400">대기 중</span>
                                        <button
                                            type="button"
                                            on:click={() => cancelReward(reward)}
                                            class="shrink-0 px-3 min-h-[44px] font-bold text-red-600 dark:text-red-400"
                                        >
                                            취소
                                        </button>
                                    {:else}
                                        <span class="shrink-0 pr-2 font-bold text-emerald-700 dark:text-emerald-400">받음 · {reward.amount}</span>
                                    {/if}
                                </li>
                            {/each}
                        </ul>
                    {/if}
                {/if}
            </div>

            <div
                class="mt-4 bg-amber-50 dark:bg-slate-800/50 p-5 rounded-2xl border border-amber-100 dark:border-slate-700"
                transition:fade
            >
                <h4
                    class="text-xs font-bold text-amber-600 dark:text-amber-400 uppercase tracking-widest mb-3"
                >
                    🔧 관리자: 금액 관리
                </h4>
                <div class="flex gap-2">
                    <input
                        type="text"
                        bind:value={newAmount}
                        aria-label="새 금액"
                        placeholder="예: 10,000원"
                        class="flex-1 min-w-0 px-4 py-3 rounded-xl border-none text-sm bg-white dark:bg-slate-900 dark:text-white shadow-sm focus:ring-2 focus:ring-amber-500"
                        on:keydown={(e) => e.key === "Enter" && !e.isComposing && addAmount()}
                    />
                    <button
                        on:click={addAmount}
                        disabled={isAdding || !newAmount}
                        class="shrink-0 whitespace-nowrap px-5 bg-amber-600 text-white rounded-xl font-bold text-sm disabled:bg-slate-400 transition-colors"
                    >
                        {isAdding ? ".." : "추가"}
                    </button>
                </div>

                <!-- 현재 금액 리스트 -->
                <div class="mt-4 flex flex-wrap gap-2">
                    {#each amounts as amt}
                        <span
                            class="px-3 py-1 bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-300 rounded-full text-xs font-bold"
                        >
                            {amt}
                        </span>
                    {/each}
                </div>
            </div>
        {/if}
    {/if}
</div>

<style>
    .backface-hidden {
        backface-visibility: hidden;
        -webkit-backface-visibility: hidden;
    }
</style>
