// 新手任務:入境通過後,為新人開一個只有他(與管理員、Bot)看得到的私人頻道,引導他一步步完成任務。
// 全部完成 → 授予「勞動紅旗勳章」身分組 → 頻道一天後自動刪除。
// 可自動偵測的任務(簽到、聊天、政審)由 messageCreate 掛鉤與身分組判斷完成;只能自述的(閱讀)有等待時間防止秒按。
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags, PermissionsBitField, ChannelType } = require('discord.js');
const db = require('./db');
const KEY = 'quest_config.json';
const EPHEMERAL = MessageFlags.Ephemeral;
const NONE = { parse: [] };
const READ_WAIT_MS = 30 * 1000;                    // 「我已閱讀」要等這麼久才能按,防止秒按
const CHAT_NEED = 3, CHAT_MIN_LEN = 4, CHAT_GAP_MS = 30 * 1000;
const DONE_KEEP_MS = 24 * 3600 * 1000, ABANDON_MS = 7 * 24 * 3600 * 1000;   // 完成後 1 天刪頻道;放棄 7 天刪頻道
const MAX_ACTIVE = 80;                             // 同時存在的私人頻道上限(Discord 單伺服器 500 個頻道,留餘裕)

// 任務定義。kind: read=按鈕自述(有等待時間)/ sign=在任一簽到頻道發言 / chat=在任一聊天頻道累計發言
const TASKS = [
  { id: 'rules', kind: 'read', title: '閱讀聊天室規範', how: (c) => `前往 ${ch(c.rulesChannelId)} 讀完規範,回到這裡按下「我已閱讀」。` },
  { id: 'info', kind: 'read', title: '認識重要頻道', how: (c) => `看一看這些頻道:${ch([...ids(c.announceChannelId), ...ids(c.historyChannelId), ...ids(c.siteChannelId)])},然後按下「我已了解」。` },
  { id: 'sign', kind: 'sign', title: '每日簽到', how: (c) => `到 ${chOr(c.signChannelId)} 發一則訊息簽到(完成後自動偵測)。` },
  { id: 'chat', kind: 'chat', title: '和大家聊聊天', how: (c) => `到 ${chOr(c.chatChannelId)} 和大家聊天,發 **${CHAT_NEED} 則**正常的訊息(每則至少 ${CHAT_MIN_LEN} 個字、不重複、間隔 ${CHAT_GAP_MS / 1000} 秒以上,自動偵測;可以分散在不同頻道,合計 ${CHAT_NEED} 則就算)。` },
];
const ids = (v) => (Array.isArray(v) ? v : (v ? [v] : [])).filter(Boolean);        // 相容舊資料:單一字串也當成一個頻道
const MAX_PER = 6;                                                                  // 每個用途最多幾個頻道(手冊顯示與 Embed 欄位長度限制)
const ch = (v) => { const a = ids(v); return a.length ? a.map((x) => `<#${x}>`).join('、') : '(尚未設定)'; };
const chOr = (v) => { const a = ids(v); return a.length > 1 ? `${ch(a)}(其中**任何一個**都可以)` : ch(a); };

const load = () => ({ enabled: false, categoryId: null, roleId: null, rulesChannelId: null, announceChannelId: null, historyChannelId: null, siteChannelId: null, signChannelId: null, chatChannelId: null, logChannelId: null, users: {}, ...(db.getEdited(KEY) || {}) });
let state = null; const cur = () => (state || (state = load()));
const save = () => db.saveContent(KEY, cur());
let client = null; const setClient = (c) => { client = c; };

const doneCount = (u) => TASKS.filter((t) => u.done[t.id]).length;
const bar = (n) => '▰'.repeat(n) + '▱'.repeat(TASKS.length - n);

