// Run with: node test-scoring.js
// Checks the scoring engine against numbers seen in the real game, plus rule edge cases.
const html = require('fs').readFileSync(require('path').join(__dirname, 'Scarlet Gambit Helper.html'), 'utf8');
const SG = new Function(html.match(/<script id="engine">([\s\S]*?)<\/script>/)[1] + '\nreturn SG;')();
const { context, scorePlay, bestPlay, P } = SG._test;
let fail = 0, ok = 0;
const SU = { R: 0, F: 1, S: 2, M: 3 }, RA = { J: 11, Q: 12, K: 13, A: 14 };
const cards = str => str.split(' ').map((t, id) => {
  const [base, ins = '', emo = ''] = t.split(':');
  const s = base.slice(-1), r = base.slice(0, -1);
  return { id, r: RA[r] || +r, s: SU[s], ins, emo };
});
const inf = (key, o = {}) => ({ key, v: o.v || SG.INF[key].v.map(q => q[1]), cur: o.cur || (SG.INF[key].cur || []).map(q => q[1]), emo: o.emo || '' });
const lv = o => { const l = Array(9).fill(1); for (const k in o || {}) l[k] = o[k]; return l; };
const score = (str, o = {}) => scorePlay(cards(str), context({ levels: lv(o.lv), informants: o.inf || [], deck: o.deck, fullSize: o.full }), o.plays ?? 4, o.disc ?? 4, o.lurk || 0);
const eq = (name, got, want) => { if (got === want) { ok++; console.log('ok    ' + name + ' = ' + got); } else { fail++; console.log('FAIL  ' + name + ': got ' + got + ', want ' + want); } };
const type = str => { score(str); return SG.HANDS[P.type].name; };

console.log('--- Real in-game results (from the published guides and their pictures) ---');
eq('Round 1: Ace, then pair of Kings', score('AM') + score('KM KR'), 121);
const crescent = inf('crescent', { emo: 'cunning' }), synergy = inf('synergy', { emo: 'delight' });
eq('Round 5: AAKK two pair L2, Crescent above Synergy', score('AM AR KM KR', { lv: { 2: 2 }, inf: [crescent, synergy] }), 4860);
// The game showed 162 x 20 before the 1.5x, and 162 x 15 part-way through round 4 with the order swapped.
const steps = (order) => { const st = []; scorePlay(cards('AM AR KM KR'), context({ levels: lv({ 2: 2 }), informants: order }), 4, 4, 0, st); return st.map(s => s[1] + 'x' + s[2]); };
eq('Round 4: display passes through 162 x 15', steps([synergy, crescent]).includes('162x15'), true);
eq('Round 5: display passes through 162 x 20', steps([crescent, synergy]).includes('162x30') && score('AM AR KM KR', { lv: { 2: 2 }, inf: [crescent, inf('synergy')] }) === 162 * 20, true);
// Lounge II round 8 (published totals 1,888 and 6,786). The Informants and first hand are pictured;
// One Pair level 2 and the second play's cards are worked back from the totals, so this is "consistent with", not observed.
const five = [inf('frost'), inf('bloodrose'), crescent, inf('synergy'), inf('acquaintances')];
eq('Lounge II round 8, first play', score('7S 7F', { lv: { 1: 2, 2: 4 }, inf: five }), 1888);
eq('Lounge II round 8, second play', score('4M 4F 3R 3F', { lv: { 1: 2, 2: 4 }, inf: five }), 6786);
// Lounge I round 6 (published 3,234). Build order is from the guide; the cards are worked back from the total.
eq('Lounge I round 6, Feather Flush', score('10F 7F 5F 3F 2F', { lv: { 2: 2 }, inf: [crescent, inf('twin'), inf('acquaintances'), synergy] }), 3234);
eq('Level 2 Two Pair base', score('2M 2R 3M 3R', { lv: { 2: 2 } }), (60 + 10) * 4);
eq('Flush L3 base 80 x 12', score('2M 3M 4M 5M 7M', { lv: { 5: 3 } }), (80 + 21) * 12);
eq('Flush L5 base 110 x 18', score('2M 3M 4M 5M 7M', { lv: { 5: 5 } }), (110 + 21) * 18);

