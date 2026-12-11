// /admin:單一指令、沒有子指令。執行後出現私密面板:先選分類,再選功能,按「執行」;需要輸入的功能會彈出視窗(頻道/身分組選單、文字、開關)。
// 原本 21 個處理器完全不改:面板收集輸入後,合成一個「假互動物件」(commandName=群組、getSubcommand()=功能、getString/getChannel/... 回傳收集到的值,
// reply/editReply/followUp 改寫回面板),再交給原處理器執行。處理器仍會自己驗證擁有者。
const { EmbedBuilder, ActionRowBuilder, StringSelectMenuBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle,
  LabelBuilder, ChannelSelectMenuBuilder, RoleSelectMenuBuilder, FileUploadBuilder, ChannelType } = require('discord.js');

const TTL = 30 * 60 * 1000;
const panels = new Map();        // 面板訊息 id → { owner, group, fn, at, last }
const alive = (id) => { const p = panels.get(id); return p && Date.now() - p.at < TTL ? p : null; };
const touch = (id, p) => { p.at = Date.now(); panels.set(id, p); if (panels.size > 100) for (const [k, v] of panels) if (Date.now() - v.at > TTL) panels.delete(k); };

const TEXT = [ChannelType.GuildText, ChannelType.GuildAnnouncement];
// 欄位型別:channel / role / text / int / bool / choice
// 每個功能:label、說明、fields(對應原指令的選項名稱,處理器用 getXxx(name) 讀取)
const MENU = {
  ai: { name: 'AI 設定', fns: {
    status: { label: '查看 AI 狀態', desc: '目前輪替順序與聯網開關' },
    models: { label: '模型面板', desc: '互動瀏覽、排序、測試 Gemini/NVIDIA 模型' },
    search: { label: '聯網搜尋開關', desc: '開啟或關閉查維基/新聞/天氣', fields: [{ k: 'on', t: 'bool', label: '聯網搜尋', required: true, labels: ['開啟', '關閉'] }] },
    quota_channel: { label: '設定額度報告頻道', desc: '在該頻道維護自動更新的額度報告', fields: [{ k: 'channel', t: 'channel', label: '報告頻道', required: true }] },
    quota_now: { label: '立即更新額度報告', desc: '預設只重畫;選實測會耗額度', fields: [{ k: 'probe', t: 'bool', label: '實測每個模型', required: false, labels: ['實測(耗額度)', '只重畫'] }] },
    quota_off: { label: '停止額度報告', desc: '不再更新報告訊息' },
  } },
  moderation: { name: '言論審核', fns: {
    status: { label: '審核狀態與統計', desc: '檔位、模型鏈、今日漏斗與額度' },
    channel: { label: '設定報告頻道並啟用', desc: '違規報告送到哪個頻道', fields: [{ k: 'channel', t: 'channel', label: '報告頻道', required: true }] },
    off: { label: '停用審核', desc: '設定保留' },
    level: { label: '審核檔位', desc: '嚴格(含粗口)/普通/寬鬆', fields: [{ k: 'mode', t: 'choice', label: '檔位', required: true, options: [['strict', '嚴格:報告所有可能偏差言論,粗口也算'], ['normal', '普通:一般違規'], ['loose', '寬鬆:只報明確嚴重違規']] }] },
    models: { label: '審核模型鏈', desc: '獨立於聊天,最多 4 個', fields: [{ k: 'list', t: 'text', label: '模型(逗號分隔)', required: true, long: true, max: 400, placeholder: 'nvidia:nvidia/nemotron-3.5-bolt-e4b,nvidia:poolside/laguna-xs-2.1' }] },
    limits: { label: '額度與門檻', desc: '每日 AI 上限、最低報告等級', fields: [{ k: 'daily_cap', t: 'int', label: '每日最多送 AI 幾則(0 到 5000)', required: false, min: 0, max: 5000 }, { k: 'min_severity', t: 'int', label: '最低報告等級(1 到 3)', required: false, min: 1, max: 3 }] },
    ignore: { label: '排除頻道/身分組', desc: '再選一次可取消排除', fields: [{ k: 'channel', t: 'channel', label: '要排除/取消排除的頻道', required: false }, { k: 'role', t: 'role', label: '要排除/取消排除的身分組', required: false }] },
    test: { label: '測試一段文字', desc: '耗 1 次 AI 請求,只回給你', fields: [{ k: 'text', t: 'text', label: '要測試的文字', required: true, long: true, max: 500 }] },
  } },
  security: { name: '安全檢查', fns: {
    scan: { label: '全面掃描', desc: '檢查整個伺服器的權限與 webhook', fields: [{ k: 'public', t: 'bool', label: '公開顯示結果', required: false, labels: ['公開(頻道所有人可見)', '私密(只有你)'] }] },
    webhooks: { label: 'Webhook 檢查', desc: '誰能建立/管理 webhook', fields: [{ k: 'public', t: 'bool', label: '公開顯示結果', required: false, labels: ['公開(頻道所有人可見)', '私密(只有你)'] }] },
    role: { label: '檢查單一身分組', desc: '該身分組能看/管理什麼', fields: [{ k: 'role', t: 'role', label: '身分組', required: true }, { k: 'public', t: 'bool', label: '公開顯示結果', required: false, labels: ['公開(頻道所有人可見)', '私密(只有你)'] }] },
  } },
  exam: { name: '入黨政審', fns: {
    status: { label: '設定與統計', desc: '開放狀態、頻道、身分組、題庫與考試人數' },
    setup: { label: '初始設定', desc: '申請頻道(放按鈕)、內部紀錄頻道、黨員身分組', fields: [{ k: 'apply_channel', t: 'channel', label: '申請頻道(放「參加政審」按鈕)', required: true }, { k: 'log_channel', t: 'channel', label: '內部紀錄頻道(僅管理員可見)', required: true }, { k: 'role', t: 'role', label: '及格後授予的黨員身分組', required: true }] },
    bank: { label: '匯入題庫', desc: '上傳 JSON 題庫(含正解,只存資料庫,不進公開倉庫)', fields: [{ k: 'file', t: 'file', label: '題庫 JSON 檔(至少 30 題)', required: true }] },
    pass: { label: '及格分數', desc: '預設 60 分', fields: [{ k: 'score', t: 'int', label: '及格分數(1 到 100)', required: true, min: 1, max: 100 }] },
    toggle: { label: '開放 / 關閉政審', desc: '關閉時按鈕會回覆「未開放」', fields: [{ k: 'on', t: 'bool', label: '政審狀態', required: true, labels: ['開放', '關閉'] }] },
    panel: { label: '重新發送按鈕', desc: '舊的會被刪除' },
    reset: { label: '解除某人的冷卻', desc: '讓未及格者可以立刻重考', fields: [{ k: 'user_id', t: 'text', label: '使用者 ID(數字)', required: true, max: 25, placeholder: '例如 123456789012345678' }] },
  } },
  quest: { name: '新手任務', fns: {
    status: { label: '設定與統計', desc: '開放狀態、各頻道、進行中與已完成人數' },
    setup: { label: '基本設定', desc: '任務頻道放哪個分類、勳章身分組、通知頻道', fields: [{ k: 'category', t: 'channel', label: '任務頻道要建在哪個分類(建議專用、權限乾淨)', required: false, category: true }, { k: 'role', t: 'role', label: '完成後授予的勳章身分組(勞動紅旗勳章)', required: true }, { k: 'log_channel', t: 'channel', label: '完成通知頻道(選填)', required: false }] },
    channels: { label: '簽到與聊天頻道', desc: '可各選多個,在任何一個完成都算(重新設定會覆蓋原清單)', fields: [{ k: 'sign', t: 'channel', label: '簽到頻道(可多選,任一個發言即算)', required: false, multi: true }, { k: 'chat', t: 'channel', label: '聊天頻道(可多選,合計 3 則即算)', required: false, multi: true }] },
    channels2: { label: '閱讀與介紹頻道', desc: '規範、公告、黨史、官網(可多選,重新設定會覆蓋)', fields: [{ k: 'rules', t: 'channel', label: '規範頻道(可多選)', required: false, multi: true }, { k: 'announce', t: 'channel', label: '公告頻道(可多選)', required: false, multi: true }, { k: 'history', t: 'channel', label: '黨史頻道(可多選)', required: false, multi: true }, { k: 'site', t: 'channel', label: '官網頻道(可多選)', required: false, multi: true }] },
    toggle: { label: '開放 / 關閉', desc: '開放後,入境通過的新人會自動收到任務頻道', fields: [{ k: 'on', t: 'bool', label: '新手任務狀態', required: true, labels: ['開放', '關閉'] }] },
    give: { label: '手動替某人開任務', desc: '補開給已經入境的人', fields: [{ k: 'user_id', t: 'text', label: '使用者 ID(數字)', required: true, max: 25, placeholder: '例如 123456789012345678' }] },
    reset: { label: '重置某人的任務', desc: '刪掉他的頻道與紀錄(已發的勳章不收回)', fields: [{ k: 'user_id', t: 'text', label: '使用者 ID(數字)', required: true, max: 25, placeholder: '例如 123456789012345678' }] },
  } },
  aiknow: { name: 'AI 知識庫', fns: {
    list: { label: '列出所有知識', desc: '依類別分組顯示編號、主題與啟用狀態' },
    show: { label: '查看內文', desc: '用編號看某一條的完整內容', fields: [{ k: 'id', t: 'text', label: '編號(數字)', required: true, max: 8, placeholder: '例如 3' }] },
    add: { label: '新增知識', desc: '寫入一條主題、類別、內文;類別叫「核心」的每次回覆都會帶入', fields: [{ k: 'topic', t: 'text', label: '主題(40 字內)', required: true, max: 40, placeholder: '例如 鐵路國有化' }, { k: 'category', t: 'text', label: '類別(20 字內;「核心」=每次都帶)', required: true, max: 20, placeholder: '例如 官方立場、背景設定、核心' }, { k: 'body', t: 'text', label: '內文(600 字內)', required: true, long: true, max: 600, placeholder: '要讓 AI 知道的事實、立場或觀念' }] },
    edit: { label: '編輯知識', desc: '用編號修改;留空的欄位不會被改動', fields: [{ k: 'id', t: 'text', label: '編號(數字)', required: true, max: 8, placeholder: '例如 3' }, { k: 'topic', t: 'text', label: '新主題(留空=不改)', required: false, max: 40 }, { k: 'category', t: 'text', label: '新類別(留空=不改)', required: false, max: 20 }, { k: 'body', t: 'text', label: '新內文(留空=不改)', required: false, long: true, max: 600 }] },
    toggle: { label: '啟用 / 停用', desc: '停用後保留內容,AI 暫時不參考', fields: [{ k: 'id', t: 'text', label: '編號(數字)', required: true, max: 8 }, { k: 'on', t: 'bool', label: '狀態', required: true, labels: ['🟢 啟用', '⏸ 停用'] }] },
    remove: { label: '刪除知識', desc: '用編號永久刪除', fields: [{ k: 'id', t: 'text', label: '編號(數字)', required: true, max: 8 }] },
    preview: { label: '預覽:這句話會觸發哪些', desc: '輸入一句測試提問,看 AI 會參考哪幾條(不耗 AI 額度)', fields: [{ k: 'text', t: 'text', label: '測試提問', required: true, long: true, max: 300 }] },
  } },
  autorole: { name: '自動身分組', fns: {
    status: { label: '設定與統計', desc: '開放狀態、未登記身分組、目前有多少人需要修正' },
    setup: { label: '設定身分組', desc: '新成員加入時給的身分組(預設「未登記」),與「已登記」的身分組(預設「人民群眾」)', fields: [{ k: 'role', t: 'role', label: '新成員加入時給的身分組(未登記)', required: true }, { k: 'done_role', t: 'role', label: '已登記的身分組(人民群眾;有它就會移除未登記)', required: true }] },
    toggle: { label: '開放 / 關閉', desc: '開放後,新加入的成員會自動獲得「未登記」', fields: [{ k: 'on', t: 'bool', label: '自動身分組狀態', required: true, labels: ['🟢 開放', '⏸ 關閉'] }] },
    preview: { label: '預覽要修正的人數', desc: '只數人頭、不動任何人' },
    fix: { label: '批次修正現有成員', desc: '沒有任何身分組的給未登記;同時有人民群眾與未登記的移除未登記。背景慢慢執行' },
    stop: { label: '停止批次修正', desc: '中止正在跑的批次(已處理的不會還原)' },
  } },
  entry: { name: '入境申請', fns: {
    status: { label: '設定與申請統計', desc: '目前設定、待審與已審數量' },
    setup: { label: '初始設定', desc: '申請頻道、收發頻道、授予身分組,並發送選單', fields: [{ k: 'apply_channel', t: 'channel', label: '申請頻道(放選單)', required: true }, { k: 'review_channel', t: 'channel', label: '收發頻道(管理員審核)', required: true }, { k: 'role', t: 'role', label: '審核通過後授予的身分組', required: true }] },
    role: { label: '更改授予身分組', desc: '只更改通過後授予的身分組', fields: [{ k: 'role', t: 'role', label: '新的身分組', required: true }] },
    panel: { label: '重新發送申請選單', desc: '舊的會被刪除' },
  } },
};
const GROUPS = Object.keys(MENU);

