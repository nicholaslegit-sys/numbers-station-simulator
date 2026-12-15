// Shared app context: transmissions, tuning and the copy sheet. Views import
// this instead of app.js to avoid circular imports.

import { state, now, save } from './store.js';
import { catalog, realUpcoming, eightiesTransmissions, realScript, continuousOnAir, profileForStation, broadcastersOnAir } from './catalog.js';
import { slots } from './core/network.js';
import { PROFILES } from './core/formats.js';
import { HOUR } from './core/util.js';

export const app = {
  radio: null,
  player: null,
  copy: null,          // the copy sheet for what you're tuned to
  lastCopy: null,      // the previous one, kept after the transmission ends
  hooks: { tune: () => {}, render: () => {}, openLog: () => {} },
};

export function networks() {
  return state.networks.map((n) => n.config);
}

/** Everything scheduled in [from, to): real stations and your networks. */
export function transmissions(from, to, { real = true, nets = true, era = state.settings.era } = {}) {
  const out = [];
  if (real && catalog.loaded) out.push(...(era === '1980s' ? eightiesTransmissions(from, to) : realUpcoming(from, to)));
  if (nets) {
    for (const n of state.networks) {
      for (const s of slots(n.config, from, to, state.messages)) {
        out.push({ ...s, net: n.config, local: n.local, mode: PROFILES[n.config.profile].mode === 'morse' ? 'CW' : 'AM', freqs: [s.freq] });
      }
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

/** Script + call-up details for any transmission. */
export function contentOf(tx) {
  if (tx.kind === 'demo') return tx.content;
  if (tx.kind === 'broadcast') return { script: { events: [], duration: tx.end - tx.start }, traffic: false, broadcast: true };
  if (tx.kind === 'net') {
    return { script: tx.tx.script, callsign: tx.tx.callsign, groups: tx.tx.groups, voice: PROFILES[tx.net.profile].voice || 'female', traffic: tx.tx.traffic };
  }
  return { ...realScript(tx), traffic: false };
}

/** Transmissions actually sounding at time t. */
export function onAir(t = now()) {
  const cands = transmissions(t - 3 * HOUR, t + 1).filter((x) => x.start <= t && x.end > t);
  cands.push(...continuousOnAir(t, state.settings.era), ...broadcastersOnAir(t, !!app.live, state.settings.era));
  if (app.demo && app.demo.start <= t && app.demo.start + app.demo.content.script.duration > t) cands.push(app.demo);
  return cands.filter((x) => {
    if (x.kind === 'net' || x.kind === 'broadcast') return true;
    return x.start + contentOf(x).script.duration > t;
  });
}

export function tuneTo(freq) {
  app.hooks.tune(freq);
}

export function profileFor(tx) {
  if (tx.kind === 'demo') return tx.profile;
  return tx.kind === 'net' ? PROFILES[tx.net.profile] : profileForStation(tx.station);
}

export function titleOf(tx) {
  if (tx.kind === 'broadcast') return tx.broadcaster.name;
  if (tx.kind === 'net') return `${tx.net.name}`;
  if (tx.kind === 'demo') return `Sample of ${tx.stationId}${tx.station?.nickname ? ` ${tx.station.nickname}` : ''}`;
  const st = tx.station;
  if (!st) return tx.stationId;
  const variant = st.id !== tx.stationId ? `${tx.stationId} (${st.id} family)` : st.id;
  return `${variant}${st.nickname ? ` ${st.nickname}` : ''}`;
}

export function setSetting(key, value) {
  state.settings[key] = value;
  save('settings');
}
