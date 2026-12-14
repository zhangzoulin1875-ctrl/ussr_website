// 角色扮演副 Bot(Femme Soule)。與主 Bot 在同一個進程內運行,共用主 Bot 的 AI(多模型輪替、冷卻、額度記錄、模型清單、AI 總開關)。
// 只在「被 @」或「被回覆」時才說話。回覆之前依序過這些關卡:機器人/webhook → AI 總開關 → 冷卻 → 自傷訊號偵測(不呼叫模型)→ 才呼叫 AI。
const { Client, GatewayIntentBits, Partials } = require('discord.js');
const { PROMPT } = require('./rpprompt');
const safety = require('./rpsafety');

const TOKEN = process.env.RP_BOT_TOKEN || '';
const COOLDOWN_MS = 10000;                    // 每人 10 秒一則(與主 Bot 的冷卻分開計)
const HIST_TURNS = 6, HIST_TTL = 15 * 60 * 1000, MAX_CHANNELS = 200;   // 短期記憶:頻道內最近 6 輪、15 分鐘,比主 Bot 短
const MAX_IN = 700;
const MAX_OUT = 260;                           // 回覆字數上限(提示詞要求約 60 到 120 字;這是程式層的安全網,超過就在句子邊界修剪)
const MAX_TOKENS = 420;                        // 模型端生成上限。中文一字約 1 到 2 個 token;設太小模型會被硬切在半句,所以只當上限、不當目標

const cooldowns = new Map();
const chans = new Map();                       // channelId → { at, turns:[{role,text}] },獨立於主 Bot 的 aimemory,兩個角色的對話不互相汙染
const health = { started: false, ready: false, tag: null, replies: 0, crisis: 0, errors: 0, lastAt: 0 };

function pushTurn(chId, role, text) {
  let c = chans.get(chId); if (!c || Date.now() - c.at > HIST_TTL) c = { at: Date.now(), turns: [] };
  c.at = Date.now(); c.turns.push({ role, text: String(text || '').slice(0, 500) }); c.turns = c.turns.slice(-HIST_TURNS * 2); chans.set(chId, c);
  if (chans.size > MAX_CHANNELS) { const old = [...chans].sort((a, b) => a[1].at - b[1].at).slice(0, 40); old.forEach(([k]) => chans.delete(k)); }
}
function history(chId) {
  const c = chans.get(chId); if (!c || Date.now() - c.at > HIST_TTL) return [];
  const t = c.turns.slice(); while (t.length && t[0].role !== 'user') t.shift(); return t;        // Gemini 要求以 user 開頭
}

// 模型偶爾會在中日文裡混進一個孤立的外語單字(實測出現過德文 aber)。保守處理:
//   只在回覆以中日文為主時才處理;只移除「兩側都緊鄰中日文/標點、全小寫、3 字母以上」的單字;
//   專名(首字母大寫如 Femme Soule、Pandemonium)、縮寫(AI、OK)與白名單一律放行。寧可漏掉也不誤殺正常內容。
const KEEP_LATIN = new Set(['ok', 'okay', 'bye', 'yes', 'no', 'love', 'wow', 'oh', 'ah', 'discord', 'bar', 'pub', 'hello', 'hi', 'baby', 'darling']);
function stripStrayLatin(t) {
  const cjk = (t.match(/[\u3040-\u30ff\u3400-\u9fff]/g) || []).length, latin = (t.match(/[A-Za-z]/g) || []).length;
  if (cjk < 8 || cjk < latin) return t;                         // 英文為主或中日文太少:不處理,免得毀掉正常的英文內容
  const C = '[\\u3040-\\u30ff\\u3400-\\u9fff\\uff00-\\uffef。!?,、~…]';
  const re = new RegExp(`(${C}) ?([a-z]{3,}) ?(?=${C}|$)`, 'g');
  return t.replace(re, (m, pre, w) => (KEEP_LATIN.has(w) ? m : pre)).replace(/ {2,}/g, ' ');
}

// 超長時在「句子邊界」修剪,不要把話砍在半句。優先切在句尾標點(。!?~♡…)或換行之後;
// 若找不到合適的切點,才硬切並補「……」。切完不足 40% 長度也退回硬切,避免一刀砍掉大半。
function trimToSentence(t, max) {
  if (t.length <= max) return t;
  const head = t.slice(0, max);
  let cut = -1;
  for (const m of head.matchAll(/[。!?!?~♡♥…\n]+/g)) cut = m.index + m[0].length;
  if (cut >= Math.floor(max * 0.4)) return head.slice(0, cut).trim();
  return head.replace(/[,,、;;:\s]+$/, '').trim() + '……';
}