function render(p, note) {
  const g = p.group && MENU[p.group], f = g && p.fn && g.fns[p.fn];
  const e = new EmbedBuilder().setColor(0xb71c1c).setTitle('🛠 管理面板')
    .setDescription('先選分類,再選功能,按「執行」。需要輸入的功能會彈出視窗。結果會顯示在下方,可以繼續操作。');
  e.addFields({ name: '目前選擇', value: g ? `**${g.name}**${f ? ` → ${f.label}\n${f.desc}${f.fields ? '\n需要輸入:' + f.fields.map((x) => x.label + (x.required ? '(必填)' : '')).join('、') : ''}` : '\n(請選功能)'}` : '(請選分類)' });
  if (p.last) e.addFields({ name: '上次結果', value: String(p.last).slice(0, 1000) });
  if (note) e.setFooter({ text: String(note).slice(0, 200) });
  const rows = [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId('adm:grp').setPlaceholder('選分類…')
    .addOptions(GROUPS.map((k) => ({ label: MENU[k].name, value: k, description: `${Object.keys(MENU[k].fns).length} 個功能`, default: k === p.group }))))];
  if (g) rows.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId('adm:fn').setPlaceholder('選功能…')
    .addOptions(Object.entries(g.fns).map(([k, v]) => ({ label: v.label.slice(0, 100), value: k, description: v.desc.slice(0, 100), default: k === p.fn })))));
  rows.push(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('adm:run').setLabel(f && f.fields ? '填寫並執行' : '執行').setStyle(ButtonStyle.Success).setDisabled(!f),
    new ButtonBuilder().setCustomId('adm:close').setLabel('關閉面板').setStyle(ButtonStyle.Secondary)));
  return { embeds: [e], components: rows, allowedMentions: { parse: [] } };
}

