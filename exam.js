// 自動入黨政審:申請頻道的持久化按鈕 → 私密逐題作答(30 題,單選+多選)→ 及格(預設 60 分)自動授予黨員身分組。
// 不公布分數與錯題:考生只看到固定的「已提交」訊息;成績與作答明細只送內部頻道。
// 題庫(含正解)存資料庫,不進公開倉庫;由 /admin → 入黨政審 → 匯入題庫 上傳。
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, EmbedBuilder, MessageFlags, PermissionsBitField, AttachmentBuilder } = require('discord.js');
const crypto = require('crypto');
const db = require('./db');
const entry = require('./entry');                  // 沿用:危險權限清單與「Bot 能否授予」檢查

const KEY = 'exam_config.json', BANK = 'exam_bank_db.json';
const EPHEMERAL = MessageFlags.Ephemeral;
const NONE = { parse: [] };
const TOTAL = 30, PASS_DEFAULT = 60;
const Q_MS = 90 * 1000, SESSION_MS = 40 * 60 * 1000, FAIL_COOLDOWN_MS = 24 * 60 * 60 * 1000, LOG_KEEP = 300;

const load = () => ({ applyChannelId: null, logChannelId: null, roleId: null, panelMessageId: null, panelChannelId: null, enabled: false, passScore: PASS_DEFAULT, taken: {}, seq: 0, ...(db.getEdited(KEY) || {}) });
let state = null; const cur = () => (state || (state = load()));
const save = () => db.saveContent(KEY, cur());
// 題庫來源:資料庫(/admin 匯入的覆蓋版)優先;沒有就用內建題庫(凱撒位移混淆,見 exambank_builtin.js)
let builtin = null;
const getBank = () => {
  const d = db.getEdited(BANK); if (d && Array.isArray(d.questions)) return d;
  if (!builtin) { try { const v = validateBank(require('./exambank_builtin')()); builtin = v.ok ? v.bank : false; } catch { builtin = false; } }
  return builtin || null;
};

