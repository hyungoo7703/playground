<script>
  import { onMount } from "svelte";
  import { fade, fly } from "svelte/transition";
  import { navigate } from "svelte-routing";
  import { base, currentUser } from "../lib/store.js";
  import { api } from "../lib/api.js";
  import { kstNow } from "../lib/utils.js";
  import { readCache, writeCache } from "../lib/cache.js";
  import { openRecapYear, buildRecap } from "../lib/recap.js";
  import Spinner from "../lib/components/Spinner.svelte";
  import LoadError from "../lib/components/LoadError.svelte";

  // ?year=2026 opens that year's recap. Without it: the one on the home screen now, or else last year's
  const now = kstNow();
  const asked = Number(new URLSearchParams(window.location.search).get("year"));
  const year =
    Number.isInteger(asked) && asked >= 2000 && asked <= now.getFullYear()
      ? asked
      : (openRecapYear(now) ?? now.getFullYear() - 1);

  const MEDALS = ["🥇", "🥈", "🥉"];
  const won = (amount) => `${amount.toLocaleString()}원`;

  let records = null; // { attendance, ledger, events }
  let posts = readCache("posts");
  let hasFailed = false;
  let isPostsDone = false;

  $: recap = records && buildRecap({ ...records, posts }, year, $currentUser);
  $: tiles = recap && [
    { emoji: "📅", label: "출석한 날", value: recap.me.days.toLocaleString(), unit: "일" },
    { emoji: "🔥", label: "최장 연속 출석", value: recap.me.longestRun.toLocaleString(), unit: "일" },
    { emoji: "🌟", label: "올출석한 달", value: recap.me.perfectMonths, unit: "달" },
    { emoji: "💰", label: "출석으로 모은 보상", value: recap.me.earned.toLocaleString(), unit: "원" },
  ];
  $: isEmpty =
    recap &&
    recap.attendance.length === 0 &&
    recap.ledger.count === 0 &&
    recap.events.count === 0 &&
    !recap.posts?.count;

  onMount(load);

  // The saved copies are shown at once; the server's answer replaces them
  async function load() {
    hasFailed = false;
    const cached = {
      attendance: readCache("attendance"),
      ledger: readCache("ledger"),
      events: readCache("events"),
    };
    if (cached.attendance && cached.ledger && cached.events) records = cached;

    loadPosts();
    const res = await api.bootstrap();
    if (res.success) {
      records = { attendance: res.attendance || [], ledger: res.ledger || [], events: res.events || [] };
      for (const [key, rows] of Object.entries(records)) writeCache(key, rows);
    }
    hasFailed = !records;
  }

  async function loadPosts() {
    isPostsDone = false;
    const res = await api.getPosts();
    if (res.success) {
      posts = res.posts || [];
      writeCache("posts", posts);
    }
    isPostsDone = true;
  }
</script>