// 建立輸入視窗。頻道/身分組用選單,文字用輸入框,布林/列舉用下拉。Discord 限制:視窗最多 5 個欄位。
function modalFor(group, fn, f) {
  const m = new ModalBuilder().setCustomId(`adm:m:${group}:${fn}`).setTitle(f.label.slice(0, 45));
  for (const x of f.fields.slice(0, 5)) {
    const L = new LabelBuilder().setLabel(x.label.slice(0, 45));
    if (x.t === 'channel') L.setChannelSelectMenuComponent(new ChannelSelectMenuBuilder().setCustomId(x.k).setChannelTypes(...(x.category ? [ChannelType.GuildCategory] : TEXT)).setMinValues(x.required ? 1 : 0).setMaxValues(x.multi ? (x.max || 6) : 1).setRequired(!!x.required));
    else if (x.t === 'role') L.setRoleSelectMenuComponent(new RoleSelectMenuBuilder().setCustomId(x.k).setMinValues(x.required ? 1 : 0).setMaxValues(1).setRequired(!!x.required));
    else if (x.t === 'file') L.setFileUploadComponent(new FileUploadBuilder().setCustomId(x.k).setMinValues(x.required ? 1 : 0).setMaxValues(1).setRequired(!!x.required));
    else if (x.t === 'bool') L.setStringSelectMenuComponent(new StringSelectMenuBuilder().setCustomId(x.k).setMinValues(x.required ? 1 : 0).setMaxValues(1).setRequired(!!x.required).addOptions([{ label: x.labels[0], value: 'true' }, { label: x.labels[1], value: 'false' }]));
    else if (x.t === 'choice') L.setStringSelectMenuComponent(new StringSelectMenuBuilder().setCustomId(x.k).setMinValues(1).setMaxValues(1).setRequired(true).addOptions(x.options.map(([v, l]) => ({ label: l.slice(0, 100), value: v }))));
    else L.setTextInputComponent(new TextInputBuilder().setCustomId(x.k).setStyle(x.long ? TextInputStyle.Paragraph : TextInputStyle.Short).setRequired(!!x.required).setMaxLength(x.t === 'int' ? 6 : Math.min(x.max || 100, 4000)).setPlaceholder(x.t === 'int' ? `${x.min} 到 ${x.max}${x.required ? '' : '(留空=不變)'}` : (x.placeholder || '').slice(0, 100)));
    m.addLabelComponents(L);
  }
  return m;
}

