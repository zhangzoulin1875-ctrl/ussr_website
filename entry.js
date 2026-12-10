// 入境申請自動表單:申請頻道的持久化選單 → 選性別 → 填表單 → 送收發頻道 → 管理員按確認/駁回 → 授予身分組。
// 狀態存在 db(bot 重啟不丟);選單訊息在 bot 啟動時檢查,不存在就重發。
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle,
  EmbedBuilder, MessageFlags, PermissionsBitField,
} = require('discord.js');
const db = require('./db');

const KEY = 'entry_config.json';
const EPHEMERAL = MessageFlags.Ephemeral;
const NONE = { parse: [] };                       // 關閉所有提及解析:申請內容寫 @everyone 也不會通知任何人
const LIMITS = { nationality: 60, crime: 300, extra: 600, reason: 600 };
const COOLDOWN_MS = 60 * 1000;
const MAX_STORED = 500;                           // 申請單保留上限(超過就刪最舊的已結案單)

// 授予身分組時禁止含有的權限(避免「核准後變管理員」)
const FORBIDDEN = {
  Administrator: '管理員', ManageGuild: '管理伺服器', ManageRoles: '管理身分組', ManageChannels: '管理頻道', ManageWebhooks: '管理 Webhook',
  BanMembers: '封鎖成員', KickMembers: '踢出成員', ManageMessages: '管理訊息', MentionEveryone: '@everyone', ModerateMembers: '禁言成員',
  ManageNicknames: '管理暱稱', ManageGuildExpressions: '管理表情', ViewAuditLog: '查看稽核日誌', ManageEvents: '管理活動', ManageThreads: '管理討論串',
};

// ── 狀態 ──
const load = () => ({ applyChannelId: null, reviewChannelId: null, roleId: null, panelMessageId: null, panelChannelId: null, seq: 0, apps: {}, ...(db.getEdited(KEY) || {}) });
let state = null;
const cur = () => (state || (state = load()));
const save = () => db.saveContent(KEY, cur());
const cooldown = new Map();

function dangerousPerms(role) {
  return Object.keys(FORBIDDEN).filter((k) => role.permissions.has(PermissionsBitField.Flags[k]));
}
// 授予身分組前的完整安全驗證(危險權限 + Bot 是否能授予),全專案唯一一份:
// 以後要新增禁止的權限,只需改上面的 FORBIDDEN,所有授予身分組的地方(入境、政審、新手任務)同步生效。
// 回傳錯誤說明或 null。ctx 只影響訊息語氣(例如「考試及格」「完成任務」),不影響判斷。
function grantProblem(guild, role, ctx = '審核通過') {
  const bad = dangerousPerms(role);
  if (bad.length) return `身分組「${role.name}」含危險權限(${bad.map((k) => FORBIDDEN[k]).join('、')}),${ctx}就等於送出這些權限,拒絕設定。請改用一個不含管理類權限的身分組`;
  return checkGrantable(guild, role);
}
// 目前能不能授予:Bot 需有「管理身分組」(或管理員),且目標身分組位置低於 Bot 最高身分組,且不是 managed
function checkGrantable(guild, role) {
  const me = guild.members.me;
  if (!me) return '讀不到 Bot 自己的成員資料';
  if (role.managed) return '這是機器人/整合專用的身分組,無法授予';
  if (role.id === guild.id) return '不能使用 @everyone';
  if (!me.permissions.has(PermissionsBitField.Flags.ManageRoles)) return 'Bot 沒有「管理身分組」權限';
  if (role.position >= me.roles.highest.position) return `身分組「${role.name}」的位置不低於 Bot 的最高身分組,Bot 無法授予`;
  return null;
}

