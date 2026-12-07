// 伺服器安全檢查:純函式,輸入 Discord 的 guild/roles/channels/webhooks 資料,輸出分級發現。
// 權限計算依 Discord 官方順序:基底(@everyone + 持有身分組)→ 頻道 @everyone 覆寫 → 身分組覆寫(先 deny 後 allow)→ 成員覆寫;Administrator 繞過一切。
const B = (n) => 1n << BigInt(n);
const P = {
  Administrator: B(3), ManageGuild: B(5), ManageRoles: B(28), ManageChannels: B(4), ManageWebhooks: B(29),
  BanMembers: B(2), KickMembers: B(1), ManageMessages: B(13), MentionEveryone: B(17), ManageNicknames: B(27),
  ModerateMembers: B(40), ManageGuildExpressions: B(30), ViewAuditLog: B(7), ManageEvents: B(33), ManageThreads: B(34),
  ViewChannel: B(10), CreateInstantInvite: B(0),
};
const NAMES = {
  Administrator: '管理員', ManageGuild: '管理伺服器', ManageRoles: '管理身分組', ManageChannels: '管理頻道', ManageWebhooks: '管理 Webhook',
  BanMembers: '封鎖成員', KickMembers: '踢出成員', ManageMessages: '管理訊息', MentionEveryone: '@everyone', ManageNicknames: '管理暱稱',
  ModerateMembers: '禁言成員', ManageGuildExpressions: '管理表情', ViewAuditLog: '查看稽核日誌', ManageEvents: '管理活動', ManageThreads: '管理討論串',
};
const has = (perm, flag) => (perm & flag) === flag;
const big = (x) => BigInt(x || 0);
const nm = (k) => NAMES[k] || k;
const list = (perm, keys) => keys.filter((k) => has(perm, P[k]));

// 身分組在某頻道的有效權限(僅身分組 + 頻道覆寫;不含個別成員)
function rolePermsInChannel(guild, roles, role, channel) {
  const everyone = roles.find((r) => r.id === guild.id);
  let perm = big(everyone.permissions) | (role.id === everyone.id ? 0n : big(role.permissions));
  if (has(perm, P.Administrator)) return ~0n;
  const ows = channel.permission_overwrites || [];
  const eo = ows.find((o) => o.type === 0 && o.id === everyone.id);
  if (eo) perm = (perm & ~big(eo.deny)) | big(eo.allow);
  if (role.id !== everyone.id) {
    const ro = ows.find((o) => o.type === 0 && o.id === role.id);
    if (ro) perm = (perm & ~big(ro.deny)) | big(ro.allow);
  }
  return perm;
}

const SEV = { critical: 0, warn: 1, info: 2 };
const EMOJI = { critical: '🔴', warn: '🟠', info: '🟡' };