// 從視窗送出的內容取值(型別與範圍都在這裡驗,不信任客戶端)
function readFields(it, f) {
  const vals = {}; const errs = [];
  for (const x of f.fields || []) {
    let v = null;
    try {
      if (x.t === 'channel' && x.multi) { const c = it.fields.getSelectedChannels(x.k, false); const arr = c && c.values ? [...c.values()] : (Array.isArray(c) ? c : []); v = arr.length ? arr.slice(0, x.max || 6) : null; }
      else if (x.t === 'channel') { const c = it.fields.getSelectedChannels(x.k, false); v = c && c.first ? (c.first() || null) : (c && c[0]) || null; }
      else if (x.t === 'role') { const r = it.fields.getSelectedRoles(x.k, false); v = r && r.first ? (r.first() || null) : (r && r[0]) || null; }
      else if (x.t === 'file') { const f = it.fields.getUploadedFiles(x.k, false); v = f && f.first ? (f.first() || null) : (f && f[0]) || null; }
      else if (x.t === 'bool') { const s = it.fields.getStringSelectValues(x.k); v = s && s[0] != null ? s[0] === 'true' : null; }
      else if (x.t === 'choice') { const s = it.fields.getStringSelectValues(x.k); v = s && s[0] ? String(s[0]) : null; if (v && !x.options.some(([o]) => o === v)) { errs.push(`${x.label} 的值不合法`); v = null; } }
      else if (x.t === 'int') { const s = String(it.fields.getTextInputValue(x.k) || '').trim(); if (s) { const n = Number(s); if (!Number.isInteger(n) || n < x.min || n > x.max) errs.push(`${x.label}:請輸入 ${x.min} 到 ${x.max} 的整數`); else v = n; } }
      else { const s = String(it.fields.getTextInputValue(x.k) || '').trim(); v = s || null; }
    } catch { v = null; }
    if (x.required && (v === null || v === undefined || v === '')) errs.push(`${x.label} 必填`);
    vals[x.k] = v;
  }
  return { vals, errs };
}