// ── 選單訊息 ──
const panelPayload = () => ({
  embeds: [new EmbedBuilder().setColor(0xb71c1c).setTitle('🛂 入境申請')
    .setDescription('想加入本聯盟請按下方按鈕,依序選擇性別並填寫申請表。\n申請送出後由管理員審核,結果會通知你。\n\n**一人同時只能有一份待審申請。**')],
  components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('entry:apply').setLabel('申請入境').setStyle(ButtonStyle.Danger).setEmoji('🛂'))],
  allowedMentions: NONE,
});
// 確保選單存在:設定的頻道裡找得到訊息就沿用(不重複發),否則重發並記下新訊息 ID
async function ensurePanel(client, { force = false } = {}) {
  const c = cur();
  if (!c.applyChannelId) return { ok: false, why: '尚未設定申請頻道' };
  const ch = await client.channels.fetch(c.applyChannelId).catch(() => null);
  if (!ch || !ch.isTextBased()) return { ok: false, why: '找不到申請頻道,或不是文字頻道' };
  if (!force && c.panelMessageId && c.panelChannelId === ch.id) {
    const m = await ch.messages.fetch({ message: c.panelMessageId, force: true }).catch(() => null);   // force:不讀快取,避免已被刪除的訊息被誤判為存在
    if (m && m.author.id === client.user.id) return { ok: true, resent: false, id: m.id };
  }
  // 換頻道或重發時,先嘗試刪掉舊選單,避免留下兩個
  if (c.panelMessageId) {
    const oldCh = c.panelChannelId && (await client.channels.fetch(c.panelChannelId).catch(() => null));
    if (oldCh) await oldCh.messages.delete(c.panelMessageId).catch(() => {});
  }
  const m = await ch.send(panelPayload());
  c.panelMessageId = m.id; c.panelChannelId = ch.id; await save();
  return { ok: true, resent: true, id: m.id };
}

// ── 表單 ──
function buildModal(gender) {
  const ti = (id, label, style, max, required = true, ph = '') => new ActionRowBuilder().addComponents(
    new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(style).setMaxLength(max).setRequired(required).setPlaceholder(ph));
  return new ModalBuilder().setCustomId(`entry:form:${gender}`).setTitle('入境申請表')
    .addComponents(
      ti('nationality', '當前國籍', TextInputStyle.Short, LIMITS.nationality),
      ti('crime', '是否有犯罪紀錄', TextInputStyle.Paragraph, LIMITS.crime, true, '沒有請填「無」;有請說明內容'),
      ti('extra', '其他需要聲明的內容', TextInputStyle.Paragraph, LIMITS.extra, false, '沒有可留空'),
      ti('reason', '入境理由', TextInputStyle.Paragraph, LIMITS.reason),
    );
}
const clean = (t, n) => String(t || '').replace(/\u0000/g, '').trim().slice(0, n);

function reviewEmbed(app, user, statusLine) {
  const color = app.status === 'approved' ? 0x2e7d32 : app.status === 'rejected' ? 0x616161 : 0xf5a623;
  const e = new EmbedBuilder().setColor(color).setTitle(`🛂 入境申請 #${app.id}`)
    .addFields(
      { name: 'DC 名稱 / 使用者 ID', value: `${clean(app.username, 80)}\n\`${app.userId}\``, inline: true },
      { name: '性別', value: app.gender === 'male' ? '男' : '女', inline: true },
      { name: '當前國籍', value: clean(app.nationality, 100) || '—', inline: true },
      { name: '是否有犯罪紀錄', value: clean(app.crime, 1000) || '—' },
      { name: '其他需要聲明的內容', value: clean(app.extra, 1000) || '（未填）' },
      { name: '入境理由', value: clean(app.reason, 1000) || '—' },
    ).setFooter({ text: statusLine }).setTimestamp(app.createdAt);
  if (user && user.displayAvatarURL) e.setThumbnail(user.displayAvatarURL({ size: 128 }));
  return e;
}
const reviewButtons = (id, disabled = false) => [new ActionRowBuilder().addComponents(
  new ButtonBuilder().setCustomId(`entry:ok:${id}`).setLabel('確認').setStyle(ButtonStyle.Success).setDisabled(disabled),
  new ButtonBuilder().setCustomId(`entry:no:${id}`).setLabel('駁回').setStyle(ButtonStyle.Danger).setDisabled(disabled))];

