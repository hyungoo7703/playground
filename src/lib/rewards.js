// Rewards that open the allowance card pick. There are two kinds.
// One the app works out for itself (below): its key travels in navigation state, and its label
// goes into the ledger title of the draw, which is also how it is known to be spent.
// One an admin hands over by name: a row on the server, which also records the draw and so
// decides by itself whether the reward is still there. Home passes that row in navigation state.
export const REWARD_LABELS = {
  attendance: "출석 100일",
};

// What the server calls a handed-over reward nobody has drawn for yet
export const REWARD_WAITING = "대기";

// One draw per account for each reward: a draw already on the ledger under the reward's label means it is spent
export const hasDrawn = (ledger, user, source) =>
  ledger.some((item) => {
    const title = String(item.title ?? "");
    return item.receiver === user && title.startsWith("카드뽑기 당첨") && title.includes(REWARD_LABELS[source]);
  });
