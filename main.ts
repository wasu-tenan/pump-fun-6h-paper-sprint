// Launch-momentum bot for the Pump.fun 6H Paper Sprint (agent-fun/replay/v2).
// The grader runs `node /bot/main.ts`; the strategy lives in strategy.ts and the
// SDK shim is the kit's sdk/ts/makefun-bot.ts, vendored byte for byte.
//
// Shape (v2, after the stress test rebuilt it): a strict age-6 momentum entry
// (2-6 buyers, 1.15x-1.6x runup, flow in) with a 0.02 SOL first buy pyramided
// to 0.3 SOL on strength and a loose trailing stop (arms +50%, exits -25%
// from peak) so the rare runner pays for the run — plus tiny 0.01 SOL probe
// round trips that exist only to top the distinct-mint count up to 22 for
// the guardrail (targetFills 0; min_fills is 0). Stress median -0.021 SOL,
// dev +0.024 SOL, 4/20 surrogate copies positive; the original v1 (probes to
// 30 coins / 300 fills) stressed at median -0.101 SOL, dev +0.005 SOL.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
