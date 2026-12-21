#!/usr/bin/env node
/**
 * The scripted Capablanca opponent AND a spectator for the Android end-to-end run (command #83, Capablanca C6b). Plain socket.io clients, guests, localhost only.
 *
 *   node scripts/capablanca-opponent.mjs <6-character challenge code> --state=<file> [--delay=1500] [--hold=300000]
 *
 * The phone creates a Capablanca (or Capablanca Random) challenge and reads its code; this script joins it as the phone's opponent (the colours are a coin flip on the server)
 * and opens a SECOND socket that spectates the same room (`spectate_game`): the third client. It answers every phone move `--delay` ms later with a quiet queenside pawn move
 * (it never touches the phone's kingside, so the phone can castle three squares) and plays nothing after its 7 replies.
 *
 * After every event it rewrites `--state` (write to a temporary file, then rename: the driver never reads half a file) with what each client was told:
 *   { roomId, color, startFen (the player's match_found), playerFen (the player's latest position), spectatorStartFen / spectatorInitialFen (spectate_game's answer),
 *     spectatorFen (the spectator's latest position), plies, isCapablanca, isCapablancaRandom, gameOver }
 * It stays connected until the game ends or `--hold` ms passed, prints one line per event and never reads a secret.
 */
import { io } from 'socket.io-client';
import { renameSync, writeFileSync } from 'node:fs';

const SERVER_URL = process.env.BACKEND_URL ?? 'http://localhost:3000';
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const found = args.find((a) => a.startsWith(`--${name}=`));
  return found ? Number(found.slice(name.length + 3)) : fallback;
};
const STATE = (args.find((a) => a.startsWith('--state=')) ?? '').slice('--state='.length);
const CODE = (args.find((a) => !a.startsWith('--')) ?? '').trim().toUpperCase();
const DELAY_MS = opt('delay', 1500);
const HOLD_MS = opt('hold', 300000);

if (!/^[A-HJKMNP-Z2-9]{6}$/.test(CODE) || STATE === '' || !Number.isFinite(DELAY_MS) || DELAY_MS < 0 || DELAY_MS > 60000 || !Number.isFinite(HOLD_MS) || HOLD_MS < 1000 || HOLD_MS > 900000) {
  console.error('usage: node scripts/capablanca-opponent.mjs <6-character challenge code> --state=<file> [--delay=1500] [--hold=300000]');
  process.exit(2);
}
let host;
try {
  host = new globalThis.URL(SERVER_URL).hostname;
} catch {
  host = '';
}
if (!['localhost', '127.0.0.1', '::1', '[::1]', '10.0.2.2'].includes(host)) {
  console.error('capablanca-opponent: BACKEND_URL must be a local backend (it will not talk to a deployed server)');
  process.exit(2);
}

// The script's replies by the colour the SCRIPT plays: queenside pawns only (files a..d), so the phone's kingside castling path (f..i) is never attacked or blocked.
const REPLIES = {
  w: [['a2', 'a3'], ['b2', 'b3'], ['a3', 'a4'], ['b3', 'b4'], ['c2', 'c3'], ['c3', 'c4'], ['d2', 'd3']],
  b: [['a7', 'a6'], ['b7', 'b6'], ['a6', 'a5'], ['b6', 'b5'], ['c7', 'c6'], ['c6', 'c5'], ['d7', 'd6']],
};

const log = (...parts) => console.log(`[${new Date().toISOString().slice(11, 19)}] capablanca-opponent:`, ...parts);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const player = io(SERVER_URL, { transports: ['websocket'], reconnection: false, forceNew: true });
const watcher = io(SERVER_URL, { transports: ['websocket'], reconnection: false, forceNew: true });
const ask = (socket, event, payload) => new Promise((resolve) => socket.timeout(8000).emit(event, payload, (err, res) => resolve(err ? { ok: false, error: 'no answer' } : res)));

const state = { roomId: null, color: null, startFen: null, playerFen: null, spectatorStartFen: null, spectatorInitialFen: null, spectatorFen: null, plies: 0, isCapablanca: null, isCapablancaRandom: null, gameOver: null };
const save = () => {
  const tmp = `${STATE}.tmp`;
  writeFileSync(tmp, JSON.stringify(state));
  renameSync(tmp, STATE);
};
let replies = 0;
const done = (code) => {
  save();
  player.disconnect();
  watcher.disconnect();
  process.exit(code);
};
setTimeout(() => {
  log('hold time over: leaving');
  done(0);
}, HOLD_MS).unref();

async function reply() {
  const move = REPLIES[state.color]?.[replies];
  if (!move || state.gameOver) return;
  replies++;
  await sleep(DELAY_MS);
  const res = await ask(player, 'make_move', { roomId: state.roomId, from: move[0], to: move[1] });
  if (res.ok) {
    state.playerFen = res.fen ?? state.playerFen;
    state.plies++;
    log(`played ${move[0]}-${move[1]}`);
  } else log(`${move[0]}-${move[1]} was REFUSED by the server: ${res.error}`);
  save();
}

player.on('match_found', async (m) => {
  Object.assign(state, { roomId: m.roomId, color: m.color, startFen: m.fen, playerFen: m.fen, isCapablanca: m.isCapablanca, isCapablancaRandom: m.isCapablancaRandom });
  log(`match found: I am ${m.color === 'w' ? 'White' : 'Black'} (room ${m.roomId}); capablanca ${m.isCapablanca} random ${m.isCapablancaRandom}; start "${m.fen}"`);
  save();
  const watched = await ask(watcher, 'spectate_game', { roomId: m.roomId });
  if (watched.ok) {
    Object.assign(state, { spectatorStartFen: watched.state.fen, spectatorInitialFen: watched.state.initialFen ?? null, spectatorFen: watched.state.fen });
    log(`the spectator watches: "${watched.state.fen}"`);
  } else log(`the spectator could not watch: ${watched.error}`);
  save();
  if (m.color === 'w') await reply();
});
player.on('opponent_move', async (p) => {
  if (!state.roomId) return;
  state.playerFen = p.fen ?? state.playerFen;
  state.plies++;
  log(`the phone played ${p.from}-${p.to}`);
  save();
  await reply();
});
watcher.on('spectator_move', (p) => {
  state.spectatorFen = p.fen ?? state.spectatorFen;
  save();
});
player.on('game_over', (o) => {
  state.gameOver = o?.reason ?? 'over';
  log(`game over: ${state.gameOver}`);
  done(0);
});
player.on('disconnect', () => done(0));
player.on('connect', async () => {
  log(`connected to ${SERVER_URL} as a guest`);
  const res = await ask(player, 'join_challenge', { code: CODE });
  if (!res.ok) {
    log(`could not join ${CODE}: ${res.error}`);
    done(1);
  }
  log(`joined challenge ${CODE}`);
});