<div class="space-y-6 max-w-md mx-auto">
  <header
    in:fade={{ duration: 600 }}
    class="relative overflow-hidden rounded-[2.5rem] bg-gradient-to-br from-slate-900 via-indigo-950 to-fuchsia-900 p-8 text-white shadow-2xl"
  >
    <div class="relative z-10">
      <span class="text-amber-300 font-black text-sm tracking-widest">{year}</span>
      <h1 class="text-3xl font-black mt-1 leading-tight">가족 연말 결산 🎊</h1>
      <p class="text-sm text-white/70 mt-2">우리 가족의 한 해를 숫자로 돌아봤어요.</p>
    </div>
    <div class="absolute -right-8 -top-8 w-40 h-40 bg-amber-400/20 rounded-full blur-3xl"></div>
    <div class="absolute -left-10 -bottom-10 w-32 h-32 bg-fuchsia-500/20 rounded-full blur-3xl"></div>
  </header>

  {#if hasFailed}
    <LoadError message="결산을 불러오지 못했습니다." on:retry={load} />
  {:else if !recap}
    <Spinner label="한 해 기록을 모으는 중..." />
  {:else if isEmpty}
    <div class="bg-white dark:bg-gray-800 rounded-3xl p-10 text-center shadow-sm border border-gray-50 dark:border-gray-700">
      <span class="text-4xl block mb-2">📭</span>
      <p class="text-sm font-bold text-gray-700 dark:text-gray-200">{year}년에 남은 기록이 없어요.</p>
    </div>
  {:else}
    <section
      in:fly={{ y: 20, duration: 400 }}
      class="p-6 bg-white dark:bg-gray-800 rounded-[2.5rem] shadow-sm border border-gray-50 dark:border-gray-700"
    >
      <h2 class="text-xl font-black text-gray-900 dark:text-white flex items-center gap-2">
        <span class="w-1.5 h-5 bg-indigo-600 rounded-full shrink-0"></span>
        {$currentUser}님의 {year}년
      </h2>
      <div class="grid grid-cols-2 gap-3 mt-4">
        {#each tiles as tile}
          <div class="p-3 rounded-2xl bg-gray-50 dark:bg-gray-700/30">
            <p class="text-xs font-bold text-gray-500 dark:text-gray-400">{tile.emoji} {tile.label}</p>
            <p class="text-xl font-black text-gray-900 dark:text-white whitespace-nowrap mt-1">
              {tile.value}<span class="text-sm font-bold ml-0.5">{tile.unit}</span>
            </p>
          </div>
        {/each}
      </div>
      {#if recap.me.hasReached100 || recap.me.drawWinnings > 0 || recap.me.posts > 0}
        <ul class="flex flex-wrap gap-2 mt-4 list-none p-0">
          {#if recap.me.hasReached100}
            <li class="px-3 py-1.5 rounded-full text-xs font-black whitespace-nowrap bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200">
              🏆 100일 연속 출석 달성
            </li>
          {/if}
          {#if recap.me.drawWinnings > 0}
            <li class="px-3 py-1.5 rounded-full text-xs font-black whitespace-nowrap bg-pink-100 text-pink-800 dark:bg-pink-900/40 dark:text-pink-200">
              🎁 카드뽑기 당첨 {won(recap.me.drawWinnings)}
            </li>
          {/if}
          {#if recap.me.posts > 0}
            <li class="px-3 py-1.5 rounded-full text-xs font-black whitespace-nowrap bg-indigo-100 text-indigo-800 dark:bg-indigo-900/40 dark:text-indigo-200">
              📝 게시글 {recap.me.posts}개
            </li>
          {/if}
        </ul>
      {/if}
    </section>

    {#if recap.attendance.length > 0}
      <section
        in:fly={{ y: 20, duration: 400, delay: 100 }}
        class="p-6 bg-white dark:bg-gray-800 rounded-[2.5rem] shadow-sm border border-gray-50 dark:border-gray-700"
      >
        <h2 class="text-xl font-black text-gray-900 dark:text-white flex items-center gap-2">
          <span class="w-1.5 h-5 bg-amber-500 rounded-full shrink-0"></span>
          가족 출석왕
        </h2>
        <ol class="space-y-3 mt-4 list-none p-0">
          {#each recap.attendance as person, i}
            <li class="flex items-center gap-2">
              <span class="w-6 shrink-0 text-center">{MEDALS[i] ?? ""}</span>
              <span
                class="w-12 shrink-0 truncate text-sm font-bold {person.name === $currentUser
                  ? 'text-indigo-600 dark:text-indigo-400'
                  : 'text-gray-700 dark:text-gray-200'}">{person.name}</span
              >
              <div class="flex-1 min-w-0 h-3 rounded-full bg-gray-100 dark:bg-gray-700 overflow-hidden">
                <div
                  class="h-full rounded-full bg-gradient-to-r from-amber-400 to-orange-500"
                  style="width: {(person.value / recap.attendance[0].value) * 100}%"
                ></div>
              </div>
              <span class="w-12 shrink-0 text-right whitespace-nowrap text-sm font-black text-gray-900 dark:text-white">
                {person.value}일
              </span>
            </li>
          {/each}
        </ol>
      </section>
    {/if}

    {#if recap.ledger.count > 0}
      <section
        in:fly={{ y: 20, duration: 400, delay: 200 }}
        class="p-6 bg-white dark:bg-gray-800 rounded-[2.5rem] shadow-sm border border-gray-50 dark:border-gray-700"
      >
        <h2 class="text-xl font-black text-gray-900 dark:text-white flex items-center gap-2">
          <span class="w-1.5 h-5 bg-yellow-400 rounded-full shrink-0"></span>
          가족 장부
        </h2>
        <p class="mt-4 text-sm text-gray-500 dark:text-gray-400">
          한 해 동안 <strong class="text-gray-900 dark:text-white whitespace-nowrap">{recap.ledger.count.toLocaleString()}건</strong>,
          모두 <strong class="text-gray-900 dark:text-white whitespace-nowrap">{won(recap.ledger.total)}</strong>이 오갔어요.
        </p>

        <div class="mt-4 p-4 rounded-2xl bg-yellow-50 dark:bg-yellow-900/20">
          <p class="text-xs font-bold text-yellow-700 dark:text-yellow-300">💸 가장 큰 기록</p>
          <p class="font-black text-gray-900 dark:text-white mt-1">{recap.ledger.biggest.title}</p>
          <p class="text-xs text-gray-500 dark:text-gray-400 mt-1">
            <span class="whitespace-nowrap">{recap.ledger.biggest.date}</span> ·
            <span class="whitespace-nowrap">{recap.ledger.biggest.giver} → {recap.ledger.biggest.receiver}</span> ·
            <strong class="whitespace-nowrap text-gray-900 dark:text-white">{won(recap.ledger.biggest.amount)}</strong>
          </p>
        </div>

        <p class="mt-4 text-sm text-gray-500 dark:text-gray-400">
          기록이 가장 많았던 달은
          <strong class="text-gray-900 dark:text-white whitespace-nowrap"
            >{recap.ledger.busiestMonth.name}월 ({recap.ledger.busiestMonth.value}건)</strong
          >이에요.
        </p>

        {#if recap.ledger.people.length > 0}
          <h3 class="mt-5 text-xs font-bold text-gray-500 dark:text-gray-400">사람별 이체</h3>
          <ul class="mt-2 space-y-2 list-none p-0">
            {#each recap.ledger.people as person}
              <li class="flex items-center justify-between gap-3 p-3 rounded-2xl bg-gray-50 dark:bg-gray-700/30">
                <span class="min-w-0 truncate text-sm font-bold text-gray-700 dark:text-gray-200">{person.name}</span>
                <span class="shrink-0 text-right text-xs text-gray-500 dark:text-gray-400">
                  <span class="block whitespace-nowrap">
                    보냄 <strong class="text-gray-900 dark:text-white">{won(person.sent)}</strong>
                  </span>
                  <span class="block whitespace-nowrap">
                    받음 <strong class="text-gray-900 dark:text-white">{won(person.received)}</strong>
                  </span>
                </span>
              </li>
            {/each}
          </ul>
        {/if}
      </section>
    {/if}

    <section
      in:fly={{ y: 20, duration: 400, delay: 300 }}
      class="p-6 bg-white dark:bg-gray-800 rounded-[2.5rem] shadow-sm border border-gray-50 dark:border-gray-700"
    >
      <h2 class="text-xl font-black text-gray-900 dark:text-white flex items-center gap-2">
        <span class="w-1.5 h-5 bg-pink-500 rounded-full shrink-0"></span>
        게시판과 일정
      </h2>

      {#if recap.posts}
        <p class="mt-4 text-sm text-gray-500 dark:text-gray-400">
          게시판에 글이
          <strong class="text-gray-900 dark:text-white whitespace-nowrap">{recap.posts.count.toLocaleString()}개</strong> 올라왔어요.
        </p>
        {#if recap.posts.authors.length > 0}
          <ul class="flex flex-wrap gap-2 mt-3 list-none p-0">
            {#each recap.posts.authors as author}
              <li class="px-3 py-1.5 rounded-full text-xs font-bold whitespace-nowrap bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-200">
                {author.name} {author.value}개
              </li>
            {/each}
          </ul>
        {/if}
        {#if recap.posts.mostViewed}
          <div class="mt-3 p-4 rounded-2xl bg-pink-50 dark:bg-pink-900/20">
            <p class="text-xs font-bold text-pink-700 dark:text-pink-300">
              👀 가장 많이 본 글 <span class="whitespace-nowrap">({Number(recap.posts.mostViewed.view_count).toLocaleString()}회)</span>
            </p>
            <p class="font-black text-gray-900 dark:text-white mt-1">{recap.posts.mostViewed.title}</p>
          </div>
        {/if}
      {:else if !isPostsDone}
        <p class="mt-4 text-sm text-gray-500 dark:text-gray-400 animate-pulse">게시글을 세는 중...</p>
      {:else}
        <p class="mt-4 text-sm text-gray-500 dark:text-gray-400">게시글을 불러오지 못했습니다.</p>
        <button
          type="button"
          on:click={loadPosts}
          class="mt-2 px-4 py-2.5 rounded-xl text-xs font-black text-white bg-indigo-600 active:scale-95 transition-all"
        >
          다시 시도
        </button>
      {/if}

      <p class="mt-5 text-sm text-gray-500 dark:text-gray-400">
        가족 일정은
        <strong class="text-gray-900 dark:text-white whitespace-nowrap">{recap.events.count.toLocaleString()}개</strong> 있었어요.
      </p>
      {#if recap.events.categories.length > 0}
        <ul class="flex flex-wrap gap-2 mt-3 list-none p-0">
          {#each recap.events.categories as category}
            <li class="px-3 py-1.5 rounded-full text-xs font-bold whitespace-nowrap bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-200">
              {category.name} {category.value}개
            </li>
          {/each}
        </ul>
      {/if}
    </section>
  {/if}

  <button
    type="button"
    on:click={() => navigate(base || "/")}
    class="w-full py-4 rounded-[2rem] text-sm font-black text-gray-600 dark:text-gray-300 bg-white dark:bg-gray-800 border border-gray-100 dark:border-gray-700 active:scale-[0.98] transition-all"
  >
    🏠 홈으로
  </button>
</div>
