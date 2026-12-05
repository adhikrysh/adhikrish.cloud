// What the server puts in the page (src/bets.ts). A verdict, and a tone for it, only once he has said how it went; `over` is also a bet that was called off.
export type Bet = {
  id: number; what: string; sure?: number; made?: string; due?: string; must?: string; why?: string; outcome?: string;
  verdict?: string; right: boolean; tone?: string; over: boolean;
};
export type Data = { today: string; hint: string; bets: Bet[] };