// ── 題庫驗證(匯入時嚴格檢查,錯誤要讓管理員看得懂)──
function validateBank(raw) {
  const errs = []; let d;
  try { d = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { return { ok: false, errs: ['不是合法的 JSON'] }; }
  if (!d || !Array.isArray(d.questions)) return { ok: false, errs: ['缺少 questions 陣列'] };
  const qs = d.questions;
  if (qs.length < TOTAL) errs.push(`題目至少要 ${TOTAL} 題(目前 ${qs.length} 題)`);
  if (qs.length > 300) errs.push('題目最多 300 題');
  const seen = new Set();
  qs.forEach((q, i) => {
    const n = i + 1;
    if (!q || typeof q.q !== 'string' || !q.q.trim() || q.q.length > 300) return errs.push(`第 ${n} 題:題目文字必填且 ≤300 字`);
    if (seen.has(q.q.trim())) errs.push(`第 ${n} 題:題目與前面重複`); seen.add(q.q.trim());
    if (q.type !== 'single' && q.type !== 'multi') return errs.push(`第 ${n} 題:type 必須是 single 或 multi`);
    if (!Array.isArray(q.opts) || q.opts.length < 2 || q.opts.length > 5) return errs.push(`第 ${n} 題:選項需 2 到 5 個(下拉選單與按鈕上限)`);
    if (q.opts.some((o) => typeof o !== 'string' || !o.trim() || o.length > 80)) return errs.push(`第 ${n} 題:每個選項必填且 ≤80 字`);
    if (new Set(q.opts.map((o) => o.trim())).size !== q.opts.length) errs.push(`第 ${n} 題:選項有重複`);
    if (!Array.isArray(q.ans) || !q.ans.length || q.ans.some((a) => !Number.isInteger(a) || a < 0 || a >= q.opts.length) || new Set(q.ans).size !== q.ans.length) return errs.push(`第 ${n} 題:ans 必須是不重複、在選項範圍內的索引陣列`);
    if (q.type === 'single' && q.ans.length !== 1) errs.push(`第 ${n} 題:單選題只能有 1 個正解`);
    if (q.type === 'multi' && (q.ans.length < 2 || q.ans.length >= q.opts.length)) errs.push(`第 ${n} 題:多選題正解需 ≥2 個且少於全部選項`);
  });
  const pass = d.passScore === undefined ? PASS_DEFAULT : d.passScore;
  if (!Number.isInteger(pass) || pass < 1 || pass > 100) errs.push('passScore 必須是 1 到 100 的整數');
  if (errs.length) return { ok: false, errs: errs.slice(0, 12).concat(errs.length > 12 ? [`…還有 ${errs.length - 12} 項錯誤`] : []) };
  return { ok: true, bank: { version: d.version || 1, passScore: pass, questions: qs.map((q) => ({ q: q.q.trim(), type: q.type, opts: q.opts.map((o) => o.trim()), ans: [...q.ans].sort((a, b) => a - b) })) } };
}

// ── 抽題與洗牌(每人每場獨立;用密碼學亂數,不可預測)──
const rnd = (n) => crypto.randomInt(n);
function shuffle(a) { const x = [...a]; for (let i = x.length - 1; i > 0; i--) { const j = rnd(i + 1); [x[i], x[j]] = [x[j], x[i]]; } return x; }
function buildPaper(bank) {
  // 單選與多選要「混合」出題:題庫比 30 題多時,按題型比例抽,避免整份全是同一種
  const single = bank.questions.map((q, i) => ({ q, i })).filter((x) => x.q.type === 'single');
  const multi = bank.questions.map((q, i) => ({ q, i })).filter((x) => x.q.type === 'multi');
  const ratio = multi.length / (single.length + multi.length || 1);
  let nMulti = Math.min(multi.length, Math.max(multi.length ? 1 : 0, Math.round(TOTAL * ratio)));
  let nSingle = TOTAL - nMulti; if (nSingle > single.length) { nSingle = single.length; nMulti = TOTAL - nSingle; }
  const picked = shuffle(single).slice(0, nSingle).concat(shuffle(multi).slice(0, nMulti));
  return shuffle(picked).map(({ q, i }) => {
    const order = shuffle(q.opts.map((_, k) => k));        // order[顯示位置] = 原選項索引
    return { bankIdx: i, type: q.type, text: q.q, opts: order.map((k) => q.opts[k]), correct: order.map((k, pos) => (q.ans.includes(k) ? pos : -1)).filter((p) => p >= 0) };
  });
}
// 計分:每題 100/30 分;多選「全對才得分」,少選多選都不給分
const scoreOf = (paper, answers) => paper.reduce((s, p, i) => {
  const a = answers[i]; if (!a) return s;
  const ok = a.length === p.correct.length && p.correct.every((c) => a.includes(c));
  return s + (ok ? 1 : 0);
}, 0);

// ── 場次(只在記憶體;重啟就作廢,不計冷卻)──
const sessions = new Map();                   // sid → { uid, paper, answers[], idx, started, qStarted, msg }
const byUser = new Map();                     // uid → sid
const gone = (sid) => { const s = sessions.get(sid); if (s) { byUser.delete(s.uid); sessions.delete(sid); } };
// 棄考也算一次:整場超時沒人點時,由計時器自動結算(未答的題判錯、進失敗冷卻),否則可以無限重開偷看題目。
let sweepClient = null;
const sweep = setInterval(() => {
  if (!sweepClient) return;
  for (const [sid, s] of sessions) if (Date.now() - s.started > SESSION_MS + 15000 && !s.done) finish(sweepClient, sid, '棄考(整場逾時)').catch((e) => console.error('[Exam] 自動結算失敗:', e.message));
}, 30000); sweep.unref();
const setClient = (c) => { sweepClient = c; };

// ── 面板 ──
const panelPayload = () => ({
  embeds: [new EmbedBuilder().setColor(0xb71c1c).setTitle('☭ 入黨政審')
    .setDescription('通過政治審查者,將自動獲得黨員身分。\n\n**規則**\n• 共 30 題,單選與多選混合,逐題作答,**不可回頭**\n• 每題限時 90 秒,整場限時 40 分鐘\n• 多選題須**全部選對**才得分\n• 題目與選項順序因人而異\n• **不公布分數與錯題**\n• 未通過者須間隔 24 小時才能再次應考\n\n準備好了請按下方按鈕。')],
  components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('exam:start').setLabel('☭ 參加政審').setStyle(ButtonStyle.Danger))],
  allowedMentions: NONE,
});
async function ensurePanel(client, { force = false } = {}) {
  const c = cur(); if (!c.applyChannelId) return { ok: false, why: '尚未設定申請頻道' };
  const ch = await client.channels.fetch(c.applyChannelId).catch(() => null);
  if (!ch || !ch.isTextBased()) return { ok: false, why: '找不到申請頻道,或不是文字頻道' };
  if (!force && c.panelMessageId && c.panelChannelId === ch.id) {
    const m = await ch.messages.fetch({ message: c.panelMessageId, force: true }).catch(() => null);
    if (m && m.author.id === client.user.id) return { ok: true, resent: false, id: m.id };
  }
  if (c.panelMessageId) { const oc = c.panelChannelId && (await client.channels.fetch(c.panelChannelId).catch(() => null)); if (oc) await oc.messages.delete(c.panelMessageId).catch(() => {}); }
  const m = await ch.send(panelPayload()); c.panelMessageId = m.id; c.panelChannelId = ch.id; await save();
  return { ok: true, resent: true, id: m.id };
}