function audit({ guild, roles, channels, webhooks, memberNames = {} }) {
  const out = [];
  const add = (sev, id, title, detail, items = []) => out.push({ sev, id, title, detail, items });
  const byRole = new Map(roles.map((r) => [r.id, r]));
  const isAdminRole = (r) => has(big(r.permissions), P.Administrator);
  const everyone = roles.find((r) => r.id === guild.id);
  const humanRoles = roles.filter((r) => r.id !== guild.id && !r.managed);
  const nonAdmin = roles.filter((r) => r.id !== guild.id && !isAdminRole(r));
  const who = (id) => (memberNames[id] === null ? '(個別成員,公開模式不顯示帳號)' : memberNames[id] ? `${memberNames[id]}(${id})` : `成員 ${id}`);
  const chName = (id) => { const c = channels.find((x) => x.id === id); return c ? `#${c.name}` : `(已刪除頻道 ${id})`; };
  const chanTypeText = (c) => ({ 0: '文字', 2: '語音', 4: '分類', 5: '公告', 13: '舞台', 15: '論壇', 16: '媒體' }[c.type] || String(c.type));

  // 1) 非管理員「人類」身分組可管理 Webhook;機器人另列在第 5 區,避免重複
  const split = (flag) => { const l = nonAdmin.filter((r) => has(big(r.permissions), flag)); return { human: l.filter((r) => !r.managed), bots: l.filter((r) => r.managed) }; };
  const wh = split(P.ManageWebhooks), chE = split(P.ManageChannels);
  if (wh.human.length) add('critical', 'webhook-managers', `${wh.human.length} 個非管理員身分組可管理 Webhook(可建立、查看、刪除任一頻道的 webhook)`,
    '擁有「管理 Webhook」者可在有權限的頻道建立 webhook,以任意名稱與頭像冒名發訊息;webhook 網址外洩更等同發言權。', wh.human.map((r) => r.name));
  // 2) 非管理員人類身分組可編輯所有頻道
  if (chE.human.length) add('critical', 'channel-editors', `${chE.human.length} 個非管理員身分組可編輯所有頻道(改名、刪除、改權限)`,
    '「管理頻道」會套用到所有它看得到的頻道,可改動頻道權限覆寫。', chE.human.map((r) => r.name));

  // 2b) 頻道層級覆寫:授予身分組/成員「管理頻道/Webhook/權限」
  const ovr = [];
  for (const c of channels) for (const o of c.permission_overwrites || []) {
    const bad = list(big(o.allow), ['ManageChannels', 'ManageWebhooks', 'ManageRoles']);
    if (!bad.length) continue;
    if (o.type === 0) { const r = byRole.get(o.id); if (r && isAdminRole(r)) continue; ovr.push(`${chName(c.id)} ← 身分組「${r ? r.name : o.id}」:${bad.map(nm).join('、')}`); }
    else ovr.push(`${chName(c.id)} ← 個別成員 ${who(o.id)}:${bad.map(nm).join('、')}`);
  }
  if (ovr.length) add('critical', 'channel-overwrite-manage', `${ovr.length} 筆頻道層級覆寫授予非管理員「管理」類權限`, '含「個別成員」被單獨授權的情形(不經身分組,最容易被忽略)。可在該頻道內編輯頻道、改權限或管理 webhook。', ovr);
  else add('info', 'channel-overwrite-manage', '沒有任何頻道層級覆寫授予非管理員「管理」類權限', '', []);

  // 3) 可提權的非管理員身分組
  const esc = nonAdmin.filter((r) => !r.managed && (has(big(r.permissions), P.ManageRoles) || has(big(r.permissions), P.ManageGuild)));
  if (esc.length) add('critical', 'escalation', `${esc.length} 個非管理員身分組可提權(管理身分組 / 管理伺服器)`,
    '「管理身分組」可替自己或他人加上低於其位階的身分組;「管理伺服器」可加入機器人、改邀請與整合。實質接近管理員。',
    esc.map((r) => `${r.name}:${list(big(r.permissions), ['ManageRoles', 'ManageGuild']).map(nm).join('、')}`));

  // 4) @everyone 危險權限
  const ev = list(big(everyone.permissions), ['Administrator', 'ManageGuild', 'ManageRoles', 'ManageChannels', 'ManageWebhooks', 'BanMembers', 'KickMembers', 'ManageMessages', 'MentionEveryone', 'ModerateMembers', 'ManageGuildExpressions']);
  if (ev.length) add('critical', 'everyone-danger', `@everyone 擁有危險權限:${ev.map(nm).join('、')}`, '所有成員都具備這些能力。', []);
  else add('info', 'everyone-danger', '@everyone 沒有任何危險權限', '', []);

  // 5) 機器人/整合持有 Administrator
  const adminBots = roles.filter((r) => r.managed && isAdminRole(r));
  if (adminBots.length) add('critical', 'admin-bots', `${adminBots.length} 個機器人/整合身分組持有「管理員」`,
    '任何一個機器人 Token 外洩或機器人被入侵,整個伺服器等同淪陷。應改為只給它需要的最小權限。', adminBots.map((r) => r.name));
  const BOTKEYS = ['ManageGuild', 'ManageRoles', 'ManageChannels', 'ManageWebhooks', 'BanMembers'];
  const otherDangerBots = roles.filter((r) => r.managed && !isAdminRole(r) && list(big(r.permissions), BOTKEYS).length);
  if (otherDangerBots.length) add('warn', 'danger-bots', `${otherDangerBots.length} 個機器人持有高風險權限(非管理員,但能改頻道/身分組/webhook)`, '機器人被入侵時,這些權限就是攻擊者的能力。',
    otherDangerBots.map((r) => `${r.name}:${list(big(r.permissions), BOTKEYS).map(nm).join('、')}`));

  // 6) Webhook 清單(傳入 vs 頻道追蹤),以及誰能「看到」(有 ViewChannel 且能管 webhook 的非管理員身分組)
  const incoming = webhooks.filter((w) => w.type === 1), follow = webhooks.filter((w) => w.type === 2), app = webhooks.filter((w) => w.type === 3);
  const seers = (chId) => {
    const c = channels.find((x) => x.id === chId); if (!c) return [];
    return nonAdmin.filter((r) => {
      const p = rolePermsInChannel(guild, roles, r, c);
      return has(p, P.ViewChannel) && has(p, P.ManageWebhooks);
    }).map((r) => r.name);
  };
  if (incoming.length) add('warn', 'incoming-webhooks', `${incoming.length} 個傳入 Webhook(持有網址的人可直接發訊息,不需任何權限)`,
    '傳入 webhook 的網址就是密碼。請確認每一個都是必要的,而且網址沒有被貼到公開地方。',
    incoming.map((w) => `${chName(w.channel_id)} 〈${w.name || '未命名'}〉 建立者 ${(w.user && w.user.username) || '未知'}${w.user && w.user.bot ? '(機器人)' : ''} | 此頻道非管理員可管理者:${seers(w.channel_id).length} 個身分組`));
  else add('info', 'incoming-webhooks', '沒有傳入 Webhook', '', []);
  if (follow.length) add('info', 'follow-webhooks', `${follow.length} 個頻道追蹤(公告訂閱,來自其他伺服器)`, '外部伺服器的公告會自動轉貼進這些頻道。風險較低,但內容不受你控制。',
    (() => { const m = new Map(); follow.forEach((w) => { const k = chName(w.channel_id); const src = (w.source_guild && w.source_guild.name || '').replace(/\s+/g, ' ').slice(0, 40); const e = m.get(k) || { n: 0, src: '' }; e.n++; if (src) e.src = src; m.set(k, e); }); const a = [...m].map(([k, e]) => `${k}${e.n > 1 ? ` ×${e.n}` : ''}${e.src ? ` ← ${e.src}` : ''}`); return a.slice(0, 15).concat(a.length > 15 ? [`…另有 ${a.length - 15} 個頻道`] : []); })());
  if (app.length) add('info', 'app-webhooks', `${app.length} 個應用程式互動 webhook`, '', []);

  // 7) 孤兒 webhook(建立者已刪除帳號)
  const orphanAll = webhooks.filter((w) => w.user && /^deleted_user/.test(w.user.username || ''));
  const orphanIn = orphanAll.filter((w) => w.type === 1), orphanFollow = orphanAll.filter((w) => w.type !== 1);
  if (orphanIn.length) add('warn', 'orphan-webhooks', `${orphanIn.length} 個傳入 Webhook 的建立者是已刪除帳號`, '傳入 webhook 的網址可直接發訊息,且已無人負責。建議確認用途後刪除。', orphanIn.map((w) => `${chName(w.channel_id)} 〈${w.name || '未命名'}〉`));
  if (orphanFollow.length) add('info', 'orphan-follows', `${orphanFollow.length} 個頻道追蹤的設定者帳號已刪除`, '頻道追蹤沒有可外洩的網址,風險低;但可能是已不再使用的訂閱,可考慮清理。', []);

  // 8) 其他高影響權限的非管理員身分組
  const mention = nonAdmin.filter((r) => !r.managed && has(big(r.permissions), P.MentionEveryone));
  if (mention.length) add('warn', 'mention-everyone', `${mention.length} 個非管理員身分組可 @everyone / @here`, '可對 1800 多人同時發通知,被盜用時可用於洗版或詐騙。', mention.map((r) => r.name));
  const mods = humanRoles.filter((r) => !isAdminRole(r) && list(big(r.permissions), ['BanMembers', 'KickMembers', 'ManageMessages', 'ModerateMembers']).length >= 2);
  if (mods.length) add('warn', 'moderators', `${mods.length} 個非管理員身分組具備多項管理成員權限`, '', mods.slice(0, 12).map((r) => `${r.name}:${list(big(r.permissions), ['BanMembers', 'KickMembers', 'ManageMessages', 'ModerateMembers']).map(nm).join('、')}`).concat(mods.length > 12 ? [`…另有 ${mods.length - 12} 個`] : []));
  const audRoles = nonAdmin.filter((r) => !r.managed && has(big(r.permissions), P.ViewAuditLog));
  if (audRoles.length) add('info', 'audit-log', `${audRoles.length} 個非管理員身分組可查看稽核日誌`, '稽核日誌會顯示誰做了什麼,屬敏感資訊。', audRoles.map((r) => r.name).slice(0, 12));

  // 9) 管理員身分組
  const adminRoles = roles.filter(isAdminRole);
  add('info', 'admin-roles', `${adminRoles.length} 個身分組持有管理員(含 ${adminBots.length} 個機器人)`, '管理員可繞過所有頻道權限。請定期確認持有者名單。', adminRoles.map((r) => `${r.name}${r.managed ? '(機器人)' : ''}`));

  // 10) 伺服器級設定
  const vl = { 0: '無', 1: '低(需驗證電子郵件)', 2: '中(註冊超過 5 分鐘)', 3: '高(加入超過 10 分鐘)', 4: '最高(需手機驗證)' }[guild.verification_level];
  if (guild.verification_level < 2) add('warn', 'verification', `驗證等級偏低:${vl}`, '建議至少「中」以擋掉新建的垃圾帳號。', []);
  else add('info', 'verification', `驗證等級:${vl}`, '', []);
  const ecf = { 0: '不掃描', 1: '只掃描無身分組成員', 2: '掃描所有成員' }[guild.explicit_content_filter];
  if (guild.explicit_content_filter < 2) add('warn', 'content-filter', `不雅內容過濾:${ecf}`, '建議設為「掃描所有成員」。', []);
  else add('info', 'content-filter', `不雅內容過濾:${ecf}`, '', []);
  if (!guild.mfa_level) add('warn', 'mfa', '管理類權限不需雙重驗證(2FA)', '開啟後,持有管理權限的人必須啟用 2FA;帳號被盜時能擋住大部分破壞。', []);
  else add('info', 'mfa', '管理類權限需要雙重驗證(2FA)', '', []);
  const invRoles = everyone && has(big(everyone.permissions), P.CreateInstantInvite);
  if (invRoles) add('info', 'invites', '@everyone 可建立邀請連結', '任何成員都能產生邀請,不易控管成員來源。', []);

  out.sort((a, b) => SEV[a.sev] - SEV[b.sev]);
  return out;
}

// 精簡:每項至多 8 行明細
function render(findings) {
  const cnt = { critical: 0, warn: 0, info: 0 };
  findings.forEach((f) => { if (f.items.length || f.sev !== 'info') cnt[f.sev]++; });
  return { cnt, findings };
}
module.exports = { audit, render, rolePermsInChannel, P, EMOJI, SEV };