console.log('--- Hand types ---');
eq('straight flush', type('9M 8M 7M 6M 5M'), 'Straight Flush');
eq('ace-high straight', type('AM KR QM JM 10M'), 'Straight');
eq('ace-low straight', type('AM 2R 3M 4M 5M'), 'Straight');
eq('no wrap-around straight', type('QM KR AM 2M 3M'), 'High Card');
eq('four of a kind + kicker', type('9M 9R 9S 9F 2M'), 'Four of a Kind');
eq('full house', type('9M 9R 9S 2F 2M'), 'Full House');
eq('four cards are not a flush', type('9M 7M 5M 2M'), 'High Card');
eq('four cards are not a straight', type('9M 8R 7M 6M'), 'High Card');
eq('morph completes a flush', type('9M 7M 5M 2M KR:morph'), 'Flush');
eq('five of one rank is four of a kind', type('9M 9R 9S 9F 9M'), 'Four of a Kind');

console.log('--- Which cards count ---');
eq('high card counts only the top card', score('KM 9R 4S'), 20);
eq('pair ignores kickers', score('8M 8R AS KF QF'), (30 + 16) * 2);
eq('chaos card always adds 50', score('8M 8R 3S:chaos'), (30 + 16 + 50) * 2);
eq('Radiatio counts everything', score('8M 8R AS', { inf: [inf('radiatio')] }), (30 + 16 + 11) * 2);

console.log('--- Informants and insignias ---');
eq('suit crown per card', score('8M 8R', { inf: [inf('crescent')] }), 46 * 5);
eq('Acquaintances counts itself', score('8M 8R', { inf: [inf('acquaintances'), inf('silverium')] }), 46 * 8);
eq('Cornered on with 2 discards', score('8M 8R', { inf: [inf('cornered')], disc: 2 }), 46 * 17);
eq('Cornered off with 1 discard', score('8M 8R', { inf: [inf('cornered')], disc: 1 }), 46 * 2);
eq('Twin Crown grows then scores', score('8M 8R', { inf: [inf('twin', { cur: [16] })] }), 46 * (2 + 16 + 8));
eq('Final Throes only on last play', score('8M 8R', { inf: [inf('throes')], plays: 1 }) / score('8M 8R', { inf: [inf('throes')], plays: 2 }), 3);
eq('full house includes a two pair', score('9M 9R 9S 2F 2M', { inf: [inf('synergy')] }), (60 + 31 + 60) * 6);
eq('Duality needs exactly 2', score('8M 8R 3S', { inf: [inf('duality')] }), 46 * 17);
eq('Complete Set needs 5 scoring', score('8M 8R 3S 4S 6F', { inf: [inf('complete')] }), 46 * 2);
eq('Encore repeats face cards', score('KM KR', { inf: [inf('encore')] }), (30 + 40) * 2);
eq('Clemency: 4-card flush', score('9M 7M 5M 2M', { inf: [inf('clemency')] }), (50 + 23) * 6);
eq('Clemency: 4-card straight, kicker ignored', score('9M 8R 7M 6M 2S', { inf: [inf('clemency')] }), (40 + 30) * 4);
eq('Leap of Faith: gap straight', score('10M 8R 7M 5M 4S', { inf: [inf('leap')] }), (40 + 34) * 4);
eq('Alliance: moon + rose flush', score('10M 8R 7M 5M 2R', { inf: [inf('alliance')] }), (50 + 32) * 6);
eq('Bellow, Seize', score('8M:bellow 8R:seize'), (46 + 30) * 6);
eq('Sacrifice doubles', score('8M 8R:sacrifice'), 46 * 4);
eq('Lurk held in hand', score('8M 8R', { lurk: 1 }), 46 * 3);
eq('Delight on a card', score('8M 8R::delight'), 46 * 3);