// ── 題目畫面 ──
function questionView(sid, s) {
  const p = s.paper[s.idx]; const n = s.idx + 1;
  const e = new EmbedBuilder().setColor(0xb71c1c).setTitle(`第 ${n} / ${TOTAL} 題 ${p.type === 'multi' ? '(多選)' : '(單選)'}`)
    .setDescription(p.text + '\n\n' + p.opts.map((o, i) => `**${'ABCDE'[i]}.** ${o}`).join('\n'))
    .setFooter({ text: p.type === 'multi' ? '可複選,選好後按「確認並下一題」。限時 90 秒。' : '點選一個答案即進入下一題。限時 90 秒。' });
  if (p.type === 'single') return { embeds: [e], components: [new ActionRowBuilder().addComponents(p.opts.map((_, i) => new ButtonBuilder().setCustomId(`exam:a:${sid}:${s.idx}:${i}`).setLabel('ABCDE'[i]).setStyle(ButtonStyle.Primary)))], allowedMentions: NONE };
  const sel = new StringSelectMenuBuilder().setCustomId(`exam:m:${sid}:${s.idx}`).setPlaceholder('選擇所有正確答案…').setMinValues(1).setMaxValues(p.opts.length)
    .addOptions(p.opts.map((o, i) => ({ label: `${'ABCDE'[i]}. ${o}`.slice(0, 100), value: String(i), default: (s.draft || []).includes(i) })));
  return { embeds: [e], components: [new ActionRowBuilder().addComponents(sel), new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`exam:ok:${sid}:${s.idx}`).setLabel('確認並下一題').setStyle(ButtonStyle.Success).setDisabled(!(s.draft || []).length))], allowedMentions: NONE };
}

// ── 內部紀錄(只送內部頻道)──
function logEmbed(rec, user) {
  const e = new EmbedBuilder().setColor(rec.pass ? 0x2e7d32 : 0x616161).setTitle(`☭ 政審紀錄 #${rec.id}｜${rec.pass ? '✅ 及格' : '❌ 未及格'}`)
    .addFields(
      { name: '考生', value: `${String(rec.username).slice(0, 80)}\n\`${rec.userId}\``, inline: true },
      { name: '分數', value: `**${rec.score}** / 100(答對 ${rec.correct} / ${TOTAL})`, inline: true },
      { name: '及格線', value: String(rec.passScore), inline: true },
      { name: '耗時', value: `${Math.round(rec.durationMs / 1000)} 秒`, inline: true },
      { name: '結束方式', value: rec.reason, inline: true },
      { name: '身分組', value: rec.roleNote || '—', inline: true },
    ).setTimestamp(rec.at);
  if (user && user.displayAvatarURL) e.setThumbnail(user.displayAvatarURL({ size: 128 }));
  return e;
}
// 作答明細(含對錯)以文字附件送出,考生看不到;Discord 訊息本體放不下 30 題細節
function detailText(rec, paper, answers) {
  const L = (a) => (a && a.length ? a.map((i) => 'ABCDE'[i]).join('') : '(未答)');
  return [`政審 #${rec.id}  ${rec.username} (${rec.userId})`, `分數 ${rec.score}  答對 ${rec.correct}/${TOTAL}  及格線 ${rec.passScore}  ${rec.pass ? '及格' : '未及格'}`, '']
    .concat(paper.map((p, i) => { const a = answers[i]; const ok = a && a.length === p.correct.length && p.correct.every((c) => a.includes(c)); return `${String(i + 1).padStart(2)}. ${ok ? '✔' : '✘'} 作答 ${L(a)} / 正解 ${L(p.correct)}  ${p.text.slice(0, 40)}`; })).join('\n');
}

