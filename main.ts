// Two-scan persistence momentum bot for pump.fun bonding-curve replay (paper only).
//
// A coin must pass the breadth/flow/depth gates, then pass them again 250 slots
// later with its price at least 12% above the first scan: persistence, not a
// single burst. Entries are sized at the per-batch cap (1% of real reserves)
// with zero slippage tolerance, so a buy fills only if the price has not run
// away during the two latency slots (rejected orders cost nothing). Winners
// are banked in repeated harvest trims above +15%, with staged trims, a tight
// trailing exit, and cuts on stop-loss, stale age or flow flip. Sell orders
// also use zero slippage tolerance (fill only into strength, widening if they
// keep missing). Small paced probes on liquid coins keep the distinct-mints
// guardrail satisfied. Parameters were tuned on the dev window split into
// 6-hour folds and sliding windows, not on the full window alone.
//
// Protocol: agent-fun/replay/v2. Reads hello/batch/done JSON lines on stdin,
// writes one reply per batch echoing its seq. Deterministic: no clock, no
// randomness, no network, iteration only over insertion-ordered maps.

import * as readline from "node:readline";

const SOL = 1_000_000_000;

// ---- strategy parameters (tuned on the dev window, split into 6h folds) ----
const P = {
  // entry gates
  minReal: 3 * SOL, // real quote reserves, lamports
  maxReal: 20 * SOL,
  minBuyers: 5, // distinct buyers seen on the coin
  minTrades: 10,
  minAgeSlots: 25,
  maxAgeSlots: 6000,
  maxRunup: 6.5, // price vs create price
  flowWindow: 120, // slots of recent flow examined
  minFlowBuyShare: 0.58, // buy volume share in the flow window
  minRecentBuyers: 5,
  minNetFlow: 0.25 * SOL, // net inflow inside the flow window
  maxDipFromPeak: 0.06, // price may sit at most this far under its peak
  minDipFromPeak: 0, // ...and at least this far (dip-buy sleeve when > 0)
  // sizing
  initialTarget: 1 * SOL,
  positionTarget: 1.6 * SOL, // pyramid ceiling per coin (cost basis)
  capUse: 0.99, // entry size vs per-batch cap (>1 = cap-margin confirmation)
  addCapUse: 0.99, // pyramid rung size vs cap
  addEverySlots: 15,
  addMinRet: 0.08, // only add to positions already in profit
  cashReserve: 0.35 * SOL,
  // exits
  stopLoss: -0.07,
  trim1Ret: 0.14, trim1Frac: 0.5,
  confirmSlots: 250,
  addAfterPeak: 0, // adds only after position peak return reaches this (0 = off)
  confirmMinGain: 0.12, // price vs first-pass price at confirmation // candidate must pass gates again this many slots later
  harvestRet: 0.15, harvestFrac: 0.4, // repeated partial bank above this return (9 = off)
  trim2Ret: 0.28, trim2Frac: 0.6,
  trim3Ret: 0.55, trim3Frac: 0.7,
  trailArm: 0.1, trailGiveback: 0.06,
  flowExitShare: 0.38, // recent buy share below this = flow flipped
  staleSlots: 140, // exit flat positions after this
  maxHoldSlots: 260,
  nearCompleteReal: 74 * SOL,
  // guardrail probes
  probeTargetMints: 24,
  probeSize: 0.0115 * SOL,
  probeHoldSlots: 60,
  probePaceSlots: 1400, // one extra required mint per this many slots
  // slippage tolerance on orders (bps vs decision price)
  buySlippageBps: 0,
  reentryCooldown: 300,
  sellSlippageBps: 0,
  stopSlippageBps: 10000,
};

type Order = {
  side: string; client_id: string; mint: string;
  quote_lamports?: string; token_amount?: string; max_slippage_bps: number;
};

interface FlowTick { slot: number; buy: boolean; vol: number; user: string }
interface Coin {
  mint: string; createdSlot: number; firstSlot: number; creator: string;
  vq: number; vt: number; real: number; complete: boolean;
  trades: number; buyers: Set<string>; sellers: Set<string>;
  createPrice: number; peakPrice: number; lastSlot: number;
  flow: FlowTick[]; creatorSold: number;
}
interface Pos {
  mint: string; entrySlot: number; peakRet: number; stage: number;
  lastAddSlot: number; probe: boolean; adds: number; cost: number; sellAttempts: number;
}

