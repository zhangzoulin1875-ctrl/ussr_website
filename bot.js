const { Client, GatewayIntentBits, Partials, PermissionsBitField } = require('discord.js');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const db = require('./db');

const DISCORD_TOKEN = process.env.DISCORD_BOT_TOKEN;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;

const cooldowns = new Map();

async function getAvailableModels() {
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${GEMINI_API_KEY}`);
    const data = await res.json();
    if (!data.models) return [];
    return data.models
      .filter(m => m.supportedGenerationMethods && m.supportedGenerationMethods.includes('generateContent') && m.name.startsWith('models/gemini'))
      .map(m => m.name.replace('models/', ''));
  } catch (e) {
    console.error('Fetch models error:', e);
    return [];
  }
}

function startBot() {
  if (!DISCORD_TOKEN) {
    console.warn('[Bot] 未設定 DISCORD_BOT_TOKEN，Bot 不會啟動');
    return;
  }

  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent,
    ],
  });

  const genAI = GEMINI_API_KEY ? new GoogleGenerativeAI(GEMINI_API_KEY) : null;

  client.on('ready', () => {
    console.log(`[Bot] 已登入為 ${client.user.tag}，AI 模組: ${genAI ? '啟用' : '停用 (缺 GEMINI_API_KEY)'}`);
  });

  client.on('messageCreate', async (message) => {
    if (message.author.bot) return;

    // AI 設定指令 (限管理員)
    if (message.content.startsWith('!ai ')) {
      const isAdmin = message.member && message.member.permissions.has(PermissionsBitField.Flags.Administrator);
      if (!isAdmin) {
        return message.reply('同志，你沒有足夠的權限修改中央書記處的機密設定。');
      }

      const args = message.content.slice(4).trim().split(/\s+/);
      const subCmd = args[0]?.toLowerCase();

      let config = db.getEdited('bot_config.json') || { model: 'gemini-1.5-flash' };

      if (subCmd === 'status') {
        return message.reply(`目前的書記處 AI 模型為：\`${config.model}\``);
      } 
      else if (subCmd === 'model' && args[1] === 'list') {
        await message.channel.sendTyping();
        const models = await getAvailableModels();
        if (models.length === 0) return message.reply('無法獲取模型列表。');
        return message.reply(`**可用的 AI 模型列表：**\n` + models.map(m => `- \`${m}\``).join('\n') + `\n\n使用 \`!ai model set <名稱>\` 來切換模型。`);
      }
      else if (subCmd === 'model' && args[1] === 'set' && args[2]) {
        const targetModel = args[2];
        config.model = targetModel;
        await db.saveContent('bot_config.json', config);
        return message.reply(`已將書記處 AI 模型設定為：\`${targetModel}\`。新的指示將在下次對話生效。`);
      }
      else {
        return message.reply(`**中央書記處 AI 設定指令：**\n- \`!ai status\`：查看當前使用模型\n- \`!ai model list\`：自動偵測並列出可用模型\n- \`!ai model set <名稱>\`：設定使用的模型`);
      }
    }

    if (!message.mentions.has(client.user)) return;

    if (!genAI) {
      return message.reply('中央書記處系統異常：未設定 AI 授權金鑰。');
    }

    const now = Date.now();
    const lastTime = cooldowns.get(message.author.id) || 0;
    if (now - lastTime < 10000) {
      return message.reply('同志，你的請求過於頻繁，請稍後再向書記處遞交報告。');
    }
    cooldowns.set(message.author.id, now);

    try {
      await message.channel.sendTyping();
      const content = message.content.replace(new RegExp(`<@!?${client.user.id}>`, 'g'), '').trim() || '你好';
      
      const config = db.getEdited('bot_config.json') || { model: 'gemini-1.5-flash' };
      const currentModelName = config.model || 'gemini-1.5-flash';

      const model = genAI.getGenerativeModel({
        model: currentModelName,
        systemInstruction: `你是蘇聯模擬國家 Discord 伺服器（CCCP official）的書記處 AI 官員。
說話風格：帶有蘇聯官方宣傳與官僚語氣，使用繁體中文，稱呼對方為「同志」或「公民」。
職責：協助解答問題、發布官腔聲明或進行角色扮演。保持冷靜、威嚴且具服從性。不可承認自己是 AI 程式，你就是聯盟的公務員。`
      });

      const result = await model.generateContent(content);
      const responseText = result.response.text();

      if (responseText.length > 1950) {
        await message.reply(responseText.slice(0, 1950) + '...\n\n(文件過長，後續已截斷)');
      } else {
        await message.reply(responseText);
      }
    } catch (error) {
      console.error('[Bot AI Error]', error);
      message.reply('書記處通訊受到干擾，電報傳遞失敗。可能是該模型不支援或額度已滿。');
    }
  });

  client.login(DISCORD_TOKEN).catch(err => {
    console.error('[Bot Login Error]', err);
  });
}

module.exports = { startBot };