async function finish(client, sid, reason) {
  const s = sessions.get(sid); if (!s || s.done) return; s.done = true;
  gone(sid);
  const c = cur(); const bank = getBank();
  const correct = scoreOf(s.paper, s.answers); const score = Math.round((correct / TOTAL) * 100);
  const passScore = c.passScore || PASS_DEFAULT; const pass = score >= passScore;
  c.seq += 1; const rec = { id: c.seq, userId: s.uid, username: s.username, score, correct, passScore, pass, durationMs: Date.now() - s.started, reason, at: Date.now(), roleNote: '' };
  let user = null;
  try {
    const guild = await client.guilds.fetch(s.guildId);
    if (pass) {
      const role = guild.roles.cache.get(c.roleId) || (await guild.roles.fetch(c.roleId).catch(() => null));
      if (!role) rec.roleNote = '⚠ 指定的身分組已不存在,未能授予';
      else {
        const bad = entry.dangerousPerms(role); const why = bad.length ? `身分組含危險權限(${bad.map((k) => entry.FORBIDDEN[k]).join('、')}),拒絕授予` : entry.checkGrantable(guild, role);
        if (why) rec.roleNote = `⚠ 未授予:${why}`;
        else {
          const member = await guild.members.fetch({ user: s.uid, force: true }).catch(() => null);
          if (!member) rec.roleNote = '⚠ 考生已不在伺服器內,未授予';
          else if (member.roles.cache.has(role.id)) rec.roleNote = `原本就有「${role.name}」`;
          else { await member.roles.add(role, `入黨政審 #${rec.id} 及格`); rec.roleNote = `✅ 已授予「${role.name}」`; }
        }
      }
    } else { c.taken[s.uid] = Date.now(); rec.roleNote = '未及格,24 小時後可重考'; }
    if (pass) c.taken[s.uid] = -1;                              // -1:已及格,不可再考
    user = await client.users.fetch(s.uid).catch(() => null);
  } catch (e) { rec.roleNote = '⚠ 授予身分組時發生錯誤:' + String(e.message).slice(0, 80); console.error('[Exam]', e.message); if (!pass) c.taken[s.uid] = Date.now(); }
  // 清理過期的失敗冷卻,避免設定檔無限變大
  for (const [k, t] of Object.entries(c.taken)) if (t > 0 && Date.now() - t > FAIL_COOLDOWN_MS) delete c.taken[k];
  await save();
  // 內部紀錄:只送指定頻道
  try {
    const lc = c.logChannelId && (await client.channels.fetch(c.logChannelId).catch(() => null));
    if (lc && lc.isTextBased()) await lc.send({ embeds: [logEmbed(rec, user)], files: [new AttachmentBuilder(Buffer.from(detailText(rec, s.paper, s.answers), 'utf8'), { name: `exam-${rec.id}.txt` })], allowedMentions: NONE });
    else console.error('[Exam] 內部紀錄頻道不可用,紀錄 #' + rec.id + ' 未送出');
  } catch (e) { console.error('[Exam] 送出內部紀錄失敗:', e.message); }
  return rec;
}

const NEUTRAL = '☭ 政審已提交。結果不對外公布,如有需要將由管理員另行通知。';
const isOwnerOf = (it, sid) => { const s = sessions.get(sid); return s && s.uid === it.user.id ? s : null; };

async function advance(it, client, sid, s, answerList) {
  s.answers[s.idx] = answerList; s.draft = []; s.idx += 1; s.qStarted = Date.now();
  if (s.idx >= TOTAL) { await it.update({ content: NEUTRAL, embeds: [], components: [] }).catch(() => {}); await finish(client, sid, '完成作答'); return; }
  await it.update(questionView(sid, s));
}