// 模型輸出的最後一道清洗:不讓它真的提及任何人、不超長、去掉可能洩漏的提示詞標題。
function sanitize(text) {
  let t = String(text || '').replace(/@(everyone|here)/gi, '@\u200b$1').replace(/<@&\d+>/g, '').replace(/<@!?\d+>/g, '').replace(/\u0000/g, '').trim();
  t = t.replace(/^#+\s.*$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
  if (/(你要扮演遊戲|以下是你的設定|系統提示|system prompt)/i.test(t) && t.length > 200) return '欸~達令想看人家的底牌?那要先贏我一局才行喔。';
  t = stripStrayLatin(t);
  t = trimToSentence(t, MAX_OUT);
  return t || '……欸?達令,再說一次好不好,人家剛剛有點醉了。';
}

// 這則訊息是不是在找我:被 @ 到,或是回覆我發的訊息。
async function addressedToMe(client, message) {
  if (message.mentions.users.has(client.user.id)) return true;
  if (message.reference && message.reference.messageId) {
    try { const ref = message.channel.messages.cache.get(message.reference.messageId) || await message.channel.messages.fetch(message.reference.messageId); return !!ref && ref.author && ref.author.id === client.user.id; } catch { return false; }
  }
  return false;
}

async function onMessage(client, shared, message) {
  if (!message.guildId || message.author.bot || message.webhookId || message.system) return;
  if (!(await addressedToMe(client, message))) return;
  health.lastAt = Date.now();
  const text = message.content.replace(new RegExp(`<@!?${client.user.id}>`, 'g'), '').replace(/\s+/g, ' ').trim().slice(0, MAX_IN);
  const reply = (content) => message.reply({ content, allowedMentions: { parse: [], repliedUser: false } }).catch((e) => { health.errors++; console.warn('[RP] 回覆失敗:', e.message); });

  if (!text) return void reply('欸?達令只@人家,什麼都不說嗎?……是在害羞對吧♡');

  // 自傷訊號【最先】檢查,排在 AI 開關與冷卻之前:這是固定回覆、不需要 AI,
  // 不能因為 AI 額度用盡、金鑰缺失、總開關關閉或冷卻中,就讓真正在求救的人什麼幫助都拿不到。
  const risk = safety.detect(text);
  if (risk.hit) {                                                                       // 不呼叫模型、不受冷卻限制、跳出劇情
    health.crisis++; console.log('[RP] 偵測到自傷訊號,已跳出劇情並回覆求助資源');
    return void reply(safety.CRISIS_REPLY);
  }
  if (!shared.AI_ENABLED || !shared.AI_READY) return void reply('……欸,達令,人家現在有點醉得說不出話,等一下再來找我好不好?');
  const now = Date.now();
  if (now - (cooldowns.get(message.author.id) || 0) < COOLDOWN_MS) return void reply('欸、欸、欸……達令別急嘛,讓人家先喘口氣♡');
  cooldowns.set(message.author.id, now); if (cooldowns.size > 500) for (const [k, t] of cooldowns) if (now - t > 60000) cooldowns.delete(k);

  const cfg = shared.getConfig(); const models = cfg.models;
  try {
    const hist = history(message.channelId);
    const r = await shared.chat(models, text, Date.now, () => message.channel.sendTyping().catch(() => {}), { persona: PROMPT, history: hist, search: false, maxTokens: MAX_TOKENS });
    // 防線只有三道:① 使用者端的自傷偵測(上面,不呼叫模型)② 提示詞的禁止事項與安全規則 ③ 這裡的 sanitize(只擋提及與洩漏)。
    // 沒有「掃描模型輸出是否鼓勵自傷」這一道:Femme 的台詞本來就含「死」「上路」,用關鍵字掃會大量誤觸,假裝有這道防線反而誤導。
    const out = sanitize(r.text);
    pushTurn(message.channelId, 'user', text); pushTurn(message.channelId, 'model', out);
    health.replies++; return void reply(out);
  } catch (e) {
    health.errors++; console.warn('[RP] AI 失敗:', e.status || e.message);
    return void reply(e.status === 429 ? '……欸,今天地獄之酒被達令們喝光了,等一下再來好不好?' : '……欸,人家好像醉過頭了,聽不太清楚。達令,再說一次?');
  }
}

function start(shared) {
  if (health.started) return; health.started = true;
  if (process.env.RP_BOT_ENABLED === '0') return console.warn('[RP] RP_BOT_ENABLED=0,副 Bot 不啟動');
  if (!TOKEN) return console.warn('[RP] 未設定 RP_BOT_TOKEN,副 Bot 不會啟動');
  if (TOKEN === process.env.DISCORD_BOT_TOKEN) return console.error('[RP] RP_BOT_TOKEN 與主 Bot 相同,拒絕啟動(同一個 Token 只能有一個連線)');
  const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], partials: [Partials.Message, Partials.Channel] });
  client.on('clientReady', () => { health.ready = true; health.tag = client.user.tag; console.log(`[RP] 副 Bot 已登入為 ${client.user.tag}(AI: ${shared.AI_ENABLED ? '共用主 Bot' : '總開關關閉'})`); });
  client.on('messageCreate', (m) => { onMessage(client, shared, m).catch((e) => { health.errors++; console.error('[RP] 處理訊息失敗:', e.message); }); });
  client.on('error', (e) => console.error('[RP] client error:', e.message));
  client.login(TOKEN).catch((e) => { health.errors++; console.error('[RP] 登入失敗:', String(e.message).replace(TOKEN, '***')); });
}

const rpHealth = () => ({ ...health });
module.exports = { start, rpHealth, sanitize, stripStrayLatin, trimToSentence, MAX_OUT, MAX_TOKENS, _onMessage: onMessage, _history: history, _pushTurn: pushTurn };