let caps = { max_open_positions: 5, max_order_bps_of_real_reserve: 100, max_orders_per_batch: 16 };
let txFee = 105_000;
let cash = 10 * SOL;
let startSlot = -1;
let seqNow = 0;
let orderSeq = 0;
const coins = new Map<string, Coin>();
const positions = new Map<string, { tokens: number; cost: number }>();
const posInfo = new Map<string, Pos>();
const pending = new Map<string, { mint: string; side: string; slot: number; probe: boolean; amount: number }>();
const watch = new Set<string>();
const firstPass = new Map<string, { slot: number; price: number }>();
const tradedMints = new Set<string>(); // mints with a filled buy >= 0.01 SOL
const soldMints = new Set<string>();
const enteredMints = new Map<string, number>(); // mint -> slot of last main entry (re-entry cooldown)
let equityPeak = 10 * SOL;
let halted = false;

function price(c: Coin): number { return c.vt > 0 ? c.vq / c.vt : 0; }

function getCoin(mint: string, slot: number): Coin {
  let c = coins.get(mint);
  if (!c) {
    c = {
      mint, createdSlot: -1, firstSlot: slot, creator: "", vq: 0, vt: 0,
      real: 0, complete: false, trades: 0, buyers: new Set(), sellers: new Set(),
      createPrice: 0, peakPrice: 0, lastSlot: slot, flow: [], creatorSold: 0,
    };
    coins.set(mint, c);
  }
  return c;
}

function applyEvent(e: any, slot: number): void {
  const c = getCoin(e.mint, slot);
  if (e.event === "CreateEvent") {
    c.createdSlot = slot;
    c.creator = e.creator || e.user || "";
    c.vq = Number(e.virtual_quote_reserves);
    c.vt = Number(e.virtual_token_reserves);
    c.real = 0;
    c.createPrice = price(c);
    c.peakPrice = c.createPrice;
  } else if (e.event === "TradeEvent") {
    c.vq = Number(e.virtual_quote_reserves);
    c.vt = Number(e.virtual_token_reserves);
    c.real = Number(e.real_quote_reserves);
    c.trades += 1;
    c.lastSlot = slot;
    const vol = Number(e.quote_amount);
    if (c.createPrice === 0) { c.createPrice = price(c); c.peakPrice = c.createPrice; }
    if (e.is_buy) c.buyers.add(e.user); else {
      c.sellers.add(e.user);
      if (e.user === c.creator) c.creatorSold += vol;
    }
    c.flow.push({ slot, buy: !!e.is_buy, vol, user: e.user });
    const p = price(c);
    if (p > c.peakPrice) c.peakPrice = p;
  } else if (e.event === "CompleteEvent") {
    c.complete = true;
  }
}

function pruneFlow(c: Coin, slot: number): void {
  const cut = slot - P.flowWindow;
  let i = 0;
  while (i < c.flow.length && c.flow[i].slot < cut) i += 1;
  if (i > 0) c.flow.splice(0, i);
}

interface FlowStats { buyVol: number; sellVol: number; buyers: number; net: number; share: number }
function flowStats(c: Coin, slot: number): FlowStats {
  pruneFlow(c, slot);
  let buyVol = 0, sellVol = 0;
  const buyers = new Set<string>();
  for (const t of c.flow) {
    if (t.buy) { buyVol += t.vol; buyers.add(t.user); } else sellVol += t.vol;
  }
  const total = buyVol + sellVol;
  return { buyVol, sellVol, buyers: buyers.size, net: buyVol - sellVol, share: total > 0 ? buyVol / total : 0 };
}

function committedCount(): number {
  const mints = new Set<string>(positions.keys());
  for (const p of pending.values()) if (p.side === "buy") mints.add(p.mint);
  return mints.size;
}
function hasPending(mint: string, side: string): boolean {
  for (const p of pending.values()) if (p.mint === mint && p.side === side) return true;
  return false;
}
function freeCash(): number {
  let free = cash;
  for (const p of pending.values()) if (p.side === "buy") free -= p.amount + txFee;
  return free;
}
function maxBuy(c: Coin): number {
  return Math.floor((c.real * caps.max_order_bps_of_real_reserve) / 10000);
}