async function handle(it, client) {
  const id = it.customId || ''; if (!id.startsWith('exam:')) return false;
  const c = cur();
  if (it.isButton() && id === 'exam:start') {
    if (!it.inGuild()) return it.reply({ content: '請在伺服器內使用。', flags: EPHEMERAL }), true;
    const bank = getBank();
    if (!c.enabled || !c.roleId || !bank) return it.reply({ content: '政審目前未開放。', flags: EPHEMERAL }), true;
    if (it.member.roles.cache.has(c.roleId)) return it.reply({ content: '你已是黨員,不需要再參加政審。', flags: EPHEMERAL }), true;
    if (c.taken[it.user.id] === -1) return it.reply({ content: '你已通過政審。', flags: EPHEMERAL }), true;
    if (byUser.has(it.user.id)) return it.reply({ content: '你已有一場進行中的政審,請回到那則私密訊息繼續作答。', flags: EPHEMERAL }), true;
    const left = FAIL_COOLDOWN_MS - (Date.now() - (c.taken[it.user.id] || 0));
    if (c.taken[it.user.id] > 0 && left > 0) return it.reply({ content: `請 ${Math.ceil(left / 3600000)} 小時後再重考。`, flags: EPHEMERAL }), true;
    let paper; try { paper = buildPaper(bank); } catch { return it.reply({ content: '題庫異常,請聯絡管理員。', flags: EPHEMERAL }), true; }
    if (paper.length < TOTAL) return it.reply({ content: '題庫題數不足,請聯絡管理員。', flags: EPHEMERAL }), true;
    const sid = crypto.randomBytes(5).toString('hex');
    const s = { uid: it.user.id, username: it.user.username, guildId: it.guildId, paper, answers: [], idx: 0, draft: [], started: Date.now(), qStarted: Date.now() };
    sessions.set(sid, s); byUser.set(it.user.id, sid);
    await it.reply({ ...questionView(sid, s), flags: EPHEMERAL });
    return true;
  }
  const parts = id.split(':'); const kind = parts[1], sid = parts[2], qi = Number(parts[3]);
  const s = isOwnerOf(it, sid);
  if (!s) return it.reply({ content: '這場政審已結束或已過期。', flags: EPHEMERAL }).catch(() => {}), true;
  if (qi !== s.idx) return it.reply({ content: '這題已作答過,不能回頭修改。', flags: EPHEMERAL }).catch(() => {}), true;
  // 逾時:整場超時就結算;單題超時視為該題未答並跳到下一題
  if (Date.now() - s.started > SESSION_MS) { await it.update({ content: NEUTRAL, embeds: [], components: [] }).catch(() => {}); await finish(client, sid, '整場逾時'); return true; }
  const timedOut = Date.now() - s.qStarted > Q_MS + 5000;
  const p = s.paper[s.idx];
  if (it.isButton() && kind === 'a') {
    if (timedOut) return advance(it, client, sid, s, []), true;                 // 逾時:這次點擊不算數,該題判未答
    const pick = Number(parts[4]); if (!Number.isInteger(pick) || pick < 0 || pick >= p.opts.length || p.type !== 'single') return it.reply({ content: '無效的選項。', flags: EPHEMERAL }), true;
    return advance(it, client, sid, s, [pick]), true;
  }
  if (it.isStringSelectMenu() && kind === 'm') {
    if (p.type !== 'multi') return it.reply({ content: '無效的操作。', flags: EPHEMERAL }), true;
    const v = [...new Set((it.values || []).map(Number))].filter((n) => Number.isInteger(n) && n >= 0 && n < p.opts.length);
    s.draft = v; await it.update(questionView(sid, s)); return true;
  }
  if (it.isButton() && kind === 'ok') {
    if (timedOut) return advance(it, client, sid, s, []), true;
    if (!(s.draft || []).length) return it.reply({ content: '請先選擇至少一個答案。', flags: EPHEMERAL }), true;
    return advance(it, client, sid, s, [...s.draft].sort((a, b) => a - b)), true;
  }
  return true;
}

module.exports = { setClient, handle, ensurePanel, cur, save, getBank, validateBank, buildPaper, scoreOf, panelPayload, finish, sessions, byUser, TOTAL, KEY, BANK, PASS_DEFAULT, _s: { questionView, detailText } };