// 合成假互動物件,交給原處理器。結果寫回面板(同一則訊息),不會另外洗版。
function synth(real, group, fn, vals, sink) {
  const opt = (k) => (vals[k] === undefined ? null : vals[k]);
  const flat = (x) => (typeof x === 'string' ? { content: x } : x || {});
  const obj = {
    commandName: group, user: real.user, member: real.member, guild: real.guild, guildId: real.guildId, channelId: real.channelId, channel: real.channel, memberPermissions: real.memberPermissions, client: real.client,
    deferred: false, replied: false, inGuild: () => real.inGuild(),
    isChatInputCommand: () => true, isButton: () => false, isStringSelectMenu: () => false, isModalSubmit: () => false, isAutocomplete: () => false,
    options: { getSubcommand: () => fn, getSubcommandGroup: () => null, getString: (k) => (opt(k) == null ? null : String(opt(k))), getBoolean: (k) => (opt(k) == null ? null : !!opt(k)),
      getInteger: (k) => (opt(k) == null ? null : Number(opt(k))), getNumber: (k) => (opt(k) == null ? null : Number(opt(k))), getChannel: (k) => { const v = opt(k); return Array.isArray(v) ? (v[0] || null) : (v || null); }, getChannels: (k) => { const v = opt(k); return Array.isArray(v) ? v : (v ? [v] : []); }, getRole: (k) => opt(k) || null, getUser: () => null, getAttachment: (k) => opt(k) || null },
    reply: async (x) => { obj.replied = true; await sink(flat(x), 'reply'); }, deferReply: async () => { obj.deferred = true; },
    editReply: async (x) => { await sink(flat(x), 'edit'); }, followUp: async (x) => { await sink(flat(x), 'follow'); },
    deleteReply: async () => {}, fetchReply: async () => null, showModal: async () => {}, update: async () => {}, deferUpdate: async () => {},
  };
  return obj;
}

// 把處理器的回覆轉成「上次結果」文字,embed 則留在面板下方
function summarize(x) {
  const parts = [];
  if (x.content) parts.push(String(x.content));
  for (const e of x.embeds || []) { const d = e.data || e; parts.push(`**${d.title || ''}**${d.description ? '\n' + d.description : ''}${(d.fields || []).map((f) => `\n${f.name}:${String(f.value).slice(0, 200)}`).join('')}`); }
  return parts.join('\n').slice(0, 1000);
}

async function open(it) {
  const p = { owner: it.user.id, group: null, fn: null, at: Date.now(), last: '' };
  const msg = await it.reply({ ...render(p), flags: 64, fetchReply: true });
  panels.set(msg.id, p); return msg;
}

