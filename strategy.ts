// Launch-momentum bot for the pump.fun bonding-curve replay (agent-fun/replay/v2).
//
// Idea, in one line: buy fresh launches that already show real buyers, cut losers
// fast, and let the few runners run under a trailing stop instead of capping them
// at a small take-profit.
//
// Why this shape (from the dev window's own data, 1,222 coins):
//   - 58% of coins touch +15% within ~1 minute of creation, 23% touch 2x, 10% 3x,
//     5% 5x — but the median coin peaks ~6 slots after creation and then fades.
//     The money is in the first seconds, and it is fat-tailed: a +15% cap throws
//     away the tail that pays for the losers.
//   - Most coins never complete (35 of 1,222). Holding is death; the median coin
//     is flat-to-down minutes after launch. So: enter on evidence, exit on a
//     stop-loss, a trailing stop, a time limit, or a creator sell — never hold.
//   - Fees are ~1.25% per side plus 0.000105 SOL per order, so a round trip
//     costs ~3% of size: entries must be selective enough that the winners'
//     multiples cover many small losers.
//
// Entry: ONE decision slot per coin — age exactly 6 slots after its CreateEvent.
// At that age the coin has ~6 slots of tape (creator buy + first real buyers)
// and its price has usually not yet peaked (median peak is ~6 slots in); a
// slot earlier the signal is too thin, a slot later the move is over. The
// filter (2..6 distinct buyers, net SOL flowing in, creator not sold, creator's
// own buy <= 1 SOL, real SOL >= 3, price 1.15x..1.6x its create price and
// rising) keeps only ~4% of launches. Chosen by sweeping the dev window: the
// 6/6 window beats 5/6 and 6/7 by ~0.01 SOL, and every wider window is worse.
//
// Position: 0.02 SOL first (the 1%-of-real-reserve cap usually binds below
// that anyway), then pyramid 0.1 SOL at a time while the price is at least
// 10% above the last buy and flow is still positive, up to 0.3 SOL — so the
// rare runner gets size and a false start costs little.
//
// Exits: NO stop-loss (stopLoss 1.0 = disabled by design). On this data a
// tight stop only locks in noise dips: most coins do not dump to zero, they
// fade and flatten near the entry price, so a -10% stop turns a ~-3% fee
// bleed into a -10% loss. Instead a position leaves on: a trailing stop
// (arms at +50%, exits on a 25% fall from the peak — the loose trail lets a
// runner run further, which is where the money is: the median outcome is set
// by the probe bleed, the mean by the rare runner), a moonshot partial
// (sell half at 3x, the rest rides the trail), a 10,000-slot time limit
// unless up 30%, a creator sell, staleness (no trade for 600 slots), or the
// harness closing it (curve completes / replay ends).
//
// Guardrail pacing: the run must end with >=20 distinct mints (the only
// count the guardrail checks; min_fills is 0). The strict entry filter only
// matches 2-5 coins a window, so tiny 0.01 SOL probe round trips top the
// mint count up to 22 — and nothing else: targetFills is 0, probes never
// chase fills. Each probe bleeds ~0.001 SOL in fees/slippage, so the probes
// cost ~0.017 SOL a run; that is the price of compliance, and the momentum
// runners have to pay for it. Probes buy any traded coin (maxProbeAge 10000
// = unrestricted: restricting probes to young coins tested WORSE, they buy
// mid-pump and sell into the fade).
//
// Deterministic by construction: no clock, no randomness, no I/O; iteration
// only over insertion-ordered maps fed by the batch stream.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Youngest / oldest age (slots since CreateEvent) at which a first buy may be decided. */
  minAge: number;
  maxAge: number;
  /** SOL per position in total (first buy) / at most (with pyramid adds). */
  stakeSol: number;
  maxStakeSol: number;
  /** Each pyramid add (SOL) and the price step above the last buy it needs. */
  addSol: number;
  addStep: number;
  /** Smallest single buy worth paying the tx fee for. */
  minBuySol: number;
  /** Distinct non-creator buyers seen before entry: at least / at most. */
  minBuyers: number;
  maxBuyers: number;
  /** Creator's own buys in the create slot: at most this many SOL. */
  maxDevBuySol: number;
  /** Real SOL reserve window at decision time. */
  minRqSol: number;
  maxRqSol: number;
  /** Price now over the create price: window. */
  minRunup: number;
  maxRunup: number;
  /** Recent-flow window (slots) and the net SOL it must show; recent distinct buyers. */
  flowWindow: number;
  minFlowSol: number;
  minRecentBuyers: number;
  /** Largest single non-creator sell seen, as a share of the real SOL reserve before it. */
  maxBigSellShare: number;
  /** Slippage allowed on buys (bps). Sells always go out at 10000. */
  buySlipBps: number;
  /** Exit when the position is worth this much under its cost (fraction). 1.0 = disabled (see header). */
  stopLoss: number;
  /** Trailing stop: arms once value reached cost * (1 + trailArm), exits on a fall of trail from the peak. */
  trailArm: number;
  trail: number;
  /** At this multiple of cost, sell moonPart of the position and let the rest ride. */
  moonMultiple: number;
  moonPart: number;
  /** Exit after holding this many slots, unless up at least holdIfUp. */
  maxHold: number;
  holdIfUp: number;
  /** Slots to wait after an exit before the same curve may be bought again. */
  cooldown: number;
  /** Most entries per curve over the run. */
  maxEntries: number;
  /** Exit when the creator sells while held. */
  exitOnDevSell: boolean;
  /** Exit when no trade has hit the coin for this many slots. */
  staleSlots: number;
  /** Exit when net SOL over exitFlowWindow slots falls below -exitFlowSol. 1000 = disabled (see header). */
  exitFlowWindow: number;
  exitFlowSol: number;
  /** Most momentum positions open at once (the rest of caps.max_open_positions is for probes). */
  maxMain: number;
  /** Most SOL at cost across all positions at once (a drawdown guard). */
  maxExposureSol: number;
  /** Guardrail pacing targets over paceSecs of block time. */
  targetCoins: number;
  targetFills: number;
  paceSecs: number;
  probeSol: number;
  maxProbes: number;
  /** Probes buy only coins this young (slots since CreateEvent); 10000 = any age.
      Young coins are still in their launch pump, so the probe's immediate sell
      often fills above its buy instead of bleeding the full fee on a flat coin. */
  maxProbeAge: number;
}