// ── 畫面 ──
function view(u) {
  const c = cur(); const n = doneCount(u); const all = n === TASKS.length;
  const e = new EmbedBuilder().setColor(all ? 0x2e7d32 : 0xb71c1c).setTitle(all ? '☭ 新手任務全部完成!' : '☭ 新同志任務手冊')
    .setDescription(all ? '恭喜你,同志!你已完成所有任務,勞動紅旗勳章已授予。\n這個頻道將在 24 小時後自動刪除。' : `歡迎加入,<@${u.userId}> 同志!\n完成下面 ${TASKS.length} 項任務,就能獲得**勞動紅旗勳章**。可以按自己的步調慢慢做。\n\n**進度 ${n}/${TASKS.length}  ${bar(n)}**`);
  // 每項任務各自一個欄位(單一欄位上限 1024 字;全塞同一欄位時,頻道選多會被截斷,後面的任務就看不到)
  TASKS.forEach((t, i) => e.addFields({ name: `${u.done[t.id] ? '✅' : '⬜'} ${i + 1}. ${t.title}`, value: (u.done[t.id] ? '已完成' : t.how(c)).slice(0, 1020) }));
  const row = new ActionRowBuilder();
  for (const t of TASKS.filter((x) => x.kind === 'read')) row.addComponents(new ButtonBuilder().setCustomId(`quest:read:${t.id}:${u.userId}`).setLabel(t.id === 'rules' ? '我已閱讀規範' : '我已了解').setStyle(u.done[t.id] ? ButtonStyle.Secondary : ButtonStyle.Success).setDisabled(!!u.done[t.id]));
  row.addComponents(new ButtonBuilder().setCustomId(`quest:chk:${u.userId}`).setLabel('檢查進度').setStyle(ButtonStyle.Primary));
  return { content: '', embeds: [e], components: [row], allowedMentions: { users: [u.userId] } };
}
async function refresh(u) {
  if (!client || !u.channelId) return;
  const chn = await client.channels.fetch(u.channelId).catch(() => null); if (!chn) return;
  if (u.messageId) { const m = await chn.messages.fetch({ message: u.messageId, force: true }).catch(() => null); if (m) { await m.edit(view(u)).catch(() => {}); return; } }
  const m = await chn.send(view(u)).catch(() => null); if (m) { u.messageId = m.id; await save(); }
}

// 歡迎提及:手冊是 embed,embed 裡的 <@id> 只是文字、不會通知對方;編輯訊息也不會重新通知。
// 所以另外發一則「content 帶提及」的短訊息,才會真的推播(手機通知、頻道未讀)。只在新建頻道時發一次。
// allowedMentions 只放這位新人,避免任何人藉此 @everyone 或其他人。
async function welcomePing(chn, u, guild) {
  try {
    const link = u.messageId ? `https://discord.com/channels/${guild.id}/${chn.id}/${u.messageId}` : null;
    const m = await chn.send({ content: `<@${u.userId}> 歡迎入境,同志!這是專屬於你的新手任務頻道,${link ? `任務手冊在這裡:${link}` : '任務手冊就在上方'}。完成所有任務就能獲得**勞動紅旗勳章**。`, allowedMentions: { users: [u.userId], parse: [] } });
    u.pingId = m.id; await save(); return true;
  } catch (e) { console.error('[Quest] 歡迎提及失敗:', e.message); return false; }
}

