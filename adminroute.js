// /admin <群組> <子項>:把整合後的指令轉成原本各指令的處理器所預期的形狀(commandName=群組、getSubcommand()=子項)。
// 處理器完全不用改。用 Proxy 只覆寫這兩處,其餘一律透傳並綁回原物件(否則 reply 等方法的 this 會錯)。
const GROUPS = ['ai', 'moderation', 'security', 'entry'];
function asLegacy(it) {
  let group = null, sub = null;
  try { group = it.options.getSubcommandGroup(false); sub = it.options.getSubcommand(false); } catch { return null; }
  if (!group || !sub || !GROUPS.includes(group)) return null;
  const options = new Proxy(it.options, {
    get(t, p) {
      if (p === 'getSubcommand') return () => sub;
      if (p === 'getSubcommandGroup') return () => null;
      const v = t[p]; return typeof v === 'function' ? v.bind(t) : v;
    },
  });
  const wrapped = new Proxy(it, {
    get(t, p) {
      if (p === 'commandName') return group;
      if (p === 'options') return options;
      const v = t[p]; return typeof v === 'function' ? v.bind(t) : v;
    },
    set(t, p, val) { t[p] = val; return true; },       // 例如處理器設定 it.deferred / it.replied 時要寫回原物件
  });
  return { wrapped, group, sub };
}
module.exports = { asLegacy, GROUPS };