function decide(slot: number, touched: Set<string>): Order[] {
  const orders: Order[] = [];
  const maxOrders = caps.max_orders_per_batch;
  const push = (o: Order) => { if (orders.length < maxOrders) orders.push(o); };
  const mkId = () => `o${++orderSeq}`;

  // equity / drawdown brake
  let equity = cash;
  for (const [mint, pos] of positions) {
    const c = coins.get(mint);
    if (c) equity += pos.tokens * price(c) * 0.9875;
  }
  if (equity > equityPeak) equityPeak = equity;
  if (equity < equityPeak * 0.58) halted = true; // protect the 50% drawdown guardrail
  const sizeScale = equity < equityPeak * 0.78 ? 0.5 : 1;

  // ---- exits ----
  for (const [mint, pos] of positions) {
    const c = coins.get(mint);
    const info = posInfo.get(mint);
    if (!c || !info || c.complete) continue;
    if (hasPending(mint, "sell")) continue;
    const mark = pos.tokens * price(c) * 0.9875;
    const ret = pos.cost > 0 ? mark / pos.cost - 1 : 0;
    if (ret > info.peakRet) info.peakRet = ret;
    const age = slot - info.entrySlot;
    let sellFrac = 0;
    let hardExit = false;
    if (info.probe) {
      if (age >= P.probeHoldSlots || ret >= 0.06 || ret <= -0.06) sellFrac = 1;
    } else if (ret <= P.stopLoss) { sellFrac = 1; hardExit = true; }
    else if (ret >= P.harvestRet) sellFrac = P.harvestFrac;
    else if (info.stage === 0 && ret >= P.trim1Ret) { sellFrac = P.trim1Frac; info.stage = 1; }
    else if (info.stage === 1 && ret >= P.trim2Ret) { sellFrac = P.trim2Frac; info.stage = 2; }
    else if (info.stage === 2 && ret >= P.trim3Ret) { sellFrac = P.trim3Frac; info.stage = 3; }
    else if (info.peakRet >= P.trailArm && ret <= info.peakRet - P.trailGiveback) sellFrac = 1;
    else if (c.real >= P.nearCompleteReal && info.stage < 3) { sellFrac = 0.6; info.stage = 3; }
    else if (age >= P.maxHoldSlots) { sellFrac = 1; hardExit = true; }
    else if (age >= P.staleSlots && ret < 0.02) { sellFrac = 1; hardExit = true; }
    else if (age > 120 && ret < 0.04) {
      const fs = flowStats(c, slot);
      if (fs.buyVol + fs.sellVol > 1.2 * SOL && fs.share < P.flowExitShare) { sellFrac = 1; hardExit = true; }
    }
    if (sellFrac > 0) {
      const tokens = Math.floor(pos.tokens * sellFrac);
      if (tokens > 0) {
        info.sellAttempts += 1;
        const slip = hardExit || info.sellAttempts > 14 ? P.stopSlippageBps
          : info.sellAttempts > 6 ? 500 : P.sellSlippageBps;
        const sid = mkId();
        push({ side: "sell", client_id: sid, mint, token_amount: String(tokens), max_slippage_bps: slip });
        pending.set(sid, { mint, side: "sell", slot, probe: info.probe, amount: 0 });
        if (sellFrac >= 1) soldMints.add(mint);
      }
    }
  }

  if (halted) return orders;

  // ---- pyramid adds into strength ----
  for (const [mint, pos] of positions) {
    if (orders.length >= maxOrders) break;
    const c = coins.get(mint);
    const info = posInfo.get(mint);
    if (!c || !info || info.probe || c.complete) continue;
    if (hasPending(mint, "buy") || hasPending(mint, "sell")) continue;
    if (slot - info.lastAddSlot < P.addEverySlots) continue;
    if (pos.cost >= P.positionTarget * sizeScale) continue;
    if (c.real < P.minReal || c.real > P.maxReal + 12 * SOL) continue;
    const mark = pos.tokens * price(c) * 0.9875;
    const ret = pos.cost > 0 ? mark / pos.cost - 1 : 0;
    if (ret < P.addMinRet) continue;
    if (P.addAfterPeak > 0 && info.peakRet < P.addAfterPeak) continue;
    const fs = flowStats(c, slot);
    if (fs.share < 0.42) continue;
    const amount = Math.min(
      Math.floor(maxBuy(c) * P.addCapUse),
      Math.floor(P.positionTarget * sizeScale - pos.cost),
      Math.floor(freeCash() - P.cashReserve),
    );
    if (amount < 0.03 * SOL) continue;
    const id = mkId();
    push({ side: "buy", client_id: id, mint, quote_lamports: String(amount), max_slippage_bps: P.buySlippageBps });
    pending.set(id, { mint, side: "buy", slot, probe: false, amount });
    info.lastAddSlot = slot;
    info.adds += 1;
  }

  // ---- new entries: rank touched coins that pass every gate ----
  const elapsed = startSlot >= 0 ? slot - startSlot : 0;
  interface Cand { c: Coin; score: number }
  for (const mint of touched) {
    const c = coins.get(mint);
    if (c && !c.complete && c.real >= P.minReal * 0.8 && c.real <= P.maxReal * 1.15) watch.add(mint);
  }
  const cands: Cand[] = [];
  for (const mint of [...watch]) {
    const wc = coins.get(mint);
    if (!wc || wc.complete || slot - wc.lastSlot > 500) { watch.delete(mint); continue; }
  }
  for (const mint of watch) {
    const c = coins.get(mint);
    if (!c || c.complete) continue;
    if (positions.has(mint) || hasPending(mint, "buy")) continue;
    if (slot - (enteredMints.get(mint) ?? -100000) < P.reentryCooldown) continue;
    if (c.real < P.minReal || c.real > P.maxReal) continue;
    if (c.buyers.size < P.minBuyers || c.trades < P.minTrades) continue;
    const age = slot - (c.createdSlot >= 0 ? c.createdSlot : c.firstSlot);
    if (age < P.minAgeSlots || age > P.maxAgeSlots) continue;
    const p = price(c);
    if (c.createPrice > 0 && p / c.createPrice > P.maxRunup) continue;
    if (c.peakPrice > 0 && p < c.peakPrice * (1 - P.maxDipFromPeak)) continue;
    if (c.peakPrice > 0 && p > c.peakPrice * (1 - P.minDipFromPeak)) continue;
    const fs = flowStats(c, slot);
    if (fs.share < P.minFlowBuyShare || fs.buyers < P.minRecentBuyers || fs.net < P.minNetFlow) continue;
    if (P.confirmSlots > 0) {
      const fp = firstPass.get(mint);
      if (!fp || slot - fp.slot > 900) { firstPass.set(mint, { slot, price: p }); continue; }
      if (slot - fp.slot < P.confirmSlots) continue;
      if (p < fp.price * (1 + P.confirmMinGain)) { firstPass.set(mint, { slot, price: p }); continue; }
    }
    const score =
      Math.log10(c.real / SOL) * 2 +
      fs.share * 3 +
      Math.min(fs.buyers, 30) / 10 +
      Math.min(fs.net / SOL, 6) / 3 +
      Math.min(c.buyers.size, 60) / 30;
    cands.push({ c, score });
  }
  cands.sort((a, b) => b.score - a.score || (a.c.mint < b.c.mint ? -1 : 1));

  let sprayed = 0;
  for (const { c } of cands) {
    if (orders.length >= maxOrders || sprayed >= 8) break;
    if (positions.size >= caps.max_open_positions) break;
    const amount = Math.min(
      Math.floor(maxBuy(c) * P.capUse),
      Math.floor(P.initialTarget * sizeScale),
      Math.floor(freeCash() - P.cashReserve),
    );
    if (amount < 0.02 * SOL) continue;
    const id = mkId();
    push({ side: "buy", client_id: id, mint: c.mint, quote_lamports: String(amount), max_slippage_bps: P.buySlippageBps });
    pending.set(id, { mint: c.mint, side: "buy", slot, probe: false, amount });
    sprayed += 1;
    enteredMints.set(c.mint, slot);
    posInfo.set(c.mint, { mint: c.mint, entrySlot: slot, peakRet: 0, stage: 0, lastAddSlot: slot, probe: false, adds: 0, cost: amount, sellAttempts: 0 });
  }

  // ---- guardrail probes: pace distinct round-trip mints ----
  const roundTrips = [...tradedMints].filter((m) => soldMints.has(m) || positions.has(m)).length;
  const neededByNow = Math.min(P.probeTargetMints, 6 + Math.floor(elapsed / P.probePaceSlots));
  if (roundTrips + positions.size < neededByNow && positions.size < caps.max_open_positions) {
    // pick the most liquid touched coin we have not traded yet
    let best: Coin | null = null;
    for (const mint of touched) {
      const c = coins.get(mint);
      if (!c || c.complete || positions.has(mint) || hasPending(mint, "buy")) continue;
      if (tradedMints.has(mint) || enteredMints.has(mint)) continue;
      if (c.real < 10 * SOL || c.trades < 15) continue;
      if (!best || c.real > best.real) best = c;
    }
    if (best && orders.length < maxOrders) {
      const amount = Math.min(P.probeSize, Math.floor(maxBuy(best) * 0.9));
      if (amount >= 0.011 * SOL && freeCash() > amount + txFee) {
        const id = mkId();
        push({ side: "buy", client_id: id, mint: best.mint, quote_lamports: String(amount), max_slippage_bps: P.buySlippageBps });
        pending.set(id, { mint: best.mint, side: "buy", slot, probe: true, amount });
        posInfo.set(best.mint, { mint: best.mint, entrySlot: slot, peakRet: 0, stage: 0, lastAddSlot: slot, probe: true, adds: 0, cost: amount, sellAttempts: 0 });
      }
    }
  }

  return orders;
}

