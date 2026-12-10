// /ai models:互動面板(取代 model_list / model_set / model_add / model_remove / model_order)。
// 設計:清單來自各家 API(不實測、不耗額度);狀態用報告已有的「真實對話/定時實測」;只有按「測試」才對單一模型發 1 次請求。
const { EmbedBuilder, ActionRowBuilder, StringSelectMenuBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const PAGE = 20;                       // 每頁模型數(下拉選單上限 25;留餘裕給「目前選取」不被擠出)
const TTL = 30 * 60 * 1000;
const panels = new Map();              // messageId → { owner, provider, page, sel, at, q }
const touch = (id, p) => { p.at = Date.now(); panels.set(id, p); if (panels.size > 100) for (const [k, v] of panels) if (Date.now() - v.at > TTL) panels.delete(k); };
const alive = (id) => { const p = panels.get(id); return p && Date.now() - p.at < TTL ? p : null; };

const prov = (m) => (String(m).startsWith('nvidia:') ? 'nvidia' : 'gemini');
const short = (m) => String(m).replace(/^nvidia:/, '');
const trunc = (s, n) => (String(s).length > n ? String(s).slice(0, n - 1) + '…' : String(s));

// 供應商的完整清單(已排序、去重)。deps 由 bot.js 注入,避免循環引用
function listFor(p, all) { return all.filter((m) => prov(m) === p.provider && (!p.q || m.toLowerCase().includes(p.q))); }

function render(p, d) {
  const all = d.all, cur = d.getModels(), list = listFor(p, all);
  const pages = Math.max(1, Math.ceil(list.length / PAGE)); p.page = Math.min(Math.max(0, p.page), pages - 1);
  const slice = list.slice(p.page * PAGE, p.page * PAGE + PAGE);
  const st = (m) => d.stateOf(m);
  const order = cur.map((m, i) => `${i + 1}. ${st(m).icon} \`${trunc(m, 60)}\`${i === 0 ? ' **首選**' : ''}`).join('\n') || '(空)';
  const e = new EmbedBuilder().setColor(0xb71c1c).setTitle('🤖 AI 模型設定')
    .setDescription(`**輪替順序**(失敗/逾時自動換下一個,最多 ${d.max} 個):\n${order}\n\n` +
      `🟢可用 🔴額度滿 🟠過載/逾時 ⏸冷卻 ⚪未知(狀態來自真實對話與每小時實測,瀏覽清單不會耗額度)`)
    .addFields({ name: `${p.provider === 'gemini' ? 'Gemini' : 'NVIDIA'} 模型(${list.length} 個${p.q ? `,篩選「${p.q}」` : ''}),第 ${p.page + 1}/${pages} 頁`, value: slice.length ? slice.map((m) => `${cur.includes(m) ? (m === cur[0] ? '▶' : '◦') : '•'} ${st(m).icon} \`${trunc(short(m), 50)}\``).join('\n').slice(0, 1000) : '(沒有符合的模型)' });
  if (p.sel) { const s = st(p.sel); e.addFields({ name: '已選取', value: `\`${trunc(p.sel, 80)}\`\n${s.icon} ${s.text}${cur.includes(p.sel) ? `\n目前在輪替第 ${cur.indexOf(p.sel) + 1} 位` : '\n不在輪替清單'}`.slice(0, 1000) }); }
  if (p.note) e.setFooter({ text: p.note.slice(0, 200) });

  const rows = [];
  rows.push(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('aim:prov:gemini').setLabel('Gemini').setStyle(p.provider === 'gemini' ? ButtonStyle.Primary : ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('aim:prov:nvidia').setLabel('NVIDIA').setStyle(p.provider === 'nvidia' ? ButtonStyle.Primary : ButtonStyle.Secondary).setDisabled(!d.hasNvidia),
    new ButtonBuilder().setCustomId('aim:prev').setLabel('◀').setStyle(ButtonStyle.Secondary).setDisabled(p.page <= 0),
    new ButtonBuilder().setCustomId('aim:next').setLabel('▶').setStyle(ButtonStyle.Secondary).setDisabled(p.page >= pages - 1),
    new ButtonBuilder().setCustomId('aim:search').setLabel(p.q ? '清除篩選' : '🔍 搜尋').setStyle(ButtonStyle.Secondary)));
  if (slice.length) rows.push(new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder().setCustomId('aim:pick').setPlaceholder('選一個模型…')
      // value 用「全清單索引」而非模型名稱:名稱可能很長,索引也不能被偽造成任意字串
      .addOptions(slice.map((m) => ({ label: trunc(short(m), 100), value: String(all.indexOf(m)), description: trunc(st(m).icon + ' ' + st(m).text, 100), default: m === p.sel })))));
  if (p.sel) {
    const inList = cur.includes(p.sel), idx = cur.indexOf(p.sel);
    rows.push(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('aim:first').setLabel('設為首選').setStyle(ButtonStyle.Success).setDisabled(idx === 0),
      new ButtonBuilder().setCustomId('aim:add').setLabel('加入備援').setStyle(ButtonStyle.Success).setDisabled(inList || cur.length >= d.max),
      new ButtonBuilder().setCustomId('aim:up').setLabel('↑ 上移').setStyle(ButtonStyle.Secondary).setDisabled(!inList || idx === 0),
      new ButtonBuilder().setCustomId('aim:down').setLabel('↓ 下移').setStyle(ButtonStyle.Secondary).setDisabled(!inList || idx === cur.length - 1),
      new ButtonBuilder().setCustomId('aim:remove').setLabel('移除').setStyle(ButtonStyle.Danger).setDisabled(!inList || cur.length <= 1)));
    rows.push(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('aim:test').setLabel('測試這個模型(耗 1 次請求)').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('aim:close').setLabel('完成').setStyle(ButtonStyle.Secondary)));
  } else rows.push(new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('aim:close').setLabel('完成').setStyle(ButtonStyle.Secondary)));
  return { embeds: [e], components: rows, allowedMentions: { parse: [] } };
}

