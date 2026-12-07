// Discord Bot:書記處 AI 官員(Gemini)+ 斜線指令。
// 所有設定與新功能一律使用斜線指令。/ai 僅限「機器人(Discord 應用程式)擁有者」。
const { Client, GatewayIntentBits, REST, Routes, SlashCommandBuilder, MessageFlags } = require('discord.js');
const db = require('./db');

const DISCORD_TOKEN = process.env.DISCORD_BOT_TOKEN;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const CLIENT_ID = process.env.DISCORD_CLIENT_ID || '1578917087198580798';
const GUILD_ID = process.env.DISCORD_GUILD_ID || '1352920289172000808';
const GEMINI = 'https://generativelanguage.googleapis.com/v1beta';
const DEFAULT_MODEL = 'gemini-3.1-flash-lite';
const CONFIG_KEY = 'bot_config.json';
const EPHEMERAL = MessageFlags.Ephemeral;

const cooldowns = new Map();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── 設定 ──
const getConfig = () => ({ model: DEFAULT_MODEL, ...(db.getEdited(CONFIG_KEY) || {}) });
const setConfig = (patch) => db.saveContent(CONFIG_KEY, { ...getConfig(), ...patch });

// ── 擁有者(向 Discord 查詢應用程式擁有者;Team 則取 Team 擁有者;快取 10 分鐘)──
let ownerCache = { at: 0, ids: new Set() };
async function getOwnerIds(client) {
  if (Date.now() - ownerCache.at < 10 * 60 * 1000 && ownerCache.ids.size) return ownerCache.ids;
  const app = await client.application.fetch();
  const ids = new Set();
  if (app.owner) {
    if (app.owner.members) { // Team
      if (app.owner.ownerId) ids.add(String(app.owner.ownerId));
    } else ids.add(String(app.owner.id));
  }
  ownerCache = { at: Date.now(), ids };
  return ids;
}
async function isBotOwner(client, userId) {
  try { return (await getOwnerIds(client)).has(String(userId)); }
  catch (e) { console.error('[Bot] 取得擁有者失敗,一律拒絕:', e.message); return false; }
}

// ── Gemini ──
async function gemini(path, { method = 'GET', body } = {}) {
  const r = await fetch(`${GEMINI}/${path}${path.includes('?') ? '&' : '?'}key=${GEMINI_API_KEY}`, {
    method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(45000),
  });
  const text = await r.text(); let j; try { j = JSON.parse(text); } catch { j = {}; }
  if (!r.ok) { const e = new Error((j.error && j.error.message) || text.slice(0, 200)); e.status = r.status; throw e; }
  return j;
}
const NON_TEXT = /(tts|image|embedding|transcribe|lyria|robotics|computer-use|antigravity|deep-research|aqa|veo|imagen|live|audio|omni|nano-banana|customtools)/;
// 取完整模型清單(含分頁),只留可文字生成者
async function listTextModels() {
  const out = []; let tok = '';
  for (let i = 0; i < 10; i++) {
    const d = await gemini(`models?pageSize=1000${tok ? `&pageToken=${tok}` : ''}`);
    out.push(...(d.models || [])); tok = d.nextPageToken || ''; if (!tok) break;
  }
  return out.filter((m) => (m.supportedGenerationMethods || []).includes('generateContent') && !NON_TEXT.test(m.name))
    .map((m) => m.name.replace('models/', '')).sort();
}
// 實測呼叫一次,回傳 { ok, ms, note }
async function probeModel(name) {
  const t = Date.now();
  try {
    const d = await gemini(`models/${name}:generateContent`, { method: 'POST', body: {
      contents: [{ parts: [{ text: '你好' }] }], generationConfig: { maxOutputTokens: 200 } } });
    const parts = (d.candidates && d.candidates[0] && d.candidates[0].content && d.candidates[0].content.parts) || [];
    if (!parts.length) return { ok: false, ms: Date.now() - t, note: '回應為空' };
    return { ok: true, ms: Date.now() - t };
  } catch (e) {
    const note = e.status === 404 ? '已下架/不開放' : e.status === 429 ? '額度為 0 或已滿' : e.status === 503 ? '暫時過載' : `錯誤 ${e.status || ''}`;
    return { ok: false, ms: Date.now() - t, note };
  }
}
// 一次對話:Gemma 不支援 systemInstruction,改併入內容;503 重試一次
const PERSONA = `你是蘇聯模擬國家 Discord 伺服器(CCCP official)的書記處 AI 官員。
說話風格:帶有蘇聯官方宣傳與官僚語氣,使用繁體中文,稱呼對方為「同志」或「公民」。
職責:協助解答問題、發布官腔聲明或進行角色扮演。保持冷靜、威嚴且具服從性。不可承認自己是 AI 程式,你就是聯盟的公務員。回答簡潔,不超過 600 字。`;
async function chat(model, userText) {
  const isGemma = /^gemma/.test(model);
  const body = { generationConfig: { maxOutputTokens: 1200 } };
  if (isGemma) body.contents = [{ role: 'user', parts: [{ text: `${PERSONA}\n\n使用者訊息:${userText}` }] }];
  else { body.systemInstruction = { parts: [{ text: PERSONA }] }; body.contents = [{ role: 'user', parts: [{ text: userText }] }]; }
  let lastErr;
  for (let i = 0; i < 2; i++) {
    try {
      const d = await gemini(`models/${model}:generateContent`, { method: 'POST', body });
      if (d.promptFeedback && d.promptFeedback.blockReason) return { text: '該來信內容未通過審查,書記處拒絕處理。' };
      const parts = (d.candidates && d.candidates[0] && d.candidates[0].content && d.candidates[0].content.parts) || [];
      const text = parts.filter((p) => !p.thought).map((p) => p.text || '').join('').trim();
      return { text: text || '(書記處沉默不語)' };
    } catch (e) { lastErr = e; if (e.status !== 503 && e.status !== 500) break; await sleep(1500); }
  }
  throw lastErr;
}
function friendlyError(e, model) {
  if (e.status === 404) return `模型 \`${model}\` 不存在或已下架。擁有者可用 \`/ai model_list\` 查看可用模型。`;
  if (e.status === 429) return `模型 \`${model}\` 的免費額度已用盡,請稍後再試或改用其他模型。`;
  if (e.status === 503) return `模型 \`${model}\` 目前過載,請稍後再試。`;
  if (e.status === 400 || e.status === 403) return `模型 \`${model}\` 拒絕了請求(${e.status}),可能金鑰無權限或模型不支援。`;
  return `書記處通訊受到干擾(${e.status || e.name})。`;
}