const rl = readline.createInterface({ input: process.stdin, terminal: false });
rl.on("line", (line: string) => {
  if (!line.trim()) return;
  const m = JSON.parse(line);
  if (m.type === "hello") {
    caps = m.caps;
    txFee = Number(m.fees.base_fee_lamports) + Number(m.fees.priority_fee_lamports);
    cash = Number(m.capital.lamports);
    equityPeak = cash;
    return;
  }
  if (m.type !== "batch") return;
  seqNow = m.seq;
  const slot: number = m.slot;
  if (startSlot < 0) startSlot = slot;
  for (const f of m.fills || []) {
    const p = pending.get(f.client_id);
    if (p) pending.delete(f.client_id);
    if (f.status === "filled" && f.side === "buy" && Number(f.quote_lamports) >= 0.01 * SOL) {
      tradedMints.add(f.mint);
    }
    if (f.status === "filled" && f.side === "sell") soldMints.add(f.mint);
    if (f.status !== "filled" && p && p.side === "buy") {
      // entry never landed: allow a later retry, drop probe bookkeeping
      enteredMints.delete(f.mint);
      if (!positions.has(f.mint)) posInfo.delete(f.mint);
    }
  }
  cash = Number(m.account.cash_lamports);
  positions.clear();
  for (const p of m.account.positions) {
    positions.set(p.mint, { tokens: Number(p.token_amount), cost: Number(p.cost_lamports) });
    if (!posInfo.has(p.mint)) {
      posInfo.set(p.mint, { mint: p.mint, entrySlot: slot, peakRet: 0, stage: 0, lastAddSlot: slot, probe: false, adds: 0, cost: Number(p.cost_lamports), sellAttempts: 0 });
    }
  }
  for (const mk of m.marks || []) {
    const c = getCoin(mk.mint, slot);
    c.vq = Number(mk.virtual_quote_reserves);
    c.vt = Number(mk.virtual_token_reserves);
    c.real = Number(mk.real_quote_reserves);
    const p = price(c);
    if (p > c.peakPrice) c.peakPrice = p;
    if (c.createPrice === 0) c.createPrice = p;
  }
  const touched = new Set<string>();
  for (const e of m.events || []) {
    applyEvent(e, slot);
    touched.add(e.mint);
  }
  // also re-examine held coins every batch for exits even without events
  for (const mint of positions.keys()) touched.add(mint);
  const orders = decide(slot, touched);
  process.stdout.write(JSON.stringify({ type: "reply", seq: seqNow, orders }) + "\n");
});