// ── 建立 / 開始 ──
// 私人頻道:@everyone 看不到;該新人、Bot 可看;管理員(含管理員權限者)本來就看得到。
const starting = new Set();                        // 正在建立頻道的使用者(同步檢查+設定,避免兩個呼叫同時通過「是否已有頻道」的檢查而建出多個頻道)
async function start(guild, userId, opts = {}) {
  if (starting.has(userId)) return { ok: false, why: '正在替這位成員建立任務頻道,請稍候' };
  starting.add(userId);
  try { return await startInner(guild, userId, opts); } finally { starting.delete(userId); }
}
async function startInner(guild, userId, { by = '入境通過' } = {}) {
  const c = cur();
  if (!c.enabled) return { ok: false, why: '新手任務未開放' };
  if (!c.roleId) return { ok: false, why: '尚未設定勳章身分組' };
  const old = c.users[userId];
  if (old && !old.deleted && old.channelId) { const still = await guild.channels.fetch(old.channelId).catch(() => null); if (still) return { ok: true, reused: true, channelId: old.channelId }; }
  if (old && old.done && doneCount(old) === TASKS.length) return { ok: false, why: '已完成過新手任務' };
  const active = Object.values(c.users).filter((x) => x.channelId && !x.deleted).length;
  if (active >= MAX_ACTIVE) return { ok: false, why: `同時存在的任務頻道已達上限(${MAX_ACTIVE}),請稍後或請管理員清理` };
  const member = await guild.members.fetch({ user: userId, force: true }).catch(() => null);
  if (!member) return { ok: false, why: '找不到該成員(可能已離開伺服器)' };
  const me = guild.members.me;
  if (!me.permissions.has(PermissionsBitField.Flags.ManageChannels)) return { ok: false, why: 'Bot 沒有「管理頻道」權限' };
  const name = ('任務-' + (member.user.username || 'user')).toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff_-]+/g, '-').replace(/-+/g, '-').slice(0, 60) || 'quest';
  const chn = await guild.channels.create({
    name, type: ChannelType.GuildText, parent: c.categoryId || undefined, topic: `新手任務|${member.user.username}`.slice(0, 200), reason: `新手任務(${by})`,
    permissionOverwrites: [
      { id: guild.id, deny: [PermissionsBitField.Flags.ViewChannel] },
      { id: userId, allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.SendMessages, PermissionsBitField.Flags.ReadMessageHistory] },
      { id: me.id, allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.SendMessages, PermissionsBitField.Flags.ReadMessageHistory, PermissionsBitField.Flags.ManageChannels, PermissionsBitField.Flags.EmbedLinks] },
    ],
  });
  // 隱私安全網:帶自己覆寫建立的頻道不再跟隨分類權限(已實測),正常不會有人多看到;
  // 但若真有非管理員身分組看得到(例如 Discord 行為改變),寧可取消也不洩漏新人的私人頻道。
  const exposed = chn.permissionsFor(guild.roles.everyone).has(PermissionsBitField.Flags.ViewChannel) || [...guild.roles.cache.values()].some((r) => r.id !== guild.id && !r.managed && !r.permissions.has(PermissionsBitField.Flags.Administrator) && chn.permissionsFor(r).has(PermissionsBitField.Flags.ViewChannel));
  if (exposed) { await chn.delete('私人頻道隱私驗證失敗').catch(() => {}); return { ok: false, why: '無法確保頻道只有新人看得到,已取消建立。請檢查任務分類與身分組權限' }; }
  const u = { userId, username: member.user.username, channelId: chn.id, messageId: null, startedAt: Date.now(), done: {}, chat: { count: 0, last: 0, seen: [] }, deleteAt: Date.now() + ABANDON_MS, deleted: false };
  c.users[userId] = u; await save();
  await refresh(u);
  await welcomePing(chn, u, guild);
  return { ok: true, channelId: chn.id };
}

