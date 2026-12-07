const { Client, GatewayIntentBits, Partials, PermissionsBitField, REST, Routes, SlashCommandBuilder } = require('discord.js');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const db = require('./db');

const DISCORD_TOKEN = process.env.DISCORD_BOT_TOKEN;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const CLIENT_ID = process.env.DISCORD_CLIENT_ID || '1578917087198580798';
const GUILD_ID = process.env.DISCORD_GUILD_ID || '1352920289172000808';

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

async function registerCommands() {
  const commands = [
    new SlashCommandBuilder()
      .setName('ai')
      .setDescription('中央書記處 AI 管理指令 (限管理員)')
      .setDefaultMemberPermissions(PermissionsBitField.Flags.Administrator)
      .addSubcommand(subcommand =>
        subcommand
          .setName('status')
          .setDescription('查看目前書記處正在使用的 AI 模型')
      )
      .addSubcommand(subcommand =>
        subcommand
          .setName('model_list')
          .setDescription('自動偵測並列出所有可用的 Gemini 模型')
      )
      .addSubcommand(subcommand =>
        subcommand
          .setName('model_set')
          .setDescription('設定書記處要使用的 AI 模型')
          .addStringOption(option =>
            option.setName('model_name')
              .setDescription('目標模型的名稱 (例如 gemini-1.5-pro)')
              .setRequired(true)
          )
      )
  ].map(command => command.toJSON());

  const rest = new REST({ version: '10' }).setToken(DISCORD_TOKEN);

  try {
    console.log('[Bot] 開始更新伺服器斜線指令 (Slash Commands)...');
    await rest.put(
      Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID),
      { body: commands },
    );
    console.log('[Bot] 伺服器斜線指令更新成功！');
  } catch (error) {
    console.error('[Bot] 斜線指令更新失敗:', error);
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

  client.on('ready', async () => {
    console.log(`[Bot] 已登入為 ${client.user.tag}，AI 模組: ${genAI ? '啟用' : '停用 (缺 GEMINI_API_KEY)'}`);
    await registerCommands();
  });

  client.on('interactionCreate', async interaction => {
    if (!interaction.isChatInputCommand()) return;

    if (interaction.commandName === 'ai') {
      const isAdmin = interaction.member && interaction.member.permissions.has(PermissionsBitField.Flags.Administrator);
      if (!isAdmin) {
        return interaction.reply({ content: '同志，你沒有足夠的權限修改中央書記處的機密設定。', ephemeral: true });
      }

      let config = db.getEdited('bot_config.json') || { model: 'gemini-1.5-flash' };
      const subCmd = interaction.options.getSubcommand();

      if (subCmd === 'status') {
        return interaction.reply(`目前的書記處 AI 模型為：\`${config.model}\``);
      } 
      else if (subCmd === 'model_list') {
        await interaction.deferReply();
        const models = await getAvailableModels();
        if (models.length === 0) return interaction.editReply('無法獲取模型列表，可能是金鑰無效或 API 連線異常。');
        return interaction.editReply(`**可用的 AI 模型列表：**\n` + models.map(m => `- \`${m}\``).join('\n') + `\n\n使用 \`/ai model_set <名稱>\` 來切換模型。`);
      }
      else if (subCmd === 'model_set') {
        const targetModel = interaction.options.getString('model_name');
        config.model = targetModel;
        await db.saveContent('bot_config.json', config);
        return interaction.reply(`已將書記處 AI 模型設定為：\`${targetModel}\`。新的指示將在下次對話生效。`);
      }
    }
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