// 開啟面板
async function open(it, d) {
  const all = await d.listAll();
  if (!all.length) return it.editReply('取不到模型清單(金鑰無效或服務異常)。');
  const cur = d.getModels();
  const p = { owner: it.user.id, provider: prov(cur[0]) === 'nvidia' && d.hasNvidia ? 'nvidia' : 'gemini', page: 0, sel: null, q: '', note: '', at: Date.now(), all };
  const msg = await it.editReply(render(p, { ...d, all })); touch(msg.id, p); return msg;
}

// 處理按鈕/選單/搜尋表單。回傳 true 代表已處理。
async function handle(it, d) {
  const id = it.customId || ''; if (!id.startsWith('aim:')) return false;
  const deny = (t) => it.reply({ content: t, flags: 64 }).catch(() => {});
  if (!(await d.isOwner(it.user.id))) { await deny('此面板僅限機器人擁有者使用。'); return true; }
  const msgId = it.message && it.message.id; const p = msgId && alive(msgId);
  if (!p) { await it.update({ content: '面板已過期(閒置 30 分鐘或 Bot 重啟),請重新輸入 `/admin ai models`。', embeds: [], components: [] }).catch(() => {}); return true; }
  if (p.owner !== it.user.id) { await deny('這不是你開啟的面板,請自己輸入 `/admin ai models`。'); return true; }
  const all = (p.all = await d.listAll().catch(() => p.all));
  const act = id.split(':')[1], arg = id.split(':')[2];
  const cur = d.getModels();
  p.note = '';
  try {
    if (it.isModalSubmit && it.isModalSubmit()) {          // 搜尋表單
      p.q = String(it.fields.getTextInputValue('q') || '').trim().toLowerCase().slice(0, 40); p.page = 0; p.sel = null;
    } else if (act === 'search') {
      if (p.q) { p.q = ''; p.page = 0; }
      else { const { ModalBuilder, TextInputBuilder, TextInputStyle } = require('discord.js');
        const mod = new ModalBuilder().setCustomId('aim:q:' + msgId).setTitle('搜尋模型').addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('q').setLabel('關鍵字(例如 flash、nemotron、laguna)').setStyle(TextInputStyle.Short).setMaxLength(40).setRequired(true)));
        await it.showModal(mod); touch(msgId, p); return true; }
    } else if (act === 'prov') { if (arg === 'nvidia' && !d.hasNvidia) p.note = '尚未設定 NVIDIA_API_KEY'; else { p.provider = arg === 'nvidia' ? 'nvidia' : 'gemini'; p.page = 0; p.sel = null; p.q = ''; } }
    else if (act === 'prev') p.page--; else if (act === 'next') p.page++;
    else if (act === 'pick') { const m = all[Number((it.values || [])[0])]; if (m) p.sel = m; }
    else if (act === 'close') { panels.delete(msgId); await it.update({ content: '設定完成。', embeds: [render(p, { ...d, all }).embeds[0]], components: [] }); return true; }
    else if (!p.sel) p.note = '請先選一個模型';
    else if (act === 'add') {
      if (cur.includes(p.sel)) p.note = '已在清單裡'; else if (cur.length >= d.max) p.note = `輪替清單最多 ${d.max} 個`;
      else { await it.deferUpdate(); const r = await d.probe(p.sel); if (!r.ok) p.note = `不可用(${r.note}),未加入`; else { await d.setModels([...cur, p.sel]); p.note = `已加入備援(實測 ${(r.ms / 1000).toFixed(1)}s)`; } await it.editReply(render(p, { ...d, all })); touch(msgId, p); return true; }
    } else if (act === 'first') {
      if (cur[0] === p.sel) p.note = '已經是首選';
      else { await it.deferUpdate(); const r = await d.probe(p.sel); if (!r.ok) p.note = `不可用(${r.note}),未變更`; else { await d.setModels([p.sel, ...cur.filter((m) => m !== p.sel)].slice(0, d.max)); p.note = `已設為首選(實測 ${(r.ms / 1000).toFixed(1)}s)`; } await it.editReply(render(p, { ...d, all })); touch(msgId, p); return true; }
    } else if (act === 'remove') { if (!cur.includes(p.sel)) p.note = '不在清單裡'; else if (cur.length <= 1) p.note = '至少要保留一個模型'; else { await d.setModels(cur.filter((m) => m !== p.sel)); p.note = '已移除'; } }
    else if (act === 'up' || act === 'down') {
      const i = cur.indexOf(p.sel); const j = act === 'up' ? i - 1 : i + 1;
      if (i < 0) p.note = '不在清單裡'; else if (j < 0 || j >= cur.length) p.note = '已在邊界'; else { const n = cur.slice(); [n[i], n[j]] = [n[j], n[i]]; await d.setModels(n); p.note = `已${act === 'up' ? '上' : '下'}移`; }
    } else if (act === 'test') {
      await it.deferUpdate(); const r = await d.probe(p.sel); p.note = r.ok ? `測試成功 ${(r.ms / 1000).toFixed(1)}s` : `測試失敗:${r.note}`;
      await it.editReply(render(p, { ...d, all })); touch(msgId, p); return true;
    }
    touch(msgId, p);
    const payload = render(p, { ...d, all });
    if (it.isModalSubmit && it.isModalSubmit()) await it.update(payload); else await it.update(payload);
  } catch (e) { console.error('[Panel]', e.message); p.note = '操作失敗:' + String(e.message).slice(0, 80); try { const pl = render(p, { ...d, all }); if (it.deferred || it.replied) await it.editReply(pl); else await it.update(pl); } catch {} }
  return true;
}
module.exports = { open, handle, render, PAGE, _panels: panels, prov };