// ── 斜線指令定義 ──
async function registerCommands() {
  const commands = [
    new SlashCommandBuilder().setName('ai').setDescription('書記處 AI 設定(僅限機器人擁有者)')
      .setDefaultMemberPermissions('0') // 預設對所有人隱藏;實際執行仍會再驗擁有者
      .addSubcommand((s) => s.setName('status').setDescription('查看目前使用的 AI 模型'))
      .addSubcommand((s) => s.setName('model_list').setDescription('偵測可用的 Gemini 文字模型並實測是否能用'))
      .addSubcommand((s) => s.setName('model_set').setDescription('選擇書記處使用的 AI 模型')
        .addStringOption((o) => o.setName('model').setDescription('模型名稱(可輸入關鍵字搜尋)').setRequired(true).setAutocomplete(true))),
  ].map((c) => c.toJSON());
  try {
    await new REST({ version: '10' }).setToken(DISCORD_TOKEN).put(Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID), { body: commands });
    console.log('[Bot] 斜線指令已更新');
  } catch (e) { console.error('[Bot] 斜線指令更新失敗:', e.message); }
}

function startBot() {
  if (!DISCORD_TOKEN) return console.warn('[Bot] 未設定 DISCORD_BOT_TOKEN,Bot 不會啟動');
  const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent] });

  // 模型名稱快取(供自動完成)
  let modelCache = { at: 0, list: [] };
  const cachedModels = async () => {
    if (Date.now() - modelCache.at < 5 * 60 * 1000 && modelCache.list.length) return modelCache.list;
    modelCache = { at: Date.now(), list: await listTextModels() }; return modelCache.list;
  };

  client.once('clientReady', async () => {
    console.log(`[Bot] 已登入為 ${client.user.tag},AI: ${GEMINI_API_KEY ? '啟用' : '停用(缺 GEMINI_API_KEY)'}`);
    await registerCommands();
  });

  client.on('interactionCreate', async (it) => {
    try {
      if (it.isAutocomplete() && it.commandName === 'ai') {
        if (!(await isBotOwner(client, it.user.id))) return it.respond([]);
        const q = String(it.options.getFocused() || '').toLowerCase();
        let list = []; try { list = await cachedModels(); } catch {}
        return it.respond(list.filter((m) => m.includes(q)).slice(0, 25).map((m) => ({ name: m, value: m })));
      }
      if (!it.isChatInputCommand() || it.commandName !== 'ai') return;

      // 權限:僅機器人擁有者(伺服器管理員也不行)
      if (!(await isBotOwner(client, it.user.id))) {
        return it.reply({ content: '此指令僅限機器人擁有者使用。', flags: EPHEMERAL });
      }
      if (!GEMINI_API_KEY) return it.reply({ content: '尚未設定 GEMINI_API_KEY。', flags: EPHEMERAL });
      const sub = it.options.getSubcommand();

      if (sub === 'status') {
        return it.reply({ content: `目前模型:\`${getConfig().model}\`\n預設模型:\`${DEFAULT_MODEL}\``, flags: EPHEMERAL });
      }
      if (sub === 'model_list') {
        await it.deferReply({ flags: EPHEMERAL });
        const models = await listTextModels();
        if (!models.length) return it.editReply('取不到模型清單(金鑰無效或 Gemini API 異常)。');
        const results = [];
        for (let i = 0; i < models.length; i += 4) { // 每批 4 個並行實測,避免過久與觸發限流
          results.push(...await Promise.all(models.slice(i, i + 4).map(async (m) => [m, await probeModel(m)])));
        }
        const cur = getConfig().model;
        const ok = results.filter(([, r]) => r.ok), bad = results.filter(([, r]) => !r.ok);
        let msg = `**可用(實測成功)${ok.length} 個:**\n` + (ok.map(([m, r]) => `${m === cur ? '▶' : '•'} \`${m}\` ${(r.ms / 1000).toFixed(1)}s`).join('\n') || '無');
        if (bad.length) msg += `\n\n**清單有列但不可用 ${bad.length} 個:**\n` + bad.map(([m, r]) => `• \`${m}\` ${r.note}`).join('\n');
        msg += `\n\n用 \`/ai model_set\` 切換。(▶ 為目前使用中;實測只代表此刻狀態)`;
        return it.editReply(msg.slice(0, 1990));
      }
      if (sub === 'model_set') {
        await it.deferReply({ flags: EPHEMERAL });
        const name = it.options.getString('model').trim().replace(/^models\//, '');
        const models = await listTextModels();
        if (!models.includes(name)) return it.editReply(`找不到模型 \`${name}\`。請從選單挑選,或先用 \`/ai model_list\` 查看。`);
        const r = await probeModel(name);
        if (!r.ok) return it.editReply(`模型 \`${name}\` 目前不可用(${r.note}),未變更設定。`);
        await setConfig({ model: name });
        return it.editReply(`已切換為 \`${name}\`(實測 ${(r.ms / 1000).toFixed(1)}s 回應正常),下一則對話起生效。`);
      }
    } catch (e) {
      console.error('[Bot interaction]', e);
      const m = { content: '指令執行失敗,請查看伺服器日誌。', flags: EPHEMERAL };
      if (it.deferred || it.replied) it.editReply(m.content).catch(() => {}); else if (it.reply) it.reply(m).catch(() => {});
    }
  });

  client.on('messageCreate', async (message) => {
    if (message.author.bot || !message.mentions.has(client.user, { ignoreEveryone: true, ignoreRoles: true })) return;
    if (!GEMINI_API_KEY) return message.reply('中央書記處系統異常:未設定 AI 授權金鑰。');
    const now = Date.now();
    if (now - (cooldowns.get(message.author.id) || 0) < 10000) return message.reply('同志,你的請求過於頻繁,請稍後再向書記處遞交報告。');
    cooldowns.set(message.author.id, now);

    let model = getConfig().model || DEFAULT_MODEL;
    try {
      await message.channel.sendTyping();
      const content = message.content.replace(new RegExp(`<@!?${client.user.id}>`, 'g'), '').trim().slice(0, 2000) || '你好';
      let text;
      try { ({ text } = await chat(model, content)); }
      catch (e) {
        // 已存的模型不存在(404,例如下架或名稱打錯)→ 自動退回預設並寫回設定,避免一直卡住
        if (e.status === 404 && model !== DEFAULT_MODEL) {
          console.warn(`[Bot] 模型 ${model} 不存在,退回預設 ${DEFAULT_MODEL}`);
          await setConfig({ model: DEFAULT_MODEL }); model = DEFAULT_MODEL;
          ({ text } = await chat(model, content));
        } else throw e;
      }
      await message.reply({ content: text.length > 1950 ? text.slice(0, 1950) + '…' : text, allowedMentions: { parse: [], repliedUser: false } });
    } catch (e) {
      console.error('[Bot AI]', model, e.status, e.message);
      message.reply({ content: friendlyError(e, model), allowedMentions: { parse: [], repliedUser: false } }).catch(() => {});
    }
  });

  client.login(DISCORD_TOKEN).catch((e) => console.error('[Bot Login Error]', e.message));
}
module.exports = { startBot };