console.log('--- Best move ---');
const deckAll = []; for (let s = 0; s < 4; s++) for (let r = 2; r <= 14; r++) deckAll.push({ id: s * 13 + r - 2, r, s, ins: '', emo: '' });
const state = (handStr, o = {}) => {
  const hand = cards(handStr).map(c => deckAll.find(d => d.r === c.r && d.s === c.s)).sort(SG.byRank);
  return { hand, deck: deckAll.filter(d => !hand.includes(d) && !(o.gone || []).includes(d)), allDeck: deckAll, fullSize: 52, levels: lv(o.lv), informants: o.inf || [], remaining: o.rem, plays: o.plays ?? 4, discards: o.disc ?? 4, handSize: 8 };
};
const show = (name, st, ms) => {
  const t = Date.now(), r = SG.solve(st, { ms }), b = r.options[0];
  console.log(`      ${name}: ${b.kind.toUpperCase()} ${SG.pick(st.hand, b.mask).map(SG.cardName).join(', ')}` + (b.kind === 'play' ? ` (${SG.HANDS[b.type].name} ${b.score})` : '') + `  win ${(b.win * 100).toFixed(0)}%  [${r.sims} sims, ${Date.now() - t} ms]`);
  return { r, b };
};
let q = show('winning flush available', state('AM KM QM JM 9M 10S 8S 7F', { rem: 225 }));
eq('takes the winning flush', q.b.kind + ' ' + q.b.score, 'play 600');
q = show('four to a flush, target 300', state('AR KR QR 9R 5M 4S 3F 2S', { rem: 300 }));
eq('throws only non-Rose cards', q.b.kind === 'discard' && SG.pick(state('AR KR QR 9R 5M 4S 3F 2S').hand, q.b.mask).every(c => c.s !== 0), true);
show('Lounge II round 8 picture, target 4500', state('QM 7S 7F 5M 4M 4S 4F 3R', { rem: 4500, lv: { 2: 4 }, inf: [inf('frost'), inf('bloodrose'), inf('crescent', { emo: 'cunning' }), inf('synergy'), inf('acquaintances')] }));
show('last play, no discards', state('QM 7S 7F 5M 4M 4S KF 3R', { rem: 900, plays: 1, disc: 0 }));

console.log('--- What to buy ---');
const oi = (key, price, o) => ({ kind: 'inf', price, ...inf(key, o) }), ol = key => ({ kind: 'lager', key, price: 3 }), os = (key, price = 2) => ({ kind: 'seal', key, price });
const shop = o => SG.shop({ levels: lv(o.lv), informants: o.inf || [], seals: o.seals || ['', ''], allDeck: o.deck || deckAll, fullSize: 52, handSize: 8, plays: 4, discards: 4, maxInf: o.max || 5, money: o.money ?? null, targets: o.t, offers: o.offers }, { ms: 1500 });
let r = shop({ lv: { 2: 2 }, inf: [inf('synergy'), inf('acquaintances')], t: [3000, 4500, 6000, 7000], offers: [ol(2), ol(7)] });
eq('Two Pair build: Two Pair Lager beats Four of a Kind Lager', r.singles[0].gain > r.singles[1].gain + 0.05, true);
eq('  and it is the one recommended', r.best.ids.includes(0), true);
const noRose = deckAll.map(c => ({ ...c, s: c.s === 0 ? 3 : c.s === 2 ? 1 : c.s }));
r = shop({ deck: noRose, lv: { 5: 2 }, t: [1000, 1500, 2000, 3000], offers: [oi('bloodrose', 5), oi('crescent', 5)] });
eq('Rose crown is worth nothing with no Rose cards', r.singles[0].gain, 0);
eq('  so the Moon crown is recommended alone', r.best.ids.join(), '1');
r = shop({ money: 2, t: [1000, 1500, 2000], offers: [oi('crescent', 5), ol(5)] });
eq('never suggests what you cannot afford', r.best.ids.length, 0);
r = shop({ max: 2, inf: [inf('flow'), inf('acquaintances')], lv: { 5: 2 }, t: [1500, 2000, 3000, 4500], offers: [oi('cornered', 5)] });
eq('full slots: swaps out the useless Straight crown', r.best.drop, 0);
eq('unreliable number must be typed first', SG.offerNote(oi('familyties', 8, { v: [null] })).startsWith('Type the number'), true);
eq('income Informant is "not rated", not zero', SG.offerNote(oi('silverium', 6)) !== '', true);
r = shop({ seals: ['dataleak', ''], inf: [inf('crescent')], lv: { 5: 2 }, t: [1000, 1500, 2000, 3000], offers: [os('moonlight'), os('verdant')] });
eq('holds at most 2 seals', r.best.ids.length <= 1, true);