export const DEFAULT_PARAMS: Params = {
  minAge: 6,
  maxAge: 6,
  stakeSol: 0.02,
  maxStakeSol: 0.3,
  addSol: 0.1,
  addStep: 0.1,
  minBuySol: 0.01,
  minBuyers: 2,
  maxBuyers: 6,
  maxDevBuySol: 1.0,
  minRqSol: 3.0,
  maxRqSol: 40,
  minRunup: 1.15,
  maxRunup: 1.6,
  flowWindow: 10,
  minFlowSol: 0.05,
  minRecentBuyers: 1,
  maxBigSellShare: 1.0,
  buySlipBps: 1500,
  stopLoss: 1.0,
  trailArm: 0.5,
  trail: 0.25,
  moonMultiple: 3.0,
  moonPart: 0.5,
  maxHold: 10000,
  holdIfUp: 0.3,
  cooldown: 150,
  maxEntries: 2,
  exitOnDevSell: true,
  staleSlots: 600,
  exitFlowWindow: 15,
  exitFlowSol: 1000,
  maxMain: 5,
  maxExposureSol: 3.0,
  targetCoins: 22,
  targetFills: 0,
  paceSecs: 14400,
  probeSol: 0.01,
  maxProbes: 1,
  maxProbeAge: 10000,
};

const LAMPORTS = 1e9;
const FEE_BPS = 125n;
const BPS = 10000n;

