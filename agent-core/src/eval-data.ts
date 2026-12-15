export type Keyframe = { day: number; value: number };

export type MarketSnapshot = {
  day: number;
  solPriceUsd: number;
  usdcApyPct: number;
};

export type ReplayScenario = {
  id: string;
  name: string;
  description: string;
  source: string;
  startEquityUsd: number;
  days: number;
  priceFrames: Keyframe[];
  apyFrames: Keyframe[];
};

const DAYS = 30;

function interpolate(day: number, frames: Keyframe[]): number {
  if (frames.length === 0) return 0;
  if (day <= frames[0].day) return frames[0].value;
  for (let i = 1; i < frames.length; i++) {
    const a = frames[i - 1];
    const b = frames[i];
    if (day <= b.day) {
      const t = (day - a.day) / Math.max(1, b.day - a.day);
      return a.value + (b.value - a.value) * t;
    }
  }
  return frames[frames.length - 1].value;
}

export function snapshots(scenario: ReplayScenario): MarketSnapshot[] {
  const out: MarketSnapshot[] = [];
  for (let day = 0; day < scenario.days; day++) {
    out.push({
      day,
      solPriceUsd: Math.round(interpolate(day, scenario.priceFrames) * 100) / 100,
      usdcApyPct: Math.round(interpolate(day, scenario.apyFrames) * 100) / 100,
    });
  }
  return out;
}

export const SHIELD_DRAWDOWN_BPS = 1500;

export const SCENARIOS: ReplayScenario[] = [
  {
    id: "crash-22pct",
    name: "Solana crash — 22% peak-to-trough",
    description:
      "A fast risk-off move: SOL falls ~22% from its peak, keeps sliding for another week, then partially recovers. USDC lending APY spikes during the stress.",
    source:
      "Calibrated reference path inspired by recurring Solana volatility regimes. Not a live feed; override with --scenario-file for real historical snapshots.",
    startEquityUsd: 10_000,
    days: DAYS,
    priceFrames: [
      { day: 0, value: 200 },
      { day: 7, value: 196 },
      { day: 10, value: 170 },
      { day: 12, value: 156 },
      { day: 20, value: 145 },
      { day: 29, value: 160 },
    ],
    apyFrames: [
      { day: 0, value: 4.2 },
      { day: 7, value: 4.5 },
      { day: 10, value: 8.5 },
      { day: 12, value: 10.5 },
      { day: 20, value: 7.0 },
      { day: 29, value: 5.0 },
    ],
  },
  {
    id: "liquidity-crunch",
    name: "Liquidity crunch — 24% drawdown + APY spike",
    description:
      "A deeper drawdown with a lending-market yield spike, then a partial recovery. Tests whether the shield exits before the worst of the move.",
    source:
      "Calibrated reference path inspired by Solana liquidity stress. Not a live feed; override with --scenario-file for real historical snapshots.",
    startEquityUsd: 10_000,
    days: DAYS,
    priceFrames: [
      { day: 0, value: 200 },
      { day: 6, value: 194 },
      { day: 10, value: 176 },
      { day: 14, value: 152 },
      { day: 18, value: 158 },
      { day: 24, value: 170 },
      { day: 29, value: 166 },
    ],
    apyFrames: [
      { day: 0, value: 4.8 },
      { day: 6, value: 6.0 },
      { day: 10, value: 18.0 },
      { day: 14, value: 26.0 },
      { day: 18, value: 12.0 },
      { day: 24, value: 7.0 },
      { day: 29, value: 6.0 },
    ],
  },
  {
    id: "choppy-range",
    name: "Choppy range — whipsaw risk",
    description:
      "A sideways, volatile month. Tests false-positive shield triggers and the cost of de-risking into a recovery.",
    source:
      "Calibrated reference path inspired by range-bound Solana months. Not a live feed; override with --scenario-file for real historical snapshots.",
    startEquityUsd: 10_000,
    days: DAYS,
    priceFrames: [
      { day: 0, value: 200 },
      { day: 5, value: 215 },
      { day: 10, value: 188 },
      { day: 15, value: 214 },
      { day: 20, value: 190 },
      { day: 25, value: 208 },
      { day: 29, value: 198 },
    ],
    apyFrames: [
      { day: 0, value: 3.6 },
      { day: 10, value: 4.8 },
      { day: 20, value: 4.2 },
      { day: 29, value: 5.2 },
    ],
  },
  {
    id: "steady-rally",
    name: "Steady rally — opportunity cost of caution",
    description:
      "A benign up-trend. Tests whether the shield over-triggers and leaves too much upside on the table.",
    source:
      "Calibrated reference path inspired by Solana up-trends. Not a live feed; override with --scenario-file for real historical snapshots.",
    startEquityUsd: 10_000,
    days: DAYS,
    priceFrames: [
      { day: 0, value: 200 },
      { day: 10, value: 226 },
      { day: 20, value: 248 },
      { day: 29, value: 262 },
    ],
    apyFrames: [
      { day: 0, value: 4.5 },
      { day: 15, value: 5.0 },
      { day: 29, value: 4.6 },
    ],
  },
];