// ── 完成判斷 ──
async function finishIfAll(guild, u) {
  if (doneCount(u) < TASKS.length || u.awarded || u.finishing) return false;
  u.finishing = true;                              // 同步設定:兩則訊息同時完成最後兩項時,只有第一個呼叫會往下走
  try { return await finishInner(guild, u); } finally { u.finishing = false; }
}
async function finishInner(guild, u) {
  const c = cur(); const role = guild.roles.cache.get(c.roleId) || (await guild.roles.fetch(c.roleId).catch(() => null));
  const member = await guild.members.fetch({ user: u.userId, force: true }).catch(() => null);
  let note = '';
  try {
    if (!role) throw new Error('勳章身分組已不存在');
    { const why = require('./entry').grantProblem(guild, role, '完成任務'); if (why) throw new Error(why); }
    if (!member) throw new Error('成員已不在伺服器內');
    if (member.roles.cache.has(role.id)) note = `原本就有「${role.name}」`; else { await member.roles.add(role, '完成新手任務'); note = `已授予「${role.name}」`; }
    u.awarded = true; u.awardedAt = Date.now(); u.deleteAt = Date.now() + DONE_KEEP_MS;
  } catch (e) { u.awardError = String(e.message).slice(0, 120); console.error('[Quest] 授予勳章失敗:', e.message); note = `⚠ 授予失敗:${u.awardError}`; }
  await save(); await refresh(u);
  if (u.awarded) { const chn = await client.channels.fetch(u.channelId).catch(() => null); if (chn) await chn.send({ content: `🎖 <@${u.userId}> 恭喜完成所有新手任務!${note}。`, allowedMentions: { users: [u.userId] } }).catch(() => {}); }
  try { const lc = c.logChannelId && (await client.channels.fetch(c.logChannelId).catch(() => null)); if (lc) await lc.send({ content: `🎖 新手任務完成:**${u.username}**(${u.userId})。${note}`, allowedMentions: NONE }); } catch {}
  return true;
}
// ── 掛鉤:messageCreate(輕量,只比對記憶體資料)──
const norm = (t) => String(t || '').replace(/<a?:\w+:\d+>|<[@#!&]+\d+>|https?:\/\/\S+/g, '').replace(/\s+/g, '').toLowerCase();
async function onMessage(message) {
  const c = cur(); if (!c.enabled || !message.guild || message.author.bot) return;
  const u = c.users[message.author.id]; if (!u || u.deleted || u.awarded) return;
  let changed = false;
  if (!u.done.sign && ids(c.signChannelId).includes(message.channelId) && norm(message.content).length >= 1) { u.done.sign = Date.now(); changed = true; }
  if (!u.done.chat && ids(c.chatChannelId).includes(message.channelId)) {
    const body = norm(message.content); const now = Date.now();
    if (body.length >= CHAT_MIN_LEN && !u.chat.seen.includes(body) && now - (u.chat.last || 0) >= CHAT_GAP_MS) {
      u.chat.count += 1; u.chat.last = now; u.chat.seen = [...u.chat.seen.slice(-9), body];
      if (u.chat.count >= CHAT_NEED) u.done.chat = now; changed = true;
    }
  }
  if (changed) { await save(); await refresh(u); await finishIfAll(message.guild, u); }
}

// ── 按鈕 ──
async function handle(it, cl) {
  const id = it.customId || ''; if (!id.startsWith('quest:')) return false;
  const p = id.split(':'); const kind = p[1]; const c = cur();
  const owner = kind === 'read' ? p[3] : p[2]; const u = c.users[owner];
  if (!u || u.deleted) return it.reply({ content: '這份任務已結束。', flags: EPHEMERAL }).catch(() => {}), true;
  if (it.user.id !== owner) return it.reply({ content: '這是別人的任務手冊。', flags: EPHEMERAL }).catch(() => {}), true;
  if (u.busy) return it.reply({ content: '處理中,請稍候。', flags: EPHEMERAL }).catch(() => {}), true;
  u.busy = true;
  try {
    if (kind === 'read') {
      const t = TASKS.find((x) => x.id === p[2]); if (!t || t.kind !== 'read') return it.reply({ content: '未知的任務。', flags: EPHEMERAL }), true;
      if (u.done[t.id]) return it.reply({ content: '這項已經完成了。', flags: EPHEMERAL }), true;
      const first = u.readAt && u.readAt[t.id];
      if (!first) { u.readAt = { ...(u.readAt || {}), [t.id]: Date.now() }; await save(); return it.reply({ content: `請先去看一看,${READ_WAIT_MS / 1000} 秒後再按一次確認。`, flags: EPHEMERAL }), true; }   // 第一次按:開始計時
      const left = READ_WAIT_MS - (Date.now() - first);
      if (left > 0) return it.reply({ content: `還沒看完吧?再過 ${Math.ceil(left / 1000)} 秒才能確認。`, flags: EPHEMERAL }), true;
      u.done[t.id] = Date.now(); await save(); await it.deferUpdate().catch(() => {}); await refresh(u); await finishIfAll(it.guild, u); return true;
    }
    if (kind === 'chk') {
      await it.deferUpdate().catch(() => {}); await refresh(u); await finishIfAll(it.guild, u); return true;
    }
  } finally { u.busy = false; }
  return false;
}

// ── 定時:清理頻道、補偵測政審 ──
async function sweep() {
  if (!client) return; const c = cur(); let dirty = false;
  const guild = client.guilds.cache.first(); if (!guild) return;
  for (const u of Object.values(c.users)) {
    if (u.deleted) continue;
    if (u.deleteAt && Date.now() > u.deleteAt) {
      const chn = await client.channels.fetch(u.channelId).catch(() => null);
      if (chn) await chn.delete(u.awarded ? '新手任務完成,自動清理' : '新手任務逾期,自動清理').catch(() => {});
      u.deleted = true; dirty = true;
    }
  }
  // 成員紀錄太多時只留最近 300 筆已結束的
  const ended = Object.entries(c.users).filter(([, x]) => x.deleted).sort((a, b) => (a[1].startedAt || 0) - (b[1].startedAt || 0));
  if (ended.length > 300) { ended.slice(0, ended.length - 300).forEach(([k]) => delete c.users[k]); dirty = true; }
  if (dirty) await save();
}
let timer = null; const startSweep = () => { if (timer) return; timer = setInterval(() => sweep().catch((e) => console.error('[Quest] sweep:', e.message)), 5 * 60 * 1000); if (timer.unref) timer.unref(); };

module.exports = { TASKS, cur, save, setClient, start, onMessage, handle, sweep, startSweep, view, doneCount, finishIfAll, ids, MAX_PER, MAX_ACTIVE, CHAT_NEED };