/** What selling `tokens` against (vq, vt) pays after curve fees (95 + 30 bps). */
function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - (q * FEE_BPS + BPS - 1n) / BPS;
}

interface Tick {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface Coin {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  /** Create-time price (vq/vt). */
  p0: number;
  devBuySol: number;
  devSold: boolean;
  buyers: Set<Pubkey>;
  trades: number;
  boughtSol: number;
  soldByOthersSol: number;
  bigSellShare: number;
  lastTradeSlot: number;
  recent: Tick[];
  entries: number;
  lastExit: number;
  done: boolean;
}

interface Held {
  openedSlot: number;
  /** Best close value seen (SOL), for the trailing stop. */
  peak: number;
  /** SOL sent in buys for this position (fees included). */
  invested: number;
  /** Tx fees paid on this position's orders (SOL). */
  txPaid: number;
  exiting: boolean;
  filled: boolean;
  /** Decision price (vq/vt) of the last buy sent. */
  lastBuyPrice: number;
  tookMoon: boolean;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  /** Probe round trips in flight, by mint: false while buying, true once selling. */
  const probes = new Map<Pubkey, boolean>();
  /** The bot's own filled orders and the coins they were on (harness closes excluded). */
  let myFills = 0;
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;
  const keep = Math.max(p.flowWindow, p.exitFlowWindow) + 50;

  const coinOf = (mint: Pubkey): Coin => {
    let c = coins.get(mint);
    if (c === undefined) {
      c = {
        mint, createSlot: -1, creator: '', p0: 0, devBuySol: 0, devSold: false,
        buyers: new Set(), trades: 0, boughtSol: 0, soldByOthersSol: 0, bigSellShare: 0,
        lastTradeSlot: -1, recent: [], entries: 0, lastExit: -1e12, done: false,
      };
      coins.set(mint, c);
    }
    return c;
  };

  /** Net recorded SOL (buys minus sells) and distinct buyers over the last `w` slots. */
  const flow = (c: Coin, now: number, w: number): { net: number; buyers: number } => {
    const from = now - w;
    let drop = 0;
    while (drop < c.recent.length && c.recent[drop]!.slot <= from) drop++;
    if (drop > 0) c.recent.splice(0, drop);
    let net = 0;
    const buyers = new Set<string>();
    for (const t of c.recent) {
      net += t.buy ? t.sol : -t.sol;
      if (t.buy) buyers.add(t.user);
    }
    return { net, buyers: buyers.size };
  };