console.log('--- The Straight that scored 1,930 instead of 1,287 (2026-12-22) ---');
{
  const hand = cards('QS JF:bellow 10M 9S 8F 5R 4R 2M').sort(SG.byRank || ((a, b) => b.r - a.r)), deck = [];
  let id = 100; for (let s = 0; s < 4; s++) for (let r = 2; r <= 14; r++) deck.push(hand.find(c => c.r === r && c.s === s) || { id: id++, r, s, ins: '', emo: '' });
  const st = { hand, deck: deck.filter(c => !hand.includes(c)), allDeck: deck, fullSize: 52, levels: lv({ 4: 2 }), informants: [inf('pair')], plays: 4, discards: 4, handSize: 8, remaining: 3000 };
  let mask = 0; hand.forEach((c, k) => { if (c.r >= 8) mask |= 1 << k; });
  eq('Level 2 Straight with Bellow on the Jack', SG.explain(st, mask).score, 1287);
  const why = SG.diagnose(st, mask, 1930);
  eq('1,930 is explained by Delight on the Informant', why.some(w => w.kind === 'infEmo' && w.emo === 'delight'), true);
  eq('... or Delight on one of the other four cards or the Jack', why.filter(w => w.kind === 'cardEmo' && w.emo === 'delight').length >= 4, true);
  eq('... or a Lurk card still in hand', why.filter(w => w.kind === 'held' && w.ins === 'lurk').length, 3);
  eq('An impossible score has no simple explanation', SG.diagnose(st, mask, 1931).length, 0);
  eq('Suit order is Moon, Rose, Snowflake, Feather', cards('2F 3S 4R 5M 9M').sort(SG.bySuit).map(c => c.r).join(' '), '9 5 4 3 2');
}
console.log('--- The One Pair that scored 6,536 instead of 4,867 (2026-12-23) ---');
{
  // Fortune Crown had raised One Pair to level 3, and Solitary Crown showed +17 after the play (so +5 before it).
  const hand = cards('AF 9R 8M 6M 6F'), all = (1 << hand.length) - 1;
  const st = (level, solitary) => ({ hand, deck: [], allDeck: hand, fullSize: 5, levels: lv({ 1: level }), informants: [inf('debut'), inf('fortune'), inf('cornered', { emo: 'fear' }), inf('solitary', { cur: [solitary], emo: 'fear' })], plays: 4, discards: 4, handSize: 8 });
  eq('Real total: 172 Chips x 38 Integrity', SG.explain(st(3, 5), all).score, 6536);
  eq('Solitary Crown shows 17 afterwards', SG.afterPlay(st(3, 5), all)[3][0], 17);
  eq('What the helper expected with the old numbers', SG.explain(st(2, 0), all).score, 4867);
  const show = d => d.map(w => [w.kind, w.level || '', w.now || ''].join(' ')).join(', ');
  eq('6,536 is explained by the level and the total together', show(SG.diagnose(st(2, 0), all, 6536)), 'both 3 17');
  eq('... by the level alone when the total was right', show(SG.diagnose(st(2, 5), all, 6536)), 'level 3 ');
  eq('... by the total alone when the level was right', show(SG.diagnose(st(3, 0), all, 6536)), 'cur  17');
  eq('6,537 still has no explanation', SG.diagnose(st(2, 0), all, 6537).length, 0);
}
console.log('--- The One Pair that scored 12,900 instead of 9,184 (2026-12-23) ---');
{
  // One Pair stayed at level 3. A fifth, unscored card fits (Solitary Crown 17 before, 29 after); so would 21 before with four cards. Which one is not confirmed.
  const five = [inf('debut'), inf('fortune'), inf('cornered', { emo: 'fear' }), inf('solitary', { cur: [17], emo: 'fear' }), inf('lurker', { emo: 'delight' })];
  eq('With a fifth card that does not score', score('KS 6R 6S 4S 9M', { lv: { 1: 3 }, inf: five }), 12900);
  eq('Four cards only', score('KS 6R 6S 4S', { lv: { 1: 3 }, inf: five }), 11868);
  eq('What the helper expected with the old numbers', score('KS 6R 6S 4S', { lv: { 1: 2 }, inf: five.map(q => q.key === 'solitary' ? { ...q, cur: [12] } : q) }), 9184);
  eq('A new Solitary Crown starts at 5', SG.INF.solitary.cur[0][1], 5);
}
console.log(`\n${ok} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