// deps:{ isOwner, run(group, fn, fakeInteraction) }
async function handle(it, deps) {
  const id = it.customId || ''; if (!id.startsWith('adm:')) return false;
  const deny = (t) => it.reply({ content: t, flags: 64 }).catch(() => {});
  if (!(await deps.isOwner(it.user.id))) { await deny('此面板僅限機器人擁有者使用。'); return true; }
  // 彈窗送出:面板訊息就是彈窗所在的訊息
  const mid = it.message && it.message.id;
  const p = mid && alive(mid);
  if (!p) { await (it.update ? it.update({ content: '面板已過期(閒置 30 分鐘或 Bot 重啟),請重新輸入 `/admin`。', embeds: [], components: [] }) : deny('面板已過期,請重新輸入 /admin。')).catch(() => {}); return true; }
  if (p.owner !== it.user.id) { await deny('這不是你開啟的面板,請自己輸入 `/admin`。'); return true; }
  try {
    if (it.isModalSubmit && it.isModalSubmit()) {
      const [, , group, fn] = id.split(':'); const f = MENU[group] && MENU[group].fns[fn];
      if (!f || p.group !== group || p.fn !== fn) { await it.update({ ...render(p, '選項已變更,請重新按執行') }); return true; }
      const { vals, errs } = readFields(it, f);
      if (errs.length) { p.last = '⚠ ' + errs.join(';'); touch(mid, p); await it.update(render(p)); return true; }
      await execute(it, p, mid, group, fn, vals, deps); return true;
    }
    const act = id.split(':')[1];
    if (act === 'close') { panels.delete(mid); await it.update({ content: '面板已關閉。', embeds: [], components: [] }); return true; }
    if (act === 'grp') { const v = (it.values || [])[0]; if (MENU[v]) { p.group = v; p.fn = null; } touch(mid, p); await it.update(render(p)); return true; }
    if (act === 'fn') { const v = (it.values || [])[0]; if (p.group && MENU[p.group].fns[v]) p.fn = v; touch(mid, p); await it.update(render(p)); return true; }
    if (act === 'run') {
      const f = p.group && p.fn && MENU[p.group].fns[p.fn]; if (!f) { await it.update(render(p, '請先選功能')); return true; }
      if (f.fields) { await it.showModal(modalFor(p.group, p.fn, f)); touch(mid, p); return true; }
      await execute(it, p, mid, p.group, p.fn, {}, deps); return true;
    }
  } catch (e) { console.error('[Admin]', e.message); try { p.last = '⚠ 操作失敗:' + String(e.message).slice(0, 120); if (it.deferred || it.replied) await it.editReply(render(p)); else await it.update(render(p)); } catch {} }
  return true;
}

async function execute(it, p, mid, group, fn, vals, deps) {
  await it.deferUpdate();                      // 先確認收到(3 秒內),結果再編輯回面板
  // 「AI 模型面板」本身是另一個互動面板(有自己的按鈕與狀態):不塞進這個面板,改成另開一則獨立的私密訊息交給它管理
  if (group === 'ai' && fn === 'models' && deps.openModels) {
    const sep = { ...synth(it, group, fn, vals, async () => {}), user: it.user,
      editReply: async (x) => { const m = await it.followUp({ ...(typeof x === 'string' ? { content: x } : x), flags: 64 }); if (!m || !m.id) throw new Error('followUp 沒有回傳訊息'); return m; },
      deferReply: async () => {} };
    try { await deps.openModels(sep); p.last = '已在下方另開「AI 模型面板」。'; } catch (e) { p.last = '⚠ 開啟模型面板失敗:' + String(e.message).slice(0, 120); }
    touch(mid, p); await it.editReply(render(p)); return;
  }
  const lines = []; let embeds = [];
  const sink = async (x) => { if (x.content) lines.push(String(x.content)); if (x.embeds && x.embeds.length) embeds.push(...x.embeds.map((e) => (e.toJSON ? e : e))); };
  const fake = synth(it, group, fn, vals, sink);
  try { await deps.run(group, fn, fake); } catch (e) { lines.push('⚠ 執行失敗:' + String(e.message).slice(0, 150)); }
  p.last = summarize({ content: lines.join('\n'), embeds }) || '(已執行,沒有回應內容)';
  touch(mid, p);
  const pl = render(p); if (embeds.length) pl.embeds = [pl.embeds[0], ...embeds.slice(0, 9)];
  await it.editReply(pl);
}

module.exports = { open, handle, render, MENU, GROUPS, modalFor, readFields, synth, summarize, _panels: panels };
