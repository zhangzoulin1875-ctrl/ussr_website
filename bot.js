const { Client, GatewayIntentBits, Partials } = require('discord.js');
const { GoogleGenerativeAI } = require('@google/generative-ai');

const DISCORD_TOKEN = process.env.DISCORD_BOT_TOKEN;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;

// 簡單的防洗頻紀錄 (User ID -> Timestamp)
const cooldowns = new Map();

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
    // 忽略機器人自己的訊息或其他機器人
    if (message.author.bot) return;

    // 只有在被直接提及時才回應
    if (!message.mentions.has(client.user)) return;

    if (!genAI) {
      return message.reply('中央書記處系統異常：未設定 AI 授權金鑰。');
    }

    // 簡單的限流：每個使用者冷卻 10 秒
    const now = Date.now();
    const lastTime = cooldowns.get(message.author.id) || 0;
    if (now - lastTime < 10000) {
      return message.reply('同志，你的請求過於頻繁，請稍後再向書記處遞交報告。');
    }
    cooldowns.set(message.author.id, now);

    try {
      // 顯示正在輸入
      await message.channel.sendTyping();

      // 清理訊息，把 mention 的部分移除
      const content = message.content.replace(new RegExp(`<@!?${client.user.id}>`, 'g'), '').trim() || '你好';

      const model = genAI.getGenerativeModel({
        model: 'gemini-1.5-flash',
        systemInstruction: `你是蘇聯模擬國家 Discord 伺服器（CCCP official）的書記處 AI 官員。
說話風格：帶有蘇聯官方宣傳與官僚語氣，使用繁體中文，稱呼對方為「同志」或「公民」。
職責：協助解答問題、發布官腔聲明或進行角色扮演。保持冷靜、威嚴且具服從性。不可承認自己是 AI 程式，你就是聯盟的公務員。`
      });

      const result = await model.generateContent(content);
      const responseText = result.response.text();

      // Discord 字數上限 2000
      if (responseText.length > 1950) {
        await message.reply(responseText.slice(0, 1950) + '...\n\n(文件過長，後續已截斷)');
      } else {
        await message.reply(responseText);
      }
    } catch (error) {
      console.error('[Bot AI Error]', error);
      message.reply('書記處通訊受到干擾，電報傳遞失敗。');
    }
  });

  client.login(DISCORD_TOKEN).catch(err => {
    console.error('[Bot Login Error]', err);
  });
}

module.exports = { startBot };