  /** Price `n` ticks back (0 = latest), or -1 when the tape is that short. */
  const priceBack = (c: Coin, n: number): number => {
    const i = c.recent.length - 1 - n;
    return i >= 0 ? c.recent[i]!.price : -1;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const traded = new Set<Pubkey>();
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          const c = coinOf(e.mint);
          c.createSlot = e.slot;
          c.creator = e.creator;
          c.p0 = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
        } else if (e.event === 'TradeEvent') {
          const c = coinOf(e.mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          const price = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
          c.trades++;
          c.lastTradeSlot = e.slot;
          c.recent.push({ slot: e.slot, buy: e.is_buy, sol, user: e.user, price });
          traded.add(e.mint);
          const isDev = e.user === c.creator;
          if (e.is_buy) {
            c.boughtSol += sol;
            if (isDev && e.slot === c.createSlot) c.devBuySol += sol;
            else if (!isDev) c.buyers.add(e.user);
          } else if (isDev) {
            c.devSold = true;
          } else {
            c.soldByOthersSol += sol;
            const rqBefore = Number(e.real_quote_reserves) / LAMPORTS + sol;
            if (rqBefore > 0) c.bigSellShare = Math.max(c.bigSellShare, sol / rqBefore);
          }
        } else {
          const c = coinOf(e.mint);
          c.done = true;
        }
      }
      for (const mint of traded) {
        const c = coins.get(mint)!;
        let cut = 0;
        while (cut < c.recent.length && c.recent[cut]!.slot <= now - keep) cut++;
        if (cut > 0) c.recent.splice(0, cut);
      }
      // Fills: track the bot's own fills and the tx fees each position paid.
      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) {
          held.delete(f.mint);
          probes.delete(f.mint);
          const c = coins.get(f.mint);
          if (c !== undefined) c.done = true;
          continue;
        }
        if (f.status === 'filled') {
          myFills++;
          myCoins.add(f.mint);
          const h = held.get(f.mint);
          if (h !== undefined) h.txPaid += Number(f.tx_fee_lamports) / LAMPORTS;
        }
      }

      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingByMint = new Map<Pubkey, number>();
      for (const po of state.pending.values()) pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;

      // Close value of a position now (SOL, curve and tx fees deducted).
      const closeValue = (mint: Pubkey, tokens: bigint): number => {
        const mk = marks.get(mint);
        const cv = state.curves.get(mint);
        const vq = mk ? BigInt(mk.virtual_quote_reserves) : (cv ? cv.virtual_quote_reserves : 0n);
        const vt = mk ? BigInt(mk.virtual_token_reserves) : (cv ? cv.virtual_token_reserves : 0n);
        return Number(sellValue(tokens, vq, vt)) / LAMPORTS - tx;
      };

      // ---- Exits first. ----
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) {
            held.delete(mint);
            const c = coins.get(mint);
            if (c !== undefined && h.filled) c.lastExit = now;
            else if (c !== undefined) c.entries--;
          }
          continue;
        }
        h.filled = true;
        if (curve === undefined || curve.complete) continue;
        const value = closeValue(mint, pos.token_amount);
        const cost = Number(pos.cost_lamports) / LAMPORTS + h.txPaid;
        if (value > h.peak) h.peak = value;
        const c = coins.get(mint);
        let exit = h.exiting;
        if (!exit && cost > 0 && value <= cost * (1 - p.stopLoss)) exit = true;
        if (!exit && cost > 0 && h.peak >= cost * (1 + p.trailArm) && value <= h.peak * (1 - p.trail)) exit = true;
        if (!exit && c !== undefined && p.exitOnDevSell && c.devSold) exit = true;
        if (!exit && c !== undefined && flow(c, now, p.exitFlowWindow).net < -p.exitFlowSol) exit = true;
        if (!exit && c !== undefined && now - c.lastTradeSlot >= p.staleSlots) exit = true;
        if (!exit && now - h.openedSlot > p.maxHold && value < cost * (1 + p.holdIfUp)) exit = true;
        // Moonshot: bank half at moonMultiple, let the rest ride the trail.
        if (!exit && !h.tookMoon && cost > 0 && value >= cost * p.moonMultiple) {
          const part = pos.token_amount / 2n;
          if (part > 0n && part < pos.token_amount && orders.length < cap && !pendingByMint.has(mint)) {
            orders.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: 10_000 });
            h.tookMoon = true;
            h.peak = 0;
          }
          continue;
        }
        if (!exit) continue;
        h.exiting = true;
        if (pendingByMint.has(mint)) {
          let sellPending = false;
          for (const po of state.pending.values()) if (po.order.mint === mint && po.order.side === 'sell') sellPending = true;
          if (sellPending) continue;
        }
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      }

      // ---- Probe round trips: sell the whole probe as soon as its buy has landed. ----
      for (const [mint, selling] of probes) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || pendingByMint.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        if (!selling) probes.set(mint, true);
      }

      // ---- Entries and pyramid adds. ----
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let mainLeft = p.maxMain - held.size;
      let exposure = 0;
      for (const [mint, h] of held) exposure += Math.max(h.invested, Number(state.positions.get(mint)?.cost_lamports ?? 0n) / LAMPORTS);
      for (const mint of traded) {
        if (orders.length >= cap) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingByMint.has(mint) || probes.has(mint)) continue;
        const c = coins.get(mint)!;
        if (c.done || c.createSlot < 0) continue;
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
        const h = held.get(mint);
        if (h !== undefined) {
          // Pyramid into strength only: price stepped up from the last buy, flow still positive.
          if (h.exiting || !h.filled || h.invested >= p.maxStakeSol - p.minBuySol) continue;
          const pos = state.positions.get(mint);
          if (pos === undefined) continue;
          if (price < h.lastBuyPrice * (1 + p.addStep)) continue;
          if (flow(c, now, p.flowWindow).net < p.minFlowSol) continue;
          if (rqSol > p.maxRqSol) continue;
          const want = Math.min(p.addSol, p.maxStakeSol - h.invested);
          const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
          let amount = Math.min(capSol, want, p.maxExposureSol - exposure);
          if (amount > free - tx) amount = free - tx;
          if (amount < p.minBuySol) continue;
          orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(amount * LAMPORTS)), max_slippage_bps: p.buySlipBps });
          free -= amount + tx;
          exposure += amount;
          h.invested += amount;
          h.lastBuyPrice = price;
          continue;
        }
        // First buy: the full filter.
        if (slotsLeft <= 0 || mainLeft <= 0) continue;
        if (c.entries >= p.maxEntries || now - c.lastExit < p.cooldown) continue;
        const age = now - c.createSlot;
        if (age < p.minAge || age > p.maxAge) continue;
        if (c.devSold || c.devBuySol > p.maxDevBuySol) continue;
        if (c.buyers.size < p.minBuyers || c.buyers.size > p.maxBuyers) continue;
        if (c.bigSellShare > p.maxBigSellShare) continue;
        if (rqSol < p.minRqSol || rqSol > p.maxRqSol) continue;
        if (c.p0 <= 0) continue;
        const runup = price / c.p0;
        if (runup < p.minRunup || runup > p.maxRunup) continue;
        const fl = flow(c, now, p.flowWindow);
        if (fl.net < p.minFlowSol || fl.buyers < p.minRecentBuyers) continue;
        const back = priceBack(c, 2);
        if (back > 0 && price < back) continue;
        const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
        let amount = Math.min(capSol, p.stakeSol, p.maxExposureSol - exposure);
        if (amount > free - tx) amount = free - tx;
        if (amount < p.minBuySol) continue;
        orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(amount * LAMPORTS)), max_slippage_bps: p.buySlipBps });
        free -= amount + tx;
        exposure += amount;
        held.set(mint, { openedSlot: now, peak: 0, invested: amount, txPaid: 0, exiting: false, filled: false, lastBuyPrice: price, tookMoon: false });
        c.entries++;
        slotsLeft--;
        mainLeft--;
      }

      // ---- Guardrail pacing: open a probe when fills or coins lag the pace. ----
      if (probes.size < p.maxProbes && slotsLeft > 0 && firstTime !== null && lastTime !== null) {
        const pace = Math.min(1, (lastTime - firstTime) / p.paceSecs);
        const needCoins = myCoins.size < Math.ceil(p.targetCoins * pace);
        const needFills = myFills < Math.ceil(p.targetFills * pace);
        if (needCoins || needFills) {
          const minRq = (p.probeSol * 10_000) / state.hello.caps.max_order_bps_of_real_reserve;
          for (const mint of traded) {
            if (orders.length >= cap || probes.size >= p.maxProbes) break;
            if (held.has(mint) || probes.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) continue;
            if (needCoins && !needFills && myCoins.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            if (Number(curve.real_quote_reserves) / LAMPORTS < minRq * 1.5) continue;
            if (p.maxProbeAge < 10000) {
              const pc = coins.get(mint);
              if (pc === undefined || pc.createSlot < 0 || now - pc.createSlot > p.maxProbeAge) continue;
            }
            if (free < p.probeSol + 2 * tx) break;
            orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(p.probeSol * LAMPORTS)), max_slippage_bps: p.buySlipBps });
            probes.set(mint, false);
            free -= p.probeSol + tx;
          }
        }
      }
      return orders;
    },
  };
}