function trimStored() {
  const c = cur(); const ids = Object.keys(c.apps);
  if (ids.length <= MAX_STORED) return;
  ids.map((k) => c.apps[k]).filter((a) => a.status !== 'pending').sort((a, b) => a.createdAt - b.createdAt)
    .slice(0, ids.length - MAX_STORED).forEach((a) => delete c.apps[a.id]);
}
const isAdmin = (it) => !!(it.inGuild() && it.memberPermissions && it.memberPermissions.has(PermissionsBitField.Flags.Administrator));

// ── 互動處理(回傳 true 表示已處理)──
async function handle(it, client) {
  const id = it.customId || '';
  if (!id.startsWith('entry:')) return false;
  const c = cur();

  // 1) 按「申請入境」→ 選性別
  if (it.isButton() && id === 'entry:apply') {
    if (!it.inGuild()) return it.reply({ content: '請在伺服器內使用。', flags: EPHEMERAL }), true;
    if (!c.reviewChannelId || !c.roleId) return it.reply({ content: '入境申請尚未開放(管理員未完成設定)。', flags: EPHEMERAL }), true;
    if (it.member.roles && it.member.roles.cache.has(c.roleId)) return it.reply({ content: '你已經是本聯盟的成員,不需要再申請。', flags: EPHEMERAL }), true;
    const mine = Object.values(c.apps).find((a) => a.userId === it.user.id && a.status === 'pending');
    if (mine) return it.reply({ content: `你已有一份待審申請(#${mine.id}),請耐心等候審核。`, flags: EPHEMERAL }), true;
    const left = COOLDOWN_MS - (Date.now() - (cooldown.get(it.user.id) || 0));
    if (left > 0) return it.reply({ content: `請 ${Math.ceil(left / 1000)} 秒後再試。`, flags: EPHEMERAL }), true;
    await it.reply({
      content: '請先選擇性別(僅提供二元選項):',
      components: [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('entry:g:male').setLabel('男').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId('entry:g:female').setLabel('女').setStyle(ButtonStyle.Primary))],
      flags: EPHEMERAL,
    });
    return true;
  }
  // 2) 選完性別 → 跳出表單
  if (it.isButton() && (id === 'entry:g:male' || id === 'entry:g:female')) {
    await it.showModal(buildModal(id.split(':')[2]));
    return true;
  }
  // 3) 送出表單 → 建立申請單並送到收發頻道
  if (it.isModalSubmit() && id.startsWith('entry:form:')) {
    const gender = id.split(':')[2];
    if (gender !== 'male' && gender !== 'female') return it.reply({ content: '表單無效,請重新申請。', flags: EPHEMERAL }), true;
    if (!c.reviewChannelId || !c.roleId) return it.reply({ content: '入境申請尚未開放。', flags: EPHEMERAL }), true;
    if (Object.values(c.apps).some((a) => a.userId === it.user.id && a.status === 'pending')) return it.reply({ content: '你已有一份待審申請。', flags: EPHEMERAL }), true;
    if (it.member && it.member.roles.cache.has(c.roleId)) return it.reply({ content: '你已經是本聯盟的成員。', flags: EPHEMERAL }), true;
    await it.deferReply({ flags: EPHEMERAL });
    const rc = await client.channels.fetch(c.reviewChannelId).catch(() => null);
    if (!rc || !rc.isTextBased()) return it.editReply('收發頻道目前無法使用,請聯絡管理員。'), true;
    cooldown.set(it.user.id, Date.now());
    c.seq += 1;
    const app = {
      id: c.seq, userId: it.user.id, username: it.user.username, gender,
      nationality: clean(it.fields.getTextInputValue('nationality'), LIMITS.nationality),
      crime: clean(it.fields.getTextInputValue('crime'), LIMITS.crime),
      extra: clean(it.fields.getTextInputValue('extra'), LIMITS.extra),
      reason: clean(it.fields.getTextInputValue('reason'), LIMITS.reason),
      status: 'pending', createdAt: Date.now(), messageId: null, channelId: rc.id,
    };
    c.apps[app.id] = app;
    try {
      const m = await rc.send({ embeds: [reviewEmbed(app, it.user, '待審核')], components: reviewButtons(app.id), allowedMentions: NONE });
      app.messageId = m.id;
    } catch (e) {
      delete c.apps[app.id]; c.seq -= 1; cooldown.delete(it.user.id);
      console.error('[Entry] 送出審核訊息失敗:', e.message);
      return it.editReply('申請送出失敗(收發頻道無法發訊息),請聯絡管理員。'), true;
    }
    trimStored(); await save();
    await it.editReply(`✅ 申請已送出(編號 #${app.id}),請等候管理員審核。`);
    return true;
  }
  // 4) 管理員按確認/駁回
  if (it.isButton() && (id.startsWith('entry:ok:') || id.startsWith('entry:no:'))) {
    if (!isAdmin(it)) return it.reply({ content: '只有伺服器管理員可以審核入境申請。', flags: EPHEMERAL }), true;
    const approve = id.startsWith('entry:ok:');
    const app = c.apps[Number(id.split(':')[2])];
    if (!app) return it.reply({ content: '找不到這份申請(可能已被清除)。', flags: EPHEMERAL }), true;
    if (app.status !== 'pending') return it.reply({ content: `這份申請已被${app.status === 'approved' ? '確認' : '駁回'}(審核人:${app.reviewerName || '未知'})。`, flags: EPHEMERAL }), true;
    app.status = 'deciding';                         // 先鎖定,避免兩位管理員同時按造成重複處理
    await it.deferUpdate();
    let note = '';
    try {
      if (approve) {
        const guild = it.guild;
        const role = guild.roles.cache.get(c.roleId) || (await guild.roles.fetch(c.roleId).catch(() => null));
        if (!role) throw new Error('指定的身分組已不存在,請重新設定');
        { const why = grantProblem(guild, role, '審核通過'); if (why) throw new Error(why); }
        const member = await guild.members.fetch({ user: app.userId, force: true }).catch(() => null);   // force:不讀快取(Bot 沒有成員事件,快取會過期)
        if (!member) { app.status = 'pending'; await it.followUp({ content: '申請人已不在伺服器內,無法授予身分組。可按「駁回」結案。', flags: EPHEMERAL }); return true; }
        if (member.roles.cache.has(role.id)) note = `申請人原本就有「${role.name}」`;
        else { await member.roles.add(role, `入境申請 #${app.id} 由 ${it.user.username} 確認`); note = `已授予「${role.name}」`; }
        try { if (role.id === require('./autorole').cur().doneRoleId && await require('./autorole').afterRegistered(member)) note += '、已移除「未登記」'; } catch (err) { console.error('[Entry] 移除未登記失敗:', err.message); }
      }
      app.status = approve ? 'approved' : 'rejected';
      app.reviewerId = it.user.id; app.reviewerName = it.user.username; app.reviewedAt = Date.now();
      await save();
    } catch (e) {
      app.status = 'pending';                        // 失敗就還原,讓管理員可再按
      console.error('[Entry] 審核失敗:', e.message);
      await it.followUp({ content: `處理失敗:${String(e.message).slice(0, 200)}`, flags: EPHEMERAL }).catch(() => {});
      return true;
    }
    const label = `${approve ? '✅ 已確認' : '❌ 已駁回'}｜審核人 ${app.reviewerName}${note ? `｜${note}` : ''}`;
    await it.message.edit({ embeds: [reviewEmbed(app, null, label)], components: reviewButtons(app.id, true), allowedMentions: NONE }).catch(() => {});
    if (approve) { try { const q = require('./quest'); q.start(it.guild, app.userId, { by: `入境申請 #${app.id} 通過` }).then((r) => { if (r && !r.ok) console.log('[Quest] 未開始:', r.why); }).catch((er) => console.error('[Quest] 開始失敗:', er.message)); } catch (er) { console.error('[Quest]', er.message); } }
    // 通知申請人(私訊;對方關閉私訊就略過)
    const u = await client.users.fetch(app.userId).catch(() => null);
    if (u) await u.send(approve ? `🎉 你的入境申請 #${app.id} 已通過,歡迎加入!` : `你的入境申請 #${app.id} 未獲通過。`).catch(() => {});
    return true;
  }
  return false;
}

module.exports = { handle, ensurePanel, cur, save, checkGrantable, dangerousPerms, grantProblem, panelPayload, FORBIDDEN, isAdmin };
