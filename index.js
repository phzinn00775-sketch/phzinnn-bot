const path = require("path");
const os = require("os");
const crypto = require("crypto");
const http = require("http");
const zlib = require("zlib");
const nodemailer = require("nodemailer");
require("dotenv").config({ path: path.join(__dirname, ".env") });

const fs = require("fs");
const dataDir = process.env.PHZINNN_DATA_DIR
  ? path.resolve(process.env.PHZINNN_DATA_DIR)
  : process.platform === "win32" ? __dirname : path.join(os.tmpdir(), "phzinnn-data");
fs.mkdirSync(dataDir, { recursive: true });
const dataPath = name => path.join(dataDir, name);
const QRCode = require("qrcode");
const {
  Client, GatewayIntentBits, REST, Routes, SlashCommandBuilder,
  ChannelType, PermissionsBitField, EmbedBuilder, ActionRowBuilder,
  ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle, AttachmentBuilder,
  StringSelectMenuBuilder, ChannelSelectMenuBuilder, UserSelectMenuBuilder, RoleSelectMenuBuilder, LabelBuilder, AuditLogEvent
} = require("discord.js");

const token = (process.env.DISCORD_TOKEN || "").trim();
if (!token || token === "COLE_SEU_TOKEN_DO_BOT_AQUI") {
  console.error("ERRO: DISCORD_TOKEN não configurado nas variáveis de ambiente.");
  process.exit(1);
}
let botShutdownStarted = false;
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => {
  if (botShutdownStarted) return;
  botShutdownStarted = true;
  refreshAllBotStatuses("offline", "O bot está encerrando ou reiniciando.")
    .catch(error => console.warn("Não consegui atualizar o status antes de encerrar:", error.message))
    .finally(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
});

const sellerRoleName = process.env.SELLER_ROLE_NAME || "💎・『𝐀𝐃𝐌』⚡";
const supportRoleName = process.env.SUPPORT_ROLE_NAME || sellerRoleName;
const categoryId = (process.env.TICKET_CATEGORY_ID || "").trim();
const settingsFile = dataPath("bot-settings.json");
const botSettings = loadJson(settingsFile, {
  purchaseLogChannelId: (process.env.PURCHASE_LOG_CHANNEL_ID || "").trim(),
  welcomeChannelId: (process.env.WELCOME_CHANNEL_ID || "").trim(),
  logChannels: {}
});
function saveBotSettings() { saveJson(settingsFile, botSettings); }
const SERVER_PROFILE_TYPES=new Set(["organization","store","community","custom"]);
const SERVER_PROFILE_OWNER_ACTIONS={organization:new Set(["moderation","tickets","logs","announcement","team","role-access","verification-config","privacy","backup","org-queues","org-coins","org-basic-channels","org-stake-values"]),store:new Set(["manage-products","remove-category","stock-history","manage-stores","claim-product","finance","tickets","logs","announcement","manage-downloads","pix-settings","manage-coupons","channel-settings","advanced-stats","team","role-access","verification-config","privacy","seller-queue","backup","maintenance","export-report","loyalty-settings"]),community:new Set(["moderation","tickets","logs","announcement","channel-settings","team","role-access","verification-config","privacy","backup"])};
function serverProfile(guildId){const id=String(guildId||"");botSettings.serverProfiles=botSettings.serverProfiles||{};return botSettings.serverProfiles[id]||null;}
function setServerProfile(guildId,type){if(!SERVER_PROFILE_TYPES.has(String(type)))throw new Error("Tipo de servidor inválido.");botSettings.serverProfiles=botSettings.serverProfiles||{};const previous=botSettings.serverProfiles[String(guildId)]||{};botSettings.serverProfiles[String(guildId)]={...previous,type:String(type),updatedAt:new Date().toISOString()};saveBotSettings();return botSettings.serverProfiles[String(guildId)];}
function antiRaidSettingsForGuild(guildId){const saved=botSettings.antiRaidByGuild?.[String(guildId||"")]||{};return {enabled:saved.enabled!==false,joinThreshold:Number(saved.joinThreshold)||8,windowSeconds:Number(saved.windowSeconds)||10,newAccountHours:Number(saved.newAccountHours)||24,timeoutMinutes:Number(saved.timeoutMinutes)||30,raidDurationMinutes:Number(saved.raidDurationMinutes)||10,approvedBotIds:[...new Set((Array.isArray(saved.approvedBotIds)?saved.approvedBotIds:[]).map(String).filter(id=>/^\d{17,20}$/.test(id)))]};}
const antiRaidJoinHistory=new Map(),antiRaidActiveUntil=new Map();
async function handleAntiRaidJoin(member){
  if(!member?.guild||member.user?.bot)return;
  const settings=antiRaidSettingsForGuild(member.guild.id);if(!settings.enabled)return;
  const now=Date.now(),windowMs=settings.windowSeconds*1000,guildId=member.guild.id;
  const recent=(antiRaidJoinHistory.get(guildId)||[]).filter(entry=>now-entry.at<=windowMs);recent.push({at:now,member});antiRaidJoinHistory.set(guildId,recent);
  const detected=recent.length>=settings.joinThreshold,wasActive=Number(antiRaidActiveUntil.get(guildId)||0)>now;
  if(detected&&!wasActive)antiRaidActiveUntil.set(guildId,now+settings.raidDurationMinutes*60000);
  const active=Number(antiRaidActiveUntil.get(guildId)||0)>now;if(!active)return;
  const candidates=detected&&!wasActive?recent.map(entry=>entry.member):[member],timeoutIds=[];
  for(const candidate of candidates){
    if(!candidate||candidate.user?.bot||hasAdminRole(candidate)||candidate.roles?.cache?.has(String(verificationSettings.roleId||"")))continue;
    const accountAge=now-Number(candidate.user?.createdTimestamp||now);if(accountAge>settings.newAccountHours*3600000)continue;
    try{await candidate.timeout(settings.timeoutMinutes*60000,"Anti-raid: entrada em massa de contas recém-criadas");timeoutIds.push(candidate.id);}catch(error){console.warn(`Anti-raid não conseguiu aplicar timeout em ${candidate.user?.tag||candidate.id}:`,error.message);}
  }
  if(detected&&!wasActive){
    const details=`Detectadas ${recent.length} entradas em ${settings.windowSeconds}s. ${timeoutIds.length} conta(s) com menos de ${settings.newAccountHours}h receberam timeout de ${settings.timeoutMinutes}min. Modo anti-raid ativo por ${settings.raidDurationMinutes}min.`;
    sendGuildLog(member.guild,"admin","🚨 Anti-raid ativado",details,0xED4245).catch(()=>{});
    sendCentralNotification(guildId,`🚨 Anti-raid ativado em **${String(member.guild.name).replace(/@/g,"@​")}**. ${details}`,[]).catch(()=>{});
  }
}
async function handleUnauthorizedBotJoin(member){
  if(!member?.guild||!member.user?.bot)return;
  const settings=antiRaidSettingsForGuild(member.guild.id);if(settings.approvedBotIds.includes(member.id))return;
  const actor=await findAuditExecutor(member.guild,AuditLogEvent.BotAdd,member.id).catch(()=>null);
  const inviterText=actor?`${actor.tag} (ID ${actor.id})`:"autor não identificado";
  const details=`Bot: ${member.user.tag} (ID ${member.id})\nAdicionado por: ${inviterText}\nAção: bot mantido no servidor; nenhuma pessoa foi punida.`;
  sendGuildLog(member.guild,"admin","🤖 Bot adicionado ao servidor",details,0x5865F2).catch(()=>{});
}
function clearChannelConfiguration(channelId) {
  let removed = 0;
  const clearingNotificationChannel = String(botSettings.notificationChannelId || "") === channelId;
  const clearValue = (object, key) => {
    if (object && String(object[key] || "") === channelId) { object[key] = ""; removed++; }
  };
  for (const key of ["welcomeChannelId", "purchaseLogChannelId", "notificationChannelId", "promoterAnnouncementChannelId", "feedbackChannelId", "fileStorageChannelId", "ticketCategoryId"]) clearValue(botSettings, key);
  for (const [guildId, entry] of Object.entries(botSettings.statusChannels || {})) if (String(entry?.channelId || "") === channelId) { delete botSettings.statusChannels[guildId]; removed++; }
  if (clearingNotificationChannel && botSettings.recurringNotification) {
    botSettings.recurringNotification.enabled = false;
    botSettings.recurringNotification.nextSendAt = 0;
  }
  for (const mapName of ["feedbackChannelIds", "logChannels"]) {
    const map = botSettings[mapName] || {};
    for (const [guildId, value] of Object.entries(map)) {
      if (typeof value === "string" && value === channelId) { delete map[guildId]; removed++; continue; }
      if (value && typeof value === "object") {
        for (const [key, id] of Object.entries(value)) if (String(id || "") === channelId) { delete value[key]; removed++; }
        if (!Object.keys(value).length) delete map[guildId];
      }
    }
  }
  if (botSettings.accessPanels) for (const key of ["adminChannelId", "ownerChannelId"]) clearValue(botSettings.accessPanels, key);
  if (botSettings.privateChannelAccess) for (const [guildId, entry] of Object.entries(botSettings.privateChannelAccess)) {
    if (Array.isArray(entry?.channels)) {
      const next = entry.channels.filter(id => String(id) !== channelId);
      removed += entry.channels.length - next.length;
      entry.channels = next;
      if (!next.length && !(entry.roles || []).length) delete botSettings.privateChannelAccess[guildId];
    }
  }
  if (String(verificationSettings.channelId || "") === channelId) { verificationSettings.channelId = ""; removed++; saveVerification(); }
  for (const [roleId, ids] of Object.entries(channelAccess)) if (Array.isArray(ids)) {
    const next = ids.filter(id => String(id) !== channelId);
    removed += ids.length - next.length;
    channelAccess[roleId] = next;
  }
  const disabled = new Set((botSettings.disabledChannelIds || []).map(String));
  disabled.add(channelId);
  botSettings.disabledChannelIds = [...disabled];
  saveBotSettings();
  saveChannelAccess();
  return removed;
}
async function sendGuildLog(guild, type, title, description, color = 0x5865F2) {
  const entry={at:new Date().toISOString(),guildId:guild?.id||null,type:String(type||"other"),title:String(title||"Registro"),description:String(description||"").slice(0,3900)};
  systemLogs.unshift(entry);systemLogs=systemLogs.slice(0,2000);try{saveJson(systemLogsFile,systemLogs);}catch(error){console.warn("Não consegui salvar o log local:",error.message);}
  try {
    const channelId = botSettings.logChannels?.[guild.id]?.[type];
    if (!channelId) return false;
    const channel = await guild.channels.fetch(channelId).catch(() => null);
    if (!channel || !channel.isTextBased() || typeof channel.send !== "function") return false;
    await channel.send({ embeds: [new EmbedBuilder().setTitle(title).setDescription(String(description || "—").slice(0, 3900)).setColor(color).setTimestamp()] });
    return true;
  } catch (error) { console.warn(`Falha ao enviar log ${type}:`, error.message || error); return false; }
}
const systemLogsFile=dataPath("system-logs.json");
const loadedSystemLogs=loadJson(systemLogsFile,[]);
let systemLogs=Array.isArray(loadedSystemLogs)?loadedSystemLogs:[];
// Recursos avançados: permissões por cargo, verificação configurável e fila de vendedores.
const accessFile = dataPath("role-access.json");
let roleAccess = loadJson(accessFile, {});
const channelAccessFile = dataPath("channel-access.json");
let channelAccess = loadJson(channelAccessFile, {});
const verificationFile = dataPath("verification-settings.json");
let verificationSettings = loadJson(verificationFile, { roleId: "", channelId: "" });
const sellerStateFile = dataPath("seller-state.json");
let sellerState = loadJson(sellerStateFile, { queue: [], online: {}, stats: {}, pix: {} });
const orgQueueFile = dataPath("org-queue-state.json");
let orgQueueState = loadJson(orgQueueFile, { guilds: {} });
function saveOrgQueueState() { saveJson(orgQueueFile, orgQueueState); }
function orgGuildState(guildId) {
  orgQueueState.guilds = orgQueueState.guilds && typeof orgQueueState.guilds === "object" ? orgQueueState.guilds : {};
  const id = String(guildId || "");
  const state = orgQueueState.guilds[id] || (orgQueueState.guilds[id] = { wallets: {}, waiting: [], matches: [], panel: null, selections: {}, promoClaims: {} });
  state.wallets = state.wallets && typeof state.wallets === "object" ? state.wallets : {};
  state.waiting = Array.isArray(state.waiting) ? state.waiting : [];
  state.matches = Array.isArray(state.matches) ? state.matches : [];
  state.selections = state.selections && typeof state.selections === "object" ? state.selections : {};
  state.promoClaims = state.promoClaims && typeof state.promoClaims === "object" ? state.promoClaims : {};
  state.panels = state.panels && typeof state.panels === "object" ? state.panels : {};
  state.stakeValues = Array.isArray(state.stakeValues) && state.stakeValues.length ? [...new Set(state.stakeValues.map(Number).filter(value=>Number.isInteger(value)&&value>=1&&value<=100))].sort((a,b)=>b-a) : [100,50,25,15,10,5,1];
  return state;
}
const inviteRewardsFile=dataPath("invite-rewards.json");
let inviteRewards=loadJson(inviteRewardsFile,{guilds:{}});inviteRewards.guilds=inviteRewards.guilds&&typeof inviteRewards.guilds==="object"?inviteRewards.guilds:{};
function inviteGuildState(guildId){const id=String(guildId||"");inviteRewards.guilds[id]=inviteRewards.guilds[id]||{snapshots:{},invitedMembers:{},inviteCounts:{},joinCoinsGiven:{},personalInvites:{}};const state=inviteRewards.guilds[id];for(const key of ["snapshots","invitedMembers","inviteCounts","joinCoinsGiven","personalInvites"])state[key]=state[key]&&typeof state[key]==="object"?state[key]:{};return state;}
function saveInviteRewards(){saveJson(inviteRewardsFile,inviteRewards);}
function inviteCountFor(guildId,userId){return Math.max(0,Number(inviteGuildState(guildId).inviteCounts[String(userId||"")])||0);}
async function cacheGuildInvites(guild){if(!guild)return false;try{const invites=await guild.invites.fetch(),state=inviteGuildState(guild.id);state.snapshots=Object.fromEntries(invites.map(invite=>[invite.code,Number(invite.uses)||0]));saveInviteRewards();return true;}catch(error){console.warn(`Não consegui ler convites de ${guild.name}; confira Gerenciar servidor:`,error.message);return false;}}
async function grantOrgJoinCoins(member){if(!member?.guild||member.user?.bot||serverProfile(member.guild.id)?.type!=="organization")return;const state=orgGuildState(member.guild.id),id=member.id;if(!state.joinCoinsGiven[id]){state.wallets[id]=Math.max(0,Number(state.wallets[id])||0)+5;state.joinCoinsGiven[id]=new Date().toISOString();saveOrgQueueState();refreshOrgRanking(member.guild.id);member.send("🪙 Você recebeu **5 pontos de ranking** por entrar na organização. Use **/minhas-moedas** para consultar seu saldo.").catch(()=>{});}
  try{const fetched=await member.guild.invites.fetch(),tracking=inviteGuildState(member.guild.id),previous=tracking.snapshots||{},used=[...fetched.values()].find(invite=>(Number(invite.uses)||0)>Number(previous[invite.code]||0));tracking.snapshots=Object.fromEntries(fetched.map(invite=>[invite.code,Number(invite.uses)||0]));if(used?.inviter?.id&&used.inviter.id!==id&&!tracking.invitedMembers[id]){const inviterId=used.inviter.id;tracking.invitedMembers[id]={inviterId,code:used.code,at:new Date().toISOString()};tracking.inviteCounts[inviterId]=Math.max(0,Number(tracking.inviteCounts[inviterId])||0)+1;const promoter=getPromoterProfile(member.guild.id,inviterId);if(promoter){promoter.inviteCount=tracking.inviteCounts[inviterId];savePromoterState();}}saveInviteRewards();}catch(error){console.warn(`Não consegui identificar o convite usado por ${member.user?.tag}:`,error.message);}
}
async function personalInviteFor(member){if(!member?.guild||serverProfile(member.guild.id)?.type!=="organization")throw new Error("Este comando só funciona em um servidor configurado como Organização.");const state=inviteGuildState(member.guild.id),saved=state.personalInvites[member.id];if(saved?.code){const existing=await member.guild.invites.fetch().catch(()=>null),invite=existing?.get(String(saved.code));if(invite){state.snapshots[invite.code]=Number(invite.uses)||0;saveInviteRewards();return invite.url;}}
  const channel=member.guild.channels.cache.find(ch=>ch.id===member.guild.systemChannelId&&ch.type===ChannelType.GuildText&&ch.permissionsFor(client.user)?.has(PermissionsBitField.Flags.CreateInstantInvite))||member.guild.channels.cache.find(ch=>ch.type===ChannelType.GuildText&&/convite|geral/i.test(ch.name)&&ch.permissionsFor(client.user)?.has(PermissionsBitField.Flags.CreateInstantInvite))||member.guild.channels.cache.find(ch=>ch.type===ChannelType.GuildText&&ch.permissionsFor(client.user)?.has(PermissionsBitField.Flags.CreateInstantInvite));if(!channel)throw new Error("Preciso da permissão Criar convite em um canal de texto.");const invite=await channel.createInvite({maxAge:0,maxUses:0,unique:true,reason:`Convite pessoal de ${member.user.tag}`});state.personalInvites[member.id]={code:invite.code,createdAt:new Date().toISOString()};state.snapshots[invite.code]=0;saveInviteRewards();return invite.url;
}
function orgQueueModeLabel(mode) {
  const match = /^(\d)x\1-(mobile|emulador|misto)$/.exec(String(mode || ""));
  if (!match) return "Modo inválido";
  return `${match[1]}x${match[1]} ${({ mobile: "Mobile", emulador: "Emulador", misto: "Misto" })[match[2]]}`;
}
function orgQueueVariantLabel(variant,mode="") {
  const oneVsOne=Number(String(mode||"")[0])===1&&!String(mode||"").endsWith("-misto");
  const labels={normal:oneVsOne?"🧊 Gelo Normal":"Normal",infinito:"🧊 Gelo Infinito",fullump:"Full UMP e XM8",mixed:"🖥️ Misto",mobile:"📱 Mobile"};
  return labels[String(variant||"")]||(/^emu\d+$/.test(String(variant||""))?`💻 ${String(variant).slice(3)} Emu`:"🎮 Fila");
}
function orgQueueEmbed(guildId, fixedMode=null, stake=null) {
  const state = orgGuildState(guildId);
  const device=String(fixedMode||"").split("-").pop(),deviceTitle=device==="mobile"?"Mobile":device==="emulador"?"Emulador":"Mistas",modeLabel=orgQueueModeLabel(fixedMode),queues=state.waiting.filter(queue=>queue.mode===fixedMode&&Number(queue.coins)===Number(stake));
  const waitingLines=queues.flatMap(queue=>{const ids=Array.isArray(queue.players)?queue.players.map(String):[],option=orgQueueVariantLabel(queue.variant,queue.mode);if(!ids.length)return [];return ids.map(id=>`<@${id}> | ${option}`);});
  const players=waitingLines.length?waitingLines.join("\n"):"Nenhum jogador na fila";
  return new EmbedBuilder().setColor(0x5865f2).setTitle(`🌐 Filas ${deviceTitle}`)
    .setDescription(`⚔️ **Modo:** \`${modeLabel}\`\n🪙 **Pontos de ranking:** \`${Number(stake)}\` por jogador\n👥 **Jogadores na fila:**\n${players}\n\nO resultado é confirmado pela equipe após a partida.`)
    .setFooter({text:"Fila de Organização • Moedas de ranking"});
}
function orgQueuePanelPayload(guildId, fixedMode, stake) {
  const device=String(fixedMode||"").split("-").pop(),size=Number(String(fixedMode||"")[0])||1,mixedChoices=size===1?[{label:"🖥️ Misto",value:"mixed"}]:size===2?[{label:"🖥️ Misto",value:"mixed"},{label:"💻 1 Emu",value:"emu1"},{label:"📱 Mobile",value:"mobile"}]:size===3?[{label:"💻 1 Emu",value:"emu1"},{label:"💻 2 Emu",value:"emu2"}]:size===4?[{label:"📱 Mobile",value:"mobile"},...Array.from({length:3},(_,index)=>({label:`💻 ${index+1} Emu`,value:`emu${index+1}`}))]:Array.from({length:size-1},(_,index)=>({label:`💻 ${size-1-index} Emu`,value:`emu${size-1-index}`})),choices=device==="misto"?mixedChoices:size===1?[{label:"Gelo Normal",value:"normal",style:ButtonStyle.Secondary},{label:"Gelo Infinito",value:"infinito",style:ButtonStyle.Secondary}]:[{label:"Normal",value:"normal",style:ButtonStyle.Success},{label:"Full UMP e XM8",value:"fullump",style:ButtonStyle.Secondary}];
  const buttons=choices.map(choice=>new ButtonBuilder().setCustomId(`org-queue-join:${fixedMode}:${Number(stake)}:${choice.value}`).setLabel(choice.label).setStyle(choice.value==="normal"&&device!=="misto"&&size>1?ButtonStyle.Success:choice.style??ButtonStyle.Secondary));buttons.push(new ButtonBuilder().setCustomId(`org-queue-leave:${fixedMode}:${Number(stake)}`).setLabel("❌ Sair da Fila").setStyle(ButtonStyle.Danger));
  const rows=[];for(let index=0;index<buttons.length;index+=5)rows.push(new ActionRowBuilder().addComponents(buttons.slice(index,index+5)));return {embeds:[orgQueueEmbed(guildId,fixedMode,stake)],components:rows};
}
async function createOrgMatchChannel(guild,match,sourceChannel){
  const displayName=id=>guild.members.cache.get(String(id))?.displayName||client.users.cache.get(String(id))?.username||"jogador";
  const suffix=match.players.slice(0,3).map(id=>safeName(displayName(id)).slice(0,6)).join("-");
  const name=safeName(`${sourceChannel.name}-${suffix}-${String(match.id).slice(-4)}`);
  const everyone=guild.roles.everyone,botId=client.user.id,viewSend=[PermissionsBitField.Flags.ViewChannel,PermissionsBitField.Flags.SendMessages,PermissionsBitField.Flags.ReadMessageHistory,PermissionsBitField.Flags.EmbedLinks,PermissionsBitField.Flags.AttachFiles];
  const overwrites=[{id:everyone.id,deny:[PermissionsBitField.Flags.ViewChannel]},{id:botId,allow:[...viewSend,PermissionsBitField.Flags.ManageChannels]}];
  for(const userId of new Set([...match.players,guild.ownerId,ownerId].filter(Boolean)))overwrites.push({id:String(userId),allow:viewSend});
  return guild.channels.create({name,type:ChannelType.GuildText,parent:sourceChannel.parentId||undefined,topic:`ORG-MATCH:${guild.id}:${match.id}:${match.mode}`,permissionOverwrites:overwrites,reason:`Partida criada pela fila ${sourceChannel.name}`});
}
async function grantOrgMatchStaffAccess(guild,channel){if(!guild||!channel)return;const allow=[PermissionsBitField.Flags.ViewChannel,PermissionsBitField.Flags.SendMessages,PermissionsBitField.Flags.ReadMessageHistory,PermissionsBitField.Flags.EmbedLinks];for(const role of guild.roles.cache.values())if(role.name===adminRoleName||role.permissions.has(PermissionsBitField.Flags.Administrator))await channel.permissionOverwrites.edit(role.id,{allow}).catch(error=>console.warn(`Não consegui liberar ${role.name} no canal ${channel.name}:`,error.message));}
function orgMatchEmbed(match,guild){const display=id=>{const member=guild.members.cache.get(String(id)),user=client.users.cache.get(String(id));return `• <@${id}> ${String(member?.displayName||user?.globalName||user?.username||"jogador").replace(/@/g,"@​").replace(/[<>]/g,"")}`;},team=ids=>ids.map(display).join("\n")||"—",confirmed=(match.confirmedBy||[]).length,total=(match.players||[]).length,phase=match.status==="awaiting-confirmation"?`Confirmações: **${confirmed}/${total}**` : match.status==="awaiting-win"?"Todos confirmaram. Quando a partida terminar, um jogador deve enviar **WIN** neste canal." : match.status==="awaiting-result"?"O ADM pode selecionar o vencedor." : "Partida encerrada.";
  return new EmbedBuilder().setColor(match.status==="completed"?0x2ecc71:match.status==="cancelled"?0xed4245:0x5865f2).setTitle(`⚔️ Partida ${orgQueueModeLabel(match.mode)}`).setDescription(`**Opção:** ${orgQueueVariantLabel(match.variant,match.mode)}\n**Pontos por jogador:** ${Number(match.coins)||0}\n\n**Time A**\n${team(match.teamA)}\n\n**Time B**\n${team(match.teamB)}\n\n${phase}`).setFooter({text:`Partida ${match.id}`});}
function orgMatchConfirmComponents(match){return [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`org-match-confirm:${match.id}`).setLabel("✅ Confirmar partida").setStyle(ButtonStyle.Success),new ButtonBuilder().setCustomId(`org-match-cancel:${match.id}`).setLabel("❌ Cancelar partida").setStyle(ButtonStyle.Danger))];}
function orgMatchPostConfirmComponents(match){return [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`org-match-cancel:${match.id}`).setLabel("❌ Cancelar partida").setStyle(ButtonStyle.Danger))];}
function orgMatchAdminComponents(match){return [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`org-match-config:${match.id}`).setLabel("⚙️ Ajustar pontos/jogadores").setStyle(ButtonStyle.Secondary),new ButtonBuilder().setCustomId(`org-match-winner:${match.id}:a`).setLabel("Time A venceu").setStyle(ButtonStyle.Success),new ButtonBuilder().setCustomId(`org-match-winner:${match.id}:b`).setLabel("Time B venceu").setStyle(ButtonStyle.Primary),new ButtonBuilder().setCustomId(`org-match-cancel:${match.id}`).setLabel("Cancelar").setStyle(ButtonStyle.Danger))];}
async function showOrgMatchAdminResultControls(guild,match){if(!guild||!match||match.status!=="awaiting-win"||!match.winReportedAt)return;const elapsed=Date.now()-new Date(match.winReportedAt).getTime();if(elapsed<3*60*1000){const timer=setTimeout(()=>showOrgMatchAdminResultControls(guild,match).catch(error=>console.warn("Não consegui liberar o resultado para os ADMs:",error.message)),3*60*1000-elapsed);timer.unref?.();return;}match.status="awaiting-result";match.adminResultReadyAt=new Date().toISOString();saveOrgQueueState();const channel=await guild.channels.fetch(String(match.resultChannelId||match.channelId)).catch(()=>null),message=channel?.isTextBased()?await channel.messages.fetch(String(match.resultMessageId||"")).catch(()=>null):null;if(message)await message.edit({embeds:[orgMatchEmbed(match,guild)],components:orgMatchAdminComponents(match),allowedMentions:{parse:[]}});}
async function repairPendingOrgMatches(guild){if(!guild||serverProfile(guild.id)?.type!=="organization")return 0;const state=orgGuildState(guild.id),active=(state.matches||[]).filter(match=>["awaiting-confirmation","awaiting-win","awaiting-result"].includes(match.status));let repaired=0;for(const match of active){const topic=`ORG-MATCH:${guild.id}:${match.id}:${match.mode}`;let channel=match.resultChannelId||match.channelId?await guild.channels.fetch(String(match.resultChannelId||match.channelId)).catch(()=>null):null;channel=channel||guild.channels.cache.find(item=>item.type===ChannelType.GuildText&&String(item.topic||"")===topic)||null;if(!channel){const source=state.panels?.[match.mode]?.channelId?await guild.channels.fetch(String(state.panels[match.mode].channelId)).catch(()=>null):null;if(!source)continue;try{channel=await createOrgMatchChannel(guild,match,source);}catch(error){console.warn(`Não consegui recuperar o canal da partida ${match.id}:`,error.message);continue;}}match.channelId=channel.id;match.resultChannelId=channel.id;const recent=await channel.messages.fetch({limit:50}).catch(()=>null);let message=match.resultMessageId?await channel.messages.fetch(String(match.resultMessageId)).catch(()=>null):null;message=message||[...(recent?.values()||[])].find(item=>item.author?.id===client.user.id&&String(item.embeds?.[0]?.footer?.text||"").includes(match.id))||null;const components=match.status==="awaiting-confirmation"?orgMatchConfirmComponents(match):match.status==="awaiting-result"?orgMatchAdminComponents(match):orgMatchPostConfirmComponents(match);if(message){match.resultMessageId=message.id;await message.edit({embeds:[orgMatchEmbed(match,guild)],components,allowedMentions:{parse:[]}}).catch(error=>console.warn(`Não consegui restaurar os botões da partida ${match.id}:`,error.message));}else{message=await channel.send({embeds:[orgMatchEmbed(match,guild)],components,allowedMentions:{parse:[]}}).catch(error=>{console.warn(`Não consegui publicar a confirmação da partida ${match.id}:`,error.message);return null;});if(message)match.resultMessageId=message.id;}if(match.status!=="awaiting-confirmation")await grantOrgMatchStaffAccess(guild,channel);if(match.status==="awaiting-win"&&match.winReportedAt)showOrgMatchAdminResultControls(guild,match).catch(error=>console.warn(`Não consegui restaurar o tempo de resultado da partida ${match.id}:`,error.message));if(message)repaired++;}if(repaired)saveOrgQueueState();return repaired;}
function parseOrgStakeValues(raw){const parts=String(raw||"").trim().split(/[\s,;]+/).filter(Boolean);const values=parts.map(Number);if(!values.length||values.some(value=>!Number.isInteger(value)||value<1||value>100))throw new Error("Informe valores inteiros de 1 a 100 separados por vírgula.");const sorted=[...new Set(values)].sort((a,b)=>b-a);if(sorted.length>10)throw new Error("Use no máximo 10 valores diferentes.");return sorted;}
function clearOrgWaitingQueuesOnRestart(){let clearedQueues=0,clearedPlayers=0,refunded=0;const guildIds=[];for(const guildId of Object.keys(orgQueueState.guilds||{})){const state=orgGuildState(guildId);if(!state.waiting.length)continue;guildIds.push(guildId);for(const queue of state.waiting){const charged=queue.stakeDeducted===false?(queue.stakePaidPlayers||[]):(queue.players||[]),stake=Math.max(0,Number(queue.coins)||0);for(const userId of charged){state.wallets[String(userId)]=Math.max(0,Number(state.wallets[String(userId)])||0)+stake;refunded++;}clearedPlayers+=(queue.players||[]).length;clearedQueues++;}state.waiting=[];}if(clearedQueues)saveOrgQueueState();return {clearedQueues,clearedPlayers,refunded,guildIds};}
async function clearOrgWaitingQueuesAndRefresh(){const result=clearOrgWaitingQueuesOnRestart();for(const guildId of result.guildIds)await refreshOrgQueuePanel(guildId);if(result.clearedQueues)console.log(`Filas limpas automaticamente: ${result.clearedPlayers} jogador(es) removido(s) de ${result.clearedQueues} fila(s); ${result.refunded} aposta(s) antiga(s) devolvida(s).`);return result;}
async function refreshOrgQueuePanel(guildId, onlyMode=null, onlyStake=null) {
  const state=orgGuildState(guildId),guild=client.guilds.cache.get(String(guildId));if(!guild)return;
  const panels=onlyMode?[[onlyMode,state.panels?.[onlyMode]]]:Object.entries(state.panels||{});for(const [mode,panel] of panels){if(!panel?.channelId)continue;panel.messages=panel.messages||{};const stakes=onlyStake!==null?[String(onlyStake)]:Object.keys(panel.messages);const channel=await guild.channels.fetch(String(panel.channelId)).catch(error=>{console.warn(`Não consegui acessar o canal da fila ${mode}:`,error.message);return null;});if(!channel?.isTextBased())continue;let changed=false;for(const stake of stakes){const id=panel.messages[stake];if(id){const message=await channel.messages.fetch(String(id)).catch(error=>{if(error.code!==10008)console.warn(`Não consegui buscar o card da fila ${mode} • ${stake}:`,error.message);return null;});if(message){await message.edit(orgQueuePanelPayload(guildId,mode,Number(stake))).catch(error=>console.warn(`Não consegui editar o card da fila ${mode} • ${stake}:`,error.message));continue;}}const posted=await channel.send(orgQueuePanelPayload(guildId,mode,Number(stake))).catch(error=>{console.warn(`Não consegui recriar o card da fila ${mode} • ${stake}:`,error.message);return null;});if(posted){panel.messages[stake]=posted.id;changed=true;}}if(changed)saveOrgQueueState();}
  await refreshOrgRanking(guildId);
}
async function updateClickedOrgQueueCard(interaction,mode,stake){const payload=orgQueuePanelPayload(interaction.guildId,mode,stake);return interaction.message.edit({...payload,allowedMentions:{parse:[]}});}
function isOrgQueueCardMessage(message, botId){
  if(message?.author?.id!==String(botId))return false;
  const embed=message.embeds?.[0],title=String(embed?.title||""),footer=String(embed?.footer?.text||""),description=String(embed?.description||"");
  const components=message.components||[];
  const hasQueueButton=components.some(row=>row.components?.some(component=>String(component.customId||component.data?.custom_id||"").startsWith("org-queue-")));
  return hasQueueButton||(title.startsWith("🌐 Filas ")&&footer.includes("Fila de Organização"))||(footer.includes("Fila de Organização")&&/(?:Modo|Valor|Pontos de ranking)/i.test(description));
}
async function deleteOldOrgQueueCards(channel, botId, knownIds=[]){
  const ids=new Set(knownIds.filter(Boolean).map(String));let before;
  for(;;){
    const batch=await channel.messages.fetch({limit:100,...(before?{before}:{})}).catch(error=>{console.warn(`Não consegui ler o histórico de #${channel.name} para remover cards antigos:`,error.message);return null;});
    if(!batch?.size)break;
    for(const message of batch.values())if(isOrgQueueCardMessage(message,botId))ids.add(message.id);
    const oldest=batch.last();if(batch.size<100||!oldest)break;before=oldest.id;
  }
  let deleted=0;
  for(const id of ids){const message=await channel.messages.fetch(id).catch(()=>null);if(!message||!isOrgQueueCardMessage(message,botId))continue;await message.delete().then(()=>deleted++).catch(error=>console.warn(`Não consegui remover card antigo ${id} em #${channel.name}:`,error.message));}
  return deleted;
}
async function publishOrgQueuePanel(guild) {
  if(!guild)throw new Error("Servidor não encontrado.");
  const state=orgGuildState(guild.id),everyone=guild.roles.everyone,botId=client.user.id,results={},devices=[{key:"mobile",prefix:"mob",emoji:"📱",category:"📱・MOBILE"},{key:"emulador",prefix:"emu",emoji:"🖥️",category:"🖥️・EMULADOR"},{key:"misto",prefix:"misto",emoji:"🎮",category:"🎮・MISTO"}];
  const overwrites=[{id:everyone.id,allow:[PermissionsBitField.Flags.ViewChannel,PermissionsBitField.Flags.ReadMessageHistory],deny:[PermissionsBitField.Flags.SendMessages]},{id:botId,allow:[PermissionsBitField.Flags.ViewChannel,PermissionsBitField.Flags.ReadMessageHistory,PermissionsBitField.Flags.SendMessages,PermissionsBitField.Flags.EmbedLinks,PermissionsBitField.Flags.ManageChannels]},...(ownerId?[{id:ownerId,allow:[PermissionsBitField.Flags.ViewChannel,PermissionsBitField.Flags.ReadMessageHistory,PermissionsBitField.Flags.SendMessages]}]:[])];
  const categories={};
  for(const device of devices){let category=guild.channels.cache.find(channel=>channel.type===ChannelType.GuildCategory&&normalizeChannelName(channel.name)===normalizeChannelName(device.category));if(!category)category=await guild.channels.create({name:device.category,type:ChannelType.GuildCategory,permissionOverwrites:overwrites});categories[device.key]=category;
    for(let size=1;size<=6;size++){const mode=`${size}x${size}-${device.key}`,name=`${device.prefix}-${size}x${size}`,oldPanel=state.panels[mode];let channel=oldPanel?.channelId?await guild.channels.fetch(String(oldPanel.channelId)).catch(()=>null):null;channel=channel?.type===ChannelType.GuildText?channel:guild.channels.cache.find(item=>item.type===ChannelType.GuildText&&item.parentId===category.id&&normalizeChannelName(item.name)===normalizeChannelName(name));if(!channel)channel=await guild.channels.create({name,type:ChannelType.GuildText,parent:category.id,permissionOverwrites:overwrites});
      await deleteOldOrgQueueCards(channel,botId,[...Object.values(oldPanel?.messages||{}),oldPanel?.messageId]);const messages={};for(const stake of state.stakeValues){const posted=await channel.send(orgQueuePanelPayload(guild.id,mode,stake));messages[String(stake)]=posted.id;}results[mode]={mode,channelId:channel.id,messages,categoryId:category.id};
    }
  }
  state.categories=Object.fromEntries(Object.entries(categories).map(([key,category])=>[key,category.id]));state.panels=results;saveOrgQueueState();return {categories:state.categories,panels:results};
}
function orgRankingEmbed(guildId) {
  const state=orgGuildState(guildId),ranked=Object.entries(state.wallets).map(([id,value])=>({id,coins:Math.max(0,Number(value)||0)})).filter(item=>item.coins>0).sort((a,b)=>b.coins-a.coins),lines=ranked.slice(0,20).map((item,index)=>`${index+1}. <@${item.id}> — **${item.coins}** moedas`).join("\n");
  return new EmbedBuilder().setColor(0x5865f2).setTitle("🏆 Ranking da Organização").setDescription(lines||"Ainda não há moedas no ranking.").setFooter({text:`${ranked.length} participante(s) • atualização automática quando o saldo mudar`}).setTimestamp();
}
async function refreshOrgRanking(guildId) {
  const state=orgGuildState(guildId),panel=state.rankingPanel;if(!panel?.channelId||!panel?.messageId)return;
  const guild=client.guilds.cache.get(String(guildId));if(!guild)return;const channel=await guild.channels.fetch(String(panel.channelId)).catch(()=>null);if(!channel?.isTextBased())return;
  const message=await channel.messages.fetch(String(panel.messageId)).catch(()=>null);if(message)await message.edit({embeds:[orgRankingEmbed(guildId)],allowedMentions:{parse:[]}}).catch(error=>console.warn("Não consegui atualizar o ranking da Organização:",error.message));
}
function reservedOrgCoins(state,userId) {
  const id=String(userId);let total=0;
  for(const queue of state.waiting||[])if(queue.stakeDeducted===false&&queue.players?.map(String).includes(id)&&!(queue.stakePaidPlayers||[]).map(String).includes(id))total+=Math.max(0,Number(queue.coins)||0);
  for(const match of state.matches||[])if(["awaiting-confirmation","awaiting-win","awaiting-result"].includes(match.status)&&match.stakeDeducted===false&&match.players?.map(String).includes(id)&&!(match.prepaidPlayers||[]).map(String).includes(id))total+=Math.max(0,Number(match.coins)||0);
  return total;
}
function awardOrgMatch(guildId,match,side) {
  if(!match||match.status!=="awaiting-result"||!(["a","b"].includes(side)))throw new Error("A partida não está aguardando resultado.");
  const winners=side==="a"?match.teamA:match.teamB;if(!Array.isArray(winners)||!winners.length)throw new Error("Time vencedor inválido.");
  const state=orgGuildState(guildId),players=[...new Set((match.players||[]).map(String))],stake=Math.max(0,Number(match.coins)||0),pot=Number(match.pot)||stake*players.length;
  // Partidas antigas já tiveram a aposta descontada ao entrar. As novas apenas reservam o saldo.
  if(match.stakeDeducted===false){const unpaid=players.filter(id=>!(match.prepaidPlayers||[]).map(String).includes(id)),short=unpaid.filter(id=>Math.max(0,Number(state.wallets[id])||0)<stake);if(short.length)throw new Error(`Saldo insuficiente para cobrar a aposta de ${short.map(id=>`<@${id}>`).join(", ")}. O dono pode ajustar o saldo e confirmar novamente.`);for(const id of unpaid)state.wallets[id]=Math.max(0,Number(state.wallets[id])||0)-stake;match.stakeDeducted=true;}
  const share=Math.floor(pot/winners.length),remainder=pot-share*winners.length;
  winners.forEach((id,index)=>{state.wallets[id]=Math.max(0,Number(state.wallets[id])||0)+share+(index===0?remainder:0);});
  match.status="completed";match.winner=side;match.completedAt=new Date().toISOString();match.payouts=winners.map((id,index)=>({userId:id,coins:share+(index===0?remainder:0)}));saveOrgQueueState();return match.payouts;
}
const promoterStateFile=dataPath("promoter-state.json");
let promoterState=loadJson(promoterStateFile,{profiles:{}});
promoterState.profiles=promoterState.profiles&&typeof promoterState.profiles==="object"?promoterState.profiles:{};
promoterState.publicPanels=promoterState.publicPanels&&typeof promoterState.publicPanels==="object"?promoterState.publicPanels:{};
promoterState.applications=promoterState.applications&&typeof promoterState.applications==="object"?promoterState.applications:{};
promoterState.approvalSettings=promoterState.approvalSettings&&typeof promoterState.approvalSettings==="object"?promoterState.approvalSettings:{};
function savePromoterState(){saveJson(promoterStateFile,promoterState);}
function promoterProfileKey(guildId,userId){return `${String(guildId||"")}:${String(userId||"")}`;}
function getPromoterProfile(guildId,userId){return promoterState.profiles[promoterProfileKey(guildId,userId)]||null;}
const PROMOTER_TIERS=[{key:"bronze",name:"📣・𝐃𝐢𝐯𝐮𝐥𝐠𝐚𝐝𝐨𝐫 𝐁𝐫𝐨𝐧𝐳𝐞",hours:0,color:0xA97142},{key:"silver",name:"🌫️・𝐃𝐢𝐯𝐮𝐥𝐠𝐚𝐝𝐨𝐫 𝐏𝐫𝐚𝐭𝐚",hours:5,color:0xBFC7D5},{key:"gold",name:"☀️・𝐃𝐢𝐯𝐮𝐥𝐠𝐚𝐝𝐨𝐫 𝐎𝐮𝐫𝐨",hours:10,color:0xF1C40F},{key:"diamond",name:"💎・𝐃𝐢𝐯𝐮𝐥𝐠𝐚𝐝𝐨𝐫 𝐃𝐢𝐚𝐦𝐚𝐧𝐭𝐞",hours:50,color:0x42D9E8},{key:"legendary",name:"👑・𝐃𝐢𝐯𝐮𝐥𝐠𝐚𝐝𝐨𝐫 𝐋𝐞𝐧𝐝á𝐫𝐢𝐨",hours:150,color:0x9B59B6}];
const promoterTierRoleIds={};
function promoterTierForMs(milliseconds){const hours=Math.max(0,Number(milliseconds)||0)/3600000;return [...PROMOTER_TIERS].reverse().find(tier=>hours>=tier.hours)||PROMOTER_TIERS[0];}
function promoterTierProgress(profile){const total=promoterLiveTotal(profile),tier=promoterTierForMs(total),index=PROMOTER_TIERS.findIndex(item=>item.key===tier.key),next=PROMOTER_TIERS[index+1]||null;return {total,tier,next,remainingMs:next?Math.max(0,next.hours*3600000-total):0};}
async function ensurePromoterTierRoles(guild){const map={};for(const tier of PROMOTER_TIERS){let role=guild.roles.cache.find(candidate=>candidate.name===tier.name);if(!role)role=await guild.roles.create({name:tier.name,color:tier.color,permissions:[],mentionable:false,reason:"Progressão automática por horas de lives de divulgadores PHZINNN"});map[tier.key]=role.id;}promoterTierRoleIds[guild.id]=map;return map;}
async function syncPromoterTierRole(guild,profile){if(profile?.type!=="divulgador"||!guild||!profile.userId)return null;const ids=promoterTierRoleIds[guild.id]||await ensurePromoterTierRoles(guild),progress=promoterTierProgress(profile),roleId=ids[progress.tier.key];if(!roleId)return null;const member=await guild.members.fetch(String(profile.userId)).catch(()=>null);if(!member)return null;const tierRoleIds=new Set(Object.values(ids));const remove=[...member.roles.cache.keys()].filter(id=>tierRoleIds.has(id)&&id!==roleId);if(remove.length)await member.roles.remove(remove,"Progressão de nível por horas acumuladas de live");if(!member.roles.cache.has(roleId))await member.roles.add(roleId,"Progressão de nível por horas acumuladas de live");profile.tierKey=progress.tier.key;profile.tierUpdatedAt=new Date().toISOString();savePromoterState();return progress;}
function formatLiveDuration(milliseconds){const totalSeconds=Math.max(0,Math.floor(Number(milliseconds||0)/1000)),days=Math.floor(totalSeconds/86400),hours=Math.floor(totalSeconds%86400/3600),minutes=Math.floor(totalSeconds%3600/60),seconds=totalSeconds%60;return [days?`${days}d`:"",hours?`${hours}h`:"",minutes?`${minutes}min`:"",!days&&!hours&&!minutes?`${seconds}s`:""] .filter(Boolean).join(" ");}
function promoterPanelPayload(profile){
  const active=Boolean(profile.liveStartedAt),elapsed=active?Math.max(0,Date.now()-new Date(profile.liveStartedAt).getTime()):0,total=Number(profile.totalLiveMs||0)+elapsed,type=profile.type==="streamer"?"Streamer":"Divulgador";
  const embed=new EmbedBuilder().setColor(active?0x2ecc71:0x5865f2).setTitle("📣 Painel "+type+" • "+profile.displayName).setDescription("**Status:** "+(active?"🔴 AO VIVO":"⚫ OFFLINE")+(active?" • há "+formatLiveDuration(elapsed):"")+"\n**Tempo total de lives:** "+formatLiveDuration(total)+"\n**Seguidores no cadastro:** "+Number(profile.followers||0).toLocaleString("pt-BR")+"\n\nCadastro salvo. Use os botões para registrar o início e o fim das lives.").addFields({name:"Nome",value:String(profile.displayName||"—"),inline:true},{name:"Idade",value:String(profile.age||"—"),inline:true},{name:"Quanto pretende ficar com a gente",value:String(profile.stayPlan||"—").slice(0,1024)});
  if(profile.type==="divulgador"){const progress=promoterTierProgress(profile),completed=progress.next?Math.floor(progress.total/3600000):progress.tier.hours,rankText=progress.next?"**"+progress.tier.name+"**\nProgresso: "+formatLiveDuration(progress.total)+" / "+progress.next.hours+"h • faltam **"+formatLiveDuration(progress.remainingMs)+"**":"**"+progress.tier.name+"**\nNível máximo alcançado • "+formatLiveDuration(progress.total)+" de live acumulada";embed.addFields({name:"🏆 Level do divulgador • "+completed+"h acumuladas",value:rankText});}
  const invites=inviteCountFor(profile.guildId,profile.userId),orgWallet=orgGuildState(profile.guildId).wallets[String(profile.userId)]||0;embed.addFields({name:"🔗 Convites registrados",value:`${invites} pessoa(s) • saldo de organização: ${orgWallet} moeda(s)`,inline:false});
  if(active&&profile.liveLink)embed.addFields({name:"Link da live atual",value:String(profile.liveLink).slice(0,1024)});
  return {embeds:[embed],components:[new ActionRowBuilder().addComponents(active?new ButtonBuilder().setCustomId("promoter-live-stop").setLabel("📴 Ficar offline").setStyle(ButtonStyle.Danger):new ButtonBuilder().setCustomId("promoter-live-start").setLabel("🔴 Iniciar live").setStyle(ButtonStyle.Success),new ButtonBuilder().setCustomId("promoter-edit:"+(profile.type||"divulgador")).setLabel("📝 Atualizar cadastro").setStyle(ButtonStyle.Secondary),new ButtonBuilder().setCustomId("promoter-invite-link").setLabel("🔗 Meu convite").setStyle(ButtonStyle.Primary))]};
}
function promoterPublicPanelPayload(){
  return {embeds:[new EmbedBuilder().setColor(0x7b3fe4).setTitle("📣 Cadastro de Parcerias").setDescription("Escolha abaixo para se candidatar a **Divulgador** ou **Streamer**. O cadastro é separado do painel de lives. A equipe analisará sua candidatura ou o sistema poderá aprová-la automaticamente conforme os critérios configurados.\n\nSomente quem for aprovado receberá o cargo e poderá abrir /painel-divulgador.").addFields({name:"🏆 Níveis de Divulgador",value:"Bronze: início • 🌫️ Prata: 5h • ☀️ Ouro: 10h • 💎 Diamante: 50h • 👑 Lendário: 150h de lives acumuladas"}).setFooter({text:"A aprovação libera o cargo e o painel individual."})],components:[new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId("promoter-apply:divulgador").setLabel("📣 Divulgador").setStyle(ButtonStyle.Primary),new ButtonBuilder().setCustomId("promoter-apply:streamer").setLabel("🎥 Streamer").setStyle(ButtonStyle.Primary))]};
}
function promoterLiveTotal(profile){return Math.max(0,Number(profile.totalLiveMs||0))+(profile.liveStartedAt?Math.max(0,Date.now()-new Date(profile.liveStartedAt).getTime()):0);}
function promoterRankingPayload(guild){const profiles=Object.values(promoterState.profiles).filter(profile=>String(profile.guildId||"")===guild.id);const makeGroup=(type,label)=>{const ranked=profiles.filter(profile=>profile.type===type).sort((a,b)=>promoterLiveTotal(b)-promoterLiveTotal(a));const lines=ranked.slice(0,10).map((profile,index)=>`${["🥇","🥈","🥉"][index]||`**${index+1}.**`} **${String(profile.displayName||"Divulgador").replace(/@/g,"@​")}** — ${formatLiveDuration(promoterLiveTotal(profile))}${profile.liveStartedAt?" • 🔴 Ao vivo":""}`).join("\n");return {name:label,value:lines||"Ainda sem cadastros.",inline:false};};return {embeds:[new EmbedBuilder().setColor(0x7b3fe4).setTitle("🏆 Ranking de Streamers e Divulgadores").setDescription("Classificação pelo tempo total de lives registradas no painel.").addFields(makeGroup("streamer","🎥 Streamers"),makeGroup("divulgador","📣 Divulgadores")).setFooter({text:`${profiles.length} parceria(s) cadastrada(s) • Atualizado na consulta`}).setTimestamp()],allowedMentions:{parse:[]}};}
async function publishPromoterPublicPanel(guild,channel){if(!channel?.isTextBased()||typeof channel.send!=="function")throw new Error("Escolha um canal de texto válido.");const previous=promoterState.publicPanels[guild.id];let message=previous?.channelId===channel.id?await channel.messages.fetch(String(previous.messageId||"")).catch(()=>null):null;if(message)await message.edit(promoterPublicPanelPayload());else message=await channel.send(promoterPublicPanelPayload());promoterState.publicPanels[guild.id]={channelId:channel.id,messageId:message.id,updatedAt:new Date().toISOString()};savePromoterState();return message;}
function promoterRoleName(type){return type==="streamer"?"🎥・STREAMER":"📣・DIVULGADORES";}
function promoterTypeForMember(member){const names=member?.roles?.cache?.map(role=>String(role.name||"").toLocaleLowerCase("pt-BR"))||[];if(names.some(name=>name.includes("streamer")))return "streamer";if(names.some(name=>name.includes("divulgador")))return "divulgador";return null;}
function findPromoterRole(guild,type){if(!["streamer","divulgador"].includes(type))return null;const name=promoterRoleName(type).toLocaleLowerCase("pt-BR");return guild.roles.cache.find(r=>r.name.toLocaleLowerCase("pt-BR")===name)||guild.roles.cache.find(r=>type==="streamer"?r.name.toLocaleLowerCase("pt-BR").includes("streamer"):r.name.toLocaleLowerCase("pt-BR").includes("divulgador"))||null;}
async function getOrCreatePromoterRole(guild,type){if(!["streamer","divulgador"].includes(type))throw new Error("Tipo de cargo inválido.");return findPromoterRole(guild,type)||await guild.roles.create({name:promoterRoleName(type),permissions:[],reason:"Cargo de parceria do painel de divulgação PHZINNN"});}
function promoterApprovalConfig(guildId){promoterState.approvalSettings[String(guildId)]=promoterState.approvalSettings[String(guildId)]||{autoApprove:false,minAge:13,minFollowers:0};return promoterState.approvalSettings[String(guildId)];}
function promoterApplicationMeetsCriteria(application,settings){return Number(application?.age)>=Number(settings?.minAge??13)&&Number(application?.followers)>=Number(settings?.minFollowers??0);}
function promoterApplicationKey(guildId,userId){return promoterProfileKey(guildId,userId);}
function parseTikTokProfileLink(value){const raw=String(value||"").trim();if(!raw)return null;let parsed;try{parsed=new URL(/^https?:\/\//i.test(raw)?raw:`https://${raw}`);}catch{return null;}const host=parsed.hostname.toLowerCase();if(host!=="tiktok.com"&&!host.endsWith(".tiktok.com"))return null;const match=parsed.pathname.match(/^\/@([A-Za-z0-9._]{2,24})(?:\/|$)/);if(!match)return null;return {handle:`@${match[1]}`,url:`https://www.tiktok.com/@${match[1]}`};}
function isValidCpf(value){const digits=String(value||"").replace(/\D/g,"");if(!/^\d{11}$/.test(digits)||/^([0-9])\1{10}$/.test(digits))return false;const calc=(length)=>{let sum=0;for(let i=0;i<length;i++)sum+=Number(digits[i])*(length+1-i);const digit=(sum*10)%11;return digit===10?0:digit;};return calc(9)===Number(digits[9])&&calc(10)===Number(digits[10]);}
function promoterSignupModal(type,profile=null,customId=null){const modal=new ModalBuilder().setCustomId(customId||`promoter-signup:${type}`).setTitle(`Cadastro ${type==="streamer"?"Streamer":"Divulgador"}`);const fields=[["age","Sua idade",3,String(profile?.age||"")],["cpf","Número do CPF (somente números)",11,String(profile?.cpf||"")],["followers","Quantidade de seguidores",10,String(profile?.followers??"")],["guardian-phone","Telefone do responsável",20,String(profile?.guardianPhone||"")],["display-name","Link do TikTok (opcional)",200,String(profile?.tiktokUrl||"")]];modal.addLabelComponents(...fields.map(([id,label,max,value])=>{const input=new TextInputBuilder().setCustomId(id).setStyle(TextInputStyle.Short).setRequired(id!=="display-name").setMaxLength(max);if(value)input.setValue(value);return new LabelBuilder().setLabel(label).setTextInputComponent(input);}));return modal;}
async function approvePromoterApplication(guild,application,approvedBy="auto"){if(!guild||!application||application.guildId!==guild.id)throw new Error("Candidatura não encontrada neste servidor.");const member=await guild.members.fetch(String(application.userId)).catch(()=>null);if(!member)throw new Error("Candidato não encontrado no servidor.");const role=await getOrCreatePromoterRole(guild,application.type),other=findPromoterRole(guild,application.type==="streamer"?"divulgador":"streamer");if(other&&member.roles.cache.has(other.id))await member.roles.remove(other,"Tipo de parceria aprovado");await member.roles.add(role,"Candidatura de streamer/divulgador aprovada");const key=promoterProfileKey(guild.id,member.id),previous=promoterState.profiles[key]||{};const profile={...previous,guildId:guild.id,userId:member.id,type:application.type,displayName:application.displayName,tiktokAccount:application.tiktokAccount||application.displayName,tiktokUrl:application.tiktokUrl||previous.tiktokUrl||"",age:application.age,followers:application.followers,stayPlan:application.stayPlan,cpf:application.cpf||previous.cpf||"",guardianPhone:application.guardianPhone||previous.guardianPhone||"",proof:null,registeredAt:previous.registeredAt||new Date().toISOString(),updatedAt:new Date().toISOString(),totalLiveMs:Number(previous.totalLiveMs||0),liveHistory:Array.isArray(previous.liveHistory)?previous.liveHistory:[]};promoterState.profiles[key]=profile;application.status="approved";application.decidedAt=new Date().toISOString();application.decidedBy=approvedBy;savePromoterState();if(application.type==="divulgador"){await ensurePromoterTierRoles(guild);await syncPromoterTierRole(guild,profile);}return profile;}
function promoterAnnouncementChannel(guild){const id=String(botSettings.promoterAnnouncementChannelId||botSettings.notificationChannelId||"");return id?guild.channels.cache.get(id)||null:null;}
function saveAccess() { saveJson(accessFile, roleAccess); }
function saveChannelAccess() { saveJson(channelAccessFile, channelAccess); }
function saveVerification() { saveJson(verificationFile, verificationSettings); }
function saveSellerState() { saveJson(sellerStateFile, sellerState); }
const privacyWizardSessions = new Map();
const PERMISSIONS = ["viewTickets","receiveTickets","replyTickets","assumeTickets","confirmPayments","refuseOrders","closeTickets","clockIn","manageStock","viewSales","manageSellers"];
const PERMISSION_LABELS = { viewTickets:"Ver tickets", receiveTickets:"Receber novos tickets", replyTickets:"Responder tickets", assumeTickets:"Assumir tickets", confirmPayments:"Confirmar pagamentos", refuseOrders:"Recusar pedidos", closeTickets:"Fechar tickets", clockIn:"Bater ponto/saída", manageStock:"Gerenciar estoque", viewSales:"Ver vendas e métricas", manageSellers:"Gerenciar vendedores" };
function can(member, permission) {
  if (isOwner(member?.id || member?.user?.id) || member?.permissions?.has(PermissionsBitField.Flags.Administrator)) return true;
  const roles = member?.roles?.cache;
  if (!roles) return false;
  return roles.some(role => roleAccess[role.id]?.[permission] === true);
}
function hasSellerPermission(member, permission) {
  if (can(member, permission)) return true;
  const roles=member?.roles?.cache;
  return Boolean(roles?.some(r => r.name === sellerRoleName && !Object.prototype.hasOwnProperty.call(roleAccess, r.id)));
}
function activeSellerId() { return sellerState.queue.find(id => sellerState.online[id]) || null; }
function addSellerStat(id, key) { sellerState.stats[id] = sellerState.stats[id] || { received:0, confirmed:0, refused:0, shifts:[] }; sellerState.stats[id][key] = (sellerState.stats[id][key] || 0) + 1; saveSellerState(); }
function sellerQueueText() { return sellerState.queue.filter(id => sellerState.online[id]).map((id,i)=>`${i+1}. <@${id}>`).join("\n") || "Ninguém está online no momento."; }
const couponsFile = dataPath("coupons.json");
let coupons = loadJson(couponsFile, {});
const pendingCoupons = new Map();
const pendingDownloadUploads = new Map();
function saveCoupons() { saveJson(couponsFile, coupons); }
function couponRedeemedCount(coupon) { const users=new Set([...(Array.isArray(coupon?.usedUsers)?coupon.usedUsers:[]),...(Array.isArray(coupon?.redeemedUsers)?coupon.redeemedUsers:[])]);return users.size||Number(coupon?.used||0); }
function couponUserUseCount(coupon,userId) { const uid=String(userId||"");const count=Number(coupon?.usageByUser?.[uid]);if(Number.isFinite(count)&&count>=0)return count;return (coupon?.usedUsers||[]).includes(uid)?1:0; }
function couponMinCents(coupon) { const cents=Number(coupon?.minPurchaseCents);return Number.isFinite(cents)&&cents>0?Math.floor(cents):0; }
function couponUsableForAmount(coupon,userId,amountCents) { return Boolean(coupon&&couponUserUseCount(coupon,userId)<Math.max(1,Number(coupon.usesPerUser)||1)&&Number(amountCents||0)>=couponMinCents(coupon)); }
function activeCoupon(code) {
  const coupon = coupons[String(code || "").trim().toUpperCase()];
  if (!coupon) return null;
  if (coupon.expiresAt && Date.now() >= new Date(coupon.expiresAt).getTime()) return null;
  if (couponRedeemedCount(coupon) >= Number(coupon.maxUses || 0)) return null;
  return coupon;
}
function couponForUser(code,userId) {
  const coupon=coupons[String(code||"").trim().toUpperCase()],uid=String(userId||"");
  if(!coupon||coupon.expiresAt&&Date.now()>=new Date(coupon.expiresAt).getTime())return null;
  const claimed=(coupon.redeemedUsers||[]).includes(uid);
  if(couponUserUseCount(coupon,uid)>=Math.max(1,Number(coupon.usesPerUser)||1))return null;
  return claimed||couponRedeemedCount(coupon)<Number(coupon.maxUses||0)?coupon:null;
}
const pixSettingsFile = dataPath("pix-settings.json");
let pixSettings = loadJson(pixSettingsFile, {
  key: (process.env.PIX_KEY || "").trim(),
  name: (process.env.PIX_NAME || "").trim(),
  city: (process.env.PIX_CITY || "").trim()
});
function pixReady(settings = pixSettings) {
  return Boolean(settings?.key && settings?.name && settings?.city && settings.key !== "SUA_CHAVE_PIX_AQUI" && settings.name !== "NOME DO RECEBEDOR");
}
const mercadoPagoAccessToken=String(process.env.MERCADOPAGO_ACCESS_TOKEN||"").trim();
async function createMercadoPagoPixOrder({orderId,amountCents,payerEmail,description}){
  if(!mercadoPagoAccessToken)throw new Error("MERCADOPAGO_ACCESS_TOKEN não está configurado no bot.");
  if(!Number.isSafeInteger(Number(amountCents))||Number(amountCents)<1)throw new Error("O total do pedido precisa ser maior que zero.");
  const amount=(Number(amountCents)/100).toFixed(2),email=String(payerEmail||"").trim().toLowerCase();
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))throw new Error("Informe um e-mail válido para gerar a cobrança Pix.");
  const response=await fetch("https://api.mercadopago.com/v1/orders",{method:"POST",headers:{Authorization:`Bearer ${mercadoPagoAccessToken}`,"Content-Type":"application/json",Accept:"application/json","X-Idempotency-Key":String(orderId)},body:JSON.stringify({type:"online",total_amount:amount,external_reference:String(orderId),processing_mode:"automatic",transactions:{payments:[{amount,payment_method:{id:"pix",type:"bank_transfer"}}]},payer:{email}}),signal:AbortSignal.timeout(25000)});
  const data=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(`Mercado Pago recusou a cobrança (HTTP ${response.status}): ${String(data.message||data.error||"erro sem detalhes").slice(0,180)}`);
  const payment=data.transactions?.payments?.[0]||{},method=payment.payment_method||{};
  if(!data.id||!method.qr_code||String(data.external_reference||"")!==String(orderId)||Math.round(Number(data.total_amount)*100)!==Number(amountCents))throw new Error("O Mercado Pago retornou dados de cobrança incompletos ou divergentes.");
  const qrImage=await QRCode.toBuffer(String(method.qr_code),{type:"png",width:600,margin:4,errorCorrectionLevel:"M"});
  return {id:String(data.id),paymentId:String(payment.id||""),status:String(data.status||payment.status||"pending"),qrCode:String(method.qr_code),qrBase64:qrImage.toString("base64"),ticketUrl:String(method.ticket_url||"")};
}
async function getMercadoPagoOrder(order){
  if(!mercadoPagoAccessToken||!order?.mpOrderId)return null;
  const response=await fetch(`https://api.mercadopago.com/v1/orders/${encodeURIComponent(order.mpOrderId)}`,{headers:{Authorization:`Bearer ${mercadoPagoAccessToken}`,Accept:"application/json"},signal:AbortSignal.timeout(15000)});
  const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(`Consulta Mercado Pago HTTP ${response.status}: ${String(data.message||data.error||"").slice(0,160)}`);return data;
}
const verifiedRoleName = (process.env.VERIFIED_ROLE_NAME || "Verificado").trim();
const adminRoleName = (process.env.ADMIN_ROLE_NAME || "💎・『𝐀𝐃𝐌』⚡").trim();
const ownerId = (process.env.OWNER_ID || "1563710569385558056").trim();
const adminPanelKey = (process.env.ADMIN_PANEL_KEY || "").trim();
const keyGeneratorApiBase=String(process.env.KEYGEN_API_URL||"https://frost-gerador-api.onrender.com").trim().replace(/\/+$/g,"");
const keyGeneratorPanelUrl=String(process.env.KEYGEN_PANEL_URL||"https://equip-generation-site.vercel.app").trim();
const keyGeneratorBackupToken=String(process.env.KEYGEN_BACKUP_TOKEN||"").trim();
const keyGeneratorUsername=String(process.env.KEYGEN_RESELLER_USERNAME||"").trim();
const keyGeneratorPassword=String(process.env.KEYGEN_RESELLER_PASSWORD||"");
const keyGeneratorApplicationId=String(process.env.KEYGEN_APPLICATION_ID||"").trim();
const keyGeneratorDefaultExpiryHours=Number(process.env.KEYGEN_DEFAULT_EXPIRY_HOURS||(Number(process.env.KEYGEN_DEFAULT_EXPIRY_DAYS||30)*24));
let keyGeneratorSession={token:"",expiresAt:0};
const freeKeyClaimLocks=new Set();
const ownerKeyCatalogWizard=new Map();
const automaticKeyGenerationTimers=new Map(),automaticKeyGenerationBusy=new Set();
let keyGeneratorBackupTimer=null,keyGeneratorBackupBusy=false;
async function keyGeneratorBackupRequest(path,options={}){
  if(!keyGeneratorBackupToken)throw new Error("KEYGEN_BACKUP_TOKEN ainda não foi configurado no .env do bot.");
  let response;try{response=await fetch(keyGeneratorApiBase+path,{...options,headers:{Authorization:"Bearer "+keyGeneratorBackupToken,...(options.body?{"Content-Type":"application/json"}:{}),...(options.headers||{})},signal:AbortSignal.timeout(30000)});}catch(error){throw new Error("Não consegui conectar ao backup do gerador: "+error.message);}
  const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(String(data.error||("API respondeu "+response.status)).slice(0,400));return data;
}
async function keyGeneratorBackupChannel(){
  const config=botSettings.keyGeneratorBackup||{};let guildId=String(config.guildId||""),channelId=String(config.channelId||"");
  if(guildId&&channelId){const guild=client.guilds.cache.get(guildId);if(guild){const channel=await guild.channels.fetch(channelId).catch(()=>null);if(channel?.type===ChannelType.GuildText)return channel;}}
  for(const guild of client.guilds.cache.values()){
    await guild.channels.fetch().catch(()=>null);
    const channel=guild.channels.cache.find(item=>item.type===ChannelType.GuildText&&String(item.topic||"")==="PHZINNN:KEYGEN-BACKUP:OWNER-ONLY");
    if(channel){botSettings.keyGeneratorBackup={...(botSettings.keyGeneratorBackup||{}),guildId:guild.id,channelId:channel.id};saveBotSettings();return channel;}
  }
  return null;
}
async function latestKeyGeneratorBackup(channel){
  const messages=await channel.messages.fetch({limit:100}).catch(()=>null);if(!messages)return null;
  const candidates=[...messages.values()].filter(message=>message.author?.id===client.user.id&&message.attachments.some(file=>file.name==="equip-generation-backup.enc.json")).sort((a,b)=>b.createdTimestamp-a.createdTimestamp);
  for(const message of candidates){const file=message.attachments.find(item=>item.name==="equip-generation-backup.enc.json");if(!file)continue;try{const response=await fetch(file.url,{signal:AbortSignal.timeout(20000)});if(!response.ok)continue;return {message,backup:await response.json()};}catch(error){console.warn("Falha ao ler uma cópia do canal privado:",error.message);}}
  return null;
}
async function restoreLatestKeyGeneratorBackup(channel,onlyIfEmpty=true){
  const state=await keyGeneratorBackupRequest("/backup/status");if(onlyIfEmpty&&!state.empty)return {restored:false,reason:"database-not-empty",counts:state.counts};
  const latest=await latestKeyGeneratorBackup(channel);if(!latest)return {restored:false,reason:"no-backup"};
  const result=await keyGeneratorBackupRequest("/backup/restore",{method:"POST",body:JSON.stringify({backup:latest.backup})});
  return {restored:true,createdAt:result.createdAt,counts:result.counts,messageId:latest.message.id};
}
async function createKeyGeneratorBackup(channel){
  const data=await keyGeneratorBackupRequest("/backup/export");if(!data.backup)throw new Error("A API não retornou um arquivo de backup.");
  const buffer=Buffer.from(JSON.stringify(data.backup),"utf8");if(buffer.length>9*1024*1024)throw new Error("O backup passou de 9 MB, acima do limite seguro para um anexo do Discord.");
  const createdAt=String(data.backup.createdAt||new Date().toISOString()),fileName="equip-generation-backup.enc.json";
  const payload={content:"🔐 **Backup criptografado do gerador**\nAtualizado: <t:"+Math.floor(Date.parse(createdAt)/1000)+":F>\nRegistros: "+Object.entries(data.counts||{}).map(([name,count])=>name+" "+count).join(" • ")+"\nA validade das keys é guardada pela data original de expiração.",attachments:[],files:[{attachment:buffer,name:fileName}],allowedMentions:{parse:[]}};
  const config=botSettings.keyGeneratorBackup;let message=null;
  if(config.lastBackupMessageId)message=await channel.messages.fetch(String(config.lastBackupMessageId)).catch(()=>null);
  if(!message){const latest=await latestKeyGeneratorBackup(channel);message=latest?.message||null;}
  if(message?.author?.id===client.user.id)await message.edit(payload);else message=await channel.send(payload);
  config.lastBackupAt=createdAt;config.lastBackupMessageId=message.id;config.lastError="";saveBotSettings();return {message,createdAt,counts:data.counts||{}};
}
async function runKeyGeneratorBackup({restoreWhenEmpty=true}={}){
  if(keyGeneratorBackupBusy)return {skipped:true};keyGeneratorBackupBusy=true;
  try{
    const channel=await keyGeneratorBackupChannel();if(!channel)throw new Error("O canal privado de backup não está configurado ou não está acessível.");
    let restored=null;if(restoreWhenEmpty)restored=await restoreLatestKeyGeneratorBackup(channel,true);
    const backup=await createKeyGeneratorBackup(channel);return {backup,restored};
  }catch(error){const config=botSettings.keyGeneratorBackup||{};config.lastError=String(error.message||error).slice(0,500);config.lastAttemptAt=new Date().toISOString();botSettings.keyGeneratorBackup=config;saveBotSettings();console.error("Backup privado do gerador falhou:",config.lastError);throw error;
  }finally{keyGeneratorBackupBusy=false;}
}
function startKeyGeneratorBackup(){if(keyGeneratorBackupTimer)clearInterval(keyGeneratorBackupTimer);if(!botSettings.keyGeneratorBackup?.channelId||!keyGeneratorBackupToken)return;runKeyGeneratorBackup().catch(()=>{});keyGeneratorBackupTimer=setInterval(()=>runKeyGeneratorBackup().catch(()=>{}),10*1000);}
function isOwner(userId) { return Boolean(ownerId && String(userId) === ownerId); }
function keyGeneratorReady(){return Boolean(keyGeneratorApiBase&&keyGeneratorUsername&&keyGeneratorPassword&&Number.isInteger(keyGeneratorDefaultExpiryHours)&&keyGeneratorDefaultExpiryHours>=1&&keyGeneratorDefaultExpiryHours<=87600);}
async function keyGeneratorLogin(force=false){
  if(!keyGeneratorReady())throw new Error("Configure KEYGEN_RESELLER_USERNAME, KEYGEN_RESELLER_PASSWORD e KEYGEN_DEFAULT_EXPIRY_HOURS no .env do bot.");
  if(!force&&keyGeneratorSession.token&&keyGeneratorSession.expiresAt>Date.now())return keyGeneratorSession.token;
  let response;try{response=await fetch(`${keyGeneratorApiBase}/auth/login`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({username:keyGeneratorUsername,password:keyGeneratorPassword}),signal:AbortSignal.timeout(15000)});}catch(error){throw new Error(`Não consegui conectar ao gerador de keys: ${error.message}`);}
  const data=await response.json().catch(()=>({}));if(!response.ok||typeof data.token!=="string"||!data.token)throw new Error(`Login no gerador de keys recusado (${response.status}): ${String(data.error||"resposta inválida").slice(0,300)}`);
  keyGeneratorSession={token:data.token,expiresAt:Date.now()+10*60*1000};return data.token;
}
async function requestGeneratedKey(expiresInHours, applicationId=keyGeneratorApplicationId, configuredProductId=""){
  const hours=Number(expiresInHours??keyGeneratorDefaultExpiryHours);if(!Number.isInteger(hours)||hours<1||hours>87600)throw new Error("Validade da key deve estar entre 1 e 87600 horas.");
  const appId=String(applicationId||"").trim();if(!appId)throw new Error("Configure KEYGEN_APPLICATION_ID com o package ID do APK, por exemplo com.rdzin.fakelag.");
  for(let attempt=0;attempt<2;attempt++){
    const token=await keyGeneratorLogin(attempt>0);let accountResponse;
    try{accountResponse=await fetch(`${keyGeneratorApiBase}/reseller/me`,{headers:{Authorization:`Bearer ${token}`},signal:AbortSignal.timeout(15000)});}catch(error){throw new Error(`Falha ao consultar os APKs e validades no gerador: ${error.message}`);}
    const account=await accountResponse.json().catch(()=>({}));if(accountResponse.status===401&&attempt===0){keyGeneratorSession={token:"",expiresAt:0};continue;}if(!accountResponse.ok)throw new Error(`Não consegui ler a configuração de APKs do gerador (${accountResponse.status}): ${String(account.error||"resposta inválida").slice(0,250)}`);
    const registeredApp=(Array.isArray(account.applications)?account.applications:[]).find(app=>app?.enabled!==false&&String(app?.applicationId||app?.application_id||"").toLowerCase()===appId.toLowerCase());
    if(!registeredApp)throw new Error(`O APK ${appId} não está cadastrado como disponível no painel do gerador. Cadastre o nome visual e este application_id no painel do dono.`);
    const keyProduct=(Array.isArray(account.keyProducts)?account.keyProducts:[]).find(product=>{if(product?.enabled===false)return false;if(configuredProductId&&String(product.id)!==String(configuredProductId))return false;if(product?.applicationId&&String(product.applicationId).toLowerCase()!==appId.toLowerCase())return false;const configuredHours=product?.unlimited?null:(product?.hours?Number(product.hours):(product?.days?Number(product.days)*24:null));return configuredHours===hours;});
    if(!keyProduct)throw new Error(`A API não tem uma validade ativa de ${formatKeyDuration(hours)}. Cadastre essa validade no painel do gerador antes de gerar a key.`);
    let response;
    try{response=await fetch(`${keyGeneratorApiBase}/reseller/keys`,{method:"POST",headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json"},body:JSON.stringify({productId:keyProduct.id,applicationId:registeredApp.applicationId||registeredApp.application_id}),signal:AbortSignal.timeout(20000)});}catch(error){throw new Error(`Falha ao pedir uma key ao gerador: ${error.message}`);}
    const data=await response.json().catch(()=>({}));if(response.status===401&&attempt===0){keyGeneratorSession={token:"",expiresAt:0};continue;}
    if(!response.ok||typeof data.key!=="string"||!data.key)throw new Error(`O gerador recusou a emissão (${response.status}): ${String(data.error||"resposta inválida").slice(0,300)}`);
    return {key:data.key,id:String(data.id||""),expiresAt:data.expiresAt||null,applicationId:appId,generatedAt:new Date().toISOString()};
  }
  throw new Error("A sessão com o gerador expirou. Tente confirmar o pedido novamente.");
}
async function requestFreeUniversalKey(durationValue, durationUnit, requesterId){
  const value=Number(durationValue),unit=String(durationUnit||""),multipliers={minutes:60000,hours:3600000,days:86400000};
  if(!Number.isInteger(value)||value<1||!multipliers[unit]||value*multipliers[unit]>3650*86400000)throw new Error("A validade da key grátis deve ser entre 1 minuto e 3650 dias.");
  let data;
  try{data=await keyGeneratorBackupRequest("/backup/keys/generate",{method:"POST",body:JSON.stringify({durationValue:value,durationUnit:unit,requesterId:String(requesterId||"")})});}
  catch(error){
    // Compatibilidade enquanto a API Render ainda estiver na versão antiga que recebe horas.
    if(unit!=="hours"||!/validade entre 1 e 87600 horas/i.test(String(error.message||"")))throw error;
    data=await keyGeneratorBackupRequest("/backup/keys/generate",{method:"POST",body:JSON.stringify({durationHours:value,requesterId:String(requesterId||"")})});
  }
  if(typeof data.key!=="string"||!data.key)throw new Error("A API não retornou a key grátis gerada.");
  return {key:data.key,id:String(data.id||""),expiresAt:data.expiresAt||null,applicationId:"*",universal:true,generatedAt:data.generatedAt||new Date().toISOString()};
}
function stopAutomaticKeyGeneration(guildId){const id=String(guildId||""),timer=automaticKeyGenerationTimers.get(id);if(timer)clearInterval(timer);automaticKeyGenerationTimers.delete(id);}
async function runAutomaticKeyGeneration(guildId){
  const id=String(guildId||""),config=botSettings.automaticKeyGeneration?.[id];if(!config?.active||automaticKeyGenerationBusy.has(id))return false;
  automaticKeyGenerationBusy.add(id);
  try{
    const guild=client.guilds.cache.get(id);if(!guild)throw new Error("Servidor do agendamento não está conectado ao bot.");
    const channel=await guild.channels.fetch(String(config.channelId||"")).catch(()=>null);if(!channel?.isTextBased()||channel.type===ChannelType.GuildCategory)throw new Error("O canal escolhido não existe ou não é um canal de texto.");
    const generated=await requestGeneratedKey(Number(config.expiresInHours)||keyGeneratorDefaultExpiryHours),expiry=generated.expiresAt?`<t:${Math.floor(new Date(generated.expiresAt).getTime()/1000)}:F>`:formatKeyDuration(Number(config.expiresInHours)||keyGeneratorDefaultExpiryHours);
    await channel.send({embeds:[new EmbedBuilder().setColor(0x9b59b6).setTitle("🔑 Key automática disponível").setDescription(`\`\`\`\n${generated.key}\n\`\`\`\n**Validade:** ${expiry}`).setFooter({text:"Key gerada automaticamente pelo bot"}).setTimestamp(new Date(generated.generatedAt||Date.now()))],allowedMentions:{parse:[]}});
    config.lastGeneratedAt=new Date().toISOString();config.lastError="";saveBotSettings();return true;
  }catch(error){
    console.error(`Geração automática de key pausada no servidor ${id}:`,error.message);config.active=false;config.lastError=String(error.message||error).slice(0,500);config.pausedAt=new Date().toISOString();saveBotSettings();stopAutomaticKeyGeneration(id);
    const guild=client.guilds.cache.get(id),channel=guild?await guild.channels.fetch(String(config.channelId||"")).catch(()=>null):null;if(channel?.isTextBased())await channel.send(`⏸️ A geração automática de keys foi pausada: ${config.lastError}`).catch(()=>{});return false;
  }finally{automaticKeyGenerationBusy.delete(id);}
}
function startAutomaticKeyGeneration(guildId){const id=String(guildId||""),config=botSettings.automaticKeyGeneration?.[id];if(!config?.channelId)throw new Error("Escolha o canal de texto onde as keys serão publicadas.");if(!keyGeneratorReady())throw new Error("Configure KEYGEN_RESELLER_USERNAME e KEYGEN_RESELLER_PASSWORD no .env antes de iniciar.");stopAutomaticKeyGeneration(id);config.active=true;config.intervalMs=25000;config.lastError="";config.startedAt=new Date().toISOString();saveBotSettings();const timer=setInterval(()=>{runAutomaticKeyGeneration(id).catch(error=>console.error("Falha no intervalo de geração automática de keys:",error.message));},25000);automaticKeyGenerationTimers.set(id,timer);runAutomaticKeyGeneration(id).catch(error=>console.error("Falha na primeira geração automática de key:",error.message));}
async function ensureGeneratedKeyLogChannel(guild){
  if(!guild)throw new Error("Não encontrei um servidor para criar o canal privado de keys.");if(!ownerId)throw new Error("Configure OWNER_ID no .env para limitar o canal de keys somente ao dono.");
  const everyone=guild.roles.everyone,botId=client.user.id,overwrites=[
    {id:everyone.id,deny:[PermissionsBitField.Flags.ViewChannel,PermissionsBitField.Flags.SendMessages,PermissionsBitField.Flags.CreatePublicThreads,PermissionsBitField.Flags.CreatePrivateThreads]},
    ...[...guild.roles.cache.values()].filter(role=>role.id!==everyone.id).map(role=>({id:role.id,deny:[PermissionsBitField.Flags.ViewChannel,PermissionsBitField.Flags.SendMessages,PermissionsBitField.Flags.CreatePublicThreads,PermissionsBitField.Flags.CreatePrivateThreads]})),
    {id:botId,allow:[PermissionsBitField.Flags.ViewChannel,PermissionsBitField.Flags.ReadMessageHistory,PermissionsBitField.Flags.SendMessages,PermissionsBitField.Flags.EmbedLinks,PermissionsBitField.Flags.ManageChannels]},
    {id:ownerId,allow:[PermissionsBitField.Flags.ViewChannel,PermissionsBitField.Flags.ReadMessageHistory,PermissionsBitField.Flags.SendMessages,PermissionsBitField.Flags.EmbedLinks]}
  ];
  botSettings.keyDeliveryLogChannels=botSettings.keyDeliveryLogChannels||{};let channelId=String(botSettings.keyDeliveryLogChannels[guild.id]||""),channel=channelId?await guild.channels.fetch(channelId).catch(()=>null):null;
  channel=channel?.type===ChannelType.GuildText?channel:guild.channels.cache.find(item=>item.type===ChannelType.GuildText&&String(item.topic||"")==="PHZINNN:GENERATED-KEYS:OWNER-ONLY")||null;
  if(!channel)channel=await guild.channels.create({name:"🔐・keys-geradas",type:ChannelType.GuildText,topic:"PHZINNN:GENERATED-KEYS:OWNER-ONLY",permissionOverwrites:overwrites,reason:"Canal privado para registrar keys geradas em pedidos pagos"});
  else{await channel.permissionOverwrites.set(overwrites,"Restringir o registro de keys ao dono e ao bot");if(channel.topic!=="PHZINNN:GENERATED-KEYS:OWNER-ONLY")await channel.setTopic("PHZINNN:GENERATED-KEYS:OWNER-ONLY");}
  botSettings.keyDeliveryLogChannels[guild.id]=channel.id;saveBotSettings();return channel;
}
function formatKeyDuration(hours){const value=Number(hours)||0;if(value%24===0)return `${value/24} dia(s)`;return `${value} hora(s)`;}
function freeKeyDuration(panel){const unit=["minutes","hours","days"].includes(String(panel?.durationUnit||""))?String(panel.durationUnit):"hours",value=Number(panel?.durationValue??panel?.expiresInHours)||0,labels={minutes:"minuto(s)",hours:"hora(s)",days:"dia(s)"};return {value,unit,label:`${value} ${labels[unit]}`};}
function freeKeyPanelPayload(panel){const remaining=Math.max(0,Number(panel.remaining)||0),total=Math.max(0,Number(panel.total)||0),duration=freeKeyDuration(panel),limit=panel.onePerPerson===false?"Sem limite por pessoa; até esgotar a campanha.":"Uma key por pessoa nesta publicação.";return {embeds:[new EmbedBuilder().setColor(remaining?0x9b59b6:0x747f8d).setTitle("🔑 Resgate de key grátis").setDescription(`Clique no botão para receber uma key por mensagem privada.\n\n**Validade:** ${duration.label} após a primeira ativação\n**Compatibilidade:** todos os APKs cadastrados\n**Disponíveis:** ${remaining} de ${total}\n**Limite:** ${limit}`).setFooter({text:"As keys são enviadas em privado; não compartilhe sua key."})],components:[new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId("free-key-claim").setLabel(remaining?"🎁 Resgatar key grátis":"Keys esgotadas").setStyle(remaining?ButtonStyle.Success:ButtonStyle.Secondary).setDisabled(!remaining))]};}
async function refreshFreeKeyPanel(guildId){const panel=botSettings.freeKeyPanels?.[String(guildId||"")];if(!panel?.channelId||!panel?.messageId)return false;const guild=client.guilds.cache.get(String(guildId)),channel=guild?await guild.channels.fetch(String(panel.channelId)).catch(()=>null):null,message=channel?.isTextBased()?await channel.messages.fetch(String(panel.messageId)).catch(()=>null):null;if(!message)return false;await message.edit(freeKeyPanelPayload(panel)).catch(error=>console.warn("Não consegui atualizar o painel de keys grátis:",error.message));return true;}
async function ensureOrderGeneratedKeys(order,items,guild){
  const keyItems=items.filter(item=>productById(item.productId)?.keyDelivery===true);if(!keyItems.length)return [];
  const logChannel=await ensureGeneratedKeyLogChannel(guild);
  for(const item of keyItems){const product=productById(item.productId),quantity=Math.max(1,Number(item.quantity||1));item.generatedKeys=Array.isArray(item.generatedKeys)?item.generatedKeys:[];const expiry=Number(product.keyExpiryHours)||keyGeneratorDefaultExpiryHours,applicationId=String(product.keyApplicationId||keyGeneratorApplicationId||"").trim();
    if(!applicationId)throw new Error(`Configure o application_id do APK no comando /configurar-produto-key para ${product.name}.`);
    while(item.generatedKeys.length<quantity){const generated=await requestGeneratedKey(expiry,applicationId,product.keyGeneratorProductId||"");item.generatedKeys.push(generated);order.keyGenerationUpdatedAt=new Date().toISOString();saveJson(ordersFile,orders);}
    item.keyOwnerLogMessageIds=Array.isArray(item.keyOwnerLogMessageIds)?item.keyOwnerLogMessageIds:[];
    while(item.keyOwnerLogMessageIds.length<item.generatedKeys.length){const index=item.keyOwnerLogMessageIds.length,generated=item.generatedKeys[index],embed=new EmbedBuilder().setColor(0x9b59b6).setTitle("🔑 Key gerada para pedido pago").setDescription(`**Pedido:** \`${order.id}\`\n**Produto:** ${product.name}\n**Comprador:** ${order.buyerName||order.accountUsername||`<@${order.userId}>`}\n**Key:**\n\`\`\`\n${generated.key}\n\`\`\``).addFields({name:"Validade",value:generated.expiresAt?`<t:${Math.floor(new Date(generated.expiresAt).getTime()/1000)}:F>`:`${expiry} horas`}).setTimestamp(new Date(generated.generatedAt||Date.now()));
      const sent=await logChannel.send({embeds:[embed],allowedMentions:{parse:[]}});item.keyOwnerLogMessageIds.push(sent.id);saveJson(ordersFile,orders);
    }
  }
  return keyItems;
}
function freeProductAdminIds(guildId) {
  if (!guildId) return [];
  botSettings.freeProductAdmins = botSettings.freeProductAdmins || {};
  const ids = botSettings.freeProductAdmins[String(guildId)];
  return Array.isArray(ids) ? ids.map(String) : [];
}
function canClaimFreeProduct(userId, guildId) { return isOwner(userId) || freeProductAdminIds(guildId).includes(String(userId)); }
function secureStringEqual(a, b) {
  const left = Buffer.from(String(a || ""), "utf8");
  const right = Buffer.from(String(b || ""), "utf8");
  return left.length === right.length && left.length > 0 && crypto.timingSafeEqual(left, right);
}

function emvField(id, value) {
  const s = String(value);
  return id + String(Buffer.byteLength(s, "utf8")).padStart(2, "0") + s;
}
function crc16ccitt(input) {
  let crc = 0xFFFF;
  for (const byte of Buffer.from(input, "utf8")) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) : (crc << 1);
    crc &= 0xFFFF;
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}
function makePixPayload(amount, txid, settings = pixSettings) {
  const merchant = emvField("00", "BR.GOV.BCB.PIX") + emvField("01", settings.key);
  const additional = emvField("05", String(txid).replace(/[^A-Za-z0-9]/g, "").slice(0, 25) || "***");
  // Tag 01 = Point of Initiation Method; 11 indica QR Pix estático.
  let payload = emvField("00", "01") + emvField("01", "11") + emvField("26", merchant) +
    emvField("52", "0000") + emvField("53", "986") +
    emvField("54", Number(amount).toFixed(2)) + emvField("58", "BR") +
    emvField("59", settings.name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").slice(0, 25)) +
    emvField("60", settings.city.normalize("NFD").replace(/[\u0300-\u036f]/g, "").slice(0, 15)) +
    emvField("62", additional) + "6304";
  return payload + crc16ccitt(payload);
}

const storesFile = dataPath("stores.json");
let stores = loadJson(storesFile, [{ id: "principal", name: "Loja Principal", active: true, bannerUrl: "" }]);
function saveStores(storeIds = null) { saveJson(storesFile, stores); scheduleStorePanelRefresh(storeIds); }
const productsFile = dataPath("products.json");
const missingStoreFilesAtStartup=new Set(["products.json","stores.json"].filter(name=>!fs.existsSync(dataPath(name))));
let storeRecoveryBlocked=missingStoreFilesAtStartup.size>0;
const ordersFile = dataPath("orders.json");
const pollsFile = dataPath("polls.json");
let polls = loadJson(pollsFile, {});
if (!polls || Array.isArray(polls) || typeof polls !== "object") polls = {};
function savePolls() { saveJson(pollsFile, polls); }
function pollMessagePayload(poll) {
  const support = Array.isArray(poll.support) ? poll.support.length : 0;
  const oppose = Array.isArray(poll.oppose) ? poll.oppose.length : 0;
  return {
    embeds: [new EmbedBuilder().setTitle("📊 Enquete").setDescription(`**${String(poll.question || "").slice(0, 4000)}**\n\n👍 **Apoiar:** ${support}\n👎 **Não apoiar:** ${oppose}`).setColor(0x5865f2).setFooter({ text: `Enquete de ${poll.createdByName || "equipe"} • Clique em um botão para votar` })],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`poll-vote:support:${poll.id}`).setLabel(`Apoiar • ${support}`).setEmoji("👍").setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`poll-vote:oppose:${poll.id}`).setLabel(`Não apoiar • ${oppose}`).setEmoji("👎").setStyle(ButtonStyle.Danger)
    )],
    allowedMentions: { parse: [] }
  };
}
const webAccountsFile = dataPath("web-accounts.json");
let webAccounts = loadJson(webAccountsFile, []);
const ownerLogsFile = dataPath("owner-logs.json");
let ownerLogs = loadJson(ownerLogsFile, []);
const stockMovementsFile = dataPath("stock-movements.json");
let stockMovements = loadJson(stockMovementsFile, []);
function addStockMovement(interaction, product, type, quantity, before, after) {
  stockMovements.unshift({ at: new Date().toISOString(), userId: interaction.user.id, productId: product.id, productName: product.name, type, quantity, before, after });
  stockMovements = stockMovements.slice(0, 500);
  saveJson(stockMovementsFile, stockMovements);
  if (Number(after) > Number(before)) notifyStockWaitlist(product).catch(error => console.warn("Não consegui avisar a lista de estoque:", error.message));
}
function addOwnerLog(interaction, action, details) {
  const entry = { at: new Date().toISOString(), userId: interaction.user.id, userTag: interaction.user.tag, action, details: String(details || "").slice(0, 500), guildId: interaction.guildId || null };
  ownerLogs.unshift(entry);
  ownerLogs = ownerLogs.slice(0, 1000);
  saveJson(ownerLogsFile, ownerLogs);
  if (interaction.guild) sendGuildLog(interaction.guild, "admin", `🧾 ${action}`, `**Responsável:** <@${interaction.user.id}> (${interaction.user.tag})\n**Detalhes:** ${entry.details}\n**ID:** \`${interaction.user.id}\``, 0x5865F2);
}

const defaults = [];
function loadJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; }
}
function saveJson(file, data) {
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(data, null, 2), "utf8");
  fs.renameSync(temp, file);
}
let products = loadJson(productsFile, defaults);
function saveProducts(storeIds = null) { saveJson(productsFile, products); scheduleStorePanelRefresh(storeIds); }
const DEFAULT_KEY_PRODUCT_PRESETS=[{name:"Key de 1 hora",hours:1},{name:"Key de 10 horas",hours:10},{name:"Key de 1 dia",hours:24},{name:"Key de 5 dias",hours:120},{name:"Key de 15 dias",hours:360},{name:"Key de 30 dias",hours:720}];
function addDefaultKeyProducts(storeId="principal"){
  const id=String(storeId||"principal"),added=[],existing=[];
  for(const preset of DEFAULT_KEY_PRODUCT_PRESETS){let product=products.find(item=>String(item.storeId||"principal")===id&&item.keyDelivery===true&&Number(item.keyExpiryHours)===preset.hours);if(product){product.name=preset.name;existing.push(product);continue;}product={id:`${Date.now()}-${crypto.randomBytes(3).toString("hex")}`,name:preset.name,description:`Key gerada automaticamente com validade de ${formatKeyDuration(preset.hours)} após a confirmação do pagamento.`,category:"Keys",cents:0,link:"",stock:null,storeId:id,active:true,serviceStatus:"on",keyDelivery:true,keyExpiryHours:preset.hours,keyPriceConfigured:false};products.push(product);added.push(product);}
  saveProducts(id);return {added,existing};
}
// Migração: produtos antigos passam a pertencer à Loja Principal.
let migratedProducts = false;
for (const product of products) { if (!product.storeId) { product.storeId = "principal"; migratedProducts = true; } }
if (migratedProducts) saveJson(productsFile, products);
function productServiceStatus(product) {
  const status=String(product?.serviceStatus||"").toLowerCase();
  if(product?.keyDelivery===true&&product?.keyPriceConfigured===false)return "off";
  if(status==="maintenance")return "maintenance";
  if(status==="testing"||status==="test")return "testing";
  if(status==="off"||product?.active===false)return "off";
  return "on";
}
function productServiceStatusLabel(product) { return ({on:"🟢 ON • PODE USAR",off:"🔴 OFF",maintenance:"🔴 EM MANUTENÇÃO",testing:"🟡 EM TESTE"})[productServiceStatus(product)]; }
function isAccountProduct(product) { return product?.accountDelivery === true; }
function availableAccountCount(product) { return Array.isArray(product?.accountInventory) ? product.accountInventory.length : 0; }
function storeStatusSummary(storeId) {
  const groups={on:[],off:[],maintenance:[],testing:[]};
  const storeProducts=products.filter(product=>product.storeId===storeId);
  for(const product of storeProducts)groups[productServiceStatus(product)].push(String(product.name||"Produto").replace(/\s+/g," ").trim());
  const lines=[];
  for(const [key,label] of [["on","🟢 ON • PODE USAR"],["off","🔴 OFF"],["maintenance","🔴 EM MANUTENÇÃO"],["testing","🟡 EM TESTE"]]){
    if(!groups[key].length)continue;
    let names=groups[key].join(" • ");if(names.length>320)names=names.slice(0,317).trimEnd()+"…";
    lines.push(`${label}: ${names}`);
  }
  return lines.length?`**📡 STATUS DOS APPS**\n${lines.join("\n")}`:"";
}
function productsForStore(storeId) { return products.filter(p => p.storeId === storeId && p.active !== false); }
function storeById(storeId) { return stores.find(st => st.id === storeId); }
let orders = loadJson(ordersFile, {});
// PHZINNN v3.0: carrinhos, fidelidade, avaliações, comissões, metas e notificações.
const v3File = dataPath("v3-data.json");
let v3Data = loadJson(v3File, { carts: {}, cartCoupons:{}, pendingCoupons:{}, cartPanelMessages:{}, cartLifecycle:{}, stockAlerts:{}, loyalty: {}, reviews: [], commissionPercent: 5, goals: {}, notifications: {}, orderExpiryHours: 24, favorites: {}, referrals: {}, referralRewards: {}, expenses: [], lowStockAlerted: {}, lastBackupAt: null, schemaVersion: 3, revenueResetAt: null, excludedRevenueProductIds: [] });
for (const [key, fallback] of Object.entries({ favorites:{}, referrals:{}, referralRewards:{}, expenses:[], lowStockAlerted:{}, sellerCommissionPercent:{}, competitorProducts:[], cartCoupons:{}, pendingCoupons:{}, cartPanelMessages:{}, cartLifecycle:{}, stockAlerts:{}, revenueResetAt:null, excludedRevenueProductIds:[], schemaVersion:3 })) if (v3Data[key] === undefined) v3Data[key] = fallback;
function saveV3() { saveJson(v3File, v3Data); }
function pendingCouponCode(userId) { return String(v3Data.pendingCoupons?.[String(userId)]||pendingCoupons.get(String(userId))||""); }
function setPendingCouponCode(userId,code) { v3Data.pendingCoupons=v3Data.pendingCoupons||{};v3Data.pendingCoupons[String(userId)]=String(code);pendingCoupons.set(String(userId),String(code));saveV3(); }
function clearPendingCouponCode(userId) { delete v3Data.pendingCoupons?.[String(userId)];pendingCoupons.delete(String(userId));saveV3(); }
async function sendReviewPrompt(guildId, userId, details = {}) {
  try {
    if (!guildId || !userId) return false;
    v3Data.reviewRequests = v3Data.reviewRequests || {};
    const reviewId = String(details.reviewId || `${details.type || "atendimento"}-${Date.now()}-${userId}`).slice(0, 80);
    if (v3Data.reviewRequests[reviewId] || v3Data.reviews.some(r => r.reviewId === reviewId || (details.orderId && r.orderId === details.orderId))) return false;
    v3Data.reviewRequests[reviewId] = {
      reviewId, guildId, userId, type: details.type || "atendimento",
      orderId: details.orderId || null, sellerId: details.sellerId || null,
      createdAt: new Date().toISOString(), status: "pending"
    };
    saveV3();
    const user = await client.users.fetch(userId);
    const buttons = [1,2,3,4,5].map(n => new ButtonBuilder()
      .setCustomId(`review-rate:${reviewId}:${n}`)
      .setLabel("⭐".repeat(n))
      .setStyle(n >= 4 ? ButtonStyle.Success : n === 3 ? ButtonStyle.Primary : ButtonStyle.Secondary));
    await user.send({
      embeds: [new EmbedBuilder().setTitle("⭐ Como foi sua experiência?")
        .setDescription(`Seu ${details.type === "compra" ? "pedido foi concluído" : "atendimento foi encerrado"} na **PHZINNN**. Escolha uma nota de 1 a 5 estrelas. Depois você poderá deixar um comentário.\n\n${details.orderId ? `Pedido: \`${details.orderId}\`` : "Sua opinião ajuda a melhorar nosso atendimento!"}`)
        .setColor(0xF1C40F)],
      components: [new ActionRowBuilder().addComponents(buttons)]
    });
    return true;
  } catch (error) {
    console.warn("Não consegui enviar o convite de avaliação por DM:", error.message);
    return false;
  }
}
async function publishReview(review) {
  try {
    const ids = botSettings.feedbackChannelIds || {};
    const channelId = ids[review.guildId] || botSettings.feedbackChannelId || "";
    if (!channelId) return false;
    const channel = await client.channels.fetch(channelId).catch(() => null);
    if (!channel?.isTextBased() || typeof channel.send !== "function") return false;
    const stars = "⭐".repeat(Math.max(1, Math.min(5, Number(review.rating || 0))));
    const embed = new EmbedBuilder().setTitle("⭐ Novo feedback • PHZINNN")
      .setColor(0xF1C40F)
      .addFields(
        { name: "Cliente", value: `<@${review.userId}>`, inline: true },
        { name: "Avaliação", value: `${stars} (${review.rating}/5)`, inline: true },
        { name: "Tipo", value: review.type === "compra" ? "Compra" : "Suporte", inline: true }
      )
      .setTimestamp(new Date(review.createdAt || Date.now()));
    if (review.orderId) embed.addFields({ name: "Pedido", value: `\`${review.orderId}\`` });
    if (review.comment) embed.addFields({ name: "Comentário", value: String(review.comment).slice(0, 1024) });
    await channel.send({ embeds: [embed], allowedMentions: { users: [] } });
    return true;
  } catch (error) {
    console.warn("Não consegui publicar feedback no canal configurado:", error.message);
    return false;
  }
}
async function recordReview(request, reviewId, rating, comment = "") {
  const review = { reviewId, orderId: request.orderId, userId: request.userId, guildId: request.guildId, type: request.type, sellerId: request.sellerId, rating, comment, createdAt: new Date().toISOString() };
  v3Data.reviews.unshift(review); v3Data.reviews = v3Data.reviews.slice(0, 2000);
  request.status = "completed"; request.completedAt = review.createdAt; saveV3();
  return { review, posted: await publishReview(review) };
}
function cartFor(userId) { v3Data.carts[userId] = Array.isArray(v3Data.carts[userId]) ? v3Data.carts[userId] : []; return v3Data.carts[userId]; }
function cartTotal(cart) { return cart.reduce((sum, item) => sum + Number(productById(item.productId)?.cents || 0) * Number(item.quantity || 1), 0); }
async function notifyStockWaitlist(product) {
  const waiting = v3Data.stockAlerts?.[product.id];
  if (!Array.isArray(waiting) || !waiting.length || availableStock(product) <= 0) return;
  const retry=[];
  for (const userId of waiting) {
    try { const user=await client.users.fetch(String(userId)); await user.send(`🔔 **${product.name}** voltou ao estoque! Acesse o servidor e use /loja para comprar.`); }
    catch(error) { retry.push(userId);console.warn(`Não consegui avisar ${userId} sobre o estoque de ${product.name}:`,error.message); }
  }
  if(retry.length)v3Data.stockAlerts[product.id]=retry;else delete v3Data.stockAlerts[product.id];saveV3();
}
function cartCouponDetails(userId, subtotal,guildId=null) {
  const code=String(v3Data.cartCoupons?.[userId]||"");let coupon=couponForUser(code,userId);
  if(code&&!coupon){delete v3Data.cartCoupons[userId];saveV3();}
  const minimumNotMet=Boolean(coupon&&subtotal<couponMinCents(coupon));
  const details=purchaseDiscountDetails(userId,subtotal,coupon,!minimumNotMet,guildId);
  return {...details,coupon,discount:details.discountCents,total:Math.max(0,subtotal-details.discountCents),minimumNotMet};
}
function cartChannelFor(guild,userId) { return guild?.channels?.cache?.find(channel=>channel.type===ChannelType.GuildText&&channel.topic===`MSA:cart:${userId}`)||null; }
async function ensureCartChannel(guild,user) {
  const activeSale=guild.channels.cache.find(channel=>channel.type===ChannelType.GuildText&&channel.topic===`MSA:sale:${user.id}`);
  if(activeSale)throw new Error(`Você já tem um pedido em andamento neste canal: ${activeSale}`);
  const existing=cartChannelFor(guild,user.id);if(existing){if(v3Data.cartLifecycle?.[existing.id]?.closedAt)throw new Error("Seu carrinho foi fechado por inatividade. Volte à loja para abrir outro.");return existing;}
  const perms=[{id:guild.roles.everyone.id,deny:[PermissionsBitField.Flags.ViewChannel]},{id:user.id,allow:[PermissionsBitField.Flags.ViewChannel,PermissionsBitField.Flags.ReadMessageHistory]}];
  const allowedRoles=guild.roles.cache.filter(role=>roleAccess[role.id]?.receiveTickets===true||roleAccess[role.id]?.viewTickets===true||roleAccess[role.id]?.replyTickets===true||role.name===sellerRoleName);
  for(const role of allowedRoles.values()){const legacy=role.name===sellerRoleName&&!Object.prototype.hasOwnProperty.call(roleAccess,role.id);const allow=[PermissionsBitField.Flags.ViewChannel,PermissionsBitField.Flags.ReadMessageHistory];if(roleAccess[role.id]?.replyTickets||legacy)allow.push(PermissionsBitField.Flags.SendMessages);perms.push({id:role.id,allow});}
  const parentId=botSettings.ticketCategoryId||categoryId;
  return guild.channels.create({name:`🛒-carrinho-${safeName(user.username)}`,type:ChannelType.GuildText,topic:`MSA:cart:${user.id}`,parent:parentId&&guild.channels.cache.get(parentId)?.type===ChannelType.GuildCategory?parentId:undefined,permissionOverwrites:perms});
}
function cartPanelPayload(guild,user,cart) {
  const subtotal=cartTotal(cart),{coupon,appliedCoupon,loyalty,loyaltyDiscountCents,discount,total,minimumNotMet,appliedLoyalty}=cartCouponDetails(user.id,subtotal,guild.id);
  const items=cart.map(item=>{const product=productById(item.productId);return product?`• **${item.quantity}x ${product.name}** — ${money(product.cents*item.quantity)}`:null;}).filter(Boolean);
  const embed=new EmbedBuilder().setTitle(`🛒 Carrinho de compras do ${user.globalName||user.username}`)
    .setDescription(`## Olá, <@${user.id}>!\nSeja bem-vindo ao seu carrinho de compras.\n\n### 📦 Produtos no carrinho\n${items.join("\n")||"Seu carrinho está vazio. Selecione um produto na loja para adicioná-lo."}`)
    .addFields(
      {name:"💵 Subtotal",value:money(subtotal),inline:true},
      {name:"🏆 Desconto do nível",value:loyalty.percent?`${loyalty.tier?.emoji||"🏅"} ${loyalty.tier?.name||"Cliente"} • **-${loyalty.percent}%**${appliedLoyalty?`\n-${money(loyaltyDiscountCents)}`:""}`:"Sem desconto por nível",inline:true},
      {name:"🏷️ Cupom de desconto",value:coupon?(minimumNotMet?`⚠️ Compra mínima: **${money(couponMinCents(coupon))}**`:appliedCoupon?`✅ ${coupon.code} • **-${coupon.percent}%**\n-${money(discount)}`:"Nível atual oferece desconto maior; não acumulado") :"Sem cupom aplicado",inline:true},
      {name:"🛒 Valor total",value:`**${money(total)}**`,inline:true}
    ).setColor(0xd5a632).setFooter({text:"🌕 LOJINHA • © Todos os direitos reservados"});
  const components=[new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("cart-pay").setLabel("💠 Pagar com Pix").setStyle(ButtonStyle.Success).setDisabled(!cart.length),
    new ButtonBuilder().setCustomId("cart-coupon").setLabel("💸 Inserir cupom").setStyle(ButtonStyle.Secondary).setDisabled(!cart.length),
    new ButtonBuilder().setCustomId("cart-cancel").setLabel("Cancelar pedido").setStyle(ButtonStyle.Danger).setDisabled(!cart.length)
  )];
  const removeOptions=cart.slice(0,25).map(item=>{const product=productById(item.productId);return product?{label:`${product.name} × ${item.quantity}`.slice(0,100),value:product.id}:null;}).filter(Boolean);
  if(removeOptions.length)components.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId("cart-edit-product").setPlaceholder("📦 Alterar quantidade ou remover produto").addOptions(removeOptions)));
  return {content:`<@${user.id}>`,embeds:[embed],components,allowedMentions:{users:[user.id]}};
}
async function updateCartChannel(guild,user,channel=cartChannelFor(guild,user.id)) {
  if(!channel)return null;
  const cart=cartFor(user.id),payload=cartPanelPayload(guild,user,cart),known=v3Data.cartPanelMessages?.[user.id];
  v3Data.cartLifecycle=v3Data.cartLifecycle||{};
  const lifecycle=v3Data.cartLifecycle[channel.id]||{};
  if(cart.length){if(!lifecycle.startedAt||lifecycle.closedAt)v3Data.cartLifecycle[channel.id]={startedAt:Date.now(),remindersSent:0};else v3Data.cartLifecycle[channel.id]=lifecycle;}
  else v3Data.cartLifecycle[channel.id]={startedAt:null,remindersSent:0};
  let message=known?.channelId===channel.id?await channel.messages.fetch(String(known.messageId)).catch(()=>null):null;
  if(!message){const recent=await channel.messages.fetch({limit:25}).catch(()=>null);message=recent?.find(candidate=>candidate.author?.id===client.user.id&&candidate.embeds?.some(embed=>String(embed.title||"").startsWith("🛒 Carrinho de compras do ")))||null;}
  if(message)await message.edit(payload);else message=await channel.send(payload);
  v3Data.cartLifecycle[channel.id].messageId=message.id;
  v3Data.cartPanelMessages[user.id]={guildId:guild.id,channelId:channel.id,messageId:message.id};saveV3();return message;
}
const cartReminderIntervalMs=10*60*1000,cartAutoCloseMs=60*60*1000,cartReminderLimit=3;
let cartReminderSweepBusy=false;
async function processOpenCartTimers(){
  if(cartReminderSweepBusy)return;cartReminderSweepBusy=true;
  try{
    const now=Date.now();v3Data.cartLifecycle=v3Data.cartLifecycle||{};
    for(const guild of client.guilds.cache.values()){
      const channels=[...guild.channels.cache.values()].filter(channel=>channel.type===ChannelType.GuildText&&String(channel.topic||"").startsWith("MSA:cart:"));
      for(const channel of channels){
        const userId=String(channel.topic||"").slice("MSA:cart:".length);if(!/^\d{17,20}$/.test(userId))continue;
        const cart=cartFor(userId);
        const lifecycle=v3Data.cartLifecycle[channel.id]||{startedAt:Number(channel.createdTimestamp)||now,remindersSent:0};
        if(lifecycle.closedAt)continue;
        const startedAt=Number(lifecycle.startedAt)||Number(channel.createdTimestamp)||now,elapsed=now-startedAt;
        if(elapsed>=cartAutoCloseMs){
          lifecycle.startedAt=startedAt;lifecycle.closedAt=new Date(now).toISOString();v3Data.cartLifecycle[channel.id]=lifecycle;
          const panelRef=v3Data.cartPanelMessages?.[userId];
          v3Data.carts[userId]=[];delete v3Data.cartCoupons[userId];delete v3Data.cartPanelMessages[userId];saveV3();
          const closeText=`⏰ <@${userId}> seu carrinho foi fechado automaticamente após 1 hora. Se ainda quiser comprar, volte à loja e adicione os produtos novamente.`;
          const panelMessage=panelRef?.channelId===channel.id?await channel.messages.fetch(String(panelRef.messageId)).catch(()=>null):null;
          if(panelMessage)await panelMessage.edit({content:closeText,embeds:[],components:[],allowedMentions:{users:[userId]}}).catch(()=>{});
          else await channel.send({content:closeText,allowedMentions:{users:[userId]}}).catch(()=>{});
          let dmSent=false;try{const buyer=await client.users.fetch(userId);await buyer.send(`⏰ Seu carrinho no servidor **${guild.name}** foi fechado após ficar aberto por 1 hora. Você pode voltar à loja e montar um novo carrinho.`);dmSent=true;}catch(error){console.warn(`Não consegui avisar o comprador ${userId} no fechamento do carrinho:`,error.message);}
          sendGuildLog(guild,"tickets","⌛ Carrinho fechado por inatividade",`Comprador: <@${userId}>\nCanal: #${channel.name}\nDM enviada: ${dmSent?"sim":"não"}`,0xFEE75C).catch(()=>{});
          setTimeout(()=>channel.delete("Carrinho fechado automaticamente após uma hora").catch(error=>console.warn(`Não consegui excluir o carrinho #${channel.name}:`,error.message)),5000);
          continue;
        }
        if(!cart.length)continue;
        const due=Math.min(cartReminderLimit,Math.floor(elapsed/cartReminderIntervalMs)),sent=Math.max(0,Number(lifecycle.remindersSent)||0);
        if(due>sent){
          lifecycle.startedAt=startedAt;lifecycle.remindersSent=due;v3Data.cartLifecycle[channel.id]=lifecycle;saveV3();
          await channel.send({content:`⏰ <@${userId}> seu carrinho ainda está aberto. Quando quiser, finalize a compra pelos botões do carrinho. Lembrete ${due}/${cartReminderLimit}.`,allowedMentions:{users:[userId]}}).catch(error=>console.warn(`Não consegui enviar lembrete do carrinho #${channel.name}:`,error.message));
        }
      }
    }
  }finally{cartReminderSweepBusy=false;}
}
const ticketAutoCloseAfterMs=24*60*60*1000,ticketAutoCloseLocks=new Set();
let ticketAutoCloseSweepBusy=false;
async function processOpenTicketTimers(){
  if(ticketAutoCloseSweepBusy)return;ticketAutoCloseSweepBusy=true;
  try{
    const now=Date.now();
    for(const guild of client.guilds.cache.values()){
      const channels=[...guild.channels.cache.values()].filter(channel=>channel.type===ChannelType.GuildText&&String(channel.topic||"").startsWith("MSA:")&&!String(channel.topic||"").startsWith("MSA:cart:"));
      for(const channel of channels){
        if(ticketAutoCloseLocks.has(channel.id)||now-Number(channel.createdTimestamp||now)<ticketAutoCloseAfterMs)continue;
        ticketAutoCloseLocks.add(channel.id);
        try{
          const topic=String(channel.topic||""),ownerId=topic.split(":").pop(),linkedOrder=Object.values(orders).find(order=>order&&String(order.channelId)===channel.id&&!order.confirmed&&!order.cancelled);
          if(linkedOrder){linkedOrder.cancelled=true;linkedOrder.cancelledAt=new Date().toISOString();linkedOrder.cancelReason="Ticket fechado automaticamente após 24 horas";saveJson(ordersFile,orders);stopSaleQueueReminder(linkedOrder.id);}
          const closeNotice=`⏰ Este ticket foi fechado automaticamente após 24 horas. ${linkedOrder?"O pedido pendente foi cancelado e a reserva de estoque liberada.":"Se ainda precisar de ajuda, abra um novo ticket."}`;
          await channel.send({content:`${/^\d{17,20}$/.test(ownerId)?`<@${ownerId}> `:""}${closeNotice}`,allowedMentions:{users:/^\d{17,20}$/.test(ownerId)?[ownerId]:[]}}).catch(error=>console.warn(`Não consegui avisar no ticket #${channel.name}:`,error.message));
          let transcript=null;try{transcript=await saveTicketTranscript(channel,"Fechamento automático após 24 horas");}catch(error){console.warn(`Não consegui transcrever o ticket #${channel.name}:`,error.message);}
          sendGuildLog(guild,"tickets","⏰ Ticket fechado automaticamente após 24 horas",`Canal: #${channel.name}\nComprador/cliente: ${/^\d{17,20}$/.test(ownerId)?`<@${ownerId}>`:"não identificado"}\nTranscrição: ${transcript?.fileName||"falhou"}`,0xFEE75C).catch(()=>{});
          if(/^\d{17,20}$/.test(ownerId))client.users.fetch(ownerId).then(user=>user.send(`⏰ Seu ticket em **${guild.name}** foi fechado automaticamente após 24 horas.${linkedOrder?" O pedido pendente foi cancelado; você poderá iniciar uma nova compra quando quiser.":" Se ainda precisar de ajuda, abra um novo ticket."}`)).catch(()=>{});
          const timer=setTimeout(()=>channel.delete("Ticket fechado automaticamente após 24 horas").catch(error=>console.warn(`Não consegui excluir o ticket #${channel.name}:`,error.message)).finally(()=>ticketAutoCloseLocks.delete(channel.id)),5000);timer.unref?.();
        }catch(error){ticketAutoCloseLocks.delete(channel.id);console.warn(`Falha ao fechar automaticamente o ticket #${channel.name}:`,error.message);}
      }
    }
  }finally{ticketAutoCloseSweepBusy=false;}
}
async function addProductToCartChannel(guild,user,product,quantity=1) {
  if(botSettings.maintenance)throw new Error("A loja está em manutenção.");
  if(!product||product.active===false||storeById(product.storeId||"principal")?.active===false)throw new Error("Este produto não está disponível.");
  const status=productServiceStatus(product);if(status==="maintenance")throw new Error("🔴 Este produto está em manutenção no momento.");if(status==="testing")throw new Error("🟡 Este produto está em teste e ainda não está liberado para compra.");if(status==="off")throw new Error("🔴 Este produto está OFF no momento.");
  const cart=cartFor(user.id);
  const existing=cart.find(item=>item.productId===product.id);
  if(existing){const channel=await ensureCartChannel(guild,user);return {channel,duplicate:true};}
  if(cart.length>=25)throw new Error("O carrinho aceita até 25 produtos diferentes. Remova um produto antes de adicionar outro.");
  if(availableStock(product)<quantity)throw new Error(`Este produto está sem estoque no momento! Disponível: ${availableStock(product)}.`);
  const previous=cart.map(item=>({...item}));cart.push({productId:product.id,quantity});saveV3();
  try{const channel=await ensureCartChannel(guild,user);await updateCartChannel(guild,user,channel);return {channel,duplicate:false,firstItem:previous.length===0};}
  catch(error){v3Data.carts[user.id]=previous;saveV3();throw error;}
}
function reservedQuantity(productId) {
  return Object.values(orders).reduce((sum, order) => {
    if (!order || order.confirmed || order.cancelled || order.refusedAt) return sum;
    if (Array.isArray(order.items)) return sum + order.items.filter(i => i.productId === productId).reduce((n, i) => n + Number(i.quantity || 1), 0);
    return sum + (order.productId === productId ? 1 : 0);
  }, 0);
}
const LOYALTY_TIERS = [
  { key: "bronze", name: "Cliente Bronze", points: 1, emoji: "🥉" },
  { key: "prata", name: "Cliente Prata", points: 5, emoji: "🥈" },
  { key: "ouro", name: "Cliente Ouro", points: 10, emoji: "🥇" },
  { key: "diamante", name: "Cliente Diamante", points: 20, emoji: "💎" },
  { key: "vip", name: "Cliente VIP", points: 35, emoji: "👑" },
  { key: "lendario", name: "Cliente Lendário", points: 50, emoji: "🏆" }
];
function loyaltySettingsForGuild(guildId) {
  const roles={...(v3Data.loyaltyRoles||{}),...(v3Data.loyaltyRolesByGuild?.[String(guildId||"")]||{})},discounts={...(v3Data.loyaltyDiscounts||{}),...(v3Data.loyaltyDiscountsByGuild?.[String(guildId||"")]||{})};
  return {roles,discounts};
}
function loyaltyTierInfo(points) {
  const total = Math.max(0, Number(points || 0));
  return [...LOYALTY_TIERS].reverse().find(t => total >= t.points) || null;
}
function loyaltyDiscountInfo(userId,guildId=null) {
  const profile=v3Data.loyalty?.[String(userId||"")],points=Math.max(0,Number(profile?.purchasePoints??profile?.orders??0)),tier=loyaltyTierInfo(points),settings=loyaltySettingsForGuild(guildId),roleId=tier?String(settings.roles[tier.key]||""):"",configured=Number(settings.discounts[tier?.key]||0),percent=roleId&&Number.isFinite(configured)?Math.max(0,Math.min(90,configured)):0;
  return {tier,roleId,percent};
}
function purchaseDiscountDetails(userId,subtotal,coupon=null,couponEligible=true,guildId=null) {
  const amount=Math.max(0,Number(subtotal)||0),loyalty=loyaltyDiscountInfo(userId,guildId),loyaltyDiscountCents=Math.floor(amount*loyalty.percent/100),couponDiscountCents=coupon&&couponEligible?Math.min(amount,Math.floor(amount*Number(coupon.percent||0)/100)):0,useCoupon=Boolean(coupon&&couponDiscountCents>0&&couponDiscountCents>=loyaltyDiscountCents),discountCents=Math.max(loyaltyDiscountCents,couponDiscountCents);
  return {loyalty,loyaltyDiscountCents:useCoupon?0:loyaltyDiscountCents,couponDiscountCents:useCoupon?couponDiscountCents:0,appliedCoupon:useCoupon?coupon:null,appliedLoyalty:!useCoupon&&loyaltyDiscountCents>0,discountCents,total:Math.max(0,amount-discountCents)};
}
function loyaltyTier(points) { return loyaltyTierInfo(points)?.name || "Sem nível"; }
function addLoyaltyPoints(userId, cents, order) {
  if (!userId || !order || order.loyaltyPointAwarded) return null;
  v3Data.loyalty[userId] = v3Data.loyalty[userId] || { purchasePoints: 0, bonusPoints: 0, spentCents: 0, orders: 0 };
  const profile = v3Data.loyalty[userId];
  // Migra o histórico antigo: cada pedido anteriormente contado passa a valer 1 ponto.
  if (!Number.isFinite(Number(profile.purchasePoints))) profile.purchasePoints = Math.max(0, Number(profile.orders || 0));
  profile.purchasePoints += 1;
  profile.spentCents = Number(profile.spentCents || 0) + Number(cents || 0);
  profile.orders = Number(profile.orders || 0) + 1;
  order.loyaltyPointAwarded = true;
  saveV3();
  return profile;
}
async function applyLoyaltyRole(guildId, userId, profile) {
  if (!guildId || !userId || !profile) return null;
  const tier = loyaltyTierInfo(profile.purchasePoints);
  if (!tier) return null;
  const settings=loyaltySettingsForGuild(guildId),roleId = settings.roles[tier.key];
  if (!roleId) return { tier, assigned: false };
  try {
    const guild = await client.guilds.fetch(guildId);
    const member = await guild.members.fetch(userId);
    const configuredIds = LOYALTY_TIERS.map(t => settings.roles[t.key]).filter(id=>id&&guild.roles.cache.has(id));
    const removeIds = configuredIds.filter(id => id !== roleId && member.roles.cache.has(id));
    if (removeIds.length) await member.roles.remove(removeIds, "Atualização automática do nível de cliente PHZINNN");
    if (!member.roles.cache.has(roleId)) await member.roles.add(roleId, "Promoção automática por compras confirmadas PHZINNN");
    return { tier, assigned: true };
  } catch (error) {
    console.error("Não foi possível atualizar o cargo de fidelidade:", error.message || error);
    return { tier, assigned: false, error: true };
  }
}
function awardReferral(buyerId) {
  const inviterId=v3Data.referrals[buyerId];
  const confirmedCount=Object.values(orders).filter(o=>o?.userId===buyerId&&o.confirmed).length;
  if(!inviterId || v3Data.referralRewards[buyerId] || confirmedCount!==1) return false;
  v3Data.loyalty[inviterId]=v3Data.loyalty[inviterId]||{purchasePoints:0,bonusPoints:0,spentCents:0,orders:0};
  v3Data.loyalty[inviterId].bonusPoints=Number(v3Data.loyalty[inviterId].bonusPoints||0)+50;
  v3Data.referralRewards[buyerId]={inviterId,points:50,at:new Date().toISOString()};
  saveV3(); return true;
}
function auditAction(userId, action, details, guild = null) {
  const entry={at:new Date().toISOString(),userId,userTag:"PHZINNN",action,details:String(details||"").slice(0,500),guildId:guild?.id||null};
  ownerLogs.unshift(entry); ownerLogs=ownerLogs.slice(0,1000); saveJson(ownerLogsFile,ownerLogs);
  if (guild) sendGuildLog(guild,"admin",`🧾 ${action}`,`**Responsável:** <@${userId}>\n**Detalhes:** ${entry.details}\n**ID:** \`${userId}\``,0x5865F2);
}
function checkLowStock(product) {
  if(!Number.isInteger(product.stock)) return;
  const threshold=Math.max(0,Number(process.env.LOW_STOCK_THRESHOLD||3));
  if(product.stock>threshold){delete v3Data.lowStockAlerted[product.id];saveV3();return;}
  if(v3Data.lowStockAlerted[product.id]) return;
  v3Data.lowStockAlerted[product.id]=new Date().toISOString();saveV3();
  if(ownerId) client.users.fetch(ownerId).then(u=>u.send(`⚠️ PHZINNN: estoque baixo de **${product.name}**. Restam ${product.stock} unidade(s).`)).catch(()=>{});
  for(const guild of client.guilds.cache.values()) sendCentralNotification(guild.id,`⚠️ Estoque baixo: **${product.name}** — ${product.stock} unidade(s) restantes.`);
}
function orderRevenueCents(order) {
  if (!order?.confirmed) return 0;
  const resetAt = Date.parse(v3Data.revenueResetAt || "") || 0;
  const confirmedAt = Date.parse(order.confirmedAt || order.createdAt || "") || 0;
  if (resetAt && confirmedAt <= resetAt) return 0;
  const totalCents = Math.max(0, Math.round(Number(order.cents ?? productById(order.productId)?.cents ?? 0)));
  if (!totalCents) return 0;
  const excluded = new Set(v3Data.excludedRevenueProductIds || []);
  const items = Array.isArray(order.items) && order.items.length ? order.items : [{ productId: order.productId, productSnapshot: order.productSnapshot, unitCents: totalCents, quantity: 1 }];
  let gross = 0, included = 0;
  for (const item of items) {
    const productId = String(item.productId || "");
    const unitCents = Math.max(0, Math.round(Number(item.unitCents ?? item.productSnapshot?.cents ?? productById(productId)?.cents ?? (items.length === 1 ? totalCents : 0))));
    const lineCents = unitCents * Math.max(1, Number(item.quantity || 1));
    gross += lineCents;
    if (!excluded.has(productId)) included += lineCents;
  }
  if (!gross) return items.some(item => !excluded.has(String(item.productId || ""))) ? totalCents : 0;
  return Math.max(0, Math.min(totalCents, Math.round(totalCents * included / gross)));
}
function financeRevenueOrders(list = Object.values(orders)) { return list.filter(order => orderRevenueCents(order) > 0); }
function orderWasCreatedAfterRevenueReset(order) {
  const resetAt=Date.parse(v3Data.revenueResetAt||"")||0;
  const createdAt=Date.parse(order?.createdAt||order?.confirmedAt||"")||0;
  return !resetAt||createdAt>resetAt;
}
function ordersSinceRevenueReset(list = Object.values(orders)) { return list.filter(orderWasCreatedAfterRevenueReset); }
function sellerMetrics() {
  const map = {};
  for (const order of Object.values(orders)) { const cents = orderRevenueCents(order); if (!cents) continue; const id = order.sellerId || order.assignedTo || order.confirmedBy; if (!id) continue; map[id] = map[id] || { sales:0, cents:0, commission:0 }; map[id].sales++; map[id].cents += cents; }
  for (const [id, row] of Object.entries(map)) { const pct = Number(v3Data.sellerCommissionPercent?.[id] ?? v3Data.commissionPercent ?? 0); row.commissionPercent = pct; row.commission = Math.floor(row.cents * pct / 100); }
  return map;
}
function createCsvReport() {
  const rows = [["pedido","cliente","vendedor","data","valor_centavos","status","produtos"]];
  for (const [id,o] of Object.entries(orders)) { const names = Array.isArray(o.items) ? o.items.map(i => `${productById(i.productId)?.name || i.productId} x${i.quantity}`).join(" | ") : (productById(o.productId)?.name || o.productId); rows.push([id,o.userId||"",o.sellerId||o.assignedTo||"",o.confirmedAt||o.createdAt||"",orderRevenueCents(o),o.confirmed?"confirmado":o.cancelled?"cancelado":o.refusedAt?"recusado":"pendente",names]); }
  return rows.map(row => row.map(v => `"${String(v ?? "").replace(/"/g,'""')}"`).join(";")).join("\n");
}
async function sendCentralNotification(guildId, content, mentionedUsers = null) {
  const channelId=String(botSettings.notificationChannelId||""); if(!channelId)return false;
  try { const guild=client.guilds.cache.get(guildId); const channel=guild?await guild.channels.fetch(channelId).catch(()=>null):null; if(channel?.isTextBased()&&typeof channel.send==="function") { const payload={content:String(content).slice(0,1900)};if(Array.isArray(mentionedUsers))payload.allowedMentions={parse:[],users:mentionedUsers.map(String)};await channel.send(payload); return true; } }
  catch(e){console.warn("Falha na central de notificações:",e.message);}
  return false;
}
function recurringNotificationConfig() {
  botSettings.recurringNotification = botSettings.recurringNotification || { enabled: false, message: "", intervalMinutes: 30, nextSendAt: 0 };
  return botSettings.recurringNotification;
}
async function sendRecurringNotification() {
  const config = recurringNotificationConfig();
  if (!config.enabled || !botSettings.notificationChannelId || !String(config.message || "").trim()) return;
  const intervalMinutes = Math.max(30, Number(config.intervalMinutes) || 30);
  if (Date.now() < Number(config.nextSendAt || 0)) return;
  config.nextSendAt = Date.now() + intervalMinutes * 60 * 1000;
  config.lastSentAt = new Date().toISOString();
  saveBotSettings();
  const payload = { content: String(config.message).trim().slice(0, 1900), allowedMentions: { parse: [] } };
  try {
    const channel = await client.channels.fetch(String(botSettings.notificationChannelId)).catch(() => null);
    if (channel?.isTextBased() && typeof channel.send === "function") await channel.send(payload);
    else console.warn("Aviso recorrente: canal configurado indisponível ou não é de texto.");
  } catch (error) { console.warn("Falha ao enviar aviso recorrente no canal:", error.message); }
  for (const userId of Object.keys(v3Data.notifications || {}).filter(id => v3Data.notifications[id] === true)) {
    try {
      const user = await client.users.fetch(userId);
      await user.send(payload);
    } catch (error) { console.warn(`Não foi possível enviar aviso recorrente por DM para ${userId}:`, error.message); }
  }
}
function autoMarkConfig(guildId) {
  botSettings.autoMarkByGuild = botSettings.autoMarkByGuild && typeof botSettings.autoMarkByGuild === "object" ? botSettings.autoMarkByGuild : {};
  const config = botSettings.autoMarkByGuild[String(guildId)] || (botSettings.autoMarkByGuild[String(guildId)] = { enabled: false, channelIds: [], intervalMinutes: 10, nextRunAt: 0 });
  config.channelIds = [...new Set((Array.isArray(config.channelIds) ? config.channelIds : []).map(String))].slice(0, 100);
  config.intervalMinutes = Math.max(10, Math.min(1440, Number(config.intervalMinutes) || 10));
  return config;
}
function autoMarkPanel(guild) {
  const config = autoMarkConfig(guild.id), channels = config.channelIds.map(id => guild.channels.cache.get(id)).filter(Boolean);
  const role=config.roleId&&config.roleId!==guild.id?guild.roles.cache.get(config.roleId):null;
  const listed = channels.length ? channels.slice(0, 20).map(channel => `<#${channel.id}>`).join(", ") + (channels.length > 20 ? ` e mais ${channels.length - 20}` : "") : "Nenhum canal selecionado";
  const status = config.enabled ? `🟢 Ativa • repete a cada ${config.intervalMinutes} minutos` : "⏸️ Pausada";
  const messagePreview=String(config.message||"📍 Atividade em #{canal}.").replace(/`/g,"ˋ").slice(0,900);
  return { embeds: [new EmbedBuilder().setColor(config.enabled ? 0x2ecc71 : 0x5865f2).setTitle("🔔 Automarcação de canais").setDescription(`**Status:** ${status}\n**Canais selecionados (${config.channelIds.length}/100):** ${listed}\n**Intervalo:** ${config.intervalMinutes} minutos • primeiro envio imediato ao ativar\n**Cargo mencionado:** ${role?`<@&${role.id}>`:"Nenhum"}\n**Mensagem:**\n${messagePreview}\n\nUse **{canal}** para inserir o nome do canal. A menção ao cargo escolhido é enviada junto e apagada com a mensagem.`)], components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId("auto-mark-add").setLabel("➕ Adicionar canais").setStyle(ButtonStyle.Primary), new ButtonBuilder().setCustomId("auto-mark-remove").setLabel("➖ Remover canais").setStyle(ButtonStyle.Secondary), new ButtonBuilder().setCustomId(config.enabled ? "auto-mark-toggle:off" : "auto-mark-toggle:on").setLabel(config.enabled ? "⏸️ Pausar" : "▶️ Ativar").setStyle(config.enabled ? ButtonStyle.Danger : ButtonStyle.Success), new ButtonBuilder().setCustomId("auto-mark-message-edit").setLabel("✏️ Mensagem").setStyle(ButtonStyle.Secondary)),new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId("auto-mark-role").setLabel("👥 Cargo para mencionar").setStyle(ButtonStyle.Secondary),new ButtonBuilder().setCustomId("auto-mark-role-clear").setLabel("🚫 Sem menção").setStyle(ButtonStyle.Secondary),new ButtonBuilder().setCustomId("auto-mark-interval-edit").setLabel("⏱️ Intervalo").setStyle(ButtonStyle.Secondary),new ButtonBuilder().setCustomId("auto-mark-clear").setLabel("🧹 Limpar seleção").setStyle(ButtonStyle.Secondary))] };
}
function autoMarkChannelPicker(guild,mode,page=0,notice="") {
  const config=autoMarkConfig(guild.id),allowed=[ChannelType.GuildText,ChannelType.GuildAnnouncement];
  const all=[...guild.channels.cache.values()].filter(channel=>allowed.includes(channel.type)).sort((a,b)=>String(a.name).localeCompare(String(b.name),"pt-BR"));
  const channels=(mode==="remove"?all.filter(channel=>config.channelIds.includes(channel.id)):all).filter(channel=>mode!=="add"||config.channelIds.includes(channel.id)||config.channelIds.length<100);
  const pageSize=25,pageCount=Math.max(1,Math.ceil(channels.length/pageSize)),current=Math.max(0,Math.min(Number(page)||0,pageCount-1)),items=channels.slice(current*pageSize,(current+1)*pageSize);
  const options=items.map(channel=>({label:String(channel.name||"canal").slice(0,100),value:channel.id,description:channel.type===ChannelType.GuildAnnouncement?"Canal de anúncios":"Canal de texto",default:mode==="add"&&config.channelIds.includes(channel.id)}));
  const components=[];
  if(options.length){const menu=new StringSelectMenuBuilder().setCustomId(`auto-mark-pick:${mode}:${current}`).setPlaceholder(mode==="add"?"Marque os canais desta página":"Escolha canais para remover").setMinValues(1).setMaxValues(options.length).addOptions(options);components.push(new ActionRowBuilder().addComponents(menu));}
  const nav=new ActionRowBuilder();if(current>0)nav.addComponents(new ButtonBuilder().setCustomId(`auto-mark-page:${mode}:${current-1}`).setLabel("⬅️ Anterior").setStyle(ButtonStyle.Secondary));if(current<pageCount-1)nav.addComponents(new ButtonBuilder().setCustomId(`auto-mark-page:${mode}:${current+1}`).setLabel("Próxima ➡️").setStyle(ButtonStyle.Secondary));nav.addComponents(new ButtonBuilder().setCustomId("auto-mark-page:close").setLabel("✅ Concluir").setStyle(ButtonStyle.Success));components.push(nav);
  return {content:`${notice?`${notice}\n`:""}📄 **Página ${current+1}/${pageCount}** • ${channels.length} canal(is) ${mode==="add"?"disponíveis":"marcados"}. ${mode==="add"?"Os já adicionados aparecem marcados; selecione os canais desta página e avance para continuar.":"Selecione canais marcados para removê-los."}`,embeds:[],components};
}
const autoMarkBusyGuilds = new Set();
async function runAutoMarkForGuild(guild) {
  const config = autoMarkConfig(guild.id);
  if (!config.enabled || !config.channelIds.length || Date.now() < Number(config.nextRunAt || 0) || autoMarkBusyGuilds.has(guild.id)) return;
  autoMarkBusyGuilds.add(guild.id); config.nextRunAt = Date.now() + config.intervalMinutes * 60 * 1000; saveBotSettings();
  try {
    for (const channelId of config.channelIds) {
      const channel = await guild.channels.fetch(channelId).catch(() => null);
      if (!channel || ![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type) || typeof channel.send !== "function") continue;
      try {
        const template=String(config.message||"📍 Atividade em #{canal}.").slice(0,1900),safeChannelName=String(channel.name||"canal").replace(/@/g,"@\u200b").replace(/</g,"‹").replace(/>/g,"›");
        const roleId=String(config.roleId||""),role=roleId&&roleId!==guild.id?guild.roles.cache.get(roleId):null,roleMention=role?`<@&${role.id}>`:"";
        let content=template.replace(/\{canal\}/gi,safeChannelName).replace(/\{cargo\}/gi,roleMention);
        if(role&&!template.match(/\{cargo\}/i))content=`${roleMention} ${content}`;
        const message = await channel.send({ content, allowedMentions: { parse: [], roles: role?[role.id]:[] } });
        await new Promise(resolve => setTimeout(resolve, 1500));
        await message.delete().catch(error => console.warn(`Não consegui apagar a mensagem de automarcação em #${channel.name}:`, error.message));
      } catch (error) { console.warn(`Falha na automarcação de #${channel.name}:`, error.message); }
      await new Promise(resolve => setTimeout(resolve, 350));
    }
  } finally { autoMarkBusyGuilds.delete(guild.id); }
}
async function runAutoMarkChannels() {
  for (const guild of client.guilds.cache.values()) await runAutoMarkForGuild(guild);
}
async function remindUnansweredSupportTickets() {
  if (!botSettings.notificationChannelId) return;
  v3Data.supportReminderMessageIds = v3Data.supportReminderMessageIds || {};
  v3Data.supportTicketAssignees = v3Data.supportTicketAssignees || {};
  for (const guild of client.guilds.cache.values()) {
    const channels = guild.channels.cache.filter(ch => ch.type === ChannelType.GuildText && String(ch.topic || "").startsWith("MSA:support:"));
    for (const channel of channels.values()) {
      const lastMessage = await channel.messages.fetch({ limit: 1 }).then(messages => messages.first()).catch(() => null);
      if (!lastMessage) continue;
      const customerId = String(channel.topic).split(":").pop();
      if (lastMessage.author?.id !== customerId || Date.now() - lastMessage.createdTimestamp < 30 * 60 * 1000) continue;
      let adminId=String(v3Data.supportTicketAssignees[channel.id]||"");
      if(!/^\d{17,20}$/.test(adminId)){
        const recent=await channel.messages.fetch({limit:30}).catch(()=>null);
        for(const message of recent?.values?.()||[]){const field=message.embeds?.flatMap(embed=>embed.fields||[]).find(item=>item.name==="🙋 Responsável pelo atendimento");const match=String(field?.value||"").match(/<@!?(\d{17,20})>/);if(match){adminId=match[1];v3Data.supportTicketAssignees[channel.id]=adminId;saveV3();break;}}
      }
      if(!/^\d{17,20}$/.test(adminId))continue;
      if (v3Data.supportReminderMessageIds[channel.id] === lastMessage.id) continue;
      const sent = await sendCentralNotification(guild.id, `⏰ <@${adminId}>: o ticket de suporte <#${channel.id}> está aguardando resposta há mais de 30 minutos.`,[adminId]);
      if (!sent) continue;
      v3Data.supportReminderMessageIds[channel.id] = lastMessage.id;
      saveV3();
    }
  }
}
function expirePendingOrders() {
  const hours=Math.max(1,Math.min(168,Number(v3Data.orderExpiryHours||24))); const cutoff=Date.now()-hours*3600000;
  for(const order of Object.values(orders)) {
    if(!order||order.confirmed||order.cancelled||order.refusedAt||new Date(order.createdAt||0).getTime()>cutoff)continue;
    order.cancelled=true;order.cancelledAt=new Date().toISOString();
    stopSaleQueueReminder(order.id);
    const guild=client.guilds.cache.get(order.guildId); if(guild&&order.channelId) guild.channels.fetch(order.channelId).then(ch=>ch?.send(`⌛ Pedido \`${order.id}\` expirou após ${hours} hora(s) sem confirmação. A reserva de estoque foi liberada.`)).catch(()=>{});
  }
  saveJson(ordersFile,orders);
}
const backupDir = dataPath("backups");
const backupFiles = ["products.json","orders.json","stores.json","web-accounts.json","seller-state.json","promoter-state.json","role-access.json","channel-access.json","verification-settings.json","bot-settings.json","pix-settings.json","coupons.json","stock-movements.json","owner-logs.json","system-logs.json","v3-data.json"];
function backupNow() {
  fs.mkdirSync(backupDir, { recursive:true }); const stamp = new Date().toISOString().replace(/[:.]/g,"-"); const target = path.join(backupDir,`backup-${stamp}`); fs.mkdirSync(target,{recursive:true});
  for (const name of backupFiles) {
    const source=dataPath(name); if(!fs.existsSync(source)) continue;
    fs.copyFileSync(source,path.join(target,name));
  }
  v3Data.lastBackupAt=new Date().toISOString(); saveV3(); const old=fs.readdirSync(backupDir).filter(n=>n.startsWith("backup-")).sort(); for(const name of old.slice(0,Math.max(0,old.length-30))) fs.rmSync(path.join(backupDir,name),{recursive:true,force:true}); return target;
}
const storeBackupFileName="phzinnn-loja-backup.json.gz",storeBackupBusyGuilds=new Set();let storeBackupTimer=null;
const storeBackupStateFiles=[...new Set([...backupFiles,"polls.json","dashboard-admin-sessions.json"])];
function storeBackupTag(guildId,active=true){return `PHZINNN:STORE-BACKUP:${String(guildId)}:${active?"active":"paused"}`;}
function storeBackupConfig(guildId){botSettings.storeBackups=botSettings.storeBackups&&typeof botSettings.storeBackups==="object"?botSettings.storeBackups:{};return botSettings.storeBackups[String(guildId)]||null;}
function storeBackupPrivateOverwrites(guild){return [{id:guild.roles.everyone.id,deny:[PermissionsBitField.Flags.ViewChannel]},{id:ownerId,allow:[PermissionsBitField.Flags.ViewChannel,PermissionsBitField.Flags.ReadMessageHistory,PermissionsBitField.Flags.SendMessages,PermissionsBitField.Flags.AttachFiles]},{id:client.user.id,allow:[PermissionsBitField.Flags.ViewChannel,PermissionsBitField.Flags.ReadMessageHistory,PermissionsBitField.Flags.SendMessages,PermissionsBitField.Flags.AttachFiles,PermissionsBitField.Flags.ManageChannels]}];}
async function ensureStoreBackupChannel(guild){
  if(!guild)throw new Error("Servidor não encontrado.");await guild.channels.fetch().catch(()=>null);const config=storeBackupConfig(guild.id);let channel=config?.channelId?await guild.channels.fetch(String(config.channelId)).catch(()=>null):null;channel=channel||guild.channels.cache.find(item=>item.type===ChannelType.GuildText&&String(item.topic||"").startsWith(`PHZINNN:STORE-BACKUP:${guild.id}:`))||null;
  if(!channel){channel=await guild.channels.create({name:"backup-da-loja",type:ChannelType.GuildText,topic:storeBackupTag(guild.id,true),permissionOverwrites:storeBackupPrivateOverwrites(guild),reason:"Canal privado para backup automático da loja PHZINNN"});}
  if(channel.type!==ChannelType.GuildText)throw new Error("O canal de backup precisa ser um canal de texto.");
  await channel.permissionOverwrites.set(storeBackupPrivateOverwrites(guild)).catch(error=>{throw new Error("Não consegui restringir o canal de backup ao dono e ao bot: "+error.message);});
  await channel.setTopic(storeBackupTag(guild.id,config?.active!==false)).catch(()=>{});
  botSettings.storeBackups=botSettings.storeBackups||{};botSettings.storeBackups[guild.id]={...(config||{}),guildId:guild.id,channelId:channel.id,active:config?.active!==false,configuredAt:config?.configuredAt||new Date().toISOString()};saveBotSettings();return channel;
}
async function collectStoreBackupSnapshot(guild){
  const media={},missingMedia=[],readLocal=(folder,name)=>{const safe=path.basename(String(name||""));if(!safe||safe!==name)return null;const file=path.join(dataDir,folder,safe);try{return fs.readFileSync(file);}catch{return null;}};
  const addMedia=(key,fileName,contentType,buffer)=>{if(!Buffer.isBuffer(buffer)||!buffer.length)return;media[key]={fileName:String(fileName||key).slice(0,180),contentType:String(contentType||"application/octet-stream").slice(0,100),base64:buffer.toString("base64")};};
  // Include every locally saved banner, including older files still referenced by a panel.
  const mediaTypeForName=name=>({".png":"image/png",".jpg":"image/jpeg",".jpeg":"image/jpeg",".gif":"image/gif",".webp":"image/webp",".mp4":"video/mp4",".webm":"video/webm",".mov":"video/quicktime"}[path.extname(String(name||"")).toLowerCase()]||"application/octet-stream");
  for(const folder of ["store-banners","welcome-banners","coupon-banners"]){const directory=dataPath(folder);if(!fs.existsSync(directory))continue;for(const name of fs.readdirSync(directory)){const fullPath=path.join(directory,name);try{if(!fs.statSync(fullPath).isFile())continue;addMedia(`${folder}/${name}`,name,mediaTypeForName(name),fs.readFileSync(fullPath));}catch(error){missingMedia.push(`Imagem ${folder}/${name}: ${String(error.message||error).slice(0,120)}`);}}}
  for(const store of stores){if(!store.bannerFile)continue;const buffer=readLocal("store-banners",store.bannerFile);if(!buffer)missingMedia.push(`Banner da loja ${store.name||store.id}: arquivo local ausente`);}
  if(botSettings.welcomeBannerFile&&!readLocal("welcome-banners",botSettings.welcomeBannerFile))missingMedia.push("Banner de boas-vindas: arquivo local ausente");
  const seenDeliveries=new Set();
  for(const product of products){const delivery=product.fileDelivery;if(!delivery?.channelId||!delivery?.messageId)continue;const key=`${delivery.channelId}:${delivery.messageId}`;if(seenDeliveries.has(key))continue;seenDeliveries.add(key);try{const channel=await client.channels.fetch(String(delivery.channelId)),message=channel?.isTextBased()?await channel.messages.fetch(String(delivery.messageId)):null,attachment=message?.attachments?.first();if(!attachment)throw new Error("arquivo não encontrado");const response=await fetch(attachment.url,{signal:AbortSignal.timeout(20000)});if(!response.ok)throw new Error(`HTTP ${response.status}`);addMedia(`product-delivery-${product.id}`,attachment.name||delivery.fileName||"produto-download",attachment.contentType||delivery.contentType,Buffer.from(await response.arrayBuffer()));}catch(error){missingMedia.push(`Arquivo de entrega de ${product.name||product.id}: ${String(error.message||error).slice(0,120)}`);}}
  const stateFiles={};for(const name of storeBackupStateFiles){const file=dataPath(name);if(!fs.existsSync(file))continue;try{stateFiles[name]=JSON.parse(fs.readFileSync(file,"utf8"));}catch(error){throw new Error(`Não consegui ler ${name}: ${error.message}`);}}
  return {format:"PHZINNN_STORE_BACKUP_V1",createdAt:new Date().toISOString(),server:{id:guild.id,name:guild.name},media,missingMedia,stateFiles};
}
async function findStoreBackupMessage(channel,config){let message=config?.messageId?await channel.messages.fetch(String(config.messageId)).catch(()=>null):null;if(message?.author?.id===client.user.id)return message;const recent=await channel.messages.fetch({limit:50}).catch(()=>null);return [...(recent?.values()||[])].find(item=>item.author?.id===client.user.id&&item.attachments.some(file=>file.name===storeBackupFileName))||null;}
async function runStoreBackupForGuild(guildId,{force=false}={}){
  if(storeRecoveryBlocked)throw new Error("Backup pausado enquanto a recuperação de lojas e produtos está pendente.");
  const id=String(guildId||"");if(!id||storeBackupBusyGuilds.has(id))return {skipped:true};const config=storeBackupConfig(id);if(!config||(!force&&!config.active))return {skipped:true};storeBackupBusyGuilds.add(id);
  try{const guild=client.guilds.cache.get(id);if(!guild)throw new Error("O bot não está mais neste servidor.");const channel=await ensureStoreBackupChannel(guild),liveConfig=storeBackupConfig(id),snapshot=await collectStoreBackupSnapshot(guild),buffer=zlib.gzipSync(Buffer.from(JSON.stringify(snapshot),"utf8"),{level:6});if(buffer.length>9*1024*1024)throw new Error(`O backup compactado ficou com ${(buffer.length/1024/1024).toFixed(1)} MB, acima do limite seguro de 9 MB. Reduza ou divida arquivos de entrega/imagens.`);
    const payload={content:`🔒 **Backup completo da loja — ${guild.name}**\nAtualizado: <t:${Math.floor(Date.now()/1000)}:F> • produtos: ${products.length} • lojas: ${stores.length} • mídias incluídas: ${Object.keys(snapshot.media).length}${snapshot.missingMedia.length?` • mídias indisponíveis: ${snapshot.missingMedia.length}`:""}\n\`PHZINNN-STORE-BACKUP:${guild.id}\``,attachments:[],files:[{attachment:buffer,name:storeBackupFileName}],allowedMentions:{parse:[]}};
    let message=await findStoreBackupMessage(channel,liveConfig);if(message)message=await message.edit(payload);else message=await channel.send(payload);liveConfig.channelId=channel.id;liveConfig.messageId=message.id;liveConfig.lastBackupAt=new Date().toISOString();liveConfig.lastError="";liveConfig.lastMissingMedia=snapshot.missingMedia;saveBotSettings();return {message,channel,bytes:buffer.length,mediaCount:Object.keys(snapshot.media).length,missingMedia:snapshot.missingMedia};
  }catch(error){const current=storeBackupConfig(id)||config;current.lastError=String(error.message||error).slice(0,500);current.lastAttemptAt=new Date().toISOString();saveBotSettings();throw error;}finally{storeBackupBusyGuilds.delete(id);}
}
function startStoreBackupScheduler(){if(storeBackupTimer)clearInterval(storeBackupTimer);const active=Object.entries(botSettings.storeBackups||{}).filter(([,config])=>config?.active);if(!active.length){storeBackupTimer=null;return;}storeBackupTimer=setInterval(()=>{for(const [guildId] of Object.entries(botSettings.storeBackups||{}))if(storeBackupConfig(guildId)?.active)runStoreBackupForGuild(guildId).catch(error=>{const config=storeBackupConfig(guildId);if(config?.lastLoggedError!==error.message){console.warn(`Backup da loja falhou em ${guildId}:`,error.message);config.lastLoggedError=error.message;saveBotSettings();}});},10*1000);storeBackupTimer.unref?.();}
async function recoverStoreBackupsFromDiscord(){
  botSettings.storeBackups=botSettings.storeBackups&&typeof botSettings.storeBackups==="object"?botSettings.storeBackups:{};let changed=false;
  const candidates=[];
  for(const guild of client.guilds.cache.values()){await guild.channels.fetch().catch(()=>null);const channel=guild.channels.cache.find(item=>item.type===ChannelType.GuildText&&String(item.topic||"").startsWith(`PHZINNN:STORE-BACKUP:${guild.id}:`));if(!channel)continue;const config=storeBackupConfig(guild.id)||{},active=String(channel.topic||"").endsWith(":paused")?false:config.active!==false;const message=await findStoreBackupMessage(channel,config);if(message?.attachments?.some(file=>file.name===storeBackupFileName))candidates.push({guild,message});botSettings.storeBackups[guild.id]={...config,guildId:guild.id,channelId:channel.id,messageId:message?.id||config.messageId||"",active};changed=true;}
  if(!candidates.length)storeRecoveryBlocked=false;
  if(missingStoreFilesAtStartup.size&&candidates.length){
    storeRecoveryBlocked=true;
    for(const {guild,message} of candidates.sort((a,b)=>b.message.createdTimestamp-a.message.createdTimestamp)){
      try{
        const attachment=message.attachments.find(file=>file.name===storeBackupFileName);
        const response=await fetch(attachment.url,{signal:AbortSignal.timeout(20000)});
        if(!response.ok)throw new Error("HTTP "+response.status);
        const snapshot=JSON.parse(zlib.gunzipSync(Buffer.from(await response.arrayBuffer()),{maxOutputLength:64*1024*1024}).toString("utf8"));
        if(snapshot.format!=="PHZINNN_STORE_BACKUP_V1"||String(snapshot.server?.id)!==guild.id)throw new Error("Backup incompatível.");
        const state=snapshot.stateFiles||{};
        if(missingStoreFilesAtStartup.has("stores.json")&&Array.isArray(state["stores.json"])){
          stores=state["stores.json"];saveJson(storesFile,stores);missingStoreFilesAtStartup.delete("stores.json");
        }
        if(missingStoreFilesAtStartup.has("products.json")&&Array.isArray(state["products.json"])){
          products=state["products.json"];saveJson(productsFile,products);missingStoreFilesAtStartup.delete("products.json");
        }
        for(const [key,media] of Object.entries(snapshot.media||{})){
          if(!key.startsWith("store-banners/")||!media?.base64)continue;
          const name=key.slice("store-banners/".length);if(!name||path.basename(name)!==name)continue;
          const directory=dataPath("store-banners"),destination=path.join(directory,name);
          if(!fs.existsSync(destination)){fs.mkdirSync(directory,{recursive:true});fs.writeFileSync(destination,Buffer.from(media.base64,"base64"));}
        }
        if(!missingStoreFilesAtStartup.size){storeRecoveryBlocked=false;console.log("Lojas e produtos recuperados do backup existente.");break;}
      }catch(error){console.warn("Não consegui recuperar o backup de loja:",error.message);}
    }
    if(storeRecoveryBlocked)console.warn("Backup automático pausado para preservar os arquivos antigos; recuperação incompleta.");
  }
  if(changed)saveBotSettings();startStoreBackupScheduler();
}
function startDashboard() {
  if (global.__phzinnDashboard) return global.__phzinnDashboard;
  const publicDashboard=String(process.env.DASHBOARD_PUBLIC||"").trim().toLowerCase()==="true";
  const password=String(process.env.DASHBOARD_PASSWORD||""),minimumPasswordLength=publicDashboard?16:12;
  if(password.length<minimumPasswordLength) throw new Error(`Defina DASHBOARD_PASSWORD com pelo menos ${minimumPasswordLength} caracteres${publicDashboard?" para o painel público":""}.`);
  if(publicDashboard&&String(process.env.DASHBOARD_TRUST_PROXY||"").trim().toLowerCase()!=="true") throw new Error("Para publicar o painel no Skyhost, configure DASHBOARD_TRUST_PROXY=true para validar HTTPS e a origem atrás do proxy.");
  const requestedPort=Number(process.env.PORT||process.env.DASHBOARD_PORT||8787),port=Number.isInteger(requestedPort)&&requestedPort>=1&&requestedPort<=65535?requestedPort:8787;
  const host=publicDashboard?"0.0.0.0":"127.0.0.1";
  const adminToken=crypto.randomBytes(32).toString("hex"), adminSessionFile=dataPath("dashboard-admin-sessions.json"), savedAdminSessionHashes=loadJson(adminSessionFile,[]), adminSessionHashes=new Set(Array.isArray(savedAdminSessionHashes)?savedAdminSessionHashes.filter(x=>typeof x==="string"):[]), sessions=new Map(), rateLimits=new Map(), pendingEmailVerifications=new Map();
  const dashboardPage=path.join(__dirname,"web-dashboard.html"), storePage=path.join(__dirname,"web-store.html");
  const sendJson=(res,status,data)=>{res.writeHead(status,{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"});res.end(JSON.stringify(data));};
  const isSecureRequest=req=>Boolean(req.socket.encrypted || (process.env.DASHBOARD_TRUST_PROXY==="true" && String(req.headers["x-forwarded-proto"]||"").split(",")[0].trim()==="https"));
  const originIsSame=req=>{
    if(String(req.headers["sec-fetch-site"]||"")==="cross-site")return false;
    const origin=String(req.headers.origin||""); if(!origin)return false;
    const trustedProxy=process.env.DASHBOARD_TRUST_PROXY==="true";
    const scheme=req.socket.encrypted?"https":(trustedProxy&&String(req.headers["x-forwarded-proto"]||"").split(",")[0].trim()==="https"?"https":"http");
    return origin===`${scheme}://${req.headers.host}`;
  };
  const sendAdminAuth=(res)=>{res.writeHead(401,{"WWW-Authenticate":'Basic realm="PHZINNN Admin"',"Content-Type":"text/plain; charset=utf-8","Cache-Control":"no-store"});res.end("Autenticação necessária.");};
  const parseCookies=req=>Object.fromEntries(String(req.headers.cookie||"").split(";").map(x=>x.trim()).filter(Boolean).map(x=>{const i=x.indexOf("=");return i<0?[x,""]:[x.slice(0,i),decodeURIComponent(x.slice(i+1))];}));
  const adminOk=req=>{
    const token=parseCookies(req).phzinn_admin;
    if(token&&adminSessionHashes.has(crypto.createHash("sha256").update(token).digest("hex")))return true;
    return secureStringEqual(req.headers.authorization,"Basic "+Buffer.from("admin:"+password).toString("base64"));
  };
  const setAdminSession=(res,req)=>{
    let token=parseCookies(req).phzinn_admin,hash=token?crypto.createHash("sha256").update(token).digest("hex"):"";
    if(!token||!adminSessionHashes.has(hash)){token=crypto.randomBytes(32).toString("hex");hash=crypto.createHash("sha256").update(token).digest("hex");adminSessionHashes.add(hash);saveJson(adminSessionFile,[...adminSessionHashes]);}
    // Persistent browser cookie; visiting the panel renews it. The server-side hash survives bot restarts.
    res.setHeader("Set-Cookie",`phzinn_admin=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${10*365*24*60*60}${isSecureRequest(req)?"; Secure":""}`);
  };
  const currentAccount=req=>{
    const token=parseCookies(req).phzinn_session, session=token?sessions.get(token):null;
    if(!session||session.expiresAt<Date.now()){if(token)sessions.delete(token);return null;}
    const account=webAccounts.find(a=>a.id===session.accountId); return account?{token,session,account}:null;
  };
  const setSessionCookie=(res,token,maxAge,req)=>res.setHeader("Set-Cookie",`phzinn_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${isSecureRequest(req)?"; Secure":""}`);
  const makeSession=(res,account,req)=>{
    for(const [oldToken,oldSession] of sessions)if(oldSession.expiresAt<Date.now())sessions.delete(oldToken);
    const token=crypto.randomBytes(32).toString("hex"),session={accountId:account.id,csrf:crypto.randomBytes(24).toString("hex"),expiresAt:Date.now()+7*24*60*60*1000};
    sessions.set(token,session); setSessionCookie(res,token,7*24*60*60,req);
    return {account:{id:account.id,username:account.username,email:account.email||""},csrf:session.csrf};
  };
  const rateAllowed=(req,bucket,limit,windowMs)=>{
    const forwarded=process.env.DASHBOARD_TRUST_PROXY==="true"?String(req.headers["x-forwarded-for"]||"").split(",")[0].trim():"";
    const key=`${bucket}:${forwarded||req.socket.remoteAddress||"unknown"}`,now=Date.now(),entry=rateLimits.get(key);
    if(!entry||entry.until<=now){rateLimits.set(key,{count:1,until:now+windowMs});return true;}
    if(entry.count>=limit)return false;entry.count++;return true;
  };
  const readJson=async(req,maxBytes=32768)=>{
    let size=0,chunks=[];for await(const chunk of req){size+=chunk.length;if(size>maxBytes){const e=new Error("A solicitação passou do limite permitido.");e.status=413;throw e;}chunks.push(chunk);}
    if(!chunks.length)return {};try{return JSON.parse(Buffer.concat(chunks).toString("utf8"));}catch{const e=new Error("JSON inválido.");e.status=400;throw e;}
  };
  const requireSession=(req,res)=>{
    const found=currentAccount(req);if(!found){sendJson(res,401,{error:"Entre na sua conta para continuar."});return null;}return found;
  };
  const requireCsrf=(req,res,session,admin=false)=>{
    if(!originIsSame(req)){sendJson(res,403,{error:"Origem da solicitação inválida. Atualize a página e tente novamente."});return false;}
    const supplied=String(req.headers[admin?"x-dashboard-token":"x-csrf-token"]||"");
    const expected=admin?adminToken:session?.csrf;
    if(!secureStringEqual(supplied,expected)){sendJson(res,403,{error:"Token de segurança inválido. Atualize a página e tente novamente."});return false;}
    return true;
  };
  const smtpReady=()=>Boolean(String(process.env.SMTP_HOST||"").trim()&&String(process.env.SMTP_USER||"").trim()&&String(process.env.SMTP_PASSWORD||""));
  const sendVerificationCode=async(email,code)=>{
    if(!smtpReady())throw new Error("SMTP não configurado. Preencha SMTP_HOST, SMTP_PORT, SMTP_USER e SMTP_PASSWORD no .env.");
    const smtpPort=Number(process.env.SMTP_PORT||587),from=String(process.env.SMTP_FROM||process.env.SMTP_USER).trim(),transporter=nodemailer.createTransport({host:String(process.env.SMTP_HOST).trim(),port:smtpPort,secure:smtpPort===465,auth:{user:String(process.env.SMTP_USER).trim(),pass:String(process.env.SMTP_PASSWORD)},connectionTimeout:10000,greetingTimeout:10000,socketTimeout:15000});
    await transporter.sendMail({from,to:email,subject:"Código de verificação • PHZINNN",text:`Seu código de verificação é: ${code}\n\nEle expira em 10 minutos. Se você não solicitou este código, ignore esta mensagem.`,html:`<p>Seu código de verificação da PHZINNN é:</p><p style="font-size:28px;font-weight:bold;letter-spacing:6px">${code}</p><p>Ele expira em 10 minutos. Se você não solicitou este código, ignore esta mensagem.</p>`});
  };
  const sendWebOrderEmail=async order=>{
    const account=webAccounts.find(a=>a.id===order.userId);if(!account?.email)return "Não há e-mail cadastrado; o produto está salvo na biblioteca.";
    const host=String(process.env.SMTP_HOST||"").trim(),user=String(process.env.SMTP_USER||"").trim(),pass=String(process.env.SMTP_PASSWORD||"");
    if(!host||!user||!pass)return "O envio por e-mail ainda não foi configurado; o produto está salvo na biblioteca.";
    const smtpPort=Number(process.env.SMTP_PORT||587),from=String(process.env.SMTP_FROM||user).trim(),siteBase=String(process.env.STORE_PUBLIC_URL||`http://127.0.0.1:${process.env.DASHBOARD_PORT||8787}`).replace(/\/+$/ ,"");
    const rows=(order.items||[{productId:order.productId,quantity:1,productSnapshot:order.productSnapshot}]).map(item=>{const product=item.productSnapshot||order.productSnapshot||productById(item.productId)||{};return {name:String(product.name||"Produto"),quantity:Number(item.quantity||1),link:String(product.link||""),keys:order.confirmed&&Array.isArray(item.generatedKeys)?item.generatedKeys.map(entry=>String(entry.key||"")) : [],accountDelivery:isAccountProduct(productById(item.productId))||Array.isArray(item.deliveredAccounts)};});
    const escapeHtml=value=>String(value).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"}[c]));
    const lines=rows.flatMap(item=>[`• ${item.name} × ${item.quantity}${item.link?` — ${item.link}`:""}`,...(item.keys.length?item.keys.map((key,index)=>`  Key ${index+1}: ${key}`):[])]);
    const needsLibrary=rows.some(item=>!item.link||item.accountDelivery),text=`Olá, ${account.username}!\n\nSeu pagamento do pedido ${order.id} foi confirmado.\n\nProdutos:\n${lines.join("\n")}\n\n${needsLibrary?`Consulte os arquivos e suas contas na sua conta: ${siteBase}/loja-online\n\n`:""}Valor: ${money(order.cents)}\n`;
    const html=`<p>Olá, ${escapeHtml(account.username)}!</p><p>Seu pagamento do pedido <strong>${escapeHtml(order.id)}</strong> foi confirmado.</p><ul>${rows.map(item=>{let safeLink="";try{const u=new URL(item.link);if(["http:","https:"].includes(u.protocol))safeLink=u.href}catch{}return `<li>${escapeHtml(item.name)} × ${item.quantity}${safeLink?` — <a href="${escapeHtml(safeLink)}">Abrir produto</a>`:""}${item.keys.length?`<br>Keys: <code>${item.keys.map(escapeHtml).join("<br>")}</code>`:""}</li>`}).join("")}</ul>${needsLibrary?`<p>Consulte seus arquivos em <a href="${escapeHtml(`${siteBase}/loja-online`)}">Meus produtos</a>.</p>`:""}<p>Valor: ${escapeHtml(money(order.cents))}</p>`;
    const transporter=nodemailer.createTransport({host,port:smtpPort,secure:smtpPort===465,auth:{user,pass},connectionTimeout:10000,greetingTimeout:10000,socketTimeout:15000});
    await transporter.sendMail({from,to:account.email,subject:`Pagamento confirmado • Pedido ${order.id}`,text,html});
    order.emailSentAt=new Date().toISOString();saveJson(ordersFile,orders);return "Enviei a confirmação e os links dos produtos para o e-mail cadastrado.";
  };
  const accountPageData=(account,order)=>({
    id:order.id,status:order.confirmed?"confirmed":order.cancelled?"cancelled":"pending",createdAt:order.createdAt,cents:Number(order.cents||0),
    items:(order.items||[{productId:order.productId,quantity:1}]).map(item=>{const snapshot=item.productSnapshot||order.productSnapshot||{},current=productById(item.productId);return {productId:item.productId,name:snapshot.name||current?.name||"Produto",quantity:Number(item.quantity||1),link:order.confirmed?(snapshot.link||current?.link||""):"",generatorSite:order.confirmed?(snapshot.generatorSite||current?.generatorSite||""):"",keys:order.confirmed&&Array.isArray(item.generatedKeys)?item.generatedKeys.map(entry=>String(entry.key||"")):[],accountDeliveryMode:snapshot.accountDeliveryMode||current?.accountDeliveryMode||"name",accounts:order.confirmed&&Array.isArray(item.deliveredAccounts)?item.deliveredAccounts:[],hasFile:Boolean(snapshot.fileDelivery||current?.fileDelivery),downloadUrl:order.confirmed&&(snapshot.fileDelivery||current?.fileDelivery)?`/api/account/download/${encodeURIComponent(order.id)}/${encodeURIComponent(item.productId)}`:null};})
  });
  const sendFileDelivery=async(req,res,account,orderId,productId)=>{
    const order=orders[orderId];if(!order||order.source!=="web"||order.userId!==account.id||!order.confirmed)return sendJson(res,404,{error:"Arquivo indisponível."});
    const item=(order.items||[]).find(x=>x.productId===productId);const product=item?.productSnapshot||order.productSnapshot||productById(productId);const file=product?.fileDelivery;
    if(!file?.channelId||!file?.messageId)return sendJson(res,404,{error:"Este produto não possui arquivo para baixar."});
    try{
      const channel=await client.channels.fetch(file.channelId);const message=channel?.isTextBased()?await channel.messages.fetch(file.messageId):null;const attachment=message?.attachments?.first();
      if(!attachment)return sendJson(res,404,{error:"O arquivo de entrega não foi encontrado."});
      const response=await fetch(attachment.url);if(!response.ok)return sendJson(res,502,{error:"Não consegui buscar o arquivo de entrega."});
      const buffer=Buffer.from(await response.arrayBuffer()),name=String(attachment.name||file.fileName||"produto-download").replace(/[\r\n"\\]/g,"_"),asciiName=name.replace(/[^\x20-\x7E]/g,"_");
      res.writeHead(200,{"Content-Type":attachment.contentType||"application/octet-stream","Content-Length":buffer.length,"Content-Disposition":`attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(name)}`,"X-Content-Type-Options":"nosniff","Cache-Control":"private, no-store"});res.end(buffer);
    }catch(error){console.error("Falha ao servir arquivo da biblioteca web:",error.message);sendJson(res,502,{error:"Falha ao preparar o download."});}
  };
  const server=http.createServer((req,res)=>{handleDashboardRequest(req,res).catch(error=>{console.error("Erro no painel web:",error);if(!res.headersSent)sendJson(res,error.status||500,{error:error.status?error.message:"Erro interno no painel."});else res.destroy();});});
  async function handleDashboardRequest(req,res){
    const route=new URL(req.url||"/","http://localhost").pathname;
    if(route==="/health"&&req.method==="GET")return sendJson(res,200,{ok:true,service:"phzinnn-dashboard"});
    const publicPage=route==="/loja-online"||route==="/conta";
    const publicApi=route.startsWith("/api/auth/")||route.startsWith("/api/public/")||route==="/api/account/me"||route==="/api/account/library"||route.startsWith("/api/account/orders/")||route.startsWith("/api/account/download/");
    if(!publicPage&&!publicApi&&!adminOk(req))return sendAdminAuth(res);
    if(publicPage){
      if(req.method!=="GET")return sendJson(res,405,{error:"Método não permitido."});
      const supportUrl=JSON.stringify(String(process.env.DISCORD_SUPPORT_URL||"")).replace(/</g,"\\u003c");
      const html=fs.readFileSync(storePage,"utf8").replaceAll("__SUPPORT_URL__",supportUrl);
      res.writeHead(200,{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"});return res.end(html);
    }
    if(route==="/"&&req.method==="GET"){
      const html=fs.readFileSync(dashboardPage,"utf8").replaceAll("__DASHBOARD_TOKEN__",adminToken);
      setAdminSession(res,req);
      res.writeHead(200,{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"});return res.end(html);
    }
    if(route==="/api/stats"&&req.method==="GET"){
      const confirmed=financeRevenueOrders(),revenue=confirmed.reduce((n,o)=>n+orderRevenueCents(o),0),currentOrders=ordersSinceRevenueReset(),pending=currentOrders.filter(o=>o&&!o.confirmed&&!o.cancelled&&!o.refusedAt).length,metrics=sellerMetrics();
      return sendJson(res,200,{products:products.filter(p=>p.active!==false).length,orders:currentOrders.length,historicalOrders:Object.keys(orders).length,confirmed:confirmed.length,pending,revenueCents:revenue,sellers:Object.keys(metrics).length,commissionPercent:Number(v3Data.commissionPercent||0),lastBackupAt:v3Data.lastBackupAt||null,revenueResetAt:v3Data.revenueResetAt||null,excludedRevenueProductIds:v3Data.excludedRevenueProductIds||[]});
    }
    if(route==="/api/logs/transcripts"&&req.method==="GET"){
      const directory=dataPath("ticket-transcripts");let files=[];
      try{files=fs.readdirSync(directory,{withFileTypes:true}).filter(entry=>entry.isFile()&&/^[\w.-]+\.txt$/i.test(entry.name)).map(entry=>{const stat=fs.statSync(path.join(directory,entry.name));return {name:entry.name,updatedAt:stat.mtime.toISOString(),bytes:stat.size};}).sort((a,b)=>new Date(b.updatedAt)-new Date(a.updatedAt)).slice(0,500);}catch(error){if(error.code!=="ENOENT")throw error;}
      return sendJson(res,200,{transcripts:files});
    }
    const transcriptMatch=route.match(/^\/api\/logs\/transcripts\/([^/]+)$/);
    if(transcriptMatch&&req.method==="GET"){
      const fileName=decodeURIComponent(transcriptMatch[1]);if(path.basename(fileName)!==fileName||!/^[\w.-]+\.txt$/i.test(fileName))return sendJson(res,400,{error:"Nome de transcrição inválido."});
      const filePath=path.join(dataDir,"ticket-transcripts",fileName);if(!fs.existsSync(filePath)||!fs.statSync(filePath).isFile())return sendJson(res,404,{error:"Transcrição não encontrada."});
      const safeName=fileName.replace(/[\r\n"\\]/g,"_");res.writeHead(200,{"Content-Type":"text/plain; charset=utf-8","Content-Length":fs.statSync(filePath).size,"Content-Disposition":`attachment; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,"X-Content-Type-Options":"nosniff","Cache-Control":"private, no-store"});return fs.createReadStream(filePath).pipe(res);
    }
    if(route==="/api/logs"&&req.method==="GET"){
      const recentOrders=Object.values(orders).sort((a,b)=>new Date(b.confirmedAt||b.createdAt||0)-new Date(a.confirmedAt||a.createdAt||0)).slice(0,200),ids=new Set();
      for(const order of recentOrders){if(!order.source&&order.userId)ids.add(String(order.userId));if(order.confirmedBy&&order.confirmedBy!=="web-dashboard")ids.add(String(order.confirmedBy));}
      for(const entry of ownerLogs.slice(0,200))if(entry.userId&&entry.userId!=="web-dashboard"&&!entry.userTag)ids.add(String(entry.userId));
      for(const move of stockMovements.slice(0,200))if(move.userId&&move.userId!=="web-dashboard")ids.add(String(move.userId));
      const userNames=new Map();await Promise.all([...ids].slice(0,100).map(async id=>{let user=client.users.cache.get(id);if(!user)user=await client.users.fetch(id).catch(()=>null);if(user)userNames.set(id,String(user.globalName||user.username||"Comprador Discord"));}));
      const resolvedName=id=>id==="web-dashboard"?"Administrador do painel web":userNames.get(String(id||""))||"Usuário Discord";
      const purchases=recentOrders.map(order=>({at:order.createdAt||order.confirmedAt||null,buyerName:String(order.buyerName||order.accountUsername||resolvedName(order.userId)),products:(order.items||[{productId:order.productId,quantity:1,productSnapshot:order.productSnapshot}]).map(item=>({name:item.productSnapshot?.name||order.productSnapshot?.name||productById(item.productId)?.name||"Produto removido",quantity:Number(item.quantity||1)})),cents:Number(order.cents||0),status:order.confirmed?"Confirmado":order.cancelled?"Cancelado":order.refusedAt?"Recusado":"Pendente",confirmedAt:order.confirmedAt||null,confirmedByName:order.confirmed?(order.confirmedByName||resolvedName(order.confirmedBy)):"—"}));
      const admin=ownerLogs.slice(0,300).map(entry=>({at:entry.at||null,actorName:entry.userTag||resolvedName(entry.userId),action:String(entry.action||"Ação administrativa"),details:String(entry.details||"")}));
      const logsOf=type=>systemLogs.filter(entry=>entry.type===type).slice(0,300).map(entry=>({at:entry.at||null,title:String(entry.title||"Registro"),details:String(entry.description||"")}));
      const inventory=stockMovements.slice(0,300).map(move=>({at:move.at||null,productName:String(move.productName||productById(move.productId)?.name||"Produto removido"),type:String(move.type||"Movimentação"),quantity:Number(move.quantity||0),before:move.before??null,after:move.after??null,actorName:resolvedName(move.userId)}));
      return sendJson(res,200,{purchases,admin,tickets:logsOf("tickets"),server:logsOf("server"),members:logsOf("members"),inventory});
    }
    if(route==="/api/public/products"&&req.method==="GET"){
      return sendJson(res,200,{products:products.filter(p=>p.active!==false&&productServiceStatus(p)==="on"&&storeById(p.storeId)?.active!==false&&(p.link||p.fileDelivery||isAccountProduct(p))).map(p=>({id:p.id,name:p.name,storeId:p.storeId||"principal",category:p.category||"Geral",cents:p.cents,stock:Number.isInteger(p.stock)?availableStock(p):null,available:!Number.isInteger(p.stock)||availableStock(p)>0})),stores:stores.filter(s=>s.active!==false).map(s=>({id:s.id,name:s.name,panelSubtitle:s.panelSubtitle||"",bannerUrl:s.bannerUrl||""}))});
    }
    if(route==="/api/auth/register"&&req.method==="POST"){
      if(!originIsSame(req))return sendJson(res,403,{error:"Origem inválida."});
      if(!isSecureRequest(req)&&!(["127.0.0.1","localhost","::1"].includes(host)))return sendJson(res,426,{error:"Para criar contas, configure o painel atrás de HTTPS."});
      if(!rateAllowed(req,"register",25,15*60*1000))return sendJson(res,429,{error:"Muitas tentativas de cadastro neste endereço. Aguarde alguns minutos e tente novamente."});
      const body=await readJson(req,4096),username=String(body.username||"").trim(),usernameKey=username.toLocaleLowerCase("pt-BR"),email=String(body.email||"").trim(),emailKey=email.toLocaleLowerCase("pt-BR"),passwordText=String(body.password||"");
      if(!/^[\p{L}\p{N}_.-]{3,24}$/u.test(username))return sendJson(res,400,{error:"O usuário deve ter 3 a 24 letras, números, ponto, hífen ou underline."});
      if(email.length>254||!(/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/).test(email))return sendJson(res,400,{error:"Informe um endereço de e-mail válido."});
      if(passwordText.length<10||passwordText.length>128)return sendJson(res,400,{error:"A senha deve ter entre 10 e 128 caracteres."});
      if(webAccounts.some(a=>a.usernameKey===usernameKey))return sendJson(res,409,{error:"Esse nome de usuário já está em uso."});
      if(webAccounts.some(a=>String(a.emailKey||a.email||"").toLocaleLowerCase("pt-BR")===emailKey))return sendJson(res,409,{error:"Esse e-mail já está cadastrado."});
      if(!smtpReady())return sendJson(res,503,{error:"O cadastro precisa de e-mail verificado. Configure o SMTP no .env e reinicie o bot."});
      for(const [id,pending] of pendingEmailVerifications)if(pending.expiresAt<Date.now()||pending.emailKey===emailKey||pending.usernameKey===usernameKey)pendingEmailVerifications.delete(id);
      const salt=crypto.randomBytes(16).toString("hex"),passwordHash=await new Promise((resolve,reject)=>crypto.scrypt(passwordText,salt,64,{N:16384,r:8,p:1,maxmem:64*1024*1024},(err,key)=>err?reject(err):resolve(key.toString("hex"))));
      const code=String(crypto.randomInt(0,1000000)).padStart(6,"0"),verificationId=crypto.randomBytes(18).toString("hex");
      const pending={id:verificationId,username,usernameKey,email,emailKey,salt,passwordHash,codeHash:crypto.createHash("sha256").update(code).digest("hex"),expiresAt:Date.now()+10*60*1000,attempts:0};
      pendingEmailVerifications.set(verificationId,pending);
      try{await sendVerificationCode(email,code);}catch(error){pendingEmailVerifications.delete(verificationId);console.error("Falha ao enviar código de verificação:",error.message);return sendJson(res,502,{error:"Não consegui enviar o código. Confira as configurações SMTP e tente novamente."});}
      const maskedEmail=email.replace(/^(.{1,2})[^@]*(@.*)$/,"$1***$2");
      return sendJson(res,200,{verificationRequired:true,verificationId,email:maskedEmail});
    }
    if(route==="/api/auth/verify-email"&&req.method==="POST"){
      if(!originIsSame(req))return sendJson(res,403,{error:"Origem inválida."});
      if(!rateAllowed(req,"verify-email",25,15*60*1000))return sendJson(res,429,{error:"Muitas tentativas de verificação. Aguarde alguns minutos."});
      const body=await readJson(req,4096),verificationId=String(body.verificationId||""),code=String(body.code||""),pending=pendingEmailVerifications.get(verificationId);
      if(!pending)return sendJson(res,400,{error:"Código inválido ou cadastro expirado. Faça o cadastro novamente."});
      if(pending.expiresAt<Date.now()){pendingEmailVerifications.delete(verificationId);return sendJson(res,400,{error:"O código expirou. Faça o cadastro novamente."});}
      if(pending.attempts>=5){pendingEmailVerifications.delete(verificationId);return sendJson(res,429,{error:"Limite de códigos incorretos. Faça o cadastro novamente."});}
      const candidate=crypto.createHash("sha256").update(code).digest("hex");
      if(!/^\d{6}$/.test(code)||!secureStringEqual(candidate,pending.codeHash)){pending.attempts++;return sendJson(res,400,{error:`Código incorreto. Restam ${Math.max(0,5-pending.attempts)} tentativas.`});}
      if(webAccounts.some(a=>a.usernameKey===pending.usernameKey||String(a.emailKey||a.email||"").toLocaleLowerCase("pt-BR")===pending.emailKey)){pendingEmailVerifications.delete(verificationId);return sendJson(res,409,{error:"Esse usuário ou e-mail já foi cadastrado. Faça login."});}
      const account={id:crypto.randomBytes(12).toString("hex"),username:pending.username,usernameKey:pending.usernameKey,email:pending.email,emailKey:pending.emailKey,salt:pending.salt,passwordHash:pending.passwordHash,emailVerifiedAt:new Date().toISOString(),createdAt:new Date().toISOString()};
      pendingEmailVerifications.delete(verificationId);webAccounts.push(account);saveJson(webAccountsFile,webAccounts);
      return sendJson(res,201,makeSession(res,account,req));
    }
    if(route==="/api/auth/login"&&req.method==="POST"){
      if(!originIsSame(req))return sendJson(res,403,{error:"Origem inválida."});
      if(!isSecureRequest(req)&&!(["127.0.0.1","localhost","::1"].includes(host)))return sendJson(res,426,{error:"Para entrar, configure o painel atrás de HTTPS."});
      if(!rateAllowed(req,"login",10,15*60*1000))return sendJson(res,429,{error:"Muitas tentativas. Aguarde alguns minutos."});
      const body=await readJson(req,4096),usernameKey=String(body.username||"").trim().toLocaleLowerCase("pt-BR"),account=webAccounts.find(a=>a.usernameKey===usernameKey),passwordText=String(body.password||"");
      if(!account||passwordText.length>128)return sendJson(res,401,{error:"Usuário ou senha incorretos."});
      const candidate=await new Promise((resolve,reject)=>crypto.scrypt(passwordText,account.salt,64,{N:16384,r:8,p:1,maxmem:64*1024*1024},(err,key)=>err?reject(err):resolve(key.toString("hex"))));
      if(!secureStringEqual(candidate,account.passwordHash))return sendJson(res,401,{error:"Usuário ou senha incorretos."});
      const session=makeSession(res,account,req);return sendJson(res,200,session);
    }
    if(route==="/api/account/me"&&req.method==="GET"){
      const found=requireSession(req,res);if(!found)return;return sendJson(res,200,{account:{id:found.account.id,username:found.account.username,email:found.account.email||""},csrf:found.session.csrf});
    }
    if(route==="/api/auth/logout"&&req.method==="POST"){
      const found=requireSession(req,res);if(!found)return;if(!requireCsrf(req,res,found.session))return;
      sessions.delete(found.token);setSessionCookie(res,"",0);return sendJson(res,200,{ok:true});
    }
    if(route==="/api/public/orders"&&req.method==="POST"){
      const found=requireSession(req,res);if(!found)return;if(!requireCsrf(req,res,found.session))return;
      if(!isSecureRequest(req)&&!(["127.0.0.1","localhost","::1"].includes(host)))return sendJson(res,426,{error:"Para comprar, configure o site atrás de HTTPS."});
      if(!rateAllowed(req,"order",8,10*60*1000))return sendJson(res,429,{error:"Muitas tentativas de compra. Aguarde alguns minutos."});
      if(!mercadoPagoAccessToken)return sendJson(res,503,{error:"O pagamento automático ainda não está configurado no bot."});
      const body=await readJson(req,4096),product=productById(String(body.productId||"")),quantity=Number(body.quantity||1);
      if(!product||product.active===false||productServiceStatus(product)!=="on"||storeById(product.storeId)?.active===false)return sendJson(res,404,{error:"Produto indisponível ou em manutenção."});
      if(!product.link&&!product.fileDelivery&&!isAccountProduct(product))return sendJson(res,409,{error:"Este produto ainda não tem link, arquivo ou contas de entrega configurados."});
      if(!Number.isSafeInteger(quantity)||quantity<1||quantity>10)return sendJson(res,400,{error:"A quantidade deve ser de 1 a 10."});
      if(availableStock(product)<quantity)return sendJson(res,409,{error:`Estoque insuficiente. Disponível: ${availableStock(product)}.`});
      const total=product.cents*quantity,orderId=`WEB${Date.now().toString(36).toUpperCase()}${crypto.randomBytes(5).toString("hex").toUpperCase()}`;
      const mp=await createMercadoPagoPixOrder({orderId,amountCents:total,payerEmail:found.account.email,description:product.name}),pixPayload=mp.qrCode,qrDataUrl=`data:image/png;base64,${mp.qrBase64}`;
      const snapshot={name:product.name,category:product.category||"Geral",link:product.link||"",generatorSite:product.generatorSite||"",fileDelivery:product.fileDelivery||null,storeId:product.storeId,accountDelivery:product.accountDelivery===true,accountDeliveryMode:product.accountDeliveryMode||"name"};
      orders[orderId]={id:orderId,source:"web",paymentProvider:"mercadopago",payerEmail:found.account.email,mpOrderId:mp.id,mpPaymentId:mp.paymentId,mpStatus:mp.status,mpPixCode:mp.qrCode,mpTicketUrl:mp.ticketUrl,userId:found.account.id,accountUsername:found.account.username,buyerName:found.account.username,productId:product.id,items:[{productId:product.id,quantity,unitCents:product.cents,productSnapshot:snapshot}],productSnapshot:snapshot,originalCents:total,discountCents:0,cents:total,couponCode:null,confirmed:false,cancelled:false,assignedTo:null,guildId:null,channelId:null,createdAt:new Date().toISOString()};
      saveJson(ordersFile,orders);return sendJson(res,201,{orderId,pixPayload,qrDataUrl,cents:total,productName:product.name});
    }
    if(route==="/api/account/library"&&req.method==="GET"){
      const found=requireSession(req,res);if(!found)return;
      const owned=Object.values(orders).filter(o=>o?.source==="web"&&o.userId===found.account.id).sort((a,b)=>new Date(b.createdAt)-new Date(a.createdAt));
      const pending=owned.filter(o=>!o.confirmed&&!o.cancelled).map(o=>accountPageData(found.account,o));
      const items=owned.filter(o=>o.confirmed).flatMap(o=>accountPageData(found.account,o).items.map(i=>({...i,orderId:o.id,createdAt:o.confirmedAt||o.createdAt})));
      return sendJson(res,200,{items,pending,orders:owned.map(o=>({id:o.id,status:o.confirmed?"confirmed":o.cancelled?"cancelled":"pending",cents:o.cents,createdAt:o.createdAt}))});
    }
    const orderStatusMatch=route.match(/^\/api\/account\/orders\/([^/]+)$/);
    if(orderStatusMatch&&req.method==="GET"){
      const found=requireSession(req,res),id=decodeURIComponent(orderStatusMatch[1]);if(!found)return;const order=orders[id];
      if(!order||order.source!=="web"||order.userId!==found.account.id)return sendJson(res,404,{error:"Pedido não encontrado."});
      return sendJson(res,200,accountPageData(found.account,order));
    }
    const downloadMatch=route.match(/^\/api\/account\/download\/([^/]+)\/([^/]+)$/);
    if(downloadMatch&&req.method==="GET"){
      const found=requireSession(req,res);if(!found)return;return sendFileDelivery(req,res,found.account,decodeURIComponent(downloadMatch[1]),decodeURIComponent(downloadMatch[2]));
    }
    const adminApi=route.startsWith("/api/products")||route==="/api/stores"||route==="/api/coupon-panel-settings"||route==="/api/web-orders"||route.startsWith("/api/web-orders/")||route.startsWith("/api/discord/");
    if(adminApi&&!adminOk(req))return sendAdminAuth(res);
    if(adminApi&&["POST","PUT","DELETE"].includes(req.method)&&!requireCsrf(req,res,null,true))return;
    if(route==="/api/stores"&&req.method==="GET")return sendJson(res,200,{stores});
    if(route==="/api/stores"&&req.method==="PUT"){
      const body=await readJson(req),store=storeById(String(body.storeId||"")),title=String(body.title||"").trim(),description=String(body.description||"").trim();
      if(!store)return sendJson(res,404,{error:"Loja não encontrada."});
      if(title.length<2||title.length>60)return sendJson(res,400,{error:"O título da loja deve ter de 2 a 60 caracteres."});
      if(description.length>500)return sendJson(res,400,{error:"A descrição deve ter até 500 caracteres."});
      const descriptionMode=String(body.descriptionMode||store.descriptionMode||"product-names");if(!["product-descriptions","product-names"].includes(descriptionMode))return sendJson(res,400,{error:"Escolha um modo de descrição válido."});
      store.name=title;store.panelDescription=description;store.descriptionMode=descriptionMode;saveStores(store.id);
      await refreshStorePanelsNow(null,store.id);
      ownerLogs.unshift({at:new Date().toISOString(),userId:"web-dashboard",userTag:"Painel local",guildId:null,action:"Configuração da loja atualizada",details:`${title}${description?` — ${description}`:" — descrição vazia (exibindo produtos)"}`});ownerLogs=ownerLogs.slice(0,1000);saveJson(ownerLogsFile,ownerLogs);
      return sendJson(res,200,{ok:true,message:`Título e descrição da loja “${title}” foram salvos e os painéis foram atualizados.`});
    }
    if(route==="/api/discord/servers"&&req.method==="GET"){
      return sendJson(res,200,{servers:[...client.guilds.cache.values()].map(g=>({id:g.id,name:g.name,profileType:serverProfile(g.id)?.type||"",channels:g.channels.cache.filter(c=>c.type===ChannelType.GuildText).map(c=>({id:c.id,name:c.name})).sort((a,b)=>a.name.localeCompare(b.name)),roles:g.roles.cache.filter(r=>r.id!==g.id).map(r=>({id:r.id,name:r.name})).sort((a,b)=>a.name.localeCompare(b.name))}))});
    }
    if(route==="/api/discord/summary"&&req.method==="GET"){
      const gId=new URL(req.url||"/","http://localhost").searchParams.get("guildId"),guild=client.guilds.cache.get(String(gId||""));
      if(!guild)return sendJson(res,404,{error:"Servidor não encontrado ou o bot não está nele."});
      const guildOrders=Object.entries(orders).filter(([,o])=>String(o?.guildId||"")===guild.id),confirmed=guildOrders.filter(([,o])=>orderRevenueCents(o)>0),revenue=confirmed.reduce((n,[,o])=>n+orderRevenueCents(o),0),tickets=guild.channels.cache.filter(c=>c.type===ChannelType.GuildText&&String(c.topic||"").startsWith("MSA:")&&!String(c.topic||"").startsWith("MSA:cart:"));
      const loyalty=loyaltySettingsForGuild(guild.id);
      return sendJson(res,200,{guild:{id:guild.id,name:guild.name},serverProfile:serverProfile(guild.id),loyaltySettings:LOYALTY_TIERS.map(t=>({key:t.key,name:t.name,points:t.points,roleId:loyalty.roles[t.key]||"",percent:Number(loyalty.discounts[t.key]||0)})),products:products.length,productCatalog:products.map(p=>({id:p.id,name:p.name,serviceStatus:productServiceStatus(p),stock:Number.isInteger(p.stock)?availableStock(p):null,accountDelivery:isAccountProduct(p),accountStock:isAccountProduct(p)?availableStock(p):null,cents:Number(p.cents||0),revenueExcluded:(v3Data.excludedRevenueProductIds||[]).includes(p.id)})),ordersSinceReset:ordersSinceRevenueReset(guildOrders.map(([,o])=>o)).length,historicalOrders:guildOrders.length,confirmed:confirmed.length,revenue,revenueResetAt:v3Data.revenueResetAt||null,openTickets:tickets.size,maintenance:Boolean(botSettings.maintenance),welcomeBanner:{configured:Boolean(botSettings.welcomeBannerFile),fileName:path.basename(String(botSettings.welcomeBannerFile||""))},promoterApprovalSettings:promoterApprovalConfig(guild.id),antiRaid:antiRaidSettingsForGuild(guild.id),promoterApplications:Object.values(promoterState.applications).filter(application=>String(application.guildId||"")===guild.id).map(application=>({...application,proof:undefined,proofUrl:"",proofFileName:""})),promoters:Object.values(promoterState.profiles).filter(profile=>String(profile.guildId||"")===guild.id).map(profile=>({...profile,liveElapsedMs:profile.liveStartedAt?Math.max(0,Date.now()-new Date(profile.liveStartedAt).getTime()):0,totalLiveMs:Number(profile.totalLiveMs||0)+(profile.liveStartedAt?Math.max(0,Date.now()-new Date(profile.liveStartedAt).getTime()):0)})),freeProductAdmins:freeProductAdminIds(guild.id),stock:stockMovements.slice(0,20).map(m=>({...m,userId:undefined,actorName:m.userId==="web-dashboard"?"Administrador do painel web":client.users.cache.get(String(m.userId||""))?.globalName||client.users.cache.get(String(m.userId||""))?.username||"Equipe"})),orders:guildOrders.sort((a,b)=>new Date(b[1]?.createdAt||0)-new Date(a[1]?.createdAt||0)).slice(0,50).map(([id,o])=>({id,buyerName:o?.buyerName||o?.accountUsername||client.users.cache.get(String(o?.userId||""))?.globalName||client.users.cache.get(String(o?.userId||""))?.username||"Comprador",createdAt:o?.createdAt||null,confirmed:Boolean(o?.confirmed),cancelled:Boolean(o?.cancelled),product:(o?.items||[{productId:o?.productId,productSnapshot:o?.productSnapshot,quantity:1}]).map(i=>`${i.productSnapshot?.name||productById(i.productId)?.name||"Produto removido"} × ${i.quantity||1}`).join(", "),cents:Number(o?.cents||0),confirmedAt:o?.confirmedAt||null,confirmedByName:o?.confirmed?(o?.confirmedByName||client.users.cache.get(String(o?.confirmedBy||""))?.globalName||client.users.cache.get(String(o?.confirmedBy||""))?.username||"Equipe"):"—"})),tickets:tickets.map(c=>({id:c.id,name:c.name,sale:String(c.topic||"").startsWith("MSA:sale:")})),logs:ownerLogs.filter(l=>String(l.guildId||"")===guild.id).slice(0,20),sellers:sellerState.queue.filter(id=>sellerState.online?.[id]),sellerStats:sellerState.stats||{},coupons:Object.values(coupons),stores,maintenance:Boolean(botSettings.maintenance),notification:{channelId:botSettings.notificationChannelId||"",...(recurringNotificationConfig())},pix:{key:pixSettings.key||"",name:pixSettings.name||"",city:pixSettings.city||""},verification:{roleId:verificationSettings.roleId||"",channelId:verificationSettings.channelId||""}});
    }
    if(route==="/api/discord/action"&&req.method==="POST"){
      const body=await readJson(req,36*1024*1024),guild=client.guilds.cache.get(String(body.guildId||"")),action=String(body.action||""),channelId=String(body.channelId||"");
      if(!guild)return sendJson(res,404,{error:"Escolha um servidor onde o bot esteja conectado."});
      const channel=channelId?guild.channels.cache.get(channelId):null;
      try{
        let message="Ação concluída.";
        if(action==="server-profile"){
          const type=String(body.profileType||"");if(!SERVER_PROFILE_TYPES.has(type))return sendJson(res,400,{error:"Escolha Organização, Loja, Comunidade ou Personalizado."});setServerProfile(guild.id,type);message=`Tipo deste servidor salvo como ${({organization:"Organização",store:"Loja",community:"Comunidade",custom:"Personalizado"})[type]}.`;
        }else if(action==="org-queues-publish"){
          if(serverProfile(guild.id)?.type!=="organization")return sendJson(res,400,{error:"Configure este servidor como Organização primeiro."});const created=await publishOrgQueuePanel(guild);message=`3 categorias e 18 canais de filas criados/atualizados (${Object.keys(created.panels).length} filas).`;
        }else if(action==="org-stake-values"){
          if(serverProfile(guild.id)?.type!=="organization")return sendJson(res,400,{error:"Configure este servidor como Organização primeiro."});const state=orgGuildState(guild.id);let values;try{values=parseOrgStakeValues(Array.isArray(body.stakeValues)?body.stakeValues.join(","):"");}catch(error){return sendJson(res,400,{error:error.message});}state.stakeValues=values;saveOrgQueueState();if(Object.keys(state.panels||{}).length)await publishOrgQueuePanel(guild);message=`Valores das filas salvos em ordem decrescente: ${values.join(", ")} moedas.`;
        }else if(action==="org-basic-channels"){
          if(serverProfile(guild.id)?.type!=="organization")return sendJson(res,400,{error:"Configure este servidor como Organização primeiro."});const created=await createVerificationAndTicketChannels(guild);message=`Somente os canais #✅・verificação (${created.verification.channelId}) e #🎫・abrir-ticket (${created.ticket.channelId}) foram criados/atualizados.`;
        }else if(action==="org-coins"){
          if(serverProfile(guild.id)?.type!=="organization")return sendJson(res,400,{error:"Configure este servidor como Organização primeiro."});const userId=String(body.userId||""),mode=String(body.mode||""),amount=Number(body.amount);if(!/^\d{17,20}$/.test(userId)||!["add","remove"].includes(mode)||!Number.isSafeInteger(amount)||amount<0||amount>1000000)return sendJson(res,400,{error:"Informe membro, ação adicionar/retirar e quantidade válida (0 a 1.000.000)."});const state=orgGuildState(guild.id),before=Math.max(0,Number(state.wallets[userId])||0);state.wallets[userId]=mode==="add"?before+amount:Math.max(0,before-amount);saveOrgQueueState();await refreshOrgQueuePanel(guild.id);message=`Pontos de <@${userId}> atualizados para ${state.wallets[userId]}.`;
        }else if(action==="upload-download"){
          const product=productById(String(body.productId||"")),storageId=String(botSettings.fileStorageChannelId||process.env.FILE_STORAGE_CHANNEL_ID||""),storage=guild.channels.cache.get(storageId),fileName=String(body.fileName||"produto-download").replace(/[\\/\r\n]/g,"_").slice(0,180),mime=String(body.contentType||"application/octet-stream");
          if(!product)return sendJson(res,404,{error:"Produto não encontrado."});
          if(!storage||storage.type!==ChannelType.GuildText)return sendJson(res,400,{error:"Canal privado de arquivos não configurado neste servidor. Use Conectar canais automaticamente ou configure FILE_STORAGE_CHANNEL_ID."});
          const encoded=String(body.fileBase64||"").replace(/^data:[^,]*;base64,/,"");if(!encoded||!/^[A-Za-z0-9+/]*={0,2}$/.test(encoded))return sendJson(res,400,{error:"Arquivo inválido."});
          const buffer=Buffer.from(encoded,"base64");if(!buffer.length||buffer.length>25*1024*1024)return sendJson(res,413,{error:"O arquivo precisa ter até 25 MB."});
          const stored=await storage.send({content:`📦 Arquivo de entrega do produto **${product.name}** • enviado pelo painel web`,files:[new AttachmentBuilder(buffer,{name:fileName,description:`Download de ${product.name}`})]});
          const attachment=stored.attachments.first();if(!attachment)return sendJson(res,500,{error:"O Discord não retornou o arquivo enviado."});
          product.fileDelivery={channelId:storage.id,messageId:stored.id,fileName:attachment.name||fileName,contentType:attachment.contentType||mime};saveProducts(product.storeId);
          message=`Download ${fileName} vinculado ao produto ${product.name}.`;
        }else if(action==="link-download"){
          const product=productById(String(body.productId||"")),rawLink=String(body.link||"").trim();if(!product)return sendJson(res,404,{error:"Produto não encontrado."});
          let parsed;try{parsed=new URL(rawLink);}catch{}if(!parsed||!["http:","https:"].includes(parsed.protocol)||parsed.username||parsed.password||rawLink.length>2000)return sendJson(res,400,{error:"Informe um link HTTP ou HTTPS válido, com até 2000 caracteres."});
          product.link=parsed.href;delete product.fileDelivery;saveProducts(product.storeId);message=`Link de download vinculado ao produto ${product.name}.`;
        }else if(action==="publish-promoter-panel"){
          if(!channel?.isTextBased())return sendJson(res,400,{error:"Escolha um canal de texto deste servidor."});const posted=await publishPromoterPublicPanel(guild,channel);message=`Painel público de divulgação publicado ou atualizado em #${channel.name}.`;auditAction(ownerId,"Publicar painel público de divulgação",`#${channel.name}; mensagem ${posted.id}`,guild);
        }else if(action==="publish-store"||action==="publish-support"||action==="publish-verification"){
          if(!channel?.isTextBased())return sendJson(res,400,{error:"Escolha um canal de texto deste servidor."});
          const payload=action==="publish-store"?storePanel():action==="publish-support"?supportPanel():verificationPanel();const posted=await channel.send(payload);if(action==="publish-store"){rememberStorePanel(guild.id,channel.id,posted.id);await lockStoreChannel(channel);}message=`Painel publicado em #${channel.name}.`;
        }else if(action==="setup-channels"){
          const result=await setupStoreChannels(guild);message=`Canais conectados no servidor ${guild.name}. Loja: #${result.publicChannels.shop.name}; suporte: #${result.publicChannels.support.name}.`;
        }else if(action==="anti-raid"){
          const enabled=body.enabled===true,joinThreshold=Number(body.joinThreshold),windowSeconds=Number(body.windowSeconds),newAccountHours=Number(body.newAccountHours),timeoutMinutes=Number(body.timeoutMinutes),raidDurationMinutes=Number(body.raidDurationMinutes);if(!Number.isInteger(joinThreshold)||joinThreshold<3||joinThreshold>50||!Number.isInteger(windowSeconds)||windowSeconds<5||windowSeconds>120||!Number.isInteger(newAccountHours)||newAccountHours<1||newAccountHours>720||!Number.isInteger(timeoutMinutes)||timeoutMinutes<1||timeoutMinutes>10080||!Number.isInteger(raidDurationMinutes)||raidDurationMinutes<1||raidDurationMinutes>1440)return sendJson(res,400,{error:"Confira os limites: 3–50 entradas, 5–120 segundos, idade de conta 1–720 horas e durações até 7 dias."});botSettings.antiRaidByGuild=botSettings.antiRaidByGuild||{};const previous=botSettings.antiRaidByGuild[guild.id]||{};botSettings.antiRaidByGuild[guild.id]={...previous,enabled,joinThreshold,windowSeconds,newAccountHours,timeoutMinutes,raidDurationMinutes,updatedAt:new Date().toISOString(),updatedBy:ownerId||"painel-web"};saveBotSettings();auditAction(ownerId,"Configurar anti-raid",`${enabled?"ativado":"desativado"} • ${joinThreshold} membros/${windowSeconds}s • contas novas <${newAccountHours}h: timeout ${timeoutMinutes}min`,guild);if(!enabled)antiRaidActiveUntil.delete(guild.id);message=`Anti-raid ${enabled?"ativado":"desativado"}. Limite: ${joinThreshold} entradas em ${windowSeconds}s; timeout de ${timeoutMinutes}min para contas com menos de ${newAccountHours}h.`;
      }else if(action==="anti-raid-bots"){
          const mode=String(body.mode||""),botId=String(body.botId||"").replace(/\D/g,"");if(!["add","remove"].includes(mode)||!/^[0-9]{17,20}$/.test(botId))return sendJson(res,400,{error:"Informe adicionar/remover e um ID de bot válido (17 a 20 dígitos)."});botSettings.antiRaidByGuild=botSettings.antiRaidByGuild||{};const saved=botSettings.antiRaidByGuild[guild.id]||{};saved.approvedBotIds=Array.isArray(saved.approvedBotIds)?saved.approvedBotIds.map(String):[];if(mode==="add"){if(!saved.approvedBotIds.includes(botId))saved.approvedBotIds.push(botId);message="Bot autorizado. Agora ele pode ser adicionado ao servidor.";}else{saved.approvedBotIds=saved.approvedBotIds.filter(id=>id!==botId);message="Bot removido da lista de autorizados; se entrar novamente, será removido.";}botSettings.antiRaidByGuild[guild.id]=saved;saveBotSettings();auditAction(ownerId,mode==="add"?"Autorizar bot no servidor":"Revogar autorização de bot",botId,guild);
        }else if(action==="maintenance"){
          botSettings.maintenance=!botSettings.maintenance;saveBotSettings();message=botSettings.maintenance?"Modo manutenção ativado; compras bloqueadas.":"Modo manutenção desativado; compras liberadas.";
        }else if(action==="finance-reset"){
          v3Data.revenueResetAt=new Date().toISOString();saveV3();auditAction(ownerId,"Zerar totais de renda",`Contagem de renda e pedidos desde ${v3Data.revenueResetAt}; pedidos antigos preservados`,guild);message="Totais de renda e pedidos zerados a partir de agora. O histórico dos pedidos foi mantido.";
        }else if(action==="finance-product"){
          const product=productById(String(body.productId||""));if(!product)return sendJson(res,404,{error:"Produto não encontrado."});v3Data.excludedRevenueProductIds=Array.isArray(v3Data.excludedRevenueProductIds)?v3Data.excludedRevenueProductIds:[];const exclude=body.exclude===true;if(exclude&&!v3Data.excludedRevenueProductIds.includes(product.id))v3Data.excludedRevenueProductIds.push(product.id);if(!exclude)v3Data.excludedRevenueProductIds=v3Data.excludedRevenueProductIds.filter(id=>id!==product.id);saveV3();auditAction(ownerId,exclude?"Excluir produto das rendas":"Incluir produto nas rendas",`${product.name} (${product.id})`,guild);message=exclude?`O valor de **${product.name}** foi removido dos totais de renda.`:`O valor de **${product.name}** voltou a contar nos totais de renda.`;
        }else if(action==="promoter-approval-settings"){
          const autoApprove=body.autoApprove===true,minAge=Number(body.minAge),minFollowers=Number(body.minFollowers);if(!Number.isInteger(minAge)||minAge<13||minAge>99||!Number.isSafeInteger(minFollowers)||minFollowers<0||minFollowers>1000000000)return sendJson(res,400,{error:"Idade deve ser de 13 a 99 e seguidores de 0 a 1 bilhão."});promoterState.approvalSettings[guild.id]={autoApprove,minAge,minFollowers,updatedAt:new Date().toISOString(),updatedBy:ownerId||"painel-web"};savePromoterState();let approved=0;if(autoApprove){for(const application of Object.values(promoterState.applications).filter(item=>item.guildId===guild.id&&item.status==="pending"&&promoterApplicationMeetsCriteria(item,promoterState.approvalSettings[guild.id]))){try{await approvePromoterApplication(guild,application,"auto-settings");approved++;client.users.fetch(application.userId).then(user=>user.send("✅ Sua candidatura de "+(application.type==="streamer"?"Streamer":"Divulgador")+" foi aprovada automaticamente. Você já recebeu o cargo e pode abrir /painel-divulgador no servidor.")).catch(()=>{});}catch(error){console.warn("Não consegui autoaprovar candidatura pendente:",error.message);}}}auditAction(ownerId,"Configurar aprovação de divulgação",(autoApprove?"automática":"manual")+" • idade mínima "+minAge+" • seguidores mínimos "+minFollowers,guild);message="Aprovação "+(autoApprove?"automática ativada":"manual ativada")+". Critérios: idade mínima "+minAge+"; seguidores mínimos "+minFollowers+"."+(approved?" Candidaturas pendentes aprovadas agora: "+approved+".":"");
        }else if(action==="promoter-application-review"){
          const userId=String(body.applicationId||"").trim(),decision=String(body.decision||""),application=promoterState.applications[promoterApplicationKey(guild.id,userId)];if(!/^\d{17,20}$/.test(userId)||!application||application.status!=="pending"||!["approve","reject"].includes(decision))return sendJson(res,404,{error:"Candidatura pendente não encontrada."});if(decision==="approve"){const profile=await approvePromoterApplication(guild,application,ownerId||"painel-web");message="Candidatura de "+profile.displayName+" aprovada. Cargo e acesso ao painel liberados.";client.users.fetch(userId).then(user=>user.send("✅ Sua candidatura de "+(profile.type==="streamer"?"Streamer":"Divulgador")+" foi aprovada! Você já recebeu o cargo e pode abrir /painel-divulgador no servidor.")).catch(()=>{});}else{application.status="rejected";application.decidedAt=new Date().toISOString();application.decidedBy=ownerId||"painel-web";savePromoterState();message="Candidatura de "+application.displayName+" recusada; nenhum cargo foi atribuído.";client.users.fetch(userId).then(user=>user.send("Sua candidatura de "+(application.type==="streamer"?"Streamer":"Divulgador")+" não foi aprovada desta vez.")).catch(()=>{});}auditAction(ownerId,"Revisar candidatura de divulgação",application.displayName+" • "+decision,guild);
        }else if(action==="promoter-role"){
          const mode=String(body.mode||""),type=String(body.type||""),userId=String(body.userId||"").trim();if(!["add","remove"].includes(mode)||!["streamer","divulgador"].includes(type)||!/^[0-9]{17,20}$/.test(userId))return sendJson(res,400,{error:"Informe uma ação, tipo e ID Discord válidos."});const member=await guild.members.fetch(userId).catch(()=>null);if(!member)return sendJson(res,404,{error:"Membro não encontrado neste servidor."});if(getPromoterProfile(guild.id,userId)?.liveStartedAt)return sendJson(res,409,{error:"A pessoa está com live marcada como ao vivo; encerre a live antes de trocar ou remover o cargo."});try{const role=mode==="add"?await getOrCreatePromoterRole(guild,type):findPromoterRole(guild,type);if(!role)return sendJson(res,404,{error:"O cargo ainda não existe. Use Liberar acesso para criá-lo e atribuí-lo."});if(mode==="add"){const other=findPromoterRole(guild,type==="streamer"?"divulgador":"streamer");if(other&&member.roles.cache.has(other.id))await member.roles.remove(other,"Atualização do tipo de parceria");await member.roles.add(role,"Acesso ao painel de streamer/divulgador PHZINNN");if(type==="divulgador"){await ensurePromoterTierRoles(guild);const profile=getPromoterProfile(guild.id,userId),bronzeId=promoterTierRoleIds[guild.id]?.bronze;if(profile){profile.type=type;savePromoterState();await syncPromoterTierRole(guild,profile);}else if(bronzeId&&!member.roles.cache.has(bronzeId))await member.roles.add(bronzeId,"Cargo inicial de divulgador");}message=member.user.tag+" recebeu "+role.name+"; poderá abrir /painel-divulgador e completar o cadastro.";}else{if(member.roles.cache.has(role.id))await member.roles.remove(role,"Acesso ao painel de divulgação removido");if(type==="divulgador"){const tierIds=Object.values(promoterTierRoleIds[guild.id]||{}).filter(id=>member.roles.cache.has(id));if(tierIds.length)await member.roles.remove(tierIds,"Acesso de divulgador removido");}message="Cargo "+role.name+" removido de "+member.user.tag+".";}}catch(error){return sendJson(res,400,{error:"Não consegui alterar o cargo. Confira se o bot tem Gerenciar cargos e a posição do cargo dele."});}
        }else if(action==="promoter-level-adjust"){
          const userId=String(body.userId||"").trim(),hours=Number(body.hours);if(!/^[0-9]{17,20}$/.test(userId)||!Number.isFinite(hours)||hours<0.25||hours>1000)return sendJson(res,400,{error:"Escolha um divulgador e informe de 0,25 a 1000 horas."});const profile=getPromoterProfile(guild.id,userId);if(!profile||profile.type!=="divulgador")return sendJson(res,404,{error:"Cadastro de divulgador não encontrado neste servidor."});profile.totalLiveMs=Math.max(0,Number(profile.totalLiveMs||0))+hours*3600000;profile.levelAdjustments=Array.isArray(profile.levelAdjustments)?profile.levelAdjustments:[];profile.levelAdjustments.unshift({hours,by:ownerId||"painel-web",at:new Date().toISOString()});profile.levelAdjustments=profile.levelAdjustments.slice(0,100);savePromoterState();const progress=await syncPromoterTierRole(guild,profile);if(!progress)return sendJson(res,409,{error:"Horas salvas, mas não consegui atualizar o cargo. Confira a hierarquia do cargo do bot."});auditAction(ownerId,"Ajustar level do divulgador",profile.displayName+" • +"+hours+"h → "+progress.tier.name,guild);message="Adicionadas "+hours+" hora(s) a "+profile.displayName+". Tempo acumulado: "+formatLiveDuration(progress.total)+"; cargo atual: "+progress.tier.name+".";
        }else if(action==="free-product-admin"){
          const mode=String(body.mode||""),userId=String(body.userId||"").trim();if(!["add","remove"].includes(mode)||!/^\d{17,20}$/.test(userId))return sendJson(res,400,{error:"Escolha adicionar/remover e informe um ID Discord válido."});
          const member=await guild.members.fetch(userId).catch(()=>null);if(mode==="add"&&!member)return sendJson(res,404,{error:"Esse usuário não foi encontrado neste servidor."});
          const ids=freeProductAdminIds(guild.id);if(mode==="add"){if(isOwner(userId))return sendJson(res,400,{error:"O dono já tem essa permissão automaticamente."});if(!ids.includes(userId))ids.push(userId);message=`<@${userId}> autorizado a usar /retirar-produto.`;}else{if(!ids.includes(userId))return sendJson(res,404,{error:"Esse usuário não está autorizado."});message=`Autorização de retirada gratuita removida de <@${userId}>.`;}
          botSettings.freeProductAdmins[guild.id]=mode==="add"?ids:ids.filter(id=>id!==userId);saveBotSettings();
        }else if(action==="notification"){
          const text=String(body.message||"").trim(),minutes=Number(body.intervalMinutes||30);if(!text||text.length>1900)return sendJson(res,400,{error:"Informe um texto de aviso com até 1900 caracteres."});if(!channel?.isTextBased())return sendJson(res,400,{error:"Escolha o canal de avisos."});
          botSettings.notificationChannelId=channel.id;const cfg=recurringNotificationConfig();cfg.message=text;cfg.intervalMinutes=Math.max(30,Math.min(10080,Number.isFinite(minutes)?minutes:30));cfg.enabled=body.enabled!==false;cfg.nextSendAt=Date.now()+cfg.intervalMinutes*60000;saveBotSettings();message=`Avisos ${cfg.enabled?"ativados":"salvos e pausados"} em #${channel.name}, a cada ${cfg.intervalMinutes} minutos.`;
        }else if(action==="notification-send"){
          const cfg=recurringNotificationConfig();if(!cfg.message)return sendJson(res,400,{error:"Configure o texto do aviso primeiro."});const target=channel||guild.channels.cache.get(String(botSettings.notificationChannelId||""));if(!target?.isTextBased())return sendJson(res,400,{error:"Configure o canal de avisos primeiro."});await target.send({content:cfg.message,allowedMentions:{parse:[]}});message=`Aviso enviado em #${target.name}.`;
        }else if(action==="notification-toggle"){
          const cfg=recurringNotificationConfig();if(!cfg.enabled&&(!cfg.message||!botSettings.notificationChannelId))return sendJson(res,400,{error:"Configure o texto e o canal de avisos antes de ativar."});cfg.enabled=!cfg.enabled;cfg.nextSendAt=Date.now()+Math.max(30,Number(cfg.intervalMinutes)||30)*60000;saveBotSettings();message=`Avisos recorrentes ${cfg.enabled?"ativados":"pausados"}.`;
        }else if(action==="pix"){
          const key=String(body.key||"").trim(),name=String(body.name||"").trim(),city=String(body.city||"").trim();if(!key||name.length<2||name.length>25||city.length<2||city.length>15)return sendJson(res,400,{error:"Preencha chave Pix, nome (até 25 caracteres) e cidade (até 15)."});Object.assign(pixSettings,{key,name,city});saveJson(pixSettingsFile,pixSettings);message="Configurações Pix salvas.";
        }else if(action==="verification"){
          if(!guild.roles.cache.has(String(body.roleId||"")))return sendJson(res,400,{error:"Escolha um cargo válido do servidor."});verificationSettings.roleId=String(body.roleId);if(channel){verificationSettings.channelId=channel.id;if(body.publish!==false)await channel.send(verificationPanel());}saveVerification();message=channel?`Verificação configurada para <@&${verificationSettings.roleId}> em #${channel.name}.`:`Cargo de verificação definido para <@&${verificationSettings.roleId}>.`;
        }else if(action==="promoter-channel-clear"){
          delete botSettings.promoterAnnouncementChannelId;saveBotSettings();message="Canal específico de lives removido; os avisos usarão o canal de avisos padrão.";
        }else if(action==="channels-config"){
          if(!channel?.isTextBased())return sendJson(res,400,{error:"Escolha um canal de texto."});const kind=String(body.kind||"");if(kind==="statusChannelId"){botSettings.statusChannels=botSettings.statusChannels||{};botSettings.statusChannels[guild.id]={...(botSettings.statusChannels[guild.id]||{}),channelId:channel.id};botSettings.disabledChannelIds=(botSettings.disabledChannelIds||[]).filter(id=>String(id)!==channel.id);saveBotSettings();await refreshGuildBotStatus(guild,"online","Canal de status configurado pelo painel.");message=`#${channel.name} configurado para o status completo do bot.`;}else{if(!["welcomeChannelId","purchaseLogChannelId","notificationChannelId","promoterAnnouncementChannelId","feedbackChannelId"].includes(kind))return sendJson(res,400,{error:"Tipo de canal inválido."});botSettings[kind]=channel.id;botSettings.disabledChannelIds=(botSettings.disabledChannelIds||[]).filter(id=>String(id)!==channel.id);saveBotSettings();message=`#${channel.name} conectado à configuração selecionada.`;}
        }else if(action==="channel-clear"){
          if(!channel)return sendJson(res,400,{error:"Escolha um canal."});const count=clearChannelConfiguration(channel.id);message=`Configurações removidas: ${count}.`;
        }else if(action==="channel-delete"){
          if(!channel)return sendJson(res,400,{error:"Escolha um canal."});const name=channel.name;clearChannelConfiguration(channel.id);await channel.delete("Removido pelo Painel do Dono no site local");message=`Canal #${name} excluído do servidor.`;
        }else if(action==="welcome-banner"){
          const mode=String(body.mode||"");
          if(mode==="remove"){delete botSettings.welcomeBannerFile;saveBotSettings();auditAction(ownerId,"Remover banner de boas-vindas","Banner padrão restaurado",guild);message="Mídia personalizada removida; banner padrão restaurado.";}
          else{
            let buffer,fileName=String(body.fileName||"welcome.png");
            if(mode==="link"){
              let parsed;try{parsed=new URL(String(body.url||"").trim());}catch{}if(!parsed||!["https:","http:"].includes(parsed.protocol)||parsed.username||parsed.password)return sendJson(res,400,{error:"Informe um link HTTP ou HTTPS válido."});
              const response=await fetch(parsed.href,{signal:AbortSignal.timeout(15000)});if(!response.ok)return sendJson(res,400,{error:`O link respondeu ${response.status}.`});const mime=String(response.headers.get("content-type")||"").split(";")[0].toLowerCase();if(!["image/png","image/jpeg","image/gif","image/webp"].includes(mime))return sendJson(res,400,{error:"O link precisa apontar diretamente para PNG, JPG, GIF ou WEBP."});buffer=Buffer.from(await response.arrayBuffer());fileName=path.basename(decodeURIComponent(parsed.pathname))||`welcome.${mime.split("/")[1]}`;
            }else if(mode==="file"){
              const encoded=String(body.fileBase64||"").replace(/^data:[^,]*;base64,/i,"");if(!encoded||!/^[A-Za-z0-9+/]*={0,2}$/.test(encoded))return sendJson(res,400,{error:"Arquivo de imagem inválido."});buffer=Buffer.from(encoded,"base64");
            }else return sendJson(res,400,{error:"Escolha link, arquivo ou remover."});
            const stored=persistWelcomeBanner(buffer,fileName);botSettings.welcomeBannerFile=stored;saveBotSettings();auditAction(ownerId,"Configurar banner de boas-vindas",stored,guild);message=`Banner de boas-vindas salvo (${stored}); será enviado com a menção de quem entrar.`;
          }
        }else if(action==="banner"){
          const store=storeById(String(body.storeId||"")),url=String(body.url||"").trim();if(!store)return sendJson(res,400,{error:"Escolha uma loja."});
          if(url){let parsed;try{parsed=new URL(url);}catch{}if(!parsed||!["https:","http:"].includes(parsed.protocol)||parsed.username||parsed.password)return sendJson(res,400,{error:"Informe um endereço de imagem HTTP ou HTTPS."});
            const response=await fetch(parsed.href,{signal:AbortSignal.timeout(15000)});if(!response.ok)return sendJson(res,400,{error:`O link respondeu ${response.status}.`});const mime=String(response.headers.get("content-type")||"").split(";")[0].toLowerCase(),extByMime={"image/png":".png","image/jpeg":".jpg","image/gif":".gif","image/webp":".webp"};if(!extByMime[mime])return sendJson(res,400,{error:"O link precisa apontar diretamente para uma imagem PNG, JPG, GIF ou WEBP."});const buffer=Buffer.from(await response.arrayBuffer());if(!buffer.length||buffer.length>8*1024*1024)return sendJson(res,413,{error:"A imagem precisa ter até 8 MB."});let fileName=path.basename(decodeURIComponent(parsed.pathname))||`banner${extByMime[mime]}`;if(!path.extname(fileName))fileName+=extByMime[mime];store.bannerFile=persistStoreBanner(store,buffer,fileName);store.bannerUrl=parsed.href;
          }else{store.bannerUrl="";delete store.bannerFile;}
          delete store.bannerUpload;saveStores(store.id);await refreshStorePanelsNow(guild.id,store.id);message=url?`Banner atualizado na loja ${store.name}.`:`Banner removido da loja ${store.name}.`;
        }else if(action==="banner-upload"){
          const store=storeById(String(body.storeId||"")),storage=guild.channels.cache.get(String(body.storageChannelId||""));if(!store)return sendJson(res,404,{error:"Loja não encontrada."});if(!storage||storage.type!==ChannelType.GuildText)return sendJson(res,400,{error:"Escolha um canal de texto válido para armazenar a imagem."});
          const encoded=String(body.fileBase64||"").replace(/^data:[^,]*;base64,/i,"");if(!encoded||!/^[A-Za-z0-9+/]*={0,2}$/.test(encoded))return sendJson(res,400,{error:"Arquivo de imagem inválido."});const buffer=Buffer.from(encoded,"base64");if(!buffer.length||buffer.length>8*1024*1024)return sendJson(res,413,{error:"A imagem precisa ter até 8 MB."});
          const isPng=buffer.length>=8&&buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])),isJpeg=buffer.length>=3&&buffer[0]===255&&buffer[1]===216&&buffer[2]===255,isGif=buffer.subarray(0,6).toString("ascii").startsWith("GIF8"),isWebp=buffer.length>=12&&buffer.subarray(0,4).toString("ascii")==="RIFF"&&buffer.subarray(8,12).toString("ascii")==="WEBP";if(!isPng&&!isJpeg&&!isGif&&!isWebp)return sendJson(res,400,{error:"Use uma imagem PNG, JPG, GIF ou WEBP válida."});
          const fileName=String(body.fileName||"banner.png").replace(/[^\w.-]/g,"_").slice(0,100),stored=await storage.send({content:`🖼️ Banner da loja **${store.name}** enviado pelo painel web.`,files:[new AttachmentBuilder(buffer,{name:fileName})]});const attachment=stored.attachments.first();if(!attachment)return sendJson(res,500,{error:"O Discord não retornou a imagem enviada."});
          const previous=store.bannerUpload;store.bannerUrl=attachment.url;store.bannerFile=persistStoreBanner(store,buffer,fileName);store.bannerUpload={channelId:storage.id,messageId:stored.id,fileName:attachment.name||fileName};saveStores(store.id);await refreshStorePanelsNow(guild.id,store.id);
          if(previous?.channelId&&previous?.messageId){const oldChannel=guild.channels.cache.get(String(previous.channelId));const oldMessage=oldChannel?.isTextBased()?await oldChannel.messages.fetch(String(previous.messageId)).catch(()=>null):null;if(oldMessage)await oldMessage.delete().catch(()=>{});}
          message=`Imagem enviada e banner atualizado na loja ${store.name}.`;
        }else if(action==="store-create"){
          const name=String(body.name||"").trim();if(name.length<2||name.length>60)return sendJson(res,400,{error:"O nome da loja deve ter de 2 a 60 caracteres."});const id=`loja-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;stores.push({id,name,active:true,categoriesEnabled:body.categoriesEnabled!==false});saveStores(id);message=`Loja ${name} criada ${body.categoriesEnabled===false?"sem menu de categorias":"com menu de categorias"}.`;
        }else if(action==="store-categories-toggle"){
          const store=storeById(String(body.storeId||""));if(!store)return sendJson(res,404,{error:"Loja não encontrada."});store.categoriesEnabled=store.categoriesEnabled===false;saveStores(store.id);message=`Menu de categorias ${store.categoriesEnabled?"ativado":"desativado"} na loja ${store.name}.`;
        }else if(action==="category-remove"){
          const store=storeById(String(body.storeId||"")),category=String(body.category||"").trim();if(!store)return sendJson(res,400,{error:"Escolha uma loja válida."});if(!category)return sendJson(res,400,{error:"Escolha uma categoria válida."});const affected=products.filter(p=>p.storeId===store.id&&String(p.category??"Geral").trim().toLocaleLowerCase("pt-BR")==category.toLocaleLowerCase("pt-BR"));if(!affected.length)return sendJson(res,404,{error:"Não há produtos nessa categoria nesta loja."});for(const product of affected)product.category="";saveProducts(store.id);message=`Categoria ${category} removida da loja ${store.name}; ${affected.length} produto(s) ficaram sem categoria.`;
        }else if(action==="store-toggle"||action==="store-delete"){
          const store=storeById(String(body.storeId||""));if(!store)return sendJson(res,404,{error:"Loja não encontrada."});if(action==="store-toggle"){store.active=!store.active;message=`Loja ${store.name} ${store.active?"ativada":"desativada"}.`;}else{if(stores.length<=1)return sendJson(res,400,{error:"Mantenha pelo menos uma loja."});if(products.some(p=>p.storeId===store.id))return sendJson(res,409,{error:"Mova ou remova os produtos desta loja antes de excluí-la."});stores=stores.filter(s=>s.id!==store.id);message=`Loja ${store.name} excluída.`;}saveStores(store.id);
        }else if(action==="coupon-create"){
          const code=String(body.code||"").trim().toUpperCase(),percent=Number(body.percent),maxUses=Number(body.maxUses||100),minPurchaseCents=Number(body.minPurchaseCents||0),usesPerUser=Number(body.usesPerUser||1);if(!/^[A-Z0-9_-]{3,24}$/.test(code)||!Number.isInteger(percent)||percent<1||percent>90||!Number.isInteger(maxUses)||maxUses<1||maxUses>100000||!Number.isInteger(minPurchaseCents)||minPurchaseCents<0||minPurchaseCents>100000000||!Number.isInteger(usesPerUser)||usesPerUser<1||usesPerUser>1000)return sendJson(res,400,{error:"Confira o código, desconto, total de resgates, compra mínima e usos por pessoa."});if(coupons[code])return sendJson(res,409,{error:"Esse cupom já existe."});coupons[code]={code,percent,maxUses,minPurchaseCents,usesPerUser,usageByUser:{},used:0,usedUsers:[],redeemedUsers:[],redemptions:[],createdAt:new Date().toISOString()};saveCoupons();if(!botSettings.couponPanelSettings?.couponCode){botSettings.couponPanelSettings={...(botSettings.couponPanelSettings||{}),couponCode:code};saveBotSettings();}message=`Cupom ${code} criado com ${percent}% de desconto, compra mínima ${money(minPurchaseCents)} e ${usesPerUser} uso(s) por pessoa.`;await Promise.all([...client.guilds.cache.keys()].map(id=>refreshCouponRedemptionPanel(id).catch(()=>false)));
        }else if(action==="coupon-delete"){
          const code=String(body.code||"").trim().toUpperCase();if(!coupons[code])return sendJson(res,404,{error:"Cupom não encontrado."});delete coupons[code];saveCoupons();if(botSettings.couponPanelSettings?.couponCode===code){botSettings.couponPanelSettings.couponCode=Object.values(coupons).find(c=>activeCoupon(c.code))?.code||"";saveBotSettings();}await Promise.all([...client.guilds.cache.keys()].map(id=>refreshCouponRedemptionPanel(id).catch(()=>false)));message=`Cupom ${code} excluído.`;
        }else if(action==="role-permission"){
          const roleId=String(body.roleId||""),permission=String(body.permission||""),enabled=Boolean(body.enabled);if(!guild.roles.cache.has(roleId)||!PERMISSIONS.includes(permission))return sendJson(res,400,{error:"Cargo ou permissão inválidos."});roleAccess[roleId]=roleAccess[roleId]||{};roleAccess[roleId][permission]=enabled;saveAccess();message=`Permissão “${PERMISSION_LABELS[permission]}” ${enabled?"ativada":"removida"} para o cargo.`;
        }else if(action==="role-create"){
          const name=String(body.name||"").trim();if(name.length<2||name.length>100)return sendJson(res,400,{error:"Informe o nome do novo cargo (2–100 caracteres)."});const role=await guild.roles.create({name,reason:"Criado pelo Painel do Dono local"});message=`Cargo ${role.name} criado.`;
        }else if(action==="moderation"){
          const kind=String(body.kind||""),userId=String(body.userId||"").trim(),reason=String(body.reason||"Ação pelo Painel do Dono local").slice(0,450);if(!/^\d{17,20}$/.test(userId))return sendJson(res,400,{error:"Informe um ID de usuário Discord válido."});
          if(kind==="ban"){await guild.members.ban(userId,{reason});message=`Usuário ${userId} banido.`;}
          else if(kind==="unban"){await guild.members.unban(userId,reason);message=`Banimento de ${userId} removido.`;}
          else if(kind==="timeout"){const member=await guild.members.fetch(userId);const minutes=Number(body.minutes);if(!Number.isInteger(minutes)||minutes<1||minutes>40320)return sendJson(res,400,{error:"Timeout deve ter de 1 a 40320 minutos."});await member.timeout(minutes*60000,reason);message=`Timeout aplicado a ${member.user.tag} por ${minutes} minuto(s).`;}
          else return sendJson(res,400,{error:"Escolha ban, unban ou timeout."});
        }else if(action==="privacy"){
          if(!channel)return sendJson(res,400,{error:"Escolha o canal que ficará público para verificação."});const everyone=guild.roles.everyone;let changed=0;for(const ch of guild.channels.cache.filter(c=>c.type===ChannelType.GuildText).values()){if(ch.id===channel.id)continue;await ch.permissionOverwrites.edit(everyone.id,{ViewChannel:false}).catch(()=>{});changed++;}await channel.permissionOverwrites.edit(everyone.id,{ViewChannel:true,ReadMessageHistory:true}).catch(()=>{});verificationSettings.channelId=channel.id;saveVerification();message=`Privacidade aplicada: ${changed} canal(is) fechados para @everyone; #${channel.name} continua público.`;
        }else if(action==="claim-product"){
          const product=productById(String(body.productId||""));if(!product)return sendJson(res,404,{error:"Produto não encontrado."});if(!ownerId)return sendJson(res,400,{error:"Configure OWNER_ID no .env para receber produtos por DM."});const user=await client.users.fetch(ownerId);const content=product.link?`🎁 Seu produto **${product.name}**\n${product.link}`:`🎁 **${product.name}** não tem link de entrega configurado.`;await user.send(content);message=`Produto ${product.name} enviado por DM ao dono.`;
        }else if(action==="backup"){
          return sendJson(res,200,{ok:true,downloadName:`phzinnn-backup-${Date.now()}.json`,data:{createdAt:new Date().toISOString(),products,orders,coupons,pixSettings,botSettings,ownerLogs}});
        }else if(action==="report"){
          return sendJson(res,200,{ok:true,downloadName:`relatorio-phzinnn-${Date.now()}.csv`,csv:[["pedido","usuario","produto","valor_centavos","confirmado","criado_em","confirmado_em"],...Object.entries(orders).map(([id,o])=>[id,o.userId||"",productById(o.productId)?.name||"Produto removido",Number(o.cents||0),Boolean(o.confirmed),o.createdAt||"",o.confirmedAt||""])].map(row=>row.map(v=>`"${String(v??"").replace(/"/g,'""')}"`).join(",")).join("\r\n")});
        }else if(action==="loyalty"){
          const tier=LOYALTY_TIERS.find(t=>t.key===String(body.tier||"")),roleId=String(body.roleId||""),percent=Number(body.percent);if(!tier||!guild.roles.cache.has(roleId)||!Number.isFinite(percent)||percent<0||percent>90)return sendJson(res,400,{error:"Selecione nível e cargo válidos e informe desconto de 0% a 90%."});v3Data.loyaltyRolesByGuild=v3Data.loyaltyRolesByGuild||{};v3Data.loyaltyDiscountsByGuild=v3Data.loyaltyDiscountsByGuild||{};v3Data.loyaltyRolesByGuild[guild.id]=v3Data.loyaltyRolesByGuild[guild.id]||{};v3Data.loyaltyDiscountsByGuild[guild.id]=v3Data.loyaltyDiscountsByGuild[guild.id]||{};v3Data.loyaltyRolesByGuild[guild.id][tier.key]=roleId;v3Data.loyaltyDiscountsByGuild[guild.id][tier.key]=percent;saveV3();for(const [userId,profile] of Object.entries(v3Data.loyalty||{})){const userTier=loyaltyTierInfo(profile.purchasePoints);if(userTier?.key===tier.key)await applyLoyaltyRole(guild.id,userId,profile);}message=`Cargo ${guild.roles.cache.get(roleId).name} vinculado ao nível ${tier.name} com ${percent}% de desconto em ${guild.name}.`;
        }else if(action==="ticket-close"){
          const ticket=guild.channels.cache.get(channelId);if(!ticket||!String(ticket.topic||"").startsWith("MSA:"))return sendJson(res,400,{error:"Escolha um ticket aberto."});const transcript=await saveTicketTranscript(ticket,"Administrador do painel web"),topic=String(ticket.topic||""),linkedOrder=Object.values(orders).find(o=>o&&o.channelId===ticket.id&&!o.confirmed&&!o.cancelled&&!o.refusedAt);if(linkedOrder){linkedOrder.cancelled=true;linkedOrder.cancelledAt=new Date().toISOString();saveJson(ordersFile,orders);}sendGuildLog(guild,"tickets","🔒 Ticket fechado e transcrito pelo painel web",`Canal: #${ticket.name}\nFechado por: Administrador do painel web\nMensagens transcritas: ${transcript.messageCount}\nArquivo: ${transcript.fileName}`,0xED4245).catch(()=>{});const supportMatch=topic.match(/^MSA:support:(\d+)$/);if(supportMatch)await sendReviewPrompt(guild.id,supportMatch[1],{type:"suporte",reviewId:`support-${ticket.id}`}).catch(error=>console.warn("Falha ao enviar pedido de avaliação ao fechar ticket pelo painel web:",error.message));await ticket.delete("Fechado pelo Painel do Dono local");message=`Ticket #${ticket.name} fechado. Transcrição salva: ${transcript.fileName}.${linkedOrder?" Reserva do pedido liberada.":""}`;
        }else return sendJson(res,400,{error:"Ação desconhecida."});
        ownerLogs.unshift({at:new Date().toISOString(),userId:"web-dashboard",userTag:"Painel local",guildId:guild.id,action:`Ação web: ${action}`,details:message});ownerLogs=ownerLogs.slice(0,1000);saveJson(ownerLogsFile,ownerLogs);return sendJson(res,200,{ok:true,message});
      }catch(error){console.error(`Ação web ${action} falhou:`,error);return sendJson(res,500,{error:`Não foi possível executar a ação: ${error.message}`});}
    }
    if(route==="/api/coupon-panel-settings"&&req.method==="GET")return sendJson(res,200,{redemptions:Object.values(coupons).flatMap(c=>(Array.isArray(c.redemptions)?c.redemptions:[]).map(item=>({code:c.code,percent:c.percent,userName:String(item.userName||"Usuário"),userId:String(item.userId||""),redeemedAt:item.redeemedAt||null}))).sort((a,b)=>new Date(b.redeemedAt||0)-new Date(a.redeemedAt||0)).slice(0,250),coupons:Object.values(coupons).map(c=>({code:c.code,percent:c.percent,expiresAt:c.expiresAt,maxUses:c.maxUses,redeemed:couponRedeemedCount(c),minPurchaseCents:couponMinCents(c),usesPerUser:Math.max(1,Number(c.usesPerUser)||1)})),settings:{couponCode:botSettings.couponPanelSettings?.couponCode||"",showSingleCouponAvailable:Boolean(botSettings.couponPanelSettings?.showSingleCouponAvailable),bannerMode:botSettings.couponPanelSettings?.bannerFile?"file":botSettings.couponPanelSettings?.bannerUrl?"link":"none",bannerFile:botSettings.couponPanelSettings?.bannerFile||"",bannerUrl:botSettings.couponPanelSettings?.bannerUrl||""}});
    if(route==="/api/coupon-panel-settings"&&req.method==="PUT"){
      const body=await readJson(req,36*1024*1024),couponCode=String(body.couponCode||"").trim().toUpperCase(),mode=String(body.bannerMode||"none"),previous=botSettings.couponPanelSettings||{};
      if(couponCode&&!coupons[couponCode])return sendJson(res,400,{error:"Escolha um cupom existente."});
      if(!["none","file","link"].includes(mode))return sendJson(res,400,{error:"Escolha arquivo, link ou sem banner."});
      const next={couponCode,showSingleCouponAvailable:Boolean(body.showSingleCouponAvailable)};
      const selectedCoupon=couponCode?coupons[couponCode]:null,minPurchaseCents=Number(body.minPurchaseCents),usesPerUser=Number(body.usesPerUser);
      if(selectedCoupon&&(!Number.isInteger(minPurchaseCents)||minPurchaseCents<0||minPurchaseCents>100000000||!Number.isInteger(usesPerUser)||usesPerUser<1||usesPerUser>1000))return sendJson(res,400,{error:"Informe compra mínima de R$ 0 a R$ 1.000.000 e limite de 1 a 1000 usos por pessoa."});
      if(mode==="link"){
        const raw=String(body.bannerUrl||"").trim();let parsed;try{parsed=new URL(raw);}catch{}
        if(!parsed||!["http:","https:"].includes(parsed.protocol)||parsed.username||parsed.password)return sendJson(res,400,{error:"Informe um link direto HTTP ou HTTPS válido para a imagem, GIF ou vídeo."});
        next.bannerUrl=parsed.href;
      }else if(mode==="file"){
        const dataUrl=String(body.fileDataUrl||""),match=dataUrl.match(/^data:([^;,]+);base64,([A-Za-z0-9+/=]+)$/);
        if(!match){if(!previous.bannerFile)return sendJson(res,400,{error:"Selecione uma foto, GIF ou vídeo válido."});next.bannerFile=previous.bannerFile;next.bannerContentType=previous.bannerContentType;}
        else{
          const contentType=String(match[1]).toLowerCase(),allowed=new Set(["image/png","image/jpeg","image/webp","image/gif","video/mp4","video/webm","video/quicktime"]);
          if(!allowed.has(contentType))return sendJson(res,400,{error:"Use PNG, JPG, WEBP, GIF, MP4, WEBM ou MOV."});
          const buffer=Buffer.from(match[2],"base64");if(!buffer.length||buffer.length>25*1024*1024)return sendJson(res,413,{error:"O arquivo precisa ter até 25 MB."});
          const extension={"image/png":".png","image/jpeg":".jpg","image/webp":".webp","image/gif":".gif","video/mp4":".mp4","video/webm":".webm","video/quicktime":".mov"}[contentType];
          const directory=dataPath("coupon-banners");fs.mkdirSync(directory,{recursive:true});const fileName=`banner-${crypto.randomBytes(6).toString("hex")}${extension}`;fs.writeFileSync(path.join(directory,fileName),buffer);next.bannerFile=fileName;next.bannerContentType=contentType;
        }
      }
      if(selectedCoupon){selectedCoupon.minPurchaseCents=minPurchaseCents;selectedCoupon.usesPerUser=usesPerUser;selectedCoupon.usageByUser=selectedCoupon.usageByUser||{};saveCoupons();}
      if(previous.bannerFile&&previous.bannerFile!==next.bannerFile){const oldPath=path.resolve(dataDir,"coupon-banners",path.basename(String(previous.bannerFile)));if(oldPath.startsWith(path.resolve(dataDir,"coupon-banners")+path.sep)&&fs.existsSync(oldPath))fs.unlinkSync(oldPath);}
      botSettings.couponPanelSettings=next;saveBotSettings();
      for(const guild of client.guilds.cache.values())if(serverProfile(guild.id)?.type!=="organization")await ensureCouponRedemptionChannels(guild);
      ownerLogs.unshift({at:new Date().toISOString(),userId:"web-dashboard",userTag:"Painel Web",action:"Configurar painel público de cupons",details:`Cupom ${couponCode||"não selecionado"}; banner ${mode}`,guildId:null});ownerLogs=ownerLogs.slice(0,1000);saveJson(ownerLogsFile,ownerLogs);
      return sendJson(res,200,{ok:true,message:"Painel de resgate atualizado nos servidores."});
    }
    if(route==="/api/products"&&req.method==="GET")return sendJson(res,200,{products,stores});
    if(route==="/api/products"&&(req.method==="POST"||req.method==="PUT")){
      const body=await readJson(req),id=String(body.id||""),existing=req.method==="PUT"?productById(id):null;
      if(req.method==="PUT"&&!existing)return sendJson(res,404,{error:"Produto não encontrado."});
      const name=String(body.name||"").trim(),description=String(body.description??existing?.description??"").trim(),category=String(body.category??"Geral").trim().slice(0,50),price=Number(String(body.price??"").trim().replace(",",".")),accountDelivery=body.accountDelivery===true,accountDeliveryMode=["name","https"].includes(String(body.accountDeliveryMode||existing?.accountDeliveryMode||"name"))?String(body.accountDeliveryMode||existing?.accountDeliveryMode||"name"):"name",accountInventory=accountDelivery?String(body.accountInventory??"").split(/\r?\n/).map(line=>line.trim()).filter(Boolean):[],stock=accountDelivery?accountInventory.length:body.stock===null?null:Number(body.stock),serviceStatus=["on","off","maintenance","testing"].includes(String(body.serviceStatus||""))?String(body.serviceStatus):(existing?.serviceStatus||"on"),storeId=String(body.storeId||existing?.storeId||"principal"),link=normalizeProductLink(body.link),generatorSite=normalizeProductLink(body.generatorSite);
      if(!name||name.length>80)return sendJson(res,400,{error:"O nome deve ter de 1 a 80 caracteres."});
      if(description.length>300)return sendJson(res,400,{error:"A descrição do produto deve ter até 300 caracteres."});
      if(accountInventory.length>1000||accountInventory.some(account=>account.length>500))return sendJson(res,400,{error:"Cadastre até 1.000 contas, com no máximo 500 caracteres por conta."});
      if(accountDelivery&&accountDeliveryMode==="https"&&accountInventory.some(account=>{try{return new URL(account).protocol!=="https:";}catch{return true;}}))return sendJson(res,400,{error:"No modo HTTPS, coloque um link HTTPS válido por linha."});
      if(!Number.isFinite(price)||price<=0||price>100000)return sendJson(res,400,{error:"Preço inválido. Informe um valor entre R$ 0,01 e R$ 100.000,00."});
      if(stock!==null&&(!Number.isSafeInteger(stock)||stock<0||stock>1000000))return sendJson(res,400,{error:"Estoque inválido. Use um inteiro entre 0 e 1.000.000 ou estoque ilimitado."});
      if(link.length>400||link&&(!/^https?:\/\//i.test(link)))return sendJson(res,400,{error:"Link inválido ou longo demais."});
      if(generatorSite.length>400||generatorSite&&(!/^https?:\/\//i.test(generatorSite)))return sendJson(res,400,{error:"Site do gerador inválido ou longo demais."});
      if(!storeById(storeId))return sendJson(res,400,{error:"Selecione uma loja válida."});
      const previousStock=existing?(Number.isInteger(existing.stock)?existing.stock:null):0;
      const product=existing?Object.assign(existing,{name,description,category,cents:Math.round(price*100),link,generatorSite,stock,storeId,active:body.active!==false,serviceStatus,accountDelivery,accountDeliveryMode,accountInventory}):{id:`${Date.now()}-${crypto.randomBytes(4).toString("hex")}`,name,description,category,cents:Math.round(price*100),link,generatorSite,stock,storeId,active:body.active!==false,serviceStatus,accountDelivery,accountDeliveryMode,accountInventory};if(existing?.keyDelivery===true)product.keyPriceConfigured=product.cents>0;
      if(!existing)products.push(product);
      saveProducts(product.storeId);
      if((!existing&&Number.isInteger(stock))||(existing&&previousStock!==stock)){stockMovements.unshift({at:new Date().toISOString(),userId:"web-dashboard",productId:product.id,productName:product.name,type:existing?"ajuste-web":"cadastro-web",quantity:Number.isInteger(stock)&&Number.isInteger(previousStock)?stock-previousStock:Number.isInteger(stock)?stock:0,before:previousStock,after:stock});stockMovements=stockMovements.slice(0,500);saveJson(stockMovementsFile,stockMovements);}
      if(Number.isInteger(stock)&&(!Number.isInteger(previousStock)||stock>previousStock))notifyStockWaitlist(product).catch(error=>console.warn("Não consegui avisar a lista de estoque:",error.message));
      ownerLogs.unshift({at:new Date().toISOString(),userId:"web-dashboard",userTag:"Painel Web",action:existing?"Editar produto pelo painel web":"Criar produto pelo painel web",details:`${product.name} — ${money(product.cents)} — estoque ${product.stock}`,guildId:null});ownerLogs=ownerLogs.slice(0,1000);saveJson(ownerLogsFile,ownerLogs);
      return sendJson(res,existing?200:201,{product});
    }
    const productDelete=route.match(/^\/api\/products\/([^/]+)$/);
    if(productDelete&&req.method==="DELETE"){
      const id=decodeURIComponent(productDelete[1]),product=productById(id);if(!product)return sendJson(res,404,{error:"Produto não encontrado."});
      for(const order of Object.values(orders))if(order?.source==="web"&&!order.confirmed&&!order.cancelled&&(order.items||[]).some(i=>i.productId===id)){order.cancelled=true;order.cancelledAt=new Date().toISOString();}
      const hasConfirmed=Object.values(orders).some(o=>o?.source==="web"&&o.confirmed&&(o.items||[]).some(i=>i.productId===id));
      if(hasConfirmed)product.active=false;else products=products.filter(p=>p.id!==id);
      saveProducts(product.storeId);saveJson(ordersFile,orders);
      return sendJson(res,200,{ok:true,archived:hasConfirmed,message:hasConfirmed?"Produto arquivado para preservar as compras antigas.":"Produto removido. Pedidos pendentes foram cancelados."});
    }
    if(route==="/api/web-orders"&&req.method==="GET"){
      const rows=Object.values(orders).filter(o=>o?.source==="web").sort((a,b)=>new Date(b.createdAt)-new Date(a.createdAt)).slice(0,200).map(o=>({id:o.id,username:o.buyerName||o.accountUsername||"Comprador do site",status:o.confirmed?"confirmed":o.cancelled?"cancelled":"pending",cents:o.cents,createdAt:o.createdAt,confirmedAt:o.confirmedAt||null,confirmedByName:o.confirmed?(o.confirmedByName||"Administrador do painel web"):"—",items:(o.items||[]).map(i=>({name:i.productSnapshot?.name||productById(i.productId)?.name||"Produto",quantity:i.quantity||1}))}));
      return sendJson(res,200,{orders:rows});
    }
    const confirmMatch=route.match(/^\/api\/web-orders\/([^/]+)\/confirm$/);
    if(confirmMatch&&req.method==="POST"){
      const order=orders[decodeURIComponent(confirmMatch[1])];if(!order||order.source!=="web")return sendJson(res,404,{error:"Pedido web não encontrado."});
      return sendJson(res,409,{error:"A confirmação manual foi desativada. O Mercado Pago confirma e libera o pedido automaticamente quando aprovar o Pix."});
      if(order.confirmed)return sendJson(res,409,{error:"Esse pedido já foi confirmado."});if(order.cancelled)return sendJson(res,409,{error:"Esse pedido foi cancelado."});
      const items=order.items||[{productId:order.productId,quantity:1}];
      for(const item of items){const product=productById(item.productId),qty=Number(item.quantity||1);if(!product)return sendJson(res,409,{error:`Produto ${item.productSnapshot?.name||item.productId} não existe no catálogo.`});if(productServiceStatus(product)!=="on")return sendJson(res,409,{error:`${product.name} está OFF ou em manutenção.`});if(isAccountProduct(product)&&availableAccountCount(product)<qty)return sendJson(res,409,{error:`Contas insuficientes para ${product.name}.`});if(Number.isInteger(product.stock)&&product.stock<qty)return sendJson(res,409,{error:`Estoque insuficiente para ${product.name}.`});}
      if(items.some(item=>productById(item.productId)?.keyDelivery===true)){const keyGuild=(order.guildId?client.guilds.cache.get(String(order.guildId)):null)||client.guilds.cache.find(guild=>guild.members.cache.has(String(ownerId)))||client.guilds.cache.first();try{await ensureOrderGeneratedKeys(order,items,keyGuild);}catch(error){console.error(`Falha ao gerar keys para pedido web ${order.id}:`,error.message);return sendJson(res,503,{error:`Não consegui emitir/registrar as keys. O pedido continua pendente e pode ser tentado novamente: ${error.message}`});}}
      for(const item of items){const product=productById(item.productId),qty=Number(item.quantity||1);if(isAccountProduct(product))item.deliveredAccounts=product.accountInventory.splice(0,qty);if(Number.isInteger(product.stock)){const before=product.stock;product.stock-=qty;stockMovements.unshift({at:new Date().toISOString(),userId:"web-dashboard",productId:product.id,productName:product.name,type:"venda-web",quantity:-qty,before,after:product.stock});}}
      stockMovements=stockMovements.slice(0,500);order.stockDeducted=true;order.confirmed=true;order.confirmedBy="web-dashboard";order.confirmedByName="Administrador do painel web";order.confirmedAt=new Date().toISOString();
      saveProducts(items.map(item=>productById(item.productId)?.storeId).filter(Boolean));saveJson(stockMovementsFile,stockMovements);saveJson(ordersFile,orders);
      ownerLogs.unshift({at:new Date().toISOString(),userId:"web-dashboard",userTag:"Painel Web",action:"Confirmar pagamento web",details:`Pedido ${order.id} — ${money(order.cents)}`,guildId:null});ownerLogs=ownerLogs.slice(0,1000);saveJson(ownerLogsFile,ownerLogs);
      let emailNotice="";try{emailNotice=await sendWebOrderEmail(order);}catch(error){console.error("Falha ao enviar e-mail do pedido web:",error.message);emailNotice="Não consegui enviar o e-mail; o produto está salvo na biblioteca da conta.";}
      return sendJson(res,200,{ok:true,message:`Pagamento confirmado. ${emailNotice}`});
    }
    if(route==="/api/web-orders"||route==="/api/products"||route.startsWith("/api/web-orders/")||route.startsWith("/api/products/"))return sendJson(res,405,{error:"Método não permitido."});
    return sendJson(res,404,{error:"Rota não encontrada."});
  }
  server.listen(port,host);global.__phzinnDashboard=server;console.log(publicDashboard?`Painel web PHZINNN publicado pelo Skyhost na porta ${port} com autenticação.`:`Painel web PHZINNN disponível somente neste PC: http://${host}:${port}`);return server;
}
const money = cents => `R$ ${(Number(cents) / 100).toFixed(2).replace(".", ",")}`;
const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers, GatewayIntentBits.GuildPresences, GatewayIntentBits.GuildInvites, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent] });

const commands = [
  new SlashCommandBuilder().setName("atualizar-bot").setDescription("Recarregar o código local do bot (dono)"),
  new SlashCommandBuilder().setName("automarcacao").setDescription("Configurar mensagens temporárias de automarcação nos canais (dono)"),
  new SlashCommandBuilder().setName("loja").setDescription("Publica o painel da loja"),
  new SlashCommandBuilder().setName("painel-divulgador").setDescription("Abrir o painel de live para streamer ou divulgador"),
  new SlashCommandBuilder().setName("publicar-painel-divulgacao").setDescription("Publicar ou atualizar o painel público de Streamers/Divulgadores (equipe)")
    .addChannelOption(o=>o.setName("canal").setDescription("Canal onde ficará o painel público").addChannelTypes(ChannelType.GuildText,ChannelType.GuildAnnouncement).setRequired(true)),
  new SlashCommandBuilder().setName("ranking-divulgacao").setDescription("Ver o ranking público de tempo de lives de Streamers e Divulgadores"),
  new SlashCommandBuilder().setName("cargo-divulgacao").setDescription("Dar ou remover o cargo de streamer/divulgador (equipe)")
    .addUserOption(o=>o.setName("membro").setDescription("Membro que receberá ou perderá o cargo").setRequired(true))
    .addStringOption(o=>o.setName("tipo").setDescription("Tipo de parceria").setRequired(true).addChoices({name:"Streamer",value:"streamer"},{name:"Divulgador",value:"divulgador"}))
    .addStringOption(o=>o.setName("acao").setDescription("Ação para o membro").setRequired(true).addChoices({name:"Liberar acesso",value:"add"},{name:"Remover acesso",value:"remove"})),
  new SlashCommandBuilder().setName("status-produto").setDescription("Consultar status, preço e estoque de um produto")
    .addStringOption(o=>o.setName("produto").setDescription("Produto que deseja consultar").setRequired(true).setAutocomplete(true)),
  new SlashCommandBuilder().setName("configurar-produto-key").setDescription("Ativar ou desativar emissão de keys para um produto (dono)")
    .addStringOption(o=>o.setName("produto").setDescription("Produto que entregará keys do gerador").setRequired(true).setAutocomplete(true))
    .addBooleanOption(o=>o.setName("ativar").setDescription("Ativar emissão automática de key quando o pagamento for confirmado").setRequired(true))
    .addIntegerOption(o=>o.setName("validade_horas").setDescription("Validade da key; se omitido, usa o padrão do .env").setMinValue(1).setMaxValue(87600).setRequired(false))
    .addStringOption(o=>o.setName("application_id").setDescription("Package ID Android deste produto (ex.: com.rdzin.fakelag)").setMaxLength(160).setRequired(false)),
  new SlashCommandBuilder().setName("configurar-precos-keys").setDescription("Cadastrar APK, escolher loja e definir os preços das seis validades (dono)"),
  new SlashCommandBuilder().setName("publicar-painel-keys-gratis").setDescription("Publicar painel de resgate grátis de keys (dono)")
    .addChannelOption(o=>o.setName("canal").setDescription("Canal público onde ficará o botão de resgate").addChannelTypes(ChannelType.GuildText).setRequired(true))
    .addIntegerOption(o=>o.setName("tempo").setDescription("Número de minutos, horas ou dias da validade").setMinValue(1).setMaxValue(5256000).setRequired(true))
    .addStringOption(o=>o.setName("unidade").setDescription("Unidade da validade da key").setRequired(true).addChoices({name:"Minutos",value:"minutes"},{name:"Horas",value:"hours"},{name:"Dias",value:"days"}))
    .addIntegerOption(o=>o.setName("quantidade").setDescription("Quantidade total de keys que poderão ser resgatadas").setMinValue(1).setMaxValue(10000).setRequired(true))
    .addBooleanOption(o=>o.setName("um_por_pessoa").setDescription("Limitar cada pessoa a um único resgate nesta campanha?").setRequired(true)),
  new SlashCommandBuilder().setName("gerar-keys-automaticas").setDescription("Gerar e publicar uma key a cada 25 segundos (dono)")
    .addStringOption(o=>o.setName("acao").setDescription("Iniciar, parar ou consultar a rotina").setRequired(true).addChoices({name:"Iniciar",value:"start"},{name:"Parar",value:"stop"},{name:"Status",value:"status"}))
    .addChannelOption(o=>o.setName("canal").setDescription("Canal de texto onde as keys serão publicadas (obrigatório ao iniciar)").addChannelTypes(ChannelType.GuildText).setRequired(false))
    .addIntegerOption(o=>o.setName("validade_horas").setDescription("Validade das keys (opcional; padrão do .env)").setMinValue(1).setMaxValue(87600).setRequired(false)),
  new SlashCommandBuilder().setName("backup-gerador").setDescription("Salvar e recuperar os dados do gerador no Discord (dono)")
    .addStringOption(o=>o.setName("acao").setDescription("Configurar canal, salvar agora, restaurar ou ver status").setRequired(true).addChoices({name:"Configurar canal privado",value:"configurar"},{name:"Salvar backup agora",value:"agora"},{name:"Restaurar se o banco estiver vazio",value:"restaurar"},{name:"Status",value:"status"}))
    .addChannelOption(o=>o.setName("canal").setDescription("Canal privado para guardar os backups (use ao configurar)").addChannelTypes(ChannelType.GuildText).setRequired(false)),
  new SlashCommandBuilder().setName("backup-loja").setDescription("Salvar a loja, produtos, imagens e configurações de um servidor (dono)")
    .addStringOption(o=>o.setName("acao").setDescription("Escolher servidor e configurar, salvar agora, pausar ou consultar").setRequired(true).addChoices({name:"Configurar backup automático",value:"configurar"},{name:"Salvar agora",value:"agora"},{name:"Status",value:"status"},{name:"Pausar backup",value:"pausar"})),
  new SlashCommandBuilder().setName("painel-usuario").setDescription("Criar ou atualizar o canal do painel do usuário (dono)"),
  new SlashCommandBuilder().setName("banner-loja").setDescription("Definir a imagem do banner de uma loja (dono)")
    .addStringOption(o => o.setName("loja").setDescription("Loja que receberá a imagem").setRequired(true).addChoices(...stores.slice(0, 25).map(st => ({ name: st.name.slice(0, 100), value: st.name.slice(0, 100) }))))
    .addAttachmentOption(o => o.setName("imagem").setDescription("Enviar uma imagem PNG, JPG, GIF ou WEBP").setRequired(false))
    .addStringOption(o => o.setName("link").setDescription("Link direto HTTP/HTTPS da imagem (use imagem ou link)").setRequired(false).setMaxLength(1000)),
  new SlashCommandBuilder().setName("banner-boas-vindas").setDescription("Configurar a imagem/GIF da mensagem de boas-vindas (dono)")
    .addAttachmentOption(o => o.setName("imagem").setDescription("Enviar PNG, JPG, GIF ou WEBP").setRequired(false))
    .addStringOption(o => o.setName("link").setDescription("Link direto HTTP/HTTPS para a imagem/GIF").setRequired(false).setMaxLength(1000))
    .addBooleanOption(o => o.setName("remover").setDescription("Remover a mídia personalizada e voltar ao banner padrão").setRequired(false)),
  new SlashCommandBuilder().setName("suporte").setDescription("Publica o painel de suporte separado das vendas"),
  new SlashCommandBuilder().setName("painel-produtos").setDescription("Gerenciar produtos da loja (ADM)"),
  new SlashCommandBuilder().setName("painel-admin").setDescription("Painel de produtos privado para a equipe ADM"),
  new SlashCommandBuilder().setName("painel-dono").setDescription("Painel do dono com configurações específicas deste servidor"),
  new SlashCommandBuilder().setName("publicar-filas-org").setDescription("Criar categoria e canais 1x1 a 6x6 com moedas de ranking (organização)"),
  new SlashCommandBuilder().setName("criar-verificacao-ticket").setDescription("Criar somente os canais de verificação e abertura de ticket (organização)"),
  new SlashCommandBuilder().setName("minhas-moedas").setDescription("Consultar seu saldo e posição no ranking da organização"),
  new SlashCommandBuilder().setName("meu-convite").setDescription("Criar seu link pessoal e consultar convites registrados"),
  new SlashCommandBuilder().setName("ranking-org").setDescription("Ver a classificação pública por moedas de ranking da organização"),
  new SlashCommandBuilder().setName("sala").setDescription("Publicar o ID e a senha de uma sala (ADM)")
    .addStringOption(o=>o.setName("id_sala").setDescription("ID da sala do jogo").setRequired(true).setMaxLength(80))
    .addStringOption(o=>o.setName("senha").setDescription("Senha da sala do jogo").setRequired(true).setMaxLength(80)),
  new SlashCommandBuilder().setName("moedas-ranking").setDescription("Adicionar ou retirar pontos de ranking (dono)")
    .addUserOption(o=>o.setName("membro").setDescription("Pessoa que receberá a alteração").setRequired(true))
    .addStringOption(o=>o.setName("acao").setDescription("O que deseja fazer").setRequired(true).addChoices({name:"Adicionar pontos",value:"add"},{name:"Retirar pontos",value:"remove"}))
    .addIntegerOption(o=>o.setName("quantidade").setDescription("Quantidade de moedas").setMinValue(0).setMaxValue(1000000).setRequired(true)),
  new SlashCommandBuilder().setName("publicar-card-download").setDescription("Criar canal e publicar card com botão Baixar/Resgatar")
    .addStringOption(o=>o.setName("titulo").setDescription("Título do card").setRequired(true).setMaxLength(200))
    .addStringOption(o=>o.setName("texto").setDescription("Texto do card; use uma linha por tópico").setRequired(true).setMaxLength(3000))
    .addStringOption(o=>o.setName("botao").setDescription("Texto exibido no botão").setRequired(true).addChoices({name:"Baixar",value:"Baixar"},{name:"Resgatar",value:"Resgatar"}))
    .addStringOption(o=>o.setName("link_download").setDescription("Link direto de download (use link ou arquivo)").setRequired(false).setMaxLength(1000))
    .addAttachmentOption(o=>o.setName("arquivo_download").setDescription("Arquivo para disponibilizar no botão (use link ou arquivo)").setRequired(false))
    .addStringOption(o=>o.setName("link_imagem").setDescription("Link direto da imagem do card").setRequired(false).setMaxLength(1000))
    .addAttachmentOption(o=>o.setName("imagem").setDescription("Imagem do card (use imagem ou link_imagem)").setRequired(false)),
  new SlashCommandBuilder().setName("retirar-produto").setDescription("Retirar um produto liberado sem pagamento (dono ou ADM autorizado)"),
  new SlashCommandBuilder().setName("publicar-paineis").setDescription("Publicar botões de acesso aos painéis ADM e do dono (dono)")
    .addChannelOption(o=>o.setName("canal_adm").setDescription("Canal onde ficará o botão do Painel ADM").addChannelTypes(ChannelType.GuildText).setRequired(true))
    .addChannelOption(o=>o.setName("canal_dono").setDescription("Canal onde ficará o botão do Painel do Dono").addChannelTypes(ChannelType.GuildText).setRequired(true)),
  new SlashCommandBuilder().setName("publicar-painel-vendedor").setDescription("Publicar o aviso de pagamento automático")
    .addChannelOption(o=>o.setName("canal").setDescription("Canal onde ficará o painel de vendedores").addChannelTypes(ChannelType.GuildText).setRequired(true)),
  new SlashCommandBuilder().setName("verificacao").setDescription("Publica o painel para novos membros se verificarem (ADM)"),
  new SlashCommandBuilder().setName("minhas-vendas").setDescription("Mostra seus pedidos recebidos, confirmados e recusados"),
  new SlashCommandBuilder().setName("fila-vendas").setDescription("Mostra as filas de vendas e vendedores online (equipe)"),
  new SlashCommandBuilder().setName("pix-vendedor").setDescription("Cadastrar seus próprios dados Pix para receber pedidos"),
  new SlashCommandBuilder().setName("privatizar-servidor").setDescription("Tornar canais privados e manter apenas o canal de verificação público (dono)"),
  new SlashCommandBuilder().setName("configurar-canais-privados").setDescription("Selecionar canais privados e os cargos autorizados (dono)"),
  new SlashCommandBuilder().setName("anti-raid").setDescription("Ativar, desativar ou consultar a proteção anti-raid (dono)")
    .addStringOption(o=>o.setName("acao").setDescription("O que fazer com o anti-raid").setRequired(true).addChoices({name:"Ativar",value:"ativar"},{name:"Desativar",value:"desativar"},{name:"Ver status",value:"status"})),
  new SlashCommandBuilder().setName("proibir-mensagens").setDescription("Impedir um cargo de enviar mensagens nos canais selecionados (dono)")
    .addRoleOption(o=>o.setName("cargo").setDescription("Cargo que será impedido de conversar").setRequired(true))
    .addStringOption(o=>o.setName("modo").setDescription("Escolha canais específicos ou todos, mantendo os tickets livres").setRequired(false).addChoices({name:"Escolher canais",value:"manual"},{name:"Todos menos tickets",value:"all-except-tickets"})),
  new SlashCommandBuilder().setName("liberar-mensagens").setDescription("Remover o bloqueio de mensagens de um cargo nos canais selecionados (dono)")
    .addRoleOption(o=>o.setName("cargo").setDescription("Cargo que poderá voltar a conversar").setRequired(true)),
  new SlashCommandBuilder().setName("carrinho").setDescription("Gerenciar seu carrinho de compras")
    .addSubcommand(sc=>sc.setName("adicionar").setDescription("Adicionar produto pelo nome").addStringOption(o=>o.setName("produto").setDescription("Nome exato do produto").setRequired(true)).addIntegerOption(o=>o.setName("quantidade").setDescription("Quantidade desejada").setMinValue(1).setMaxValue(50).setRequired(true)))
    .addSubcommand(sc=>sc.setName("remover").setDescription("Remover um produto do carrinho").addStringOption(o=>o.setName("produto").setDescription("Nome do produto").setRequired(true)))
    .addSubcommand(sc=>sc.setName("ver").setDescription("Ver itens e total do carrinho"))
    .addSubcommand(sc=>sc.setName("limpar").setDescription("Esvaziar o carrinho"))
    .addSubcommand(sc=>sc.setName("finalizar").setDescription("Criar um único pedido com os itens do carrinho")),
  new SlashCommandBuilder().setName("vip").setDescription("Consultar seus pontos e nível de fidelidade"),
  new SlashCommandBuilder().setName("meunivel").setDescription("Consultar seu nível e progresso de cliente"),
  new SlashCommandBuilder().setName("configurar-niveis").setDescription("Configurar os cargos de fidelidade (somente dono)")
    .addRoleOption(o=>o.setName("bronze").setDescription("Cargo Cliente Bronze (1 compra)"))
    .addNumberOption(o=>o.setName("desconto-bronze").setDescription("Desconto do Cliente Bronze (0 a 90%)").setMinValue(0).setMaxValue(90))
    .addRoleOption(o=>o.setName("prata").setDescription("Cargo Cliente Prata (5 compras)"))
    .addNumberOption(o=>o.setName("desconto-prata").setDescription("Desconto do Cliente Prata (0 a 90%)").setMinValue(0).setMaxValue(90))
    .addRoleOption(o=>o.setName("ouro").setDescription("Cargo Cliente Ouro (10 compras)"))
    .addNumberOption(o=>o.setName("desconto-ouro").setDescription("Desconto do Cliente Ouro (0 a 90%)").setMinValue(0).setMaxValue(90))
    .addRoleOption(o=>o.setName("diamante").setDescription("Cargo Cliente Diamante (20 compras)"))
    .addNumberOption(o=>o.setName("desconto-diamante").setDescription("Desconto do Cliente Diamante (0 a 90%)").setMinValue(0).setMaxValue(90))
    .addRoleOption(o=>o.setName("vip").setDescription("Cargo Cliente VIP (35 compras)"))
    .addNumberOption(o=>o.setName("desconto-vip").setDescription("Desconto do Cliente VIP (0 a 90%)").setMinValue(0).setMaxValue(90))
    .addRoleOption(o=>o.setName("lendario").setDescription("Cargo Cliente Lendário (50 compras)"))
    .addNumberOption(o=>o.setName("desconto-lendario").setDescription("Desconto do Cliente Lendário (0 a 90%)").setMinValue(0).setMaxValue(90)),
  new SlashCommandBuilder().setName("ranking-vendedores").setDescription("Ver ranking de vendedores (equipe autorizada)"),
  new SlashCommandBuilder().setName("avaliar-compra").setDescription("Avaliar um pedido confirmado").addStringOption(o=>o.setName("pedido").setDescription("Código do pedido").setRequired(true)).addIntegerOption(o=>o.setName("nota").setDescription("Nota de 1 a 5").setMinValue(1).setMaxValue(5).setRequired(true)).addStringOption(o=>o.setName("comentario").setDescription("Comentário opcional").setMaxLength(500)),
  new SlashCommandBuilder().setName("configurar-feedback").setDescription("Escolher o canal que receberá todas as avaliações (dono)").addChannelOption(o=>o.setName("canal").setDescription("Canal de texto #feedback").addChannelTypes(ChannelType.GuildText).setRequired(true)),
  new SlashCommandBuilder().setName("relatorio-avancado").setDescription("Gerar relatório de vendas e CSV (dono/equipe autorizada)"),
  new SlashCommandBuilder().setName("resetar-rendas").setDescription("Zerar renda e contagem de pedidos mantendo o histórico (dono)"),
  new SlashCommandBuilder().setName("produto-renda").setDescription("Excluir ou voltar a contar um produto nas rendas (dono)").addStringOption(o=>o.setName("acao").setDescription("O que fazer com o valor do produto").setRequired(true).addChoices({name:"Excluir das rendas",value:"exclude"},{name:"Incluir nas rendas",value:"include"})),
  new SlashCommandBuilder().setName("configurar-comissao").setDescription("Definir comissão padrão dos vendedores (dono)").addNumberOption(o=>o.setName("percentual").setDescription("Percentual entre 0 e 50").setMinValue(0).setMaxValue(50).setRequired(true)),
  new SlashCommandBuilder().setName("comissao-adm").setDescription("Definir comissão individual de um ADM (dono)").addUserOption(o=>o.setName("adm").setDescription("Vendedor/ADM").setRequired(true)).addNumberOption(o=>o.setName("percentual").setDescription("Percentual entre 0 e 50").setMinValue(0).setMaxValue(50).setRequired(true)),
  new SlashCommandBuilder().setName("produto-concorrente").setDescription("Registrar produto visto em outra loja para comparar (dono)").addStringOption(o=>o.setName("loja").setDescription("Nome da loja concorrente").setRequired(true)).addStringOption(o=>o.setName("produto").setDescription("Nome do produto").setRequired(true)).addNumberOption(o=>o.setName("preco").setDescription("Preço em reais").setMinValue(0.01).setRequired(true)).addStringOption(o=>o.setName("link").setDescription("Link público do produto (opcional)")),
  new SlashCommandBuilder().setName("comparar-lojas").setDescription("Comparar catálogo da sua loja com concorrentes cadastrados (dono)"),
  new SlashCommandBuilder().setName("definir-meta").setDescription("Definir meta de vendas de um vendedor (dono)").addUserOption(o=>o.setName("vendedor").setDescription("Vendedor").setRequired(true)).addIntegerOption(o=>o.setName("valor").setDescription("Meta em reais").setMinValue(1).setRequired(true)),
  new SlashCommandBuilder().setName("notificacoes").setDescription("Ativar ou desativar notificações privadas").addBooleanOption(o=>o.setName("ativadas").setDescription("Receber atualizações e avisos recorrentes por DM").setRequired(true)),
  new SlashCommandBuilder().setName("backup-produtos").setDescription("Baixar backup portátil de produtos e lojas (dono)"),
  new SlashCommandBuilder().setName("restaurar-produtos").setDescription("Importar produtos e lojas de um backup JSON (dono)").addAttachmentOption(o=>o.setName("arquivo").setDescription("Arquivo criado por /backup-produtos").setRequired(true)),
  new SlashCommandBuilder().setName("configurar-canais").setDescription("Criar e conectar automaticamente os canais da loja (dono)"),
  new SlashCommandBuilder().setName("painel-web").setDescription("Iniciar o painel administrativo web (dono)"),
  new SlashCommandBuilder().setName("painel-online").setDescription("Publicar o link do painel de keys (dono)"),
  new SlashCommandBuilder().setName("canal-notificacoes").setDescription("Configurar o canal central de notificações (dono)").addChannelOption(o=>o.setName("canal").setDescription("Canal de texto para avisos da loja").addChannelTypes(ChannelType.GuildText).setRequired(true)),
  new SlashCommandBuilder().setName("criar-canais-logs").setDescription("Criar e conectar automaticamente os canais privados de logs (dono)"),
  new SlashCommandBuilder().setName("prazo-pedidos").setDescription("Definir validade de pedidos não pagos em horas (dono)").addIntegerOption(o=>o.setName("horas").setDescription("De 1 a 168 horas").setMinValue(1).setMaxValue(168).setRequired(true)),
  new SlashCommandBuilder().setName("meus-pedidos").setDescription("Consultar seu histórico de pedidos"),
  new SlashCommandBuilder().setName("favoritos").setDescription("Gerenciar produtos favoritos")
    .addSubcommand(sc=>sc.setName("adicionar").setDescription("Adicionar produto favorito").addStringOption(o=>o.setName("produto").setDescription("Nome exato do produto").setRequired(true)))
    .addSubcommand(sc=>sc.setName("remover").setDescription("Remover produto favorito").addStringOption(o=>o.setName("produto").setDescription("Nome exato do produto").setRequired(true)))
    .addSubcommand(sc=>sc.setName("listar").setDescription("Listar favoritos")),
  new SlashCommandBuilder().setName("indicar").setDescription("Indicar um amigo e ganhar pontos após a primeira compra dele").addUserOption(o=>o.setName("amigo").setDescription("Pessoa indicada").setRequired(true)),
  new SlashCommandBuilder().setName("minhas-metas").setDescription("Consultar o progresso da sua meta de vendas"),
  new SlashCommandBuilder().setName("previsao-estoque").setDescription("Estimar duração do estoque pelas vendas dos últimos 30 dias (dono)"),
  new SlashCommandBuilder().setName("registrar-despesa").setDescription("Registrar despesa da loja (dono)").addIntegerOption(o=>o.setName("centavos").setDescription("Valor em centavos; R$ 25,00 = 2500").setMinValue(1).setRequired(true)).addStringOption(o=>o.setName("descricao").setDescription("Descrição").setMaxLength(100).setRequired(true)),
  new SlashCommandBuilder().setName("auditoria").setDescription("Consultar ações administrativas recentes (dono)"),
  new SlashCommandBuilder().setName("status-bot").setDescription("Verificar ping e tempo ativo do bot (dono)"),
  new SlashCommandBuilder().setName("enquete").setDescription("Publicar uma enquete com os botões apoiar e não apoiar")
    .addStringOption(o=>o.setName("pergunta").setDescription("Pergunta que ficará na enquete").setRequired(true).setMaxLength(1000))
    .addChannelOption(o=>o.setName("canal").setDescription("Canal da publicação (opcional; usa este canal)").addChannelTypes(ChannelType.GuildText,ChannelType.GuildAnnouncement).setRequired(false)),
  new SlashCommandBuilder().setName("apagar-dm-pedido").setDescription("Apagar a mensagem de entrega enviada por DM para um pedido (ADM)")
    .addStringOption(o=>o.setName("pedido").setDescription("Código do pedido que foi confirmado por engano").setRequired(true).setMaxLength(50)),
  new SlashCommandBuilder().setName("produto-arquivo").setDescription("Vincular um arquivo de entrega a um produto existente")
    .addStringOption(o=>o.setName("produto").setDescription("Nome exato do produto").setRequired(true).setMaxLength(80))
    .addAttachmentOption(o=>o.setName("arquivo").setDescription("Arquivo que será enviado ao comprador após a confirmação").setRequired(true)),
].map(x => x.toJSON());

function isTicketOrCartChannel(channel) {
  const topic = String(channel?.topic || "");
  const categoryName = normalizeChannelName(channel?.parent?.name || "");
  return topic.startsWith("MSA:") || channel?.parentId === botSettings.ticketCategoryId || categoryName.includes("ticket") || categoryName.includes("atendimento");
}
const threadPermissionChannelTypes = new Set([ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildForum, ChannelType.GuildMedia].filter(Number.isInteger));
async function preventPublicThreadCreation(channel) {
  if (!channel?.guild || !threadPermissionChannelTypes.has(channel.type) || isTicketOrCartChannel(channel)) return false;
  const guild = channel.guild;
  const blocked = { CreatePublicThreads: false, CreatePrivateThreads: false, SendMessagesInThreads: false };
  const everyoneOverwrite = channel.permissionOverwrites.cache.get(guild.roles.everyone.id);
  if (!everyoneOverwrite || ![PermissionsBitField.Flags.CreatePublicThreads, PermissionsBitField.Flags.CreatePrivateThreads, PermissionsBitField.Flags.SendMessagesInThreads].every(flag => everyoneOverwrite.deny.has(flag))) {
    await channel.permissionOverwrites.edit(guild.roles.everyone.id, blocked);
  }
  const botRoleIds = new Set(guild.members.me?.roles.cache.keys() || []);
  const explicitAllows = [...channel.permissionOverwrites.cache.values()].filter(overwrite => {
    if (overwrite.id === guild.roles.everyone.id || overwrite.id === client.user.id || overwrite.id === ownerId || overwrite.id === guild.ownerId) return false;
    if (overwrite.type === 0 && botRoleIds.has(overwrite.id)) return false;
    return [PermissionsBitField.Flags.CreatePublicThreads, PermissionsBitField.Flags.CreatePrivateThreads, PermissionsBitField.Flags.SendMessagesInThreads].some(flag => overwrite.allow.has(flag));
  });
  for (const overwrite of explicitAllows) await channel.permissionOverwrites.edit(overwrite.id, blocked).catch(error => console.warn(`Não consegui bloquear criação de tópicos em #${channel.name} para ${overwrite.id}:`, error.message));
  return true;
}
async function enforcePublicThreadRestrictions(guild) {
  const channels = [...guild.channels.cache.values()].filter(channel => threadPermissionChannelTypes.has(channel.type) && !isTicketOrCartChannel(channel));
  let failed = 0;
  for (let i = 0; i < channels.length; i += 8) {
    const results = await Promise.allSettled(channels.slice(i, i + 8).map(preventPublicThreadCreation));
    failed += results.filter(result => result.status === "rejected").length;
  }
  console.log(`Bloqueio de criação de tópicos aplicado em ${guild.name}: ${channels.length - failed}/${channels.length} canal(is); tickets e carrinhos preservados.`);
}
function roleMessageChannels(guild, role, action) {
  return guild.channels.cache
    .filter(channel => [ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type))
    .filter(channel => action === "block"
      ? !channel.permissionOverwrites.cache.get(role.id)?.deny.has(PermissionsBitField.Flags.SendMessages)
      : channel.permissionOverwrites.cache.get(role.id)?.deny.has(PermissionsBitField.Flags.SendMessages))
    .sort((a, b) => a.rawPosition - b.rawPosition || a.name.localeCompare(b.name));
}
function canEditRoleChannelOverwrites(guild) {
  return Boolean(guild?.members?.me?.permissions?.has(PermissionsBitField.Flags.ManageRoles));
}
function roleIsBelowBot(guild, role) {
  const botMember = guild?.members?.me;
  return Boolean(botMember && role && !role.managed && role.id !== guild.id && role.comparePositionTo(botMember.roles.highest) < 0);
}
function roleMessagePicker(guild, role, action, page = 0, notice = "") {
  const channels = roleMessageChannels(guild, role, action);
  const pageCount = Math.ceil(channels.size / 25);
  if (!pageCount) return { content: `${notice ? `${notice}\n\n` : ""}${action === "block" ? `✅ Todos os canais de texto já estão bloqueados para <@&${role.id}>.` : `ℹ️ Não há bloqueios de mensagem registrados para <@&${role.id}>.`}`, components: [] };
  const currentPage = Math.max(0, Math.min(Number(page) || 0, pageCount - 1));
  const entries = [...channels.values()].slice(currentPage * 25, currentPage * 25 + 25);
  const verb = action === "block" ? "proibir" : "liberar";
  const menu = new StringSelectMenuBuilder()
    .setCustomId(`role-message-pick:${action}:${role.id}:${currentPage}`)
    .setPlaceholder(`Selecione canais para ${verb} mensagens`)
    .setMinValues(1)
    .setMaxValues(entries.length)
    .addOptions(entries.map(channel => ({ label: `# ${channel.name}`.slice(0, 100), description: String(channel.parent?.name || "Canal de texto").slice(0, 100), value: channel.id })));
  const rows = [new ActionRowBuilder().addComponents(menu)];
  if (pageCount > 1) {
    const navigation = [];
    if (currentPage > 0) navigation.push(new ButtonBuilder().setCustomId(`role-message-page:${action}:${role.id}:${currentPage - 1}`).setLabel("⬅️ Anteriores").setStyle(ButtonStyle.Secondary));
    if (currentPage < pageCount - 1) navigation.push(new ButtonBuilder().setCustomId(`role-message-page:${action}:${role.id}:${currentPage + 1}`).setLabel("Próximos ➡️").setStyle(ButtonStyle.Secondary));
    rows.push(new ActionRowBuilder().addComponents(navigation));
  }
  return {
    content: `${notice ? `${notice}\n\n` : ""}🔒 Cargo: <@&${role.id}> • Página ${currentPage + 1}/${pageCount}\n${action === "block" ? "Escolha canais ainda sem bloqueio. Os que já foram marcados não aparecem." : "Escolha canais bloqueados para remover o bloqueio."}`,
    components: rows,
  };
}

function hasRole(member, roleName) {
  return Boolean(member?.roles?.cache?.some(r => r.name === roleName) || member?.permissions?.has(PermissionsBitField.Flags.Administrator));
}
function productById(id) { return products.find(p => p.id === id); }
function normalizeProductLink(value) {
  const link = String(value || "").trim();
  if (!link || /^https?:\/\//i.test(link)) return link;
  return `https://${link}`;
}
// Produtos antigos sem o campo stock continuam ilimitados para não interromper o catálogo.
// Produtos novos começam com zero unidades e recebem estoque pelo painel administrativo.
function stockLabel(product) {
  if (!Number.isInteger(product.stock)) return "🔥 Estoque ilimitado";
  const quantity=availableStock(product);
  if(quantity<=0)return "⚠️ Esgotado";
  if(quantity<=3)return `🔴 Crítico • ${quantity} unidade(s)`;
  if(quantity<=10)return `🟠 Baixo • ${quantity} unidade(s)`;
  if(quantity<=25)return `🟡 Médio • ${quantity} unidade(s)`;
  return `📦 Alto • ${quantity} unidade(s)`;
}
function availableStock(product) {
  if (isAccountProduct(product)) return Math.max(0, availableAccountCount(product) - (typeof reservedQuantity === "function" ? reservedQuantity(product.id) : 0));
  if (!Number.isInteger(product.stock)) return Infinity;
  const reserved = typeof reservedQuantity === "function" ? reservedQuantity(product.id) : Object.values(orders).filter(o => o && o.productId === product.id && !o.confirmed && !o.cancelled).length;
  return Math.max(0, product.stock - reserved);
}
function hasAdminRole(member) { return Boolean(isOwner(member?.id || member?.user?.id) || member?.roles?.cache?.some(r => r.name === adminRoleName) || member?.permissions?.has(PermissionsBitField.Flags.Administrator) || can(member, "manageSellers")); }
function ownerPanel(guildId=null,editServerType=false) {
  const confirmedOrders = financeRevenueOrders();
  const revenueCents = confirmedOrders.reduce((sum, o) => sum + orderRevenueCents(o), 0);
  const currentPeriodOrders = ordersSinceRevenueReset().length;
  const openTickets = client.channels?.cache?.filter(c => c.type === ChannelType.GuildText && String(c.topic || "").startsWith("MSA:") && !String(c.topic || "").startsWith("MSA:cart:")).size || 0;
  const savedServerType=serverProfile(guildId)?.type;
  const serverTypeRow=savedServerType&&!editServerType
    ? new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId("owner-server-type-edit").setLabel(`🏷️ Tipo salvo: ${({organization:"Organização",store:"Loja",community:"Comunidade",custom:"Personalizado"})[savedServerType]||savedServerType} • Alterar`).setStyle(ButtonStyle.Secondary))
    : new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId("owner-server-type").setPlaceholder("🏷️ Definir o tipo deste servidor").addOptions(
        {label:"Organização",value:"organization",description:"Divulgação, equipe, lives e segurança"},
        {label:"Loja",value:"store",description:"Produtos, pedidos, pagamentos e estoque"},
        {label:"Comunidade",value:"community",description:"Boas-vindas, verificação e moderação"},
        {label:"Personalizado",value:"custom",description:"Mostrar todas as opções disponíveis"}
      ));
  return {
    embeds: [new EmbedBuilder().setTitle("👑 PAINEL ADMINISTRATIVO • PHZINNN")
      .setDescription(`Painel exclusivo do dono para **${client.guilds.cache.get(String(guildId||""))?.name||"este servidor"}**. Tipo atual: **${({organization:"Organização",store:"Loja",community:"Comunidade",custom:"Personalizado"})[serverProfile(guildId)?.type]||"não escolhido"}**.`)
      .addFields(
        { name: "📦 Produtos cadastrados", value: String(products.length), inline: true },
        { name: "🧾 Pedidos confirmados", value: String(confirmedOrders.length), inline: true },
        { name: "📦 Pedidos desde o reset", value: String(currentPeriodOrders), inline: true },
        { name: "💰 Vendas registradas", value: money(revenueCents), inline: true },
        { name: "🎟️ Tickets abertos (cache)", value: String(openTickets), inline: true }
      )
      .setColor(0x3155cc).setFooter({ text: "PHZINNN • Acesso exclusivo do dono" })],
    components: [serverTypeRow,new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder().setCustomId("owner-panel-action").setPlaceholder("💎 Escolha uma área do painel").addOptions(...(
        (serverProfile(guildId)?.type?[
        { label: "Gerenciar produtos", description: "Criar, cadastrar em lote, editar e excluir", value: "manage-products", emoji: "📦" },
        { label: "Remover categoria", description: "Deixar os produtos sem categoria", value: "remove-category", emoji: "🗂️" },
        { label: "Histórico de estoque", description: "Consultar entradas, ajustes e vendas recentes", value: "stock-history", emoji: "📚" },
        { label: "Gerenciar lojas", description: "Criar e listar Loja 1, Loja 2, Loja 3...", value: "manage-stores", emoji: "🏪" },
        { label: "Pegar produto sem pagar", description: "O dono recebe um produto cadastrado por mensagem privada", value: "claim-product", emoji: "🎁" },
        { label: "Moderação de usuários", description: "Banir, desbanir ou aplicar timeout", value: "moderation", emoji: "🛡️" },
        { label: "Financeiro e pedidos", description: "Ver resumo e pedidos recentes", value: "finance", emoji: "💰" },
        { label: "Tickets abertos", description: "Listar tickets ativos no servidor", value: "tickets", emoji: "🎟️" },
        { label: "Registro de ações", description: "Consultar ações recentes do bot", value: "logs", emoji: "📋" },
        { label: "Notificações e anúncios", description: "Definir texto, frequência, canal e avisos privados", value: "announcement", emoji: "📢" },
        { label: "Downloads do suporte", description: "Escolher entre enviar arquivo ou cadastrar link de download", value: "manage-downloads", emoji: "📥" },
        { label: "Configurações do Pix", description: "Cadastrar ou alterar chave, recebedor e cidade", value: "pix-settings", emoji: "💳" },
        { label: "Gerenciar cupons", description: "Criar e consultar cupons de desconto", value: "manage-coupons", emoji: "🎟️" },
        { label: "Gerenciar canais", description: "Configurar, limpar ou excluir canais", value: "channel-settings", emoji: "📣" },
        { label: "Banner da loja", description: "Adicionar, trocar ou remover foto/GIF no topo da loja", value: "store-banner", emoji: "🖼️" },
        { label: "Estatísticas avançadas", description: "Resumo de vendas, clientes e produtos", value: "advanced-stats", emoji: "📊" },
        { label: "Gerenciar equipe", description: "Adicionar cargos e escolher permissões", value: "team", emoji: "👥" },
        { label: "Permissões e acesso", description: "Configurar cargos e canais privados", value: "role-access", emoji: "🔐" },
        { label: "Configurar verificação", description: "Escolher o cargo entregue ao clicar em verificar", value: "verification-config", emoji: "🛡️" },
        { label: "Privatizar canais", description: "Deixar público apenas o canal de verificação", value: "privacy", emoji: "🔒" },
        { label: "Fila de vendedores", description: "Ver quem está online e métricas por vendedor", value: "seller-queue", emoji: "🧑‍💼" },
        { label: "Exportar backup", description: "Baixar cópia JSON dos dados da loja", value: "backup", emoji: "💾" },
        { label: "Modo manutenção", description: "Pausar ou reativar compras da loja", value: "maintenance", emoji: "🔴" },
        { label: "Relatório financeiro", description: "Exportar relatório CSV de pedidos", value: "export-report", emoji: "📈" },
        { label: "Níveis de clientes", description: "Ver metas e configurar os cargos de fidelidade", value: "loyalty-settings", emoji: "🏆" }
        ,{ label: "Publicar filas 1x1–6x6", description: "Criar filas Mobile, Emulador e Misto com apostas de 1 a 100 moedas", value: "org-queues", emoji: "⚔️" }
        ,{ label: "Administrar pontos de ranking", description: "Adicionar ou retirar pontos de um membro", value: "org-coins", emoji: "🪙" }
        ,{ label: "Valores das filas", description: "Configurar os valores em moedas de 1 a 100", value: "org-stake-values", emoji: "⚙️" }
        ,{ label: "Criar verificação e ticket", description: "Criar somente esses dois canais e publicar os painéis", value: "org-basic-channels", emoji: "✅" }
        ].filter(option=>{const profileType=serverProfile(guildId)?.type,allowed=SERVER_PROFILE_OWNER_ACTIONS[profileType];return profileType==="custom"?!["org-queues","org-coins","org-basic-channels","org-stake-values"].includes(option.value):!allowed||allowed.has(option.value)}):[{label:"Escolha primeiro o tipo do servidor acima",description:"Defina Organização, Loja, Comunidade ou Personalizado",value:"server-profile-required",emoji:"🏷️"}])
      ))
    ), new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId("owner-free-product-access").setLabel("🧑‍💼 ADMs com retirada gratuita").setStyle(ButtonStyle.Secondary))]
  };
}
function safeName(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/-+/g, "-").slice(0, 25) || "cliente";
}
function persistStoreBanner(store, buffer, fileName = "banner.png") {
  if (!store || !Buffer.isBuffer(buffer) || !buffer.length || buffer.length > 8 * 1024 * 1024) throw new Error("O banner precisa ter até 8 MB.");
  const extension = (path.extname(String(fileName || "").split("?")[0]).toLowerCase().match(/^\.(png|jpe?g|gif|webp)$/) || [])[0];
  if (!extension) throw new Error("Use uma imagem PNG, JPG, GIF ou WEBP.");
  const directory = dataPath("store-banners");
  fs.mkdirSync(directory, { recursive: true });
  const digest = crypto.createHash("sha256").update(buffer).digest("hex").slice(0, 12);
  const localName = `banner-${safeName(store.id)}-${digest}${extension === ".jpeg" ? ".jpg" : extension}`;
  fs.writeFileSync(path.join(directory, localName), buffer);
  return localName;
}
function persistWelcomeBanner(buffer, fileName = "welcome.png") {
  if (!Buffer.isBuffer(buffer) || !buffer.length || buffer.length > 8 * 1024 * 1024) throw new Error("A imagem precisa ter até 8 MB.");
  const extBySignature = buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) ? ".png"
    : buffer.length >= 3 && buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255 ? ".jpg"
    : buffer.subarray(0, 6).toString("ascii").startsWith("GIF8") ? ".gif"
    : buffer.length >= 12 && buffer.subarray(0, 4).toString("ascii") === "RIFF" && buffer.subarray(8, 12).toString("ascii") === "WEBP" ? ".webp" : "";
  if (!extBySignature) throw new Error("Envie uma imagem PNG, JPG, GIF ou WEBP válida.");
  const directory = dataPath("welcome-banners"); fs.mkdirSync(directory, { recursive: true });
  const digest = crypto.createHash("sha256").update(buffer).digest("hex").slice(0, 12);
  const localName = `welcome-${digest}${extBySignature}`;
  fs.writeFileSync(path.join(directory, localName), buffer);
  return localName;
}
function storeBannerAttachment(store) {
  const localName = path.basename(String(store?.bannerFile || ""));
  if (!localName || localName !== store.bannerFile) return null;
  const fullPath = path.join(dataDir, "store-banners", localName);
  if (!fs.existsSync(fullPath)) return null;
  return { name: localName, file: new AttachmentBuilder(fullPath, { name: localName }) };
}
const catalogCategoryTokens = new Map();
function storePanel(storeId = null, page = 0, category = null) {
  const activeStores = stores.filter(st => st.active);
  if (!storeId) {
    const storeList=activeStores.map(st=>`• ${String(st.name).slice(0,80)}`).join("\n");
    const description=`Selecione a loja que deseja acessar. Cada loja possui seu próprio catálogo de produtos.\n\n**Lojas disponíveis:**\n${storeList||"Nenhuma loja ativa no momento."}`.slice(0,4000);
    return { embeds: [new EmbedBuilder().setTitle("🏪 PHZINNN — Escolha uma loja").setDescription(description).setColor(0x2878d0)], components: activeStores.length ? [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId("public-store-select").setPlaceholder("Escolha uma loja").addOptions(activeStores.slice(0,25).map(st => ({ label: st.name.slice(0,100), value: st.id, description: `${productsForStore(st.id).length} produto(s)` }))))] : [] };
  }
  const store = storeById(storeId);
  if (!store || !store.active) return { content: "Esta loja não está disponível.", embeds: [], components: [] };
  const allProducts = productsForStore(storeId);
  const list = allProducts;
  const pageSize = 23;
  const pageCount = Math.max(1, Math.ceil(list.length / pageSize));
  page = Math.max(0, Math.min(Number(page) || 0, pageCount - 1));
  const pageProducts = list.slice(page * pageSize, (page + 1) * pageSize);
  const lowestPrice = allProducts.length ? allProducts.reduce((lowest, product) => Math.min(lowest, Number(product.cents) || 0), Infinity) : null;
  const storeTitle=String(store.name||"").trim();
  const displayStoreTitle=storeTitle;
  const productNames=allProducts.map(product=>String(product.name||"").replace(/\s+/g," ").trim()).filter(Boolean);
  const maxProductLineLength=58;
  let visibleProductNames=[];
  for(let i=0;i<productNames.length;i++){
    const candidate=[...visibleProductNames,productNames[i]].join(" • ");
    const hiddenCount=productNames.length-i-1;
    const suffix=hiddenCount?` +${hiddenCount}`:"";
    if(candidate.length+suffix.length>maxProductLineLength)break;
    visibleProductNames.push(productNames[i]);
  }
  if(!visibleProductNames.length&&productNames.length){
    const first=productNames[0];
    const hiddenCount=productNames.length-1;
    const room=Math.max(12,maxProductLineLength-(hiddenCount?` +${hiddenCount}`.length:0)-1);
    visibleProductNames.push(first.length>room?`${first.slice(0,room-1).trimEnd()}…`:first);
  }
  const hiddenProductCount=Math.max(0,productNames.length-visibleProductNames.length);
  const productLine=visibleProductNames.join(" • ")+(hiddenProductCount?` +${hiddenProductCount}`:"");
  const detailedLines=[];let detailedLength=0;
  for(const product of allProducts){
    const productDescription=String(product.description||"Confira os detalhes de compatibilidade e entrega antes da compra.").replace(/\s+/g," ").trim();
    const line=`• **${product.name}** — ${productDescription}`;
    if(detailedLength+line.length+1>1700)break;
    detailedLines.push(line);detailedLength+=line.length+1;
  }
  const omittedDescriptionCount=Math.max(0,allProducts.length-detailedLines.length);
  if(omittedDescriptionCount)detailedLines.push(`• +${omittedDescriptionCount} produto(s)`);
  const productDescriptions=detailedLines.join("\n");
  const customDescription=String(store.panelDescription||"").trim();
  const selectedProductContent=store.descriptionMode==="product-descriptions"?productDescriptions:productLine;
  const descriptionParts=[storeStatusSummary(storeId),customDescription,selectedProductContent].filter(Boolean);
  const storeLine=descriptionParts.length?descriptionParts.join("\n\n"):!allProducts.length?"Esta loja ainda não tem produtos cadastrados.":"";
  const embed = new EmbedBuilder()
    .setDescription(`# ${displayStoreTitle}${storeLine?`\n\n${storeLine}`:""}`)
    .setColor(0x2878d0);
  const localBanner = storeBannerAttachment(store);
  if (localBanner) embed.setImage(`attachment://${localBanner.name}`);
  else if (store.bannerUrl) embed.setImage(store.bannerUrl);
  if (lowestPrice !== null) embed.addFields({name:"💵 Valor",value:`A partir de **${money(lowestPrice)}**`,inline:false});
  const options = pageProducts.map(p => ({ label: String(p.name).slice(0,100), description: `${productServiceStatusLabel(p)} • ${money(p.cents)} • ${stockLabel(p)}`.slice(0,100), value: p.id }));
  if (page > 0) options.unshift({label:"⬅️ Produtos anteriores",description:`Página ${page}/${pageCount}`,value:`__page:${page-1}`});
  if (page < pageCount - 1) options.push({label:"➡️ Mais produtos",description:`Página ${page + 2}/${pageCount}`,value:`__page:${page+1}`});
  const components = options.length ? [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`store-product-select:${storeId}:${page}`).setPlaceholder("📦 selecionar um produto").addOptions(options))] : [];
  return { embeds: [embed], components, ...(localBanner ? { files: [localBanner.file] } : {}) };
}
function rememberStorePanel(guildId, channelId, messageId, storeId = null) {
  if (!guildId || !channelId || !messageId) return;
  botSettings.storePanels = botSettings.storePanels || {};
  botSettings.storePanels[guildId] = botSettings.storePanels[guildId] || {};
  botSettings.storePanels[guildId][messageId] = { channelId: String(channelId), storeId: storeId || null };
  saveBotSettings();
}
async function lockStoreChannel(channel) {
  if (!channel || channel.type !== ChannelType.GuildText || !channel.guild) return;
  const guild = channel.guild;
  const everyone = guild.roles.everyone;
  const blocked = { SendMessages: PermissionsBitField.Flags.SendMessages, SendMessagesInThreads: PermissionsBitField.Flags.SendMessagesInThreads, CreatePublicThreads: PermissionsBitField.Flags.CreatePublicThreads, CreatePrivateThreads: PermissionsBitField.Flags.CreatePrivateThreads };
  const ensureDenied = async id => {
    const current = channel.permissionOverwrites.cache.get(id);
    const changes = Object.fromEntries(Object.entries(blocked).filter(([, flag]) => !current?.deny.has(flag)).map(([name]) => [name, false]));
    if (Object.keys(changes).length) await channel.permissionOverwrites.edit(id, changes);
  };
  await ensureDenied(everyone.id);
  const botMember = guild.members.me;
  const botRoleIds = new Set(botMember?.roles.cache.keys() || []);
  const roleIds = new Set([...channel.permissionOverwrites.cache.values()]
    .filter(overwrite => overwrite.type === 0 && overwrite.id !== everyone.id && !botRoleIds.has(overwrite.id)
      && !overwrite.allow.has(PermissionsBitField.Flags.SendMessages)
      && (overwrite.deny.has(PermissionsBitField.Flags.SendMessages) || overwrite.allow.has(PermissionsBitField.Flags.SendMessagesInThreads)
        || guild.roles.cache.get(overwrite.id)?.permissions.has(PermissionsBitField.Flags.SendMessages)))
    .map(overwrite => overwrite.id));
  for (const role of guild.roles.cache.values()) {
    if (role.id !== everyone.id && !botRoleIds.has(role.id) && !channel.permissionOverwrites.cache.get(role.id)?.allow.has(PermissionsBitField.Flags.SendMessages) && role.permissions.has(PermissionsBitField.Flags.SendMessages)) roleIds.add(role.id);
  }
  for (const roleId of roleIds) await ensureDenied(roleId).catch(() => {});
  for (const overwrite of channel.permissionOverwrites.cache.values()) {
    if (overwrite.type !== 1 || overwrite.id === client.user.id || overwrite.id === guild.ownerId || overwrite.id === ownerId) continue;
    if (overwrite.allow.has(PermissionsBitField.Flags.SendMessages) || overwrite.allow.has(PermissionsBitField.Flags.SendMessagesInThreads)) {
      await ensureDenied(overwrite.id).catch(() => {});
    }
  }
  const ensureAllowed = async (id, permissions) => {
    const current = channel.permissionOverwrites.cache.get(id);
    const changes = Object.fromEntries(Object.entries(permissions).filter(([name, enabled]) => enabled ? !current?.allow.has(PermissionsBitField.Flags[name]) : !current?.deny.has(PermissionsBitField.Flags[name])));
    if (Object.keys(changes).length) await channel.permissionOverwrites.edit(id, changes);
  };
  await ensureAllowed(client.user.id, { ViewChannel: true, ReadMessageHistory: true, SendMessages: true, SendMessagesInThreads: true, EmbedLinks: true, AttachFiles: true });
  if (ownerId && ownerId !== guild.ownerId) await ensureAllowed(ownerId, { ViewChannel: true, ReadMessageHistory: true, SendMessages: true, SendMessagesInThreads: true, CreatePublicThreads: false, CreatePrivateThreads: false }).catch(() => {});
}
let storeRefreshTimer = null;
let pendingStoreRefreshIds = new Set();
let pendingFullStoreRefresh = false;
const storePanelDiscoveryDone = new Set();
function scheduleStorePanelRefresh(storeIds = null) {
  const ids = storeIds == null ? [] : (Array.isArray(storeIds) || storeIds instanceof Set ? [...storeIds] : [storeIds]).map(String).filter(Boolean);
  if (storeIds == null || !ids.length) pendingFullStoreRefresh = true;
  else for (const id of ids) pendingStoreRefreshIds.add(id);
  if (storeRefreshTimer) clearTimeout(storeRefreshTimer);
  storeRefreshTimer = setTimeout(() => {
    storeRefreshTimer = null;
    const full = pendingFullStoreRefresh, targets = [...pendingStoreRefreshIds];
    pendingFullStoreRefresh = false; pendingStoreRefreshIds.clear();
    const task = full ? refreshStorePanels() : Promise.all(targets.map(id => refreshStorePanels(null, id)));
    task.catch(error => console.warn("Falha ao atualizar painéis de loja:", error.message));
  }, 350);
}
async function refreshStorePanelsNow(guildId,storeId){
  if(storeRefreshTimer){clearTimeout(storeRefreshTimer);storeRefreshTimer=null;}
  pendingFullStoreRefresh = false; pendingStoreRefreshIds.clear();
  return refreshStorePanels(guildId,storeId);
}
async function discoverStorePanels(guild) {
  if (storePanelDiscoveryDone.has(guild.id)) return;
  storePanelDiscoveryDone.add(guild.id);
  botSettings.storePanels = botSettings.storePanels || {};
  const refs = botSettings.storePanels[guild.id] = botSettings.storePanels[guild.id] || {};
  const textChannels = guild.channels.cache.filter(c => c.type === ChannelType.GuildText).first(100);
  let discovered = 0;
  for (let i = 0; i < textChannels.length; i += 3) {
    const batch = textChannels.slice(i, i + 3);
    await Promise.all(batch.map(async channel => {
      try {
        const messages = await channel.messages.fetch({ limit: 50 });
        for (const message of messages.values()) {
          if (message.author?.id !== client.user.id || !message.components?.length) continue;
          const ids = message.components.flatMap(row => row.components || []).map(component => String(component.customId || component.data?.custom_id || ""));
          const isStorePanel = ids.some(id => id === "public-store-select" || id === "public-store-back" || id.startsWith("store-category-select:") || id.startsWith("store-search:") || id.startsWith("store-product-select:") || id.startsWith("store-add-product:") || id.startsWith("store-page:"));
          if (!isStorePanel || refs[message.id]) continue;
          const selectionId = ids.find(id => id.startsWith("store-category-select:") || id.startsWith("store-search:") || id.startsWith("store-product-select:") || id.startsWith("store-add-product:") || id.startsWith("store-page:"));
          const storeId = selectionId ? selectionId.split(":")[1] : null;
          refs[message.id] = { channelId: channel.id, storeId: storeId && storeById(storeId) ? storeId : null };
          discovered++;
        }
      } catch (error) {
        if (error.code !== 50001 && error.code !== 50013) console.warn(`Não consegui procurar um painel antigo em #${channel.name}:`, error.message);
      }
    }));
  }
  if (discovered) console.log(`Encontrei ${discovered} painel(is) de loja antigo(s) em ${guild.name}; eles serão atualizados automaticamente.`);
}
function storePanelSignature(payload){
  const attachments=[];
  const messageAttachments=payload.attachments;
  if(messageAttachments?.values)attachments.push(...messageAttachments.values());
  else if(Array.isArray(messageAttachments))attachments.push(...messageAttachments);
  if(Array.isArray(payload.files))attachments.push(...payload.files);
  const normalizeImage=url=>{
    const imageUrl=String(url||"");if(!imageUrl)return "";
    const attachmentName=imageUrl.startsWith("attachment://")?imageUrl.slice("attachment://".length):null;
    if(attachmentName)return `local-banner:${attachmentName}`;
    const linked=attachments.find(item=>String(item.url||item.proxyURL||"")===imageUrl);
    if(linked?.name&&String(linked.name).startsWith("banner-"))return `local-banner:${linked.name}`;
    return imageUrl;
  };
  const embeds=(payload.embeds||[]).map(embed=>{const d=typeof embed.toJSON==="function"?embed.toJSON():embed;return {title:d.title||"",description:d.description||"",color:d.color??null,image:normalizeImage(d.image?.url),thumbnail:normalizeImage(d.thumbnail?.url),fields:(d.fields||[]).map(f=>({name:f.name||"",value:f.value||"",inline:Boolean(f.inline)}))};});
  const components=(payload.components||[]).map(row=>{const d=typeof row.toJSON==="function"?row.toJSON():row;return (d.components||[]).map(component=>{const c=typeof component.toJSON==="function"?component.toJSON():component;return {type:c.type,id:c.custom_id||"",label:c.label||"",style:c.style??null,disabled:Boolean(c.disabled),placeholder:c.placeholder||"",options:(c.options||[]).map(o=>({label:o.label||"",value:o.value||"",description:o.description||"",default:Boolean(o.default),emoji:o.emoji||null}))};});});
  return JSON.stringify({embeds,components});
}
async function refreshStorePanels(onlyGuildId=null,onlyStoreId=null) {
  if (!client?.isReady()) return;
  const tracked = botSettings.storePanels || (botSettings.storePanels = {}), auto = botSettings.autoSetupPanels || {};
  const guilds=onlyGuildId?[client.guilds.cache.get(String(onlyGuildId))].filter(Boolean):[...client.guilds.cache.values()];
  for (const guild of guilds) {
    await discoverStorePanels(guild);
    const refs = new Map(Object.entries(tracked[guild.id] || {}));
    const setup = auto[guild.id] || {};
    if (setup.shopMessageId) {
      const shopChannel = setup.shopChannelId ? guild.channels.cache.get(setup.shopChannelId) : guild.channels.cache.find(c => c.type === ChannelType.GuildText && c.name === "🛒・loja");
      if (shopChannel) refs.set(setup.shopMessageId, { channelId: shopChannel.id, storeId: null, setup: true });
    }
    for (const [messageId, ref] of refs) {
      if(onlyStoreId&&ref.storeId!==onlyStoreId&&ref.storeId!==null)continue;
      try {
        const channel = await guild.channels.fetch(ref.channelId).catch(() => null);
        if (!channel?.isTextBased()) continue;
        await lockStoreChannel(channel);
        const desiredChannelName = ref.storeId && storeById(ref.storeId)?.panelChannelName;
        if (desiredChannelName && channel.name !== desiredChannelName) {
          const previousChannelName=channel.name;
          const renamedChannel=await channel.setName(desiredChannelName, "Atualização do nome do canal da loja");
          console.log(`Canal da loja atualizado: #${previousChannelName} -> #${renamedChannel.name} (${guild.name}).`);
        }
        const message = await channel.messages.fetch(messageId).catch(() => null);
        if (message) {const payload=storePanel(ref.storeId && storeById(ref.storeId)?.active ? ref.storeId : null);if(storePanelSignature(payload)!==storePanelSignature(message)){await message.edit(payload);console.log(`Painel da loja atualizado em #${channel.name} (${guild.name}).`);}}
        else if (!ref.setup) delete tracked[guild.id][messageId];
      } catch (error) { console.warn(`Não consegui atualizar painel de loja ${messageId}:`, error.message); }
    }
  }
  saveBotSettings();
}
function botStatusEmbed(guild, state = "online", detail = "") {
  const uptimeSeconds = Math.max(0, Math.floor((client.uptime || 0) / 1000));
  const uptime = `${Math.floor(uptimeSeconds / 86400)}d ${Math.floor(uptimeSeconds % 86400 / 3600)}h ${Math.floor(uptimeSeconds % 3600 / 60)}m`;
  const guildOrders = Object.values(orders).filter(order => !order?.guildId || String(order.guildId) === guild.id);
  const confirmed = guildOrders.filter(order => order?.confirmed).length;
  const pending = guildOrders.filter(order => order && !order.confirmed && !order.cancelled && !order.refusedAt).length;
  const guildProducts = products.filter(product => !product.guildId || String(product.guildId) === guild.id);
  const onlineSellers = Object.values(sellerState.online || {}).filter(Boolean).length;
  const mem = process.memoryUsage();
  const mb = value => `${(value / 1024 / 1024).toFixed(1)} MB`;
  const color = state === "online" ? 0x2ecc71 : state === "starting" ? 0xf1c40f : 0xe74c3c;
  const label = state === "online" ? "🟢 ONLINE" : state === "starting" ? "🟡 INICIANDO" : "🔴 OFFLINE";
  const embed = new EmbedBuilder().setColor(color).setTitle("📊 Status completo do bot").setDescription(`**${label}**${detail ? `\n${detail}` : ""}`)
    .addFields(
      { name: "🏓 Ping", value: client.ws.ping >= 0 ? `\`${client.ws.ping} ms\`` : "\`indisponível\`", inline: true },
      { name: "⏱️ Tempo ativo", value: `\`${uptime}\``, inline: true },
      { name: "🤖 Bot", value: `${client.user.tag}\nID: \`${client.user.id}\``, inline: true },
      { name: "🏠 Servidores", value: `\`${client.guilds.cache.size}\``, inline: true },
      { name: "👥 Membros neste servidor", value: `\`${guild.memberCount ?? guild.members.cache.size}\``, inline: true },
      { name: "🛍️ Catálogo", value: `\`${guildProducts.length}\` produto(s) • \`${stores.length}\` loja(s)`, inline: true },
      { name: "🧾 Pedidos", value: `\`${guildOrders.length}\` total • ✅ \`${confirmed}\` pagos • 🕒 \`${pending}\` pendentes`, inline: false },
      { name: "🧑‍💼 Vendedores online", value: `\`${onlineSellers}\``, inline: true },
      { name: "💾 Memória", value: `RSS \`${mb(mem.rss)}\`\nHeap \`${mb(mem.heapUsed)} / ${mb(mem.heapTotal)}\``, inline: true },
      { name: "🟢 Última atualização", value: `<t:${Math.floor(Date.now() / 1000)}:F> • <t:${Math.floor(Date.now() / 1000)}:R>`, inline: false }
    ).setFooter({ text: `Status de ${guild.name} • Atualizado automaticamente a cada minuto` });
  return embed;
}
async function refreshGuildBotStatus(guild, state = "online", detail = "") {
  const entry = botSettings.statusChannels?.[guild.id];
  const channelId = String(entry?.channelId || "");
  if (!channelId) return false;
  const cached = botStatusMessageCache.get(guild.id);
  const channel = cached?.channelId === channelId ? cached.channel : await guild.channels.fetch(channelId).catch(() => null);
  if (!channel?.isTextBased() || typeof channel.send !== "function") return false;
  await makeBotStatusChannelPublic(guild,channel);
  const payload = { embeds: [botStatusEmbed(guild, state, detail)], allowedMentions: { parse: [] } };
  let message = cached?.channelId === channelId ? cached.message : null;
  if (!message && entry.messageId) message = await channel.messages.fetch(String(entry.messageId)).catch(() => null);
  if (message) message = await message.edit(payload);
  else message = await channel.send(payload);
  botStatusMessageCache.set(guild.id, { channelId, channel, message });
  if (String(entry.messageId || "") !== message.id) {
    botSettings.statusChannels[guild.id] = { channelId, messageId: message.id };
    saveBotSettings();
  }
  return true;
}
const botStatusMessageCache = new Map();
const publicStatusChannelCache = new Set();
async function makeBotStatusChannelPublic(guild,channel){
  const key=`${guild.id}:${channel.id}`;if(publicStatusChannelCache.has(key))return;
  await channel.permissionOverwrites.edit(guild.roles.everyone,{ViewChannel:true,ReadMessageHistory:true,SendMessages:false});
  await channel.permissionOverwrites.edit(client.user.id,{ViewChannel:true,ReadMessageHistory:true,SendMessages:true,EmbedLinks:true});
  publicStatusChannelCache.add(key);
}
async function ensurePublicStatusChannel(guild){
  botSettings.statusChannels=botSettings.statusChannels||{};
  const entry=botSettings.statusChannels[guild.id]||{};
  let channel=entry.channelId?await guild.channels.fetch(String(entry.channelId)).catch(()=>null):null;
  if(!channel)return false;
  if(!channel){
    channel=guild.channels.cache.find(c=>c.type===ChannelType.GuildText&&["statusdobot","statusbot"].includes(normalizeChannelName(c.name)));
    if(!channel)channel=await guild.channels.create({name:"📊・status-do-bot",type:ChannelType.GuildText,permissionOverwrites:[
      {id:guild.roles.everyone.id,allow:[PermissionsBitField.Flags.ViewChannel,PermissionsBitField.Flags.ReadMessageHistory],deny:[PermissionsBitField.Flags.SendMessages]},
      {id:client.user.id,allow:[PermissionsBitField.Flags.ViewChannel,PermissionsBitField.Flags.ReadMessageHistory,PermissionsBitField.Flags.SendMessages,PermissionsBitField.Flags.EmbedLinks]}
    ]});
  }
  if(!channel?.isTextBased())return false;
  await makeBotStatusChannelPublic(guild,channel);
  botSettings.statusChannels[guild.id]={...entry,channelId:channel.id};saveBotSettings();
  return true;
}
async function refreshAllBotStatuses(state = "online", detail = "") {
  for (const guild of client.guilds.cache.values()) {
    try { await refreshGuildBotStatus(guild, state, detail); }
    catch (error) { console.warn(`Falha ao atualizar status em ${guild.name}:`, error.message); }
  }
}
async function addDownloadButtonsToOpenSaleTickets() {
  if(!client?.isReady())return;
  for(const guild of client.guilds.cache.values()){
    const textChannels=guild.channels.cache.filter(c=>c.type===ChannelType.GuildText).toJSON();
    for(let i=0;i<textChannels.length;i+=3){
      await Promise.all(textChannels.slice(i,i+3).map(async channel=>{
        try{
          const messages=await channel.messages.fetch({limit:50});
          for(const message of messages.values()){
            if(message.author?.id!==client.user.id||!message.components?.length)continue;
            const ids=message.components.flatMap(row=>row.components||[]).map(component=>String(component.customId||component.data?.custom_id||""));
            if(ids.includes("open-support")&&!ids.includes("open-downloads"))await message.edit(supportPanel());
          }
        }catch(error){if(error.code!==50001&&error.code!==50013)console.warn(`Não consegui atualizar painel de suporte em #${channel.name}:`,error.message);}
      }));
    }
    const channels=guild.channels.cache.filter(c=>c.type===ChannelType.GuildText&&String(c.topic||"").startsWith("MSA:sale:")).toJSON();
    for(let i=0;i<channels.length;i+=3){
      await Promise.all(channels.slice(i,i+3).map(async channel=>{
        try{
          const messages=await channel.messages.fetch({limit:50});
          for(const message of messages.values()){
            if(message.author?.id!==client.user.id||!message.components?.length)continue;
            const ids=message.components.flatMap(row=>row.components||[]).map(component=>String(component.customId||component.data?.custom_id||""));
            const confirmId=ids.find(id=>id.startsWith("confirm:"));if(!confirmId)continue;
            const downloadId=`order-download:${confirmId.slice("confirm:".length)}`;
            if(ids.includes(downloadId))continue;
            const rows=message.components.map(row=>ActionRowBuilder.from(row));
            if(rows[0].components.length<5)rows[0].addComponents(new ButtonBuilder().setCustomId(downloadId).setLabel("📥 Downloads").setStyle(ButtonStyle.Secondary));
            else if(rows.length<5)rows.push(new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(downloadId).setLabel("📥 Downloads").setStyle(ButtonStyle.Secondary)));
            else continue;
            await message.edit({components:rows});
          }
        }catch(error){if(error.code!==50001&&error.code!==50013)console.warn(`Não consegui adicionar o botão de download em #${channel.name}:`,error.message);}
      }));
    }
  }
}
async function findOrCreateCategory(guild, name, permissionOverwrites) {
  let category = guild.channels.cache.find(c => c.type === ChannelType.GuildCategory && c.name === name);
  if (!category) category = await guild.channels.create({ name, type: ChannelType.GuildCategory, permissionOverwrites });
  return category;
}
async function findOrCreateTextChannel(guild, name, parent, permissionOverwrites) {
  let channel = guild.channels.cache.find(c => c.type === ChannelType.GuildText && c.name === name && c.parentId === parent.id);
  if (!channel) channel = await guild.channels.create({ name, type: ChannelType.GuildText, parent: parent.id, permissionOverwrites });
  return channel;
}
async function hidePrivateLogsAndDeliveryFromVerified(guild) {
  const verified=verificationSettings.roleId?guild.roles.cache.get(String(verificationSettings.roleId)):guild.roles.cache.find(r=>r.name===verifiedRoleName);
  const clientRanks=guild.roles.cache.filter(role=>/cliente.*(?:bronze|prata|vip|diamante|lend[aá]rio)/i.test(String(role.name||"")));
  const roles=[...new Map([...(verified?[verified]:[]),...clientRanks.values()].filter(role=>role.id!==guild.roles.everyone.id).map(role=>[role.id,role])).values()];
  if(!roles.length)return 0;
  const categories=guild.channels.cache.filter(channel=>channel.type===ChannelType.GuildCategory),logCategories=categories.filter(c=>String(c.name).toLocaleLowerCase("pt-BR").includes("logs")),fileCategories=categories.filter(c=>String(c.name).toLocaleLowerCase("pt-BR").includes("arquivos"));
  const configuredLogIds=new Set(Object.values(botSettings.logChannels?.[guild.id]||{}).map(String));
  const privateChannels=guild.channels.cache.filter(channel=>channel.type===ChannelType.GuildText&&(
    configuredLogIds.has(channel.id)||logCategories.some(category=>channel.parentId===category.id)||String(channel.name).toLocaleLowerCase("pt-BR").includes("logs")||
    channel.id===String(botSettings.fileStorageChannelId||"")||(String(channel.name).toLocaleLowerCase("pt-BR").includes("arquiv")&&String(channel.name).toLocaleLowerCase("pt-BR").includes("entreg"))||fileCategories.some(category=>channel.parentId===category.id)
  ));
  const targets=[...new Map([...logCategories.values(),...fileCategories.values(),...privateChannels.values()].map(channel=>[channel.id,channel])).values()];
  let secured=0;
  for(const channel of targets)for(const role of roles){try{await channel.permissionOverwrites.edit(role.id,{ViewChannel:false});secured++;}catch(error){console.warn(`Não consegui ocultar #${channel.name} do cargo ${role.name}:`,error.message);}}
  if(secured)console.log(`Privacidade aplicada a ${roles.length} cargo(s) de verificados/clientes: categorias e canais de logs/arquivos ocultos (${secured} regras).`);
  return secured;
}
async function setupStoreChannels(guild) {
  const botMemberId = client.user.id;
  const everyone = guild.roles.everyone;
  const ownerOverwrite = ownerId ? [{ id: ownerId, allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.SendMessages, PermissionsBitField.Flags.ReadMessageHistory] }] : [];
  const botOverwrite = { id: botMemberId, allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.SendMessages, PermissionsBitField.Flags.ReadMessageHistory, PermissionsBitField.Flags.EmbedLinks, PermissionsBitField.Flags.ManageChannels] };
  const publicCategory = await findOrCreateCategory(guild, "🛍️・LOJA");
  const ticketCategory = await findOrCreateCategory(guild, "🎫・ATENDIMENTO", [{ id: everyone.id, deny: [PermissionsBitField.Flags.ViewChannel] }, botOverwrite, ...ownerOverwrite]);
  const logCategory = await findOrCreateCategory(guild, "📋・LOGS", [{ id: everyone.id, deny: [PermissionsBitField.Flags.ViewChannel] }, botOverwrite, ...ownerOverwrite]);
  const publicChannels = {
    shop: await findOrCreateTextChannel(guild, "🛒・loja", publicCategory),
    notices: await findOrCreateTextChannel(guild, "📢・avisos-loja", publicCategory),
    welcome: await findOrCreateTextChannel(guild, "👋・boas-vindas", publicCategory),
    feedback: await findOrCreateTextChannel(guild, "⭐・avaliacoes", publicCategory),
    support: await findOrCreateTextChannel(guild, "🎧・suporte", publicCategory)
  };
  await lockStoreChannel(publicChannels.shop);
  const logDefinitions = [["sales", "📦・logs-vendas"], ["tickets", "🎫・logs-tickets"], ["admin", "🛡️・logs-admin"], ["members", "👥・logs-membros"], ["server", "⚙️・logs-servidor"]];
  const privateOverwrites = [{ id: everyone.id, deny: [PermissionsBitField.Flags.ViewChannel] }, botOverwrite, ...ownerOverwrite];
  const logChannels = {};
  for (const [key, name] of logDefinitions) logChannels[key] = (await findOrCreateTextChannel(guild, name, logCategory, privateOverwrites)).id;
  const storageCategory = await findOrCreateCategory(guild, "📂・ARQUIVOS", [{ id: everyone.id, deny: [PermissionsBitField.Flags.ViewChannel] }, botOverwrite, ...ownerOverwrite]);
  const fileStorage = await findOrCreateTextChannel(guild, "📦・arquivos-entrega", storageCategory, privateOverwrites);
  await fileStorage.permissionOverwrites.edit(everyone.id, { ViewChannel: false }).catch(() => {});
  await fileStorage.permissionOverwrites.edit(botMemberId, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true, AttachFiles: true }).catch(() => {});
  if (ownerId) await fileStorage.permissionOverwrites.edit(ownerId, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true }).catch(() => {});
  for (const role of guild.roles.cache.filter(r => [sellerRoleName, supportRoleName, adminRoleName].includes(r.name)).values()) {
    await ticketCategory.permissionOverwrites.edit(role.id, { ViewChannel: true, ReadMessageHistory: true, SendMessages: true }).catch(() => {});
  }
  botSettings.notificationChannelId = publicChannels.notices.id;
  botSettings.welcomeChannelId = publicChannels.welcome.id;
  botSettings.purchaseLogChannelId = logChannels.sales;
  botSettings.feedbackChannelIds = botSettings.feedbackChannelIds || {};
  botSettings.feedbackChannelIds[guild.id] = publicChannels.feedback.id;
  botSettings.logChannels = botSettings.logChannels || {};
  botSettings.logChannels[guild.id] = logChannels;
  botSettings.ticketCategoryId = ticketCategory.id;
  botSettings.fileStorageChannelId = fileStorage.id;
  botSettings.disabledChannelIds = (botSettings.disabledChannelIds || []).filter(id => !new Set([...Object.values(publicChannels).map(c => c.id), ...Object.values(logChannels), ticketCategory.id, fileStorage.id]).has(String(id)));
  botSettings.autoSetupPanels = botSettings.autoSetupPanels || {};
  const refs = botSettings.autoSetupPanels[guild.id] || {};
  for (const [key, channel, payload] of [["shop", publicChannels.shop, storePanel()], ["support", publicChannels.support, supportPanel()]]) {
    let message = refs[`${key}MessageId`] ? await channel.messages.fetch(refs[`${key}MessageId`]).catch(() => null) : null;
    if (message) await message.edit(payload);
    else message = await channel.send(payload);
    refs[`${key}MessageId`] = message.id;
    if (key === "shop") refs.shopChannelId = channel.id;
  }
  botSettings.autoSetupPanels[guild.id] = refs;
  saveBotSettings();
  await hidePrivateLogsAndDeliveryFromVerified(guild);
  return { publicChannels, logChannels, ticketCategory, fileStorage, logCategory, publicCategory };
}
function supportPanel() {
  return {
    embeds: [new EmbedBuilder().setTitle("🎧 Suporte PHZINNN")
      .setDescription("Precisa de ajuda ou tem uma dúvida? Abra um atendimento de suporte. Este canal é separado das vendas.")
      .setColor(0x2878d0)],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("open-support").setLabel("Abrir suporte").setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId("open-downloads").setLabel("📥 Downloads").setStyle(ButtonStyle.Primary)
    )]
  };
}
function organizationPromotionPanel(){return {embeds:[new EmbedBuilder().setColor(0x5865f2).setTitle("📣 Divulgação • Ganhe 5 pontos de ranking").setDescription("Quando seu saldo de pontos chegar a zero, abra um ticket e envie o link do seu vídeo divulgando o servidor. O bot valida o link e adiciona **5 pontos de ranking** automaticamente.")],components:[new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId("org-promo-open-ticket").setLabel("🎥 Abrir ticket de divulgação").setStyle(ButtonStyle.Primary))]};}
async function ensureOrganizationPromotionChannels(guild){
  if(!guild||serverProfile(guild.id)?.type!=="organization")return null;
  const everyone=guild.roles.everyone,botId=client.user.id;
  const staffRoles=guild.roles.cache.filter(role=>[adminRoleName,supportRoleName].includes(role.name)&&role.id!==everyone.id);
  const publicOverwrites=[
    {id:everyone.id,allow:[PermissionsBitField.Flags.ViewChannel,PermissionsBitField.Flags.ReadMessageHistory],deny:[PermissionsBitField.Flags.SendMessages,PermissionsBitField.Flags.CreatePublicThreads,PermissionsBitField.Flags.CreatePrivateThreads]},
    {id:botId,allow:[PermissionsBitField.Flags.ViewChannel,PermissionsBitField.Flags.ReadMessageHistory,PermissionsBitField.Flags.SendMessages,PermissionsBitField.Flags.EmbedLinks,PermissionsBitField.Flags.ManageChannels]},
    ...(ownerId?[{id:ownerId,allow:[PermissionsBitField.Flags.ViewChannel,PermissionsBitField.Flags.ReadMessageHistory,PermissionsBitField.Flags.SendMessages]}]:[])
  ];
  const privateOverwrites=[
    {id:everyone.id,deny:[PermissionsBitField.Flags.ViewChannel]},
    {id:botId,allow:[PermissionsBitField.Flags.ViewChannel,PermissionsBitField.Flags.ReadMessageHistory,PermissionsBitField.Flags.SendMessages,PermissionsBitField.Flags.EmbedLinks,PermissionsBitField.Flags.ManageChannels]},
    ...(ownerId?[{id:ownerId,allow:[PermissionsBitField.Flags.ViewChannel,PermissionsBitField.Flags.ReadMessageHistory,PermissionsBitField.Flags.SendMessages]}]:[]),
    ...staffRoles.map(role=>({id:role.id,allow:[PermissionsBitField.Flags.ViewChannel,PermissionsBitField.Flags.ReadMessageHistory,PermissionsBitField.Flags.SendMessages]}))
  ];
  const promoCategory=await findOrCreateCategory(guild,"📣・DIVULGAÇÃO",publicOverwrites);
  const ticketCategory=await findOrCreateCategory(guild,"🎫・TICKETS DE DIVULGAÇÃO",privateOverwrites);
  const promoChannel=await findOrCreateTextChannel(guild,"📣・divulgação",promoCategory,publicOverwrites);
  const openChannel=await findOrCreateTextChannel(guild,"🎟️・abrir-ticket-divulgação",promoCategory,publicOverwrites);
  for(const channel of [promoChannel,openChannel]){
    await channel.permissionOverwrites.edit(everyone.id,{ViewChannel:true,ReadMessageHistory:true,SendMessages:false,CreatePublicThreads:false,CreatePrivateThreads:false}).catch(error=>console.warn(`Não consegui configurar #${channel.name}:`,error.message));
    await channel.permissionOverwrites.edit(botId,{ViewChannel:true,ReadMessageHistory:true,SendMessages:true,EmbedLinks:true,ManageChannels:true}).catch(()=>{});
    const recent=await channel.messages.fetch({limit:50}).catch(()=>null);
    const existing=recent?.find(message=>message.author?.id===botId&&message.components?.some(row=>row.components?.some(component=>String(component.customId||component.data?.custom_id||"")==="org-promo-open-ticket")));
    if(existing)await existing.edit(organizationPromotionPanel()).catch(error=>console.warn(`Não consegui atualizar o painel em #${channel.name}:`,error.message));
    else await channel.send(organizationPromotionPanel()).catch(error=>console.warn(`Não consegui publicar o painel em #${channel.name}:`,error.message));
  }
  botSettings.organizationChannels=botSettings.organizationChannels||{};
  botSettings.organizationChannels[guild.id]={...(botSettings.organizationChannels[guild.id]||{}),promotionChannelId:promoChannel.id,promotionOpenChannelId:openChannel.id,promotionTicketCategoryId:ticketCategory.id,updatedAt:new Date().toISOString()};
  saveBotSettings();
  return {promoChannel,openChannel,ticketCategory};
}
function userPanel() {
  return {
    embeds:[new EmbedBuilder().setTitle("👤 Painel do Usuário • PHZINNN").setDescription("Use os botões para consultar suas compras, pontos, favoritos e downloads. O bot identifica você pelo seu usuário do Discord e mostra suas informações em uma resposta privada.").setColor(0x2878d0)],
    components:[
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId("user-ranking").setLabel("🏆 Meu ranking").setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId("user-orders").setLabel("🧾 Minhas compras").setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId("open-downloads").setLabel("📥 Reenviar download").setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId("user-cart").setLabel("🛒 Carrinho").setStyle(ButtonStyle.Secondary)
        ,new ButtonBuilder().setCustomId("user-payment-email").setLabel("📧 Salvar e-mail Pix").setStyle(ButtonStyle.Secondary)
      ),
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId("user-favorites").setLabel("⭐ Favoritos").setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId("user-notifications").setLabel("🔔 Notificações").setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId("user-referral").setLabel("🤝 Indicar amigo").setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId("user-review").setLabel("⭐ Avaliar compra").setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId("user-goal").setLabel("🎯 Minha meta").setStyle(ButtonStyle.Secondary)
      )
    ]
  };
}
async function ensureUserPanelChannel(guild) {
  const everyone=guild.roles.everyone,botId=client.user.id,shopCategory=guild.channels.cache.find(c=>c.type===ChannelType.GuildCategory&&c.name==="🛍️・LOJA");
  let channel=guild.channels.cache.find(c=>c.type===ChannelType.GuildText&&c.name==="👤・painel-usuario");
  if(!channel)channel=await guild.channels.create({name:"👤・painel-usuario",type:ChannelType.GuildText,...(shopCategory?{parent:shopCategory.id}:{}),permissionOverwrites:[
    {id:everyone.id,allow:[PermissionsBitField.Flags.ViewChannel,PermissionsBitField.Flags.ReadMessageHistory],deny:[PermissionsBitField.Flags.SendMessages]},
    {id:botId,allow:[PermissionsBitField.Flags.ViewChannel,PermissionsBitField.Flags.SendMessages,PermissionsBitField.Flags.ReadMessageHistory,PermissionsBitField.Flags.EmbedLinks]},
    ...(ownerId?[{id:ownerId,allow:[PermissionsBitField.Flags.ViewChannel,PermissionsBitField.Flags.SendMessages,PermissionsBitField.Flags.ReadMessageHistory]}]:[])
  ]});
  await channel.permissionOverwrites.edit(everyone,{ViewChannel:true,ReadMessageHistory:true,SendMessages:false}).catch(()=>{});
  await channel.permissionOverwrites.edit(botId,{ViewChannel:true,SendMessages:true,ReadMessageHistory:true,EmbedLinks:true}).catch(()=>{});
  if(ownerId)await channel.permissionOverwrites.edit(ownerId,{ViewChannel:true,SendMessages:true,ReadMessageHistory:true}).catch(()=>{});
  botSettings.autoSetupPanels=botSettings.autoSetupPanels||{};const refs=botSettings.autoSetupPanels[guild.id]||{};
  let panel=refs.userPanelMessageId?await channel.messages.fetch(refs.userPanelMessageId).catch(()=>null):null;
  if(!panel){const oldMessages=await channel.messages.fetch({limit:50}).catch(()=>null);panel=oldMessages?.find(m=>m.author?.id===botId&&m.components?.some(row=>row.components?.some(c=>String(c.customId||c.data?.custom_id||"").startsWith("user-"))))||null;}
  if(panel)await panel.edit(userPanel());else panel=await channel.send(userPanel());
  refs.userPanelChannelId=channel.id;refs.userPanelMessageId=panel.id;botSettings.autoSetupPanels[guild.id]=refs;saveBotSettings();
  return channel;
}
function couponRedemptionPanel() {
  const settings=botSettings.couponPanelSettings||{},coupon=coupons[String(settings.couponCode||"").toUpperCase()],usable=coupon&&activeCoupon(coupon.code),remaining=coupon?Math.max(0,Number(coupon.maxUses||0)-couponRedeemedCount(coupon)):0;
  const embed=new EmbedBuilder().setTitle(String(settings.title||"RESGATE AQUI SEU CUPOM!").slice(0,256)).setColor(0x2878d0);
  if(coupon){const availability=settings.showSingleCouponAvailable&&remaining>0?"1 cupom disponível":`${remaining} cupons disponíveis`;embed.setDescription(`**${coupon.percent}% OFF**\n**Cupom:** \`${coupon.code}\`\n**Compra mínima:** ${money(couponMinCents(coupon))}\n\nClique no botão abaixo para receber o cupom no privado.`).addFields({name:"🎟️ Disponibilidade",value:availability,inline:false});}
  else embed.setDescription("Configure um cupom ativo no painel web para liberar o resgate público.");
  const files=[];let content="";
  if(settings.bannerFile){const filePath=path.join(dataDir,"coupon-banners",path.basename(String(settings.bannerFile)));if(fs.existsSync(filePath)){const name=path.basename(filePath),type=String(settings.bannerContentType||"");files.push(new AttachmentBuilder(fs.readFileSync(filePath),{name}));if(type.startsWith("image/")||/\.(png|jpe?g|webp|gif)$/i.test(name))embed.setImage(`attachment://${name}`);}}
  else if(settings.bannerUrl){const url=String(settings.bannerUrl);if(/\.(mp4|webm|mov|m4v)(?:[?#]|$)/i.test(url))content=url;else embed.setImage(url);}
  const button=new ButtonBuilder().setCustomId("public-coupon-claim").setLabel("🎟️ RESGATAR").setStyle(ButtonStyle.Primary).setDisabled(!usable||remaining<=0);
  return {...(content?{content,allowedMentions:{parse:[]}}:{}),embeds:[embed],components:[new ActionRowBuilder().addComponents(button)],...(files.length?{files}:{}),allowedMentions:{parse:[]}};
}
function normalizeChannelName(name) { return String(name||"").normalize("NFKC").toLocaleLowerCase("pt-BR").replace(/[^a-z0-9]/g,""); }
async function ensureCouponRedemptionChannels(guild) {
  if(serverProfile(guild?.id)?.type==="organization")return null;
  const everyone=guild.roles.everyone,botId=client.user.id,shopCategory=guild.channels.cache.find(c=>c.type===ChannelType.GuildCategory&&normalizeChannelName(c.name).includes("loja")),logsCategory=guild.channels.cache.find(c=>c.type===ChannelType.GuildCategory&&normalizeChannelName(c.name).includes("logs"));
  const redeemName="『🎟️𝐂𝐔𝐏𝐎𝐌』𝟏𝐊・𝐑𝐄𝐒𝐆𝐀𝐓𝐀𝐑",logName="『📋𝐂𝐔𝐏𝐎𝐍𝐒-𝐑𝐄𝐒𝐆𝐀𝐓𝐀𝐃𝐎𝐒』";
  let redeem=guild.channels.cache.find(c=>c.type===ChannelType.GuildText&&normalizeChannelName(c.name).includes("cupom")&&normalizeChannelName(c.name).includes("resgatar"))||guild.channels.cache.find(c=>c.type===ChannelType.GuildText&&normalizeChannelName(c.name)==="cupom");
  let log=guild.channels.cache.find(c=>c.type===ChannelType.GuildText&&normalizeChannelName(c.name).includes("cupons")&&normalizeChannelName(c.name).includes("resgatados"));
  if(!redeem)redeem=await guild.channels.create({name:redeemName,type:ChannelType.GuildText,...(shopCategory?{parent:shopCategory.id}:{}),permissionOverwrites:[{id:everyone.id,allow:[PermissionsBitField.Flags.ViewChannel,PermissionsBitField.Flags.ReadMessageHistory],deny:[PermissionsBitField.Flags.SendMessages]},{id:botId,allow:[PermissionsBitField.Flags.ViewChannel,PermissionsBitField.Flags.SendMessages,PermissionsBitField.Flags.ReadMessageHistory,PermissionsBitField.Flags.EmbedLinks,PermissionsBitField.Flags.AttachFiles]}]});
  if(!log)log=await guild.channels.create({name:logName,type:ChannelType.GuildText,...(logsCategory?{parent:logsCategory.id}:{}),permissionOverwrites:[{id:everyone.id,deny:[PermissionsBitField.Flags.ViewChannel]},{id:botId,allow:[PermissionsBitField.Flags.ViewChannel,PermissionsBitField.Flags.SendMessages,PermissionsBitField.Flags.ReadMessageHistory,PermissionsBitField.Flags.EmbedLinks]},...(ownerId?[{id:ownerId,allow:[PermissionsBitField.Flags.ViewChannel,PermissionsBitField.Flags.SendMessages,PermissionsBitField.Flags.ReadMessageHistory]}]:[]),...guild.roles.cache.filter(r=>r.name===adminRoleName).map(r=>({id:r.id,allow:[PermissionsBitField.Flags.ViewChannel,PermissionsBitField.Flags.ReadMessageHistory]}))]});
  await redeem.permissionOverwrites.edit(everyone,{ViewChannel:true,ReadMessageHistory:true,SendMessages:false}).catch(()=>{});
  await redeem.permissionOverwrites.edit(botId,{ViewChannel:true,SendMessages:true,ReadMessageHistory:true,EmbedLinks:true,AttachFiles:true}).catch(()=>{});
  await log.permissionOverwrites.edit(everyone,{ViewChannel:false}).catch(()=>{});
  await log.permissionOverwrites.edit(botId,{ViewChannel:true,SendMessages:true,ReadMessageHistory:true,EmbedLinks:true}).catch(()=>{});
  if(ownerId)await log.permissionOverwrites.edit(ownerId,{ViewChannel:true,SendMessages:true,ReadMessageHistory:true}).catch(()=>{});
  for(const role of guild.roles.cache.filter(r=>r.name===adminRoleName).values())await log.permissionOverwrites.edit(role.id,{ViewChannel:true,ReadMessageHistory:true}).catch(()=>{});
  botSettings.couponRedemptionChannels=botSettings.couponRedemptionChannels||{};const refs=botSettings.couponRedemptionChannels[guild.id]||{};
  let message=refs.messageId?await redeem.messages.fetch(refs.messageId).catch(()=>null):null;
  if(!message){const recent=await redeem.messages.fetch({limit:50}).catch(()=>null);message=recent?.find(m=>m.author?.id===botId&&m.components?.some(row=>row.components?.some(c=>String(c.customId||c.data?.custom_id||"")==="public-coupon-claim")))||null;}
  if(message)await message.edit({...couponRedemptionPanel(),attachments:[]});else message=await redeem.send(couponRedemptionPanel());
  botSettings.couponRedemptionChannels[guild.id]={redeemChannelId:redeem.id,logChannelId:log.id,messageId:message.id};saveBotSettings();
  console.log(`Painel público de cupons atualizado em #${redeem.name}; registros privados em #${log.name} (${guild.name}).`);
  return {redeem,log};
}
async function removeOrganizationCouponChannels(guild) {
  if(serverProfile(guild?.id)?.type!=="organization")return 0;
  const refs=botSettings.couponRedemptionChannels?.[guild.id]||{},tracked=new Set([refs.redeemChannelId,refs.logChannelId].filter(Boolean).map(String));let removed=0;
  const fetched=await guild.channels.fetch().catch(error=>{console.warn(`Não consegui atualizar a lista de canais de ${guild.name}:`,error.message);return null;});
  for(const channel of (fetched||guild.channels.cache).values()){
    if(channel.type!==ChannelType.GuildText)continue;
    const name=normalizeChannelName(channel.name),isCouponChannel=(name.includes("cupom")&&(name.includes("resgatar")||name==="cupom"))||(name.includes("cupons")&&name.includes("resgatados"));
    if(!tracked.has(String(channel.id))&&!isCouponChannel)continue;
    await channel.delete("Servidor de Organização não usa canais de resgate de cupom").then(()=>{removed++;}).catch(error=>console.warn(`Não consegui remover #${channel.name} de ${guild.name}:`,error.message));
  }
  if(botSettings.couponRedemptionChannels?.[guild.id]){delete botSettings.couponRedemptionChannels[guild.id];saveBotSettings();}
  return removed;
}
async function logCouponRedemption(interaction,coupon) {
  if(serverProfile(interaction.guildId)?.type==="organization")return false;
  const refs=botSettings.couponRedemptionChannels?.[interaction.guildId];
  const channel=refs?.logChannelId?await interaction.guild.channels.fetch(String(refs.logChannelId)).catch(()=>null):null;
  if(!channel?.isTextBased()||typeof channel.send!=="function"){console.warn(`Canal de registro de cupons não configurado em ${interaction.guild?.name||interaction.guildId}.`);return false;}
  const user=interaction.user,displayName=interaction.member?.displayName||user.globalName||user.username;
  await channel.send({embeds:[new EmbedBuilder().setTitle("🎟️ Cupom resgatado").setDescription(`**Quem:** ${displayName} (<@${user.id}>)\n**Cupom:** \`${coupon.code}\`\n**Desconto:** ${coupon.percent}%\n**ID do Discord:** \`${user.id}\``).setColor(0x57F287).setTimestamp()],allowedMentions:{parse:[]}});
  return true;
}
async function claimCouponForUser(interaction,rawCode) {
  const code=String(rawCode||"").trim().toUpperCase(),coupon=coupons[code];
  if(!coupon||coupon.expiresAt&&Date.now()>=new Date(coupon.expiresAt).getTime())return {error:"Este cupom é inválido ou expirou."};
  if(couponUserUseCount(coupon,interaction.user.id)>=Math.max(1,Number(coupon.usesPerUser)||1))return {error:`Você já atingiu o limite de ${Math.max(1,Number(coupon.usesPerUser)||1)} uso(s) deste cupom.`};
  coupon.redeemedUsers=Array.isArray(coupon.redeemedUsers)?coupon.redeemedUsers:[];
  const alreadyClaimed=coupon.redeemedUsers.includes(interaction.user.id);
  if(!alreadyClaimed&&couponRedeemedCount(coupon)>=Number(coupon.maxUses||0))return {error:"Este cupom atingiu o limite de resgates."};
  if(!alreadyClaimed){coupon.redeemedUsers.push(interaction.user.id);coupon.redemptions=Array.isArray(coupon.redemptions)?coupon.redemptions:[];coupon.redemptions.unshift({userId:interaction.user.id,userName:String(interaction.member?.displayName||interaction.user.globalName||interaction.user.username),redeemedAt:new Date().toISOString()});coupon.redemptions=coupon.redemptions.slice(0,1000);saveCoupons();}
  setPendingCouponCode(interaction.user.id,code);
  const cart=cartFor(interaction.user.id);
  if(cart.length&&interaction.guild){v3Data.cartCoupons[interaction.user.id]=code;saveV3();const channel=cartChannelFor(interaction.guild,interaction.user.id);if(channel)await updateCartChannel(interaction.guild,interaction.user,channel).catch(()=>{});}
  if(!alreadyClaimed){await logCouponRedemption(interaction,coupon).catch(error=>console.warn("Não consegui registrar o cupom resgatado:",error.message));}
  if(interaction.guildId)refreshCouponRedemptionPanel(interaction.guildId).catch(error=>console.warn("Não consegui atualizar o painel de cupons:",error.message));
  return {coupon,alreadyClaimed};
}
async function refreshCouponRedemptionPanel(guildId){
  const guild=client.guilds.cache.get(String(guildId));if(!guild)return false;
  if(serverProfile(guild.id)?.type==="organization")return false;
  const refs=botSettings.couponRedemptionChannels?.[guild.id];const channel=refs?.redeemChannelId?await guild.channels.fetch(String(refs.redeemChannelId)).catch(()=>null):null;
  if(!channel?.isTextBased())return false;
  let message=refs?.messageId?await channel.messages.fetch(String(refs.messageId)).catch(()=>null):null;
  if(!message)message=await ensureCouponRedemptionChannels(guild).then(()=>channel.messages.fetch(String(botSettings.couponRedemptionChannels?.[guild.id]?.messageId||"")).catch(()=>null));
  if(message)await message.edit({...couponRedemptionPanel(),attachments:[]});
  return Boolean(message);
}
function verificationPanel() {
  return {
    embeds: [new EmbedBuilder().setTitle("🛡️ Verificação — PHZINNN")
      .setDescription("Clique no botão abaixo para receber o cargo configurado pelo dono e liberar o acesso aos canais autorizados.")
      .setColor(0x2878d0)],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("verify-member").setLabel("✅ Verificar-me").setStyle(ButtonStyle.Success)
    )]
  };
}
async function createVerificationAndTicketChannels(guild) {
  if(!guild)throw new Error("Servidor não encontrado.");
  const everyone=guild.roles.everyone,botId=client.user.id,staffRoles=guild.roles.cache.filter(role=>[adminRoleName,supportRoleName,sellerRoleName].includes(role.name)&&role.id!==everyone.id);
  const configs=[
    {key:"verification",name:"✅・verificação",panel:verificationPanel(),marker:"verify-member"},
    {key:"ticket",name:"🎫・abrir-ticket",panel:supportPanel(),marker:"open-support"}
  ];
  const results={};
  for(const config of configs){
    const normalized=normalizeChannelName(config.name),channel=guild.channels.cache.find(item=>item.type===ChannelType.GuildText&&normalizeChannelName(item.name)===normalized)||await guild.channels.create({name:config.name,type:ChannelType.GuildText});
    await channel.permissionOverwrites.edit(everyone,{ViewChannel:true,ReadMessageHistory:true,SendMessages:false,CreatePublicThreads:false,CreatePrivateThreads:false,SendMessagesInThreads:false});
    await channel.permissionOverwrites.edit(botId,{ViewChannel:true,ReadMessageHistory:true,SendMessages:true,EmbedLinks:true,ManageChannels:true});
    if(ownerId)await channel.permissionOverwrites.edit(ownerId,{ViewChannel:true,ReadMessageHistory:true,SendMessages:true}).catch(()=>{});
    for(const role of staffRoles.values())await channel.permissionOverwrites.edit(role.id,{ViewChannel:true,ReadMessageHistory:true,SendMessages:true}).catch(()=>{});
    const recent=await channel.messages.fetch({limit:50}).catch(()=>null),existing=recent?.find(message=>message.author?.id===botId&&message.components?.some(row=>row.components?.some(component=>String(component.customId||component.data?.custom_id||"")===config.marker)));
    const posted=existing?await existing.edit({...config.panel,attachments:[]}):await channel.send(config.panel);results[config.key]={channelId:channel.id,messageId:posted.id};
  }
  botSettings.organizationChannels=botSettings.organizationChannels||{};botSettings.organizationChannels[guild.id]={...(botSettings.organizationChannels[guild.id]||{}),...results,updatedAt:new Date().toISOString()};saveBotSettings();
  return results;
}
async function ensurePublicDownloadChannel(guild) {
  if(!guild)throw new Error("Servidor não encontrado.");const everyone=guild.roles.everyone,botId=client.user.id,name="📥・downloads";
  let channel=guild.channels.cache.find(item=>item.type===ChannelType.GuildText&&normalizeChannelName(item.name)==="downloads");
  if(!channel)channel=await guild.channels.create({name,type:ChannelType.GuildText,permissionOverwrites:[{id:everyone.id,allow:[PermissionsBitField.Flags.ViewChannel,PermissionsBitField.Flags.ReadMessageHistory],deny:[PermissionsBitField.Flags.SendMessages]},{id:botId,allow:[PermissionsBitField.Flags.ViewChannel,PermissionsBitField.Flags.ReadMessageHistory,PermissionsBitField.Flags.SendMessages,PermissionsBitField.Flags.EmbedLinks,PermissionsBitField.Flags.AttachFiles,PermissionsBitField.Flags.ManageChannels]},...(ownerId?[{id:ownerId,allow:[PermissionsBitField.Flags.ViewChannel,PermissionsBitField.Flags.ReadMessageHistory,PermissionsBitField.Flags.SendMessages]}]:[])]});
  return channel;
}
function accessPanelMessage(kind) {
  const isOwnerPanel = kind === "owner";
  return {
    embeds: [new EmbedBuilder()
      .setTitle(isOwnerPanel ? "👑 Acesso ao Painel do Dono" : "⚙️ Acesso ao Painel ADM")
      .setDescription(isOwnerPanel
        ? "Clique abaixo para abrir o painel. O acesso é liberado somente para o ID Discord do dono configurado no bot."
        : "Equipe autorizada: clique abaixo e informe a KEY administrativa. Após a validação, o painel será enviado somente para você.")
      .setColor(isOwnerPanel ? 0xd4af37 : 0x2878d0)
      .setFooter({ text: isOwnerPanel ? "PHZINNN • Acesso restrito ao ID do dono" : "PHZINNN • Acesso restrito à equipe autorizada" })],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(isOwnerPanel ? "access-owner-panel" : "access-admin-panel")
        .setLabel(isOwnerPanel ? "Entrar no Painel do Dono" : "Entrar no Painel ADM")
        .setStyle(isOwnerPanel ? ButtonStyle.Primary : ButtonStyle.Success)
    )]
  };
}

function adminPanel(storeId = null) {
  const opts = [
    { label: "Gerenciar lojas", value: "manage-stores", emoji: "🏪" },
    { label: "Adicionar produto", value: "add" },
    { label: "Adicionar produtos de key (6 validades)", value: "key-products", emoji: "🔑" },
    { label: "Adicionar vários produtos", value: "bulk-add" },
    { label: "Adicionar estoque", value: "stock-add", emoji: "📦" },
    { label: "Editar produto", value: "edit" },
    { label: "Excluir produto", value: "delete" }
  ];
  return {
    embeds: [new EmbedBuilder().setTitle("⚙️ Painel de produtos")
      .setDescription("Cadastre produtos por categoria, reponha estoque, edite ou exclua. Em lote, use: Nome | preço | link | estoque | categoria opcional. Estoque 0 significa esgotado.")
      .setColor(0x2878d0)],
    components: [
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder().setCustomId(storeId ? `product-admin-action:${storeId}` : "product-store-pick").setPlaceholder(storeId ? `Loja: ${storeById(storeId)?.name || "selecionada"} • escolha uma ação` : "Primeiro escolha a loja").addOptions(storeId ? opts : [{ label: "Gerenciar lojas", value: "manage-stores", description: "Criar, ativar ou excluir lojas" }, ...stores.filter(st => st.active).slice(0,24).map(st => ({ label: st.name, value: st.id, description: `${productsForStore(st.id).length} produto(s)` }))])
      ),
      new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId("admin-seller-pix").setLabel("💳 Cadastrar meu Pix").setStyle(ButtonStyle.Secondary))
    ]
  };
}
const PAYMENT_WAITING_FOR_ASSIGNEE = "**Pagamento:** Aguardando um ADM assumir este pedido. O Pix do responsável aparecerá aqui quando ele assumir.";
const pendingSaleClaims = new Set();
const mercadoPagoSettlementLocks=new Set();
let mercadoPagoPolling=false;
async function pollMercadoPagoOrders(){
  if(mercadoPagoPolling)return;
  mercadoPagoPolling=true;
  try{await pollMercadoPagoOrdersBatch();}finally{mercadoPagoPolling=false;}
}
async function settleMercadoPagoOrder(order,remote){
  if(!order||!remote||order.confirmed||order.cancelled||String(remote.external_reference||"")!==String(order.id))return false;
  if(Math.round(Number(remote.total_amount)*100)!==Number(order.cents||0))throw new Error("O total confirmado pelo Mercado Pago não corresponde ao pedido local.");
  const payment=remote.transactions?.payments?.[0]||{},status=String(remote.status||payment.status||"").toLowerCase(),detail=String(payment.status_detail||remote.status_detail||"").toLowerCase();
  const paid=status==="processed"||(payment.status==="processed"&&detail==="accredited");
  if(!paid){if(["canceled","rejected","expired"].includes(status)){order.cancelled=true;order.cancelledAt=new Date().toISOString();}order.mpStatus=status||"pending";saveJson(ordersFile,orders);return false;}
  const items=Array.isArray(order.items)&&order.items.length?order.items:[{productId:order.productId,quantity:1}],guild=order.guildId?client.guilds.cache.get(String(order.guildId)):null;
  for(const item of items){const product=productById(item.productId),qty=Math.max(1,Number(item.quantity||1));if(!product)throw new Error(`Produto ${item.productId} não existe no catálogo.`);if(productServiceStatus(product)!=="on")throw new Error(`${product.name} está OFF ou em manutenção.`);if(isAccountProduct(product)&&availableAccountCount(product)<qty)throw new Error(`Contas insuficientes para ${product.name}.`);if(Number.isInteger(product.stock)&&product.stock<qty)throw new Error(`Estoque insuficiente para ${product.name}.`);}
  if(items.some(item=>productById(item.productId)?.keyDelivery===true)){const keyGuild=guild||client.guilds.cache.find(g=>g.members.cache.has(String(ownerId)))||client.guilds.cache.first();await ensureOrderGeneratedKeys(order,items,keyGuild);}
  for(const item of items){const product=productById(item.productId),qty=Math.max(1,Number(item.quantity||1));if(isAccountProduct(product))item.deliveredAccounts=product.accountInventory.splice(0,qty);if(Number.isInteger(product.stock)){const before=product.stock;product.stock-=qty;stockMovements.unshift({at:new Date().toISOString(),userId:"mercadopago",productId:product.id,productName:product.name,type:"venda-pix-automatica",quantity:-qty,before,after:product.stock});}}
  order.stockDeducted=true;order.confirmed=true;order.confirmedAt=new Date().toISOString();order.confirmedBy="mercadopago";order.confirmedByName="Mercado Pago (automático)";order.mpStatus=status;order.mpPaymentId=String(payment.id||order.mpPaymentId||"");order.sellerId=order.assignedTo||ownerId;order.refusedAt=null;order.refusedBy=null;stopSaleQueueReminder(order.id);
  saveProducts([...new Set(items.map(item=>productById(item.productId)?.storeId).filter(Boolean))]);saveJson(stockMovementsFile,stockMovements);saveJson(ordersFile,orders);
  if(order.source!=="web"){const loyaltyProfile=addLoyaltyPoints(order.userId,order.cents||0,order);if(loyaltyProfile&&order.guildId)await applyLoyaltyRole(order.guildId,order.userId,loyaltyProfile).catch(error=>console.warn("Falha ao aplicar nível após Pix automático:",error.message));if(awardReferral(order.userId)){const inviterId=v3Data.referrals[order.userId];client.users.fetch(inviterId).then(user=>user.send("🎁 Você recebeu 50 pontos bônus de indicação PHZINNN!")).catch(()=>{});}}
  if(order.couponCode&&coupons[order.couponCode]&&!order.couponCounted){const coupon=coupons[order.couponCode];coupon.usageByUser=coupon.usageByUser||{};coupon.usageByUser[String(order.userId)]=couponUserUseCount(coupon,order.userId)+1;coupon.usedUsers=Array.isArray(coupon.usedUsers)?coupon.usedUsers:[];if(!coupon.usedUsers.includes(order.userId))coupon.usedUsers.push(order.userId);coupon.used=Object.values(coupon.usageByUser).reduce((sum,count)=>sum+Number(count||0),0);order.couponCounted=true;saveCoupons();}
  let dmSent=order.source==="web";if(order.source!=="web")try{const lines=[],files=[];for(const item of items){const product=productById(item.productId);if(item.generatedKeys?.length)lines.push(`**${product?.name||"Produto"}**\n${item.generatedKeys.map((entry,index)=>`${index+1}. \`${entry.key}\`${entry.expiresAt?` — expira <t:${Math.floor(new Date(entry.expiresAt).getTime()/1000)}:F>`:""}`).join("\n")}`);else if(item.deliveredAccounts?.length)lines.push(`**${product?.name||"Produto"}**\n${item.deliveredAccounts.map((account,index)=>`Conta ${index+1}: ${account}`).join("\n")}`);else if(product?.fileDelivery?.channelId&&product?.fileDelivery?.messageId){const storage=await client.channels.fetch(product.fileDelivery.channelId),stored=storage?.isTextBased()?await storage.messages.fetch(product.fileDelivery.messageId):null,attachment=stored?.attachments?.first();if(!attachment)throw new Error(`Arquivo de entrega ausente para ${product.name}.`);const response=await fetch(attachment.url);if(!response.ok)throw new Error(`Falha ao buscar arquivo de ${product.name}.`);files.push(new AttachmentBuilder(Buffer.from(await response.arrayBuffer()),{name:attachment.name||product.fileDelivery.fileName||"produto"}));lines.push(`**${product.name}** × ${item.quantity||1} — arquivo anexado.`);}else lines.push(`**${product?.name||"Produto"}** × ${item.quantity||1}\n${product?.link||"Entre em contato com o suporte."}`);}const delivery=await(await client.users.fetch(String(order.userId))).send({content:`💎 **Pagamento confirmado automaticamente!**\nPedido: \`${order.id}\`\nValor: ${money(order.cents||0)}\n\n${lines.join("\n\n")}`,files});order.deliveryDmChannelId=delivery.channelId;order.deliveryDmMessageId=delivery.id;saveJson(ordersFile,orders);dmSent=true;}catch(error){order.dmFailed=true;order.dmFailure=String(error.message||error).slice(0,200);saveJson(ordersFile,orders);console.warn(`Pix aprovado, mas a entrega por DM falhou (${order.id}):`,error.message);}
  if(order.guildId)await sendCentralNotification(order.guildId,`✅ Pix aprovado automaticamente pelo Mercado Pago. Pedido ${order.id}; comprador <@${order.userId}>; vendedor <@${order.sellerId}>; total ${money(order.cents||0)}.`);
  const channel=order.channelId?await client.channels.fetch(String(order.channelId)).catch(()=>null):null;if(channel?.isTextBased()){await channel.send({content:`✅ **Pagamento aprovado automaticamente pelo Mercado Pago.** ${dmSent?`A entrega foi enviada por DM para <@${order.userId}>.`:"Não consegui enviar a DM; confira as permissões de mensagens privadas."}`,allowedMentions:{users:[String(order.userId)]}}).catch(()=>{});setTimeout(()=>channel.delete("Pagamento Pix aprovado automaticamente").catch(()=>{}),5000);}
  return true;
}
async function pollMercadoPagoOrdersBatch(){if(!mercadoPagoAccessToken)return;for(const order of Object.values(orders)){if(!order||order.paymentProvider!=="mercadopago"||order.confirmed||order.cancelled||!order.mpOrderId||mercadoPagoSettlementLocks.has(String(order.id)))continue;mercadoPagoSettlementLocks.add(String(order.id));try{const response=await fetch(`https://api.mercadopago.com/v1/orders/${encodeURIComponent(order.mpOrderId)}`,{headers:{Authorization:`Bearer ${mercadoPagoAccessToken}`,Accept:"application/json"},signal:AbortSignal.timeout(15000)}),remote=await response.json().catch(()=>({}));if(!response.ok)throw new Error(`HTTP ${response.status} ${String(remote.message||"").slice(0,120)}`);await settleMercadoPagoOrder(order,remote);}catch(error){const last=Date.parse(order.mpLastErrorAt||"")||0;if(Date.now()-last>5*60*1000){console.warn(`Falha verificando Pix do pedido ${order.id}:`,error.message);order.mpLastErrorAt=new Date().toISOString();saveJson(ordersFile,orders);}}finally{mercadoPagoSettlementLocks.delete(String(order.id));}}}
function anySellerOnDuty(){return sellerState.queue.some(id=>sellerState.online?.[id]);}
function ticketControls(orderId, isSale, assigned=Boolean(orders[orderId]?.assignedTo)) {
  if(isSale)return [];
  const buttons=[new ButtonBuilder().setCustomId("assume-support").setLabel("🙋 Assumir").setStyle(ButtonStyle.Primary),new ButtonBuilder().setCustomId("support-quick-replies").setLabel("💬 Respostas rápidas").setStyle(ButtonStyle.Secondary)];
  buttons.push(new ButtonBuilder().setCustomId("close-ticket").setLabel("Fechar ticket").setStyle(ButtonStyle.Danger));
  return [new ActionRowBuilder().addComponents(buttons)];
}
async function refreshOpenSaleTicketControls(guild){
  if(!guild)return;
  for(const [orderId,order] of Object.entries(orders)){
    if(String(order?.guildId||"")!==guild.id||order.confirmed||order.cancelled)continue;
    const channel=guild.channels.cache.get(String(order.channelId||""));if(!channel?.isTextBased())continue;
    const messages=await channel.messages.fetch({limit:20}).catch(()=>null);const message=messages?.find(m=>m.author.id===client.user.id&&m.embeds.some(e=>["🛒 Ticket de compra","🛒 Pedido com carrinho • PHZINNN"].includes(e.title)));
    if(message)await message.edit({components:ticketControls(orderId,true)}).catch(error=>console.warn("Não consegui atualizar os botões do pedido:",error.message));
    await startSaleQueueReminder(orderId,true);
  }
}
async function refreshAutomaticPaymentTicketControls(){
  for(const [orderId,order] of Object.entries(orders)){
    if(!order?.guildId||order.confirmed||order.cancelled||!order.channelId)continue;
    const channel=client.channels.cache.get(String(order.channelId));if(!channel?.isTextBased())continue;
    const messages=await channel.messages.fetch({limit:30}).catch(()=>null);
    const message=messages?.find(m=>m.author.id===client.user.id&&m.embeds.some(e=>["🛒 Ticket de compra","🛒 Pedido com carrinho • PHZINNN"].includes(e.title)));
    if(message)await message.edit({components:ticketControls(orderId,true)}).catch(error=>console.warn("Não consegui atualizar os botões do Pix automático:",error.message));
  }
}
const saleQueueReminderTimers=new Map(),saleQueueReminderIntervalMs=10_000;
function saleOrderAwaitingSeller(order){return Boolean(order&&order.paymentProvider!=="mercadopago"&&!order.confirmed&&!order.cancelled&&!order.assignedTo&&!order.pixAssignedAt);}
function stopSaleQueueReminder(orderId){const timer=saleQueueReminderTimers.get(String(orderId));if(timer)clearTimeout(timer);saleQueueReminderTimers.delete(String(orderId));}
async function sendSaleQueuePing(orderId){
  const order=orders[orderId];if(!saleOrderAwaitingSeller(order))return false;
  const sellerId=activeSellerId();if(!sellerId)return false;
  const channel=await client.channels.fetch(String(order.channelId||"")).catch(()=>null);
  if(!channel?.isTextBased()||typeof channel.send!=="function")return false;
  await channel.send({content:`🔔 <@${sellerId}> há um pedido aguardando para você assumir.`,allowedMentions:{users:[sellerId]}});
  return true;
}
function scheduleSaleQueueReminder(orderId,delay=saleQueueReminderIntervalMs){
  stopSaleQueueReminder(orderId);
  const timer=setTimeout(async()=>{
    saleQueueReminderTimers.delete(String(orderId));
    if(!saleOrderAwaitingSeller(orders[orderId]))return;
    try{await sendSaleQueuePing(orderId)}catch(error){console.warn(`Não consegui mencionar a fila no pedido ${orderId}:`,error.message)}
    if(saleOrderAwaitingSeller(orders[orderId]))scheduleSaleQueueReminder(orderId,saleQueueReminderIntervalMs);
  },Math.max(1000,delay));
  timer.unref?.();saleQueueReminderTimers.set(String(orderId),timer);
}
async function startSaleQueueReminder(orderId,sendImmediately=false){
  stopSaleQueueReminder(orderId);
  if(!saleOrderAwaitingSeller(orders[orderId]))return;
  if(sendImmediately)try{await sendSaleQueuePing(orderId)}catch(error){console.warn(`Não consegui mencionar a fila no pedido ${orderId}:`,error.message)}
  if(saleOrderAwaitingSeller(orders[orderId]))scheduleSaleQueueReminder(orderId);
}
async function sendPurchasedProductDownload(interaction, productId) {
  const matchingOrder=Object.values(orders).find(order=>order?.confirmed&&order.userId===interaction.user.id&&(order.items||[{productId:order.productId}]).some(item=>item.productId===productId));
  if(!matchingOrder)return interaction.reply({content:"🔒 Esse download fica disponível depois da confirmação de uma compra deste produto na sua conta.",ephemeral:true});
  const purchasedItem=(matchingOrder.items||[{productId:matchingOrder.productId,quantity:1}]).find(item=>item.productId===productId),snapshot=purchasedItem?.productSnapshot||matchingOrder.productSnapshot||{},product=productById(productId),delivery=snapshot.fileDelivery||product?.fileDelivery;
  if(delivery?.channelId&&delivery?.messageId){
    await interaction.deferReply({ephemeral:true});
    try{
      const storage=await client.channels.fetch(delivery.channelId),stored=storage?.isTextBased()?await storage.messages.fetch(delivery.messageId):null,attachment=stored?.attachments?.first();
      if(!attachment)throw new Error("Arquivo ausente no canal de armazenamento.");
      const response=await fetch(attachment.url);if(!response.ok)throw new Error(`HTTP ${response.status}`);const buffer=Buffer.from(await response.arrayBuffer()),fileName=attachment.name||delivery.fileName||"produto-download",title=snapshot.name||product?.name||"Produto",generatorSite=snapshot.generatorSite||product?.generatorSite||"",siteText=generatorSite?`\n🌐 Site do gerador: ${generatorSite}`:"";
      try{await interaction.user.send({content:`📥 Seu download de **${title}** está anexado.${siteText}`,files:[new AttachmentBuilder(buffer,{name:fileName})]});return interaction.editReply({content:`✅ Reenviei **${title}**${generatorSite?" e o site do gerador":""} para sua mensagem privada no Discord.`});}
      catch(dmError){console.warn(`DM de download não disponível para ${interaction.user.id}:`,dmError.message);return interaction.editReply({content:"Não consegui enviar na sua DM (ela pode estar fechada). O arquivo está anexado nesta resposta privada.",files:[new AttachmentBuilder(buffer,{name:fileName})]});}
    }catch(error){console.error("Falha ao entregar download:",error.message);return interaction.editReply({content:"Não consegui preparar o arquivo agora. Tente novamente ou peça ajuda ao suporte."});}
  }
  const link=String(snapshot.link||product?.link||"");if(/^https?:\/\//i.test(link)){
    try{await interaction.user.send({content:`🔗 Seu link de **${snapshot.name||product?.name||"Produto"}**:\n${link}`});return interaction.reply({content:"✅ Reenviei o link do produto para sua mensagem privada no Discord.",ephemeral:true});}
    catch(error){return interaction.reply({content:`Não consegui enviar na sua DM. Aqui está o link em uma resposta privada:\n${link}`,ephemeral:true});}
  }
  return interaction.reply({content:"Esse produto ainda não tem arquivo ou link de download configurado. Fale com o suporte.",ephemeral:true});
}
function ticketExplanationModal(customId, title) {
  const modal = new ModalBuilder().setCustomId(customId).setTitle(title);
  modal.addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("ticket-explanation").setLabel("Explique o motivo (mínimo 5 letras)").setStyle(TextInputStyle.Paragraph).setRequired(true).setMinLength(5).setMaxLength(1000).setPlaceholder("Escreva pelo menos 5 letras explicando como podemos ajudar.")));
  return modal;
}
function validTicketExplanation(value) {
  const explanation=String(value||"").trim();
  return [...explanation.replace(/[^\p{L}]/gu,"")].length>=5 ? explanation : "";
}
async function saveTicketTranscript(channel, closedBy) {
  const messages=[];let before;
  for(let page=0;page<20;page++){
    const batch=await channel.messages.fetch({limit:100,...(before?{before}:{})});
    if(!batch.size)break;
    messages.push(...batch.values());before=batch.last().id;
    if(batch.size<100)break;
  }
  messages.sort((a,b)=>a.createdTimestamp-b.createdTimestamp);
  const closedByName=typeof closedBy==="string"?closedBy:(closedBy?.globalName||closedBy?.username||"Equipe");
  const closedByMention=typeof closedBy==="string"?closedBy:`<@${closedBy.id}>`;
  const lines=[`Transcrição do ticket #${channel.name}`,`Servidor: ${channel.guild.name}`,`Canal: ${channel.id}`,`Fechado por: ${closedByName}`,`Gerado em: ${new Date().toLocaleString("pt-BR")}`,"" ];
  for(const msg of messages){
    const author=msg.member?.displayName||msg.author?.globalName||msg.author?.username||"Usuário desconhecido";
    lines.push(`[${new Date(msg.createdTimestamp).toLocaleString("pt-BR")}] ${author}${msg.author?.bot?" (bot)":""}:`);
    if(msg.content)lines.push(msg.content);
    for(const embed of msg.embeds||[]){if(embed.title)lines.push(`Título: ${embed.title}`);if(embed.description)lines.push(embed.description);for(const field of embed.fields||[])lines.push(`${field.name}: ${field.value}`);}
    for(const attachment of msg.attachments.values())lines.push(`Anexo: ${attachment.name||"arquivo"} — ${attachment.url}`);
    lines.push("");
  }
  const directory=dataPath("ticket-transcripts");fs.mkdirSync(directory,{recursive:true});
  const fileName=`${safeName(channel.name)}-${channel.id}.txt`;const filePath=path.join(directory,fileName);
  fs.writeFileSync(filePath,lines.join("\n"),"utf8");
  const logId=botSettings.logChannels?.[channel.guild.id]?.tickets;
  const logChannel=logId?channel.guild.channels.cache.get(String(logId)):null;
  if(logChannel?.isTextBased())await logChannel.send({content:`📄 Transcrição do ticket **#${channel.name}**, fechado por ${closedByMention}.`,files:[{attachment:filePath,name:fileName}]}).catch(error=>console.warn("Não consegui anexar a transcrição no canal de logs:",error.message));
  return {fileName,filePath,messageCount:messages.length};
}
function savedPaymentEmail(userId){return String(v3Data.buyerPaymentEmails?.[String(userId)]||"");}
function validPaymentEmail(email){return email.length<=254&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);}
function savePaymentEmail(userId,email){v3Data.buyerPaymentEmails=v3Data.buyerPaymentEmails||{};v3Data.buyerPaymentEmails[String(userId)]=email;saveV3();}
function paymentEmailModal(customId="mp-checkout-cart",current="") {
  const input=new TextInputBuilder().setCustomId("payer-email").setLabel("E-mail Pix (salvo para próximas compras)").setPlaceholder("voce@exemplo.com").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(254);
  if(current)input.setValue(current);
  return new ModalBuilder().setCustomId(customId).setTitle("E-mail para pagamento Pix").addComponents(new ActionRowBuilder().addComponents(input));
}
async function checkoutWithSavedEmail(interaction,target){
  const email=savedPaymentEmail(interaction.user.id);
  if(!validPaymentEmail(email))return interaction.showModal(paymentEmailModal("mp-checkout:"+target));
  if(target==="cart"){
    const cart=cartFor(interaction.user.id);
    if(!cart.length)return interaction.reply({content:"Seu carrinho está vazio.",ephemeral:true});
    if(botSettings.maintenance)return interaction.reply({content:"A loja está em manutenção.",ephemeral:true});
    return createCartTicket(interaction,cart,"",email);
  }
  if(target.startsWith("product:")){
    const product=productById(target.slice("product:".length));
    if(!product||availableStock(product)<=0)return interaction.reply({content:"Produto indisponível.",ephemeral:true});
    if(botSettings.maintenance)return interaction.reply({content:"A loja está em manutenção.",ephemeral:true});
    return createTicket(interaction,"sale",product,"",email);
  }
  return interaction.reply({content:"Checkout inválido.",ephemeral:true});
}
async function createTicket(interaction, type, product = null, explanation = "", payerEmail = "") {
  // Confirma a interação imediatamente para evitar DiscordAPIError[10062] (Unknown interaction)
  // enquanto o Discord cria o canal privado e o bot publica as mensagens.
  await interaction.deferReply({ ephemeral: true });
  const guild = interaction.guild;
  const existing = guild.channels.cache.find(c => c.type === ChannelType.GuildText && c.topic === `MSA:${type}:${interaction.user.id}`);
  if (existing) return interaction.editReply({ content: `Você já tem um ticket aberto: ${existing}` });
  if(type==="sale"&&product){const coupon=couponForUser(pendingCouponCode(interaction.user.id),interaction.user.id);if(coupon&&product.cents<couponMinCents(coupon))return interaction.editReply({content:`O cupom exige uma compra mínima de ${money(couponMinCents(coupon))}. Escolha um produto que atinja esse valor.`});}

  const perms = [
    { id: guild.roles.everyone.id, deny: [PermissionsBitField.Flags.ViewChannel] },
    { id: interaction.user.id, allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.SendMessages, PermissionsBitField.Flags.ReadMessageHistory, PermissionsBitField.Flags.AttachFiles] }
  ];
  const ticketPermission = type === "sale" ? "receiveTickets" : "viewTickets";
  const allowedRoles = guild.roles.cache.filter(r => roleAccess[r.id]?.[ticketPermission] === true || roleAccess[r.id]?.viewTickets === true || roleAccess[r.id]?.replyTickets === true || r.name === (type === "sale" ? sellerRoleName : supportRoleName) || type === "sale" && r.name === adminRoleName);
  for (const role of allowedRoles.values()) {
    const legacy = role.name === (type === "sale" ? sellerRoleName : supportRoleName) && !Object.prototype.hasOwnProperty.call(roleAccess, role.id);
    const allow = [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.ReadMessageHistory];
    if (roleAccess[role.id]?.replyTickets || legacy || type === "sale" && role.name === adminRoleName) allow.push(PermissionsBitField.Flags.SendMessages);
    perms.push({ id: role.id, allow });
  }
  const ticketParentId = botSettings.ticketCategoryId || categoryId;
  const channel = await guild.channels.create({
    name: `${type === "sale" ? "🛒-compra" : "suporte"}-${safeName(interaction.user.username)}`,
    type: ChannelType.GuildText,
    topic: `MSA:${type}:${interaction.user.id}`,
    parent: ticketParentId && guild.channels.cache.get(ticketParentId)?.type === ChannelType.GuildCategory ? ticketParentId : undefined,
    permissionOverwrites: perms
  });

  if (type === "sale") {
    const orderId = `${Date.now()}-${interaction.user.id}`;
    let coupon = couponForUser(pendingCouponCode(interaction.user.id),interaction.user.id);
    clearPendingCouponCode(interaction.user.id);
      if(coupon&&product.cents<couponMinCents(coupon))coupon=null;
    const discountDetails=purchaseDiscountDetails(interaction.user.id,product.cents,coupon,true,guild.id);coupon=discountDetails.appliedCoupon;const discountCents=discountDetails.discountCents,finalCents=discountDetails.total;
    let mp;try{mp=await createMercadoPagoPixOrder({orderId,amountCents:finalCents,payerEmail,description:product.name});}catch(error){await channel.delete("Falha ao gerar cobrança Pix automática").catch(()=>{});return interaction.editReply({content:`Não consegui gerar o Pix automático: ${error.message}`});}
    orders[orderId] = { id: orderId, paymentProvider:"mercadopago",payerEmail:String(payerEmail).trim().toLowerCase(),mpOrderId:mp.id,mpPaymentId:mp.paymentId,mpStatus:mp.status,mpPixCode:mp.qrCode,mpTicketUrl:mp.ticketUrl, userId: interaction.user.id, buyerName: interaction.user.globalName||interaction.user.username, guildId: guild.id, channelId: channel.id, productId: product.id, productSnapshot:{name:product.name,accountDelivery:product.accountDelivery===true,accountDeliveryMode:product.accountDeliveryMode||"name"}, originalCents: product.cents, discountCents, loyaltyTierKey:discountDetails.appliedLoyalty?discountDetails.loyalty.tier?.key:null,loyaltyDiscountPercent:discountDetails.appliedLoyalty?discountDetails.loyalty.percent:0,cents: finalCents, couponCode: coupon?.code || null, confirmed: false, assignedTo: null, assignedAt: null, receivedBy: [], createdAt: new Date().toISOString() };
    saveJson(ordersFile, orders);
    const embed = new EmbedBuilder().setTitle("🛒 Ticket de compra")
      .setDescription(`**Cliente:** <@${interaction.user.id}>\n**Produto:** ${product.name}\n**Valor original:** ${money(product.cents)}${coupon ? `\n**Cupom:** ${coupon.code} (-${Number(coupon.percent)}%)` : discountDetails.appliedLoyalty?`\n**Nível:** ${discountDetails.loyalty.tier?.name} (-${discountDetails.loyalty.percent}%)` : ""}${discountCents?`\n**Desconto:** ${money(discountCents)}`:""}\n**Total a pagar:** ${money(finalCents)}\n**Pedido:** \`${orderId}\`${explanation ? `\n\n**Explicação do cliente:**\n${explanation}` : ""}\n\nEscaneie o QR Code ou copie o Pix abaixo. O bot confirma o pagamento automaticamente e entrega o produto; não precisa enviar comprovante.`)
      .setColor(0x2878d0);
    embed.addFields({ name: "Pagamento", value: "Aguardando confirmação automática do Mercado Pago." });
    embed.setImage("attachment://pix-qr.png");
    await channel.send({ content: `<@${interaction.user.id}>`, embeds: [embed], files:[new AttachmentBuilder(Buffer.from(mp.qrBase64,"base64"),{name:"pix-qr.png"})], components: ticketControls(orderId, true) });
    await channel.send({content:`**Pix copia e cola**\n\`\`\`${mp.qrCode}\n\`\`\``,allowedMentions:{parse:[]}});
    sendGuildLog(guild,"tickets","🛒 Ticket de compra aberto",`Cliente: ${interaction.user.globalName||interaction.user.username}\nProduto: ${product.name}\nPedido: ${orderId}`,0x57F287).catch(()=>{});
    await sendCentralNotification(guild.id,`🛒 Novo pedido ${orderId} de <@${interaction.user.id}> — ${product.name} — ${money(finalCents)} — aguardando pagamento automático.`);
    await startSaleQueueReminder(orderId,true);
  } else {
    const supportEmbed = new EmbedBuilder().setTitle("🎧 Atendimento de suporte").setDescription(`**Explicação do cliente:**\n${explanation}\n\nUm membro da equipe poderá assumir este atendimento e ajudar você.`).setColor(0x2878d0)
      .addFields({ name: "🙋 Responsável pelo atendimento", value: "Ninguém assumiu este ticket ainda." });
    await channel.send({ content: `<@${interaction.user.id}>`, embeds: [supportEmbed], components: ticketControls("", false) });
    sendGuildLog(guild,"tickets","🎧 Ticket de suporte aberto",`Cliente: ${interaction.user.globalName||interaction.user.username}\nExplicação: ${explanation}`,0x57F287).catch(()=>{});
  }
  return interaction.editReply({ content: `Seu ticket privado foi criado: ${channel}` });
}


async function createCartTicket(interaction, cart, explanation = "", payerEmail = "") {
  await interaction.deferReply({ ephemeral:true });
  const guild=interaction.guild;
  const existing=guild.channels.cache.find(c=>c.type===ChannelType.GuildText && c.topic===`MSA:sale:${interaction.user.id}`);
  if(existing) return interaction.editReply({content:`Você já tem um ticket de compra aberto: ${existing}`});
  const cartChannel=cartChannelFor(guild,interaction.user.id)||await ensureCartChannel(guild,interaction.user);
  const valid=cart.map(item=>({product:productById(item.productId),quantity:Number(item.quantity||1)}));
  if(valid.some(x=>!x.product)) return interaction.editReply({content:"Um produto do carrinho não existe mais. Remova-o e tente novamente."});
  for(const item of valid) if(availableStock(item.product)<item.quantity) return interaction.editReply({content:`Estoque insuficiente para **${item.product.name}**. Disponível: ${availableStock(item.product)}.`});
  const channel=cartChannel,previousCartName=channel.name;
  await channel.edit({name:`🛒-compra-${safeName(interaction.user.username)}`,topic:`MSA:sale:${interaction.user.id}`,reason:"Transformar o canal do carrinho no canal de pagamento"});
  await channel.permissionOverwrites.edit(interaction.user.id,{ViewChannel:true,SendMessages:true,ReadMessageHistory:true,AttachFiles:true});
  const adminRole=guild.roles.cache.find(role=>role.name===adminRoleName);
  if(adminRole)await channel.permissionOverwrites.edit(adminRole.id,{ViewChannel:true,SendMessages:true,ReadMessageHistory:true});
  const orderId=`${Date.now()}-${interaction.user.id}`; const subtotal=valid.reduce((n,x)=>n+x.product.cents*x.quantity,0);
  let coupon=couponForUser(v3Data.cartCoupons[interaction.user.id]||pendingCouponCode(interaction.user.id),interaction.user.id); clearPendingCouponCode(interaction.user.id);
  if(coupon&&!couponUsableForAmount(coupon,interaction.user.id,subtotal))coupon=null;
  if(coupon){const used=Object.values(orders).filter(o=>o?.confirmed&&String(o.couponCode||"").toUpperCase()===coupon.code).length;if(used>=Number(coupon.maxUses||0))coupon=null;}
  const discountDetails=purchaseDiscountDetails(interaction.user.id,subtotal,coupon,Boolean(coupon&&subtotal>=couponMinCents(coupon)),guild.id);coupon=discountDetails.appliedCoupon;const discount=discountDetails.discountCents,total=discountDetails.total;
  const items=valid.map(x=>({productId:x.product.id,quantity:x.quantity,unitCents:x.product.cents,productSnapshot:{name:x.product.name,accountDelivery:x.product.accountDelivery===true,accountDeliveryMode:x.product.accountDeliveryMode||"name"}}));
  let mp;try{mp=await createMercadoPagoPixOrder({orderId,amountCents:total,payerEmail,description:valid.map(x=>x.product.name).join(", ")});}catch(error){await channel.edit({name:previousCartName,topic:`MSA:cart:${interaction.user.id}`,reason:"Falha ao gerar cobrança Pix automática; restaurar carrinho"}).catch(()=>{});return interaction.editReply({content:`Não consegui gerar o Pix automático: ${error.message}`});}
  orders[orderId]={id:orderId,paymentProvider:"mercadopago",payerEmail:String(payerEmail).trim().toLowerCase(),mpOrderId:mp.id,mpPaymentId:mp.paymentId,mpStatus:mp.status,mpPixCode:mp.qrCode,mpTicketUrl:mp.ticketUrl,userId:interaction.user.id,buyerName:interaction.user.globalName||interaction.user.username,guildId:guild.id,channelId:channel.id,productId:items[0].productId,items,originalCents:subtotal,discountCents:discount,loyaltyTierKey:discountDetails.appliedLoyalty?discountDetails.loyalty.tier?.key:null,loyaltyDiscountPercent:discountDetails.appliedLoyalty?discountDetails.loyalty.percent:0,cents:total,couponCode:coupon?.code||null,confirmed:false,assignedTo:null,assignedAt:null,receivedBy:[],createdAt:new Date().toISOString()};
  saveJson(ordersFile,orders);
  const lines=valid.map(x=>`• **${x.product.name}** × ${x.quantity} — ${money(x.product.cents*x.quantity)}`).join("\n");
  const discountLabel=coupon?`Cupom ${coupon.code} (-${coupon.percent}%)`:discountDetails.appliedLoyalty?`${discountDetails.loyalty.tier?.name} (-${discountDetails.loyalty.percent}%)`:"";
  const embed=new EmbedBuilder().setTitle("🛒 Pedido com carrinho • PHZINNN").setDescription(`**Cliente:** <@${interaction.user.id}>\n${lines}\n\n**Subtotal:** ${money(subtotal)}${discount?`\n**Desconto:** ${discountLabel} • ${money(discount)}`:""}\n**TOTAL:** ${money(total)}\n**Pedido:** \`${orderId}\`\n\nEscaneie o QR Code ou copie o Pix abaixo. O bot confirma o pagamento automaticamente e entrega os produtos; não precisa enviar comprovante.`).setColor(0x2878d0).setImage("attachment://pix-qr.png").addFields({name:"Pagamento",value:"Aguardando confirmação automática do Mercado Pago."});
  const oldMessages=await channel.messages.fetch({limit:100}).catch(()=>null);
  if(oldMessages)for(const oldMessage of oldMessages.values())await oldMessage.delete().catch(()=>{});
  await channel.send({content:`<@${interaction.user.id}>`,embeds:[embed],files:[new AttachmentBuilder(Buffer.from(mp.qrBase64,"base64"),{name:"pix-qr.png"})],components:ticketControls(orderId,true)});
  await channel.send({content:`**Pix copia e cola**\n\`\`\`${mp.qrCode}\n\`\`\``,allowedMentions:{parse:[]}});
  sendGuildLog(guild,"tickets","🛒 Ticket de compra pelo carrinho aberto",`Cliente: ${interaction.user.globalName||interaction.user.username}\nProdutos: ${lines}\nPedido: ${orderId}`,0x57F287).catch(()=>{});
  await sendCentralNotification(guild.id,`🛒 Novo pedido ${orderId} de <@${interaction.user.id}> — ${money(total)} — aguardando pagamento automático.`);
  await startSaleQueueReminder(orderId,true);
  delete v3Data.cartLifecycle[channel.id];
  v3Data.carts[interaction.user.id]=[];delete v3Data.cartCoupons[interaction.user.id];delete v3Data.cartPanelMessages[interaction.user.id];saveV3();
  return interaction.editReply({content:`✅ Este canal agora é o seu canal de pagamento: ${channel}\nO carrinho foi convertido em pedido. Confira os produtos e o total acima.\nCódigo: \`${orderId}\``,components:[new ActionRowBuilder().addComponents(new ButtonBuilder().setLabel("➡️ Ir para pagamento").setStyle(ButtonStyle.Link).setURL(`https://discord.com/channels/${guild.id}/${channel.id}`))]});
}

const inviteRotationLocks=new Set();
const inviteRotationTimers=new Map();
const inviteRotationIntervalMs=5*60*60*1000;
function scheduleGuildInviteRotation(guild,delayMs=inviteRotationIntervalMs){
  const previous=inviteRotationTimers.get(guild.id);if(previous)clearTimeout(previous);
  const timer=setTimeout(()=>{inviteRotationTimers.delete(guild.id);rotateGuildInvite(guild);},Math.max(1000,delayMs));
  timer.unref?.();inviteRotationTimers.set(guild.id,timer);
}
async function rotateGuildInvite(guild){
  if(inviteRotationLocks.has(guild.id))return;inviteRotationLocks.add(guild.id);
  try{
    const previous=botSettings.inviteRotations?.[guild.id]||null;
    const rotatedAt=Date.parse(previous?.rotatedAt||"");
    if(Number.isFinite(rotatedAt)&&rotatedAt>0&&Date.now()-rotatedAt<inviteRotationIntervalMs){scheduleGuildInviteRotation(guild,inviteRotationIntervalMs-(Date.now()-rotatedAt));return;}
    const channel=(previous?.channelId?guild.channels.cache.get(String(previous.channelId)):null)||guild.channels.cache.find(c=>c.type===ChannelType.GuildText&&/(convite|invite)/i.test(c.name));
    if(!channel){console.warn(`Canal de convite não encontrado em ${guild.name}. Crie um canal com “convite” no nome.`);scheduleGuildInviteRotation(guild,5*60*1000);return;}
    const invite=await channel.createInvite({maxAge:5*60*60,maxUses:0,unique:true,reason:"Rotação automática do link de convite PHZINNN"});
    const posted=await channel.send({content:`🔗 **Link de convite do servidor:** ${invite.url}\nEste link será atualizado em 5 horas. O link anterior continua funcionando até expirar.`,allowedMentions:{parse:[]}});
    if(previous?.messageId){
      const oldChannel=guild.channels.cache.get(String(previous.channelId||channel.id))||await guild.channels.fetch(String(previous.channelId||channel.id)).catch(()=>null);
      const oldMessage=oldChannel?.isTextBased()?await oldChannel.messages.fetch(String(previous.messageId)).catch(()=>null):null;
      if(oldMessage)await oldMessage.delete().catch(error=>console.warn("Não consegui apagar a mensagem antiga de convite:",error.message));
    }
    botSettings.inviteRotations=botSettings.inviteRotations||{};
    botSettings.inviteRotations[guild.id]={channelId:channel.id,messageId:posted.id,code:invite.code,rotatedAt:new Date().toISOString()};
    saveBotSettings();
    scheduleGuildInviteRotation(guild);
    console.log(`Link de convite atualizado em #${channel.name} (${guild.name}).`);
  }catch(error){console.error(`Falha ao atualizar convite em ${guild.name}:`,error.message);scheduleGuildInviteRotation(guild,5*60*1000);}
  finally{inviteRotationLocks.delete(guild.id);}
}

client.once("ready", async () => {
  if(String(process.env.DASHBOARD_PUBLIC||"").trim().toLowerCase()==="true")try{startDashboard();}catch(error){console.error("Não consegui iniciar o painel web público:",error.message);}
  startKeyGeneratorBackup();
  await recoverStoreBackupsFromDiscord().catch(error=>console.warn("Não consegui recuperar a configuração dos backups de loja:",error.message));
  console.log(`Conectado como ${client.user.tag} (ID: ${client.user.id})`);
  refreshAutomaticPaymentTicketControls().catch(error=>console.warn("Falha ao atualizar os botões de pagamentos automáticos:",error.message));
  if(mercadoPagoAccessToken){pollMercadoPagoOrders().catch(error=>console.error("Falha na verificação inicial dos pagamentos Mercado Pago:",error.message));const mercadoPagoTimer=setInterval(()=>pollMercadoPagoOrders().catch(error=>console.error("Falha ao verificar pagamentos Mercado Pago:",error.message)),1_000);mercadoPagoTimer.unref?.();console.log("Confirmação automática de pagamentos Mercado Pago ativada (verificação a cada 1 segundo).");}
  else console.warn("Pagamento automático desligado: configure MERCADOPAGO_ACCESS_TOKEN nas variáveis do bot.");
  for(const [guildId,config] of Object.entries(botSettings.automaticKeyGeneration||{}).filter(([,entry])=>entry?.active))try{startAutomaticKeyGeneration(guildId);}catch(error){config.active=false;config.lastError=error.message;config.pausedAt=new Date().toISOString();saveBotSettings();console.warn(`Geração automática de keys pausada ao iniciar (${guildId}):`,error.message);}
  const queueCleanup=clearOrgWaitingQueuesOnRestart();if(queueCleanup.clearedQueues)console.log(`Filas limpas ao reiniciar: ${queueCleanup.clearedPlayers} jogador(es) removido(s) de ${queueCleanup.clearedQueues} fila(s); ${queueCleanup.refunded} aposta(s) antiga(s) devolvida(s).`);
  setInterval(()=>clearOrgWaitingQueuesAndRefresh().catch(error=>console.warn("Não consegui limpar as filas automaticamente:",error.message)),10*60*1000);
  for(const [orderId,order] of Object.entries(orders))if(saleOrderAwaitingSeller(order))startSaleQueueReminder(orderId,false);
  scheduleStorePanelRefresh();
  setInterval(()=>refreshStorePanels().catch(error=>console.warn("Sincronização automática da loja falhou:",error.message)),5*60*1000);
  let statusTickBusy = false;
  const updateBotStatus = async () => {
    if (statusTickBusy) return;
    statusTickBusy = true;
    try { await refreshAllBotStatuses("online"); }
    catch (error) { console.warn("Falha ao atualizar status do bot:", error.message); }
    finally { statusTickBusy = false; }
  };
  updateBotStatus();
  setInterval(updateBotStatus,60*1000);
  let promoterTierSyncBusy=false;
  setInterval(async()=>{if(promoterTierSyncBusy)return;promoterTierSyncBusy=true;try{for(const profile of Object.values(promoterState.profiles).filter(item=>item.type==="divulgador"&&item.liveStartedAt)){const guild=client.guilds.cache.get(String(profile.guildId||""));if(guild)await syncPromoterTierRole(guild,profile).catch(error=>console.warn(`Falha ao atualizar o level de ${profile.displayName}:`,error.message));}}finally{promoterTierSyncBusy=false;}},60*1000).unref();
  addDownloadButtonsToOpenSaleTickets().catch(error=>console.warn("Falha ao atualizar botões de downloads nos tickets:",error.message));
  for(const guild of client.guilds.cache.values()){
    const repairedMatches=await repairPendingOrgMatches(guild).catch(error=>{console.warn(`Não consegui recuperar partidas pendentes em ${guild.name}:`,error.message);return 0;});if(repairedMatches)console.log(`Recuperei os botões/confirmações de ${repairedMatches} partida(s) em ${guild.name}.`);
    if(serverProfile(guild.id)?.type==="organization"){const removedCouponChannels=await removeOrganizationCouponChannels(guild).catch(error=>{console.warn(`Não consegui limpar canais de cupom de ${guild.name}:`,error.message);return 0;});if(removedCouponChannels)console.log(`Removi ${removedCouponChannels} canal(is) de cupom de ${guild.name}; este servidor está configurado como Organização.`);const promotionChannels=await ensureOrganizationPromotionChannels(guild).catch(error=>{console.warn(`Não consegui criar canais de divulgação em ${guild.name}:`,error.message);return null;});if(promotionChannels)console.log(`Canais de divulgação e categoria de tickets prontos em ${guild.name}.`);cacheGuildInvites(guild).catch(()=>{});}
    if(serverProfile(guild.id)?.type==="organization")publishOrgQueuePanel(guild).then(result=>console.log(`Filas de organização atualizadas em ${guild.name}: ${Object.keys(result.panels).length} canais, valores ${orgGuildState(guild.id).stakeValues.join("→")}.`)).catch(error=>console.warn(`Não consegui atualizar as filas de organização em ${guild.name}:`,error.message));
    ensurePromoterTierRoles(guild).then(async()=>{for(const profile of Object.values(promoterState.profiles).filter(item=>String(item.guildId||"")===guild.id&&item.type==="divulgador"))await syncPromoterTierRole(guild,profile).catch(error=>console.warn(`Não consegui sincronizar level de ${profile.displayName}:`,error.message));console.log(`Cargos de level de divulgador prontos em ${guild.name}.`);}).catch(error=>console.warn(`Não consegui criar os cargos de level de divulgador em ${guild.name}:`,error.message));
    hidePrivateLogsAndDeliveryFromVerified(guild).catch(error=>console.warn(`Não consegui ajustar a privacidade dos logs/arquivos em ${guild.name}:`,error.message));
    enforcePublicThreadRestrictions(guild).catch(error=>console.warn(`Não consegui aplicar o bloqueio de tópicos em ${guild.name}:`,error.message));
    if(botSettings.statusChannels?.[guild.id]?.channelId)ensurePublicStatusChannel(guild).then(()=>refreshGuildBotStatus(guild,"online")).catch(error=>console.warn(`Não consegui preparar o status público em ${guild.name}:`,error.message));
  }
  try { if(!v3Data.lastBackupAt || Date.now()-new Date(v3Data.lastBackupAt).getTime()>24*3600000) backupNow(); } catch(e) { console.warn("Backup inicial não concluído:",e.message); }
  setInterval(()=>{try{backupNow();}catch(e){console.error("Backup automático falhou:",e.message);}},24*3600000);
  setInterval(()=>{try{expirePendingOrders();}catch(e){console.error("Verificação de expiração falhou:",e.message);}},15*60*1000);
  processOpenCartTimers().catch(e=>console.error("Falha ao verificar lembretes dos carrinhos:",e.message));
  setInterval(()=>{processOpenCartTimers().catch(e=>console.error("Falha ao verificar lembretes dos carrinhos:",e.message));},60*1000);
  processOpenTicketTimers().catch(e=>console.error("Falha ao verificar fechamento automático dos tickets:",e.message));
  setInterval(()=>{processOpenTicketTimers().catch(e=>console.error("Falha ao verificar fechamento automático dos tickets:",e.message));},60*1000);
  setInterval(()=>{sendRecurringNotification().catch(e=>console.error("Falha no aviso recorrente:",e));},60*1000);
  setInterval(()=>{runAutoMarkChannels().catch(e=>console.error("Falha na automarcação:",e));},30*1000);
  setInterval(()=>{remindUnansweredSupportTickets().catch(e=>console.error("Falha ao verificar tickets sem resposta:",e));},15*60*1000);
  for(const guild of client.guilds.cache.values())rotateGuildInvite(guild);
  try {
    const rest = new REST({ version: "10" }).setToken(token);
    // Registra comandos diretamente em cada servidor onde o bot já está.
    // Comandos de servidor aparecem rapidamente, ao contrário dos comandos globais.
    const guilds = [...client.guilds.cache.values()];
    if (!guilds.length) {
      console.error("O bot não está em nenhum servidor. Convide-o com os escopos bot e applications.commands.");
      return;
    }
    for (const guild of guilds) {
      await rest.put(Routes.applicationGuildCommands(client.user.id, guild.id), { body: commands });
      console.log(`Comandos registrados no servidor: ${guild.name} (${guild.id})`);
    }
    console.log("Comandos, incluindo /automarcacao, /status-produto, /painel-divulgador, /publicar-painel-divulgacao, /ranking-divulgacao e /cargo-divulgacao, registrados nos servidores acima.");
  } catch (e) { console.error("Não consegui registrar comandos:", e.message); }
});

client.on("guildCreate", async guild => {
  if (!client.isReady()) return;
  try {
    const rest = new REST({ version: "10" }).setToken(token);
    await rest.put(Routes.applicationGuildCommands(client.user.id, guild.id), { body: commands });
    console.log(`Comandos registrados no novo servidor: ${guild.name} (${guild.id})`);
  } catch (error) {
    console.error(`Não consegui registrar comandos no novo servidor ${guild.name} (${guild.id}):`, error.message);
  }
});

async function findAuditExecutor(guild,type,targetId){
  for(let attempt=0;attempt<3;attempt++){
    const logs=await guild.fetchAuditLogs({type,limit:12});
    const entry=logs.entries.find(e=>e.target?.id===targetId&&e.executor&&Date.now()-e.createdTimestamp<15000);
    if(entry)return entry.executor;
    if(attempt<2)await new Promise(resolve=>setTimeout(resolve,800));
  }
  return null;
}
async function auditActor(guild, type, targetId) {
  try {
    const logs = await guild.fetchAuditLogs({ type, limit: 8 });
    const entry = logs.entries.find(e => e.target?.id === targetId && Date.now() - e.createdTimestamp < 15000);
    return entry?.executor ? `<@${entry.executor.id}> (${entry.executor.tag})` : "Autor não identificado (log de auditoria indisponível)";
  } catch { return "Autor não identificado (permissão Ver registro de auditoria ausente)"; }
}
client.on("guildMemberAdd", async member => { sendGuildLog(member.guild, "members", "👋 Novo membro", `${member.user.tag} entrou no servidor.\nID: \`${member.id}\``, 0x57F287).catch(()=>{});if(member.user?.bot)await handleUnauthorizedBotJoin(member).catch(error=>console.warn("Falha ao conferir autorização do bot:",error.message));else await grantOrgJoinCoins(member).catch(error=>console.warn(`Falha nas moedas/convite de ${member.user?.tag}:`,error.message)); });
client.on("inviteCreate",invite=>{if(!invite.guild)return;const state=inviteGuildState(invite.guild.id);state.snapshots[invite.code]=Number(invite.uses)||0;saveInviteRewards();});
client.on("inviteDelete",invite=>{if(!invite.guild)return;const state=inviteGuildState(invite.guild.id);delete state.snapshots[invite.code];if(state.personalInvites[invite.inviter?.id]?.code===invite.code)delete state.personalInvites[invite.inviter.id];saveInviteRewards();});
client.on("guildMemberRemove", async member => {
  sendGuildLog(member.guild, "members", "🚪 Membro saiu", `${member.user?.tag || "Usuário desconhecido"} saiu do servidor.\nID: \`${member.id}\``, 0xED4245).catch(()=>{});
  const channelId=String(botSettings.welcomeChannelId||"").trim();if(!channelId)return;
  try{
    const channel=await member.guild.channels.fetch(channelId).catch(()=>null);if(!channel?.isTextBased()||typeof channel.send!=="function")return;
    const name=String(member.user?.globalName||member.user?.username||"Usuário desconhecido").replace(/@/g,"@\u200b").replace(/[<>]/g,"");
    const goodbye=new EmbedBuilder().setTitle("👋 Até logo!").setDescription(`**${name}** saiu do servidor.`).setColor(0x747F8D).setFooter({text:`Agora somos ${member.guild.memberCount} membros.`}).setTimestamp();const avatar=member.user?.displayAvatarURL({size:256});if(avatar)goodbye.setThumbnail(avatar);
    await channel.send({embeds:[goodbye],allowedMentions:{parse:[]}});
  }catch(error){console.error("Falha ao enviar aviso de saída:",error.message)}
});
client.on("messageCreate", async message => {
  if(!message.guild||message.author.bot)return;
  const member=message.member||await message.guild.members.fetch(message.author.id).catch(()=>null);
  const promoTicketOwner=String(message.channel.topic||"").match(/^ORG:PROMO:(\d{17,20})$/)?.[1];
  if(promoTicketOwner){
    if(message.author.id!==promoTicketOwner)return;
    const state=orgGuildState(message.guild.id),balance=Math.max(0,Number(state.wallets[promoTicketOwner])||0);
    if(balance>0){await message.reply({content:`Você ainda tem **${balance}** ponto(s). O link libera pontos só quando seu saldo estiver zerado.`,allowedMentions:{parse:[]}}).catch(()=>{});return;}
    const rawLink=String(message.content||"").match(/https?:\/\/[^\s<>]+/i)?.[0]?.replace(/[),.!?]+$/g,"");let videoUrl="";
    try{const parsed=new URL(rawLink||"");if(["http:","https:"].includes(parsed.protocol)&&parsed.hostname)videoUrl=parsed.href;}catch{}
    if(!videoUrl){await message.reply({content:"Envie o link completo do vídeo, começando com `https://`.",allowedMentions:{parse:[]}}).catch(()=>{});return;}
    const used=Array.isArray(state.promoClaims[promoTicketOwner])?state.promoClaims[promoTicketOwner]:[];if(used.includes(videoUrl)){await message.reply({content:"Esse link já foi usado para receber pontos. Envie outro vídeo.",allowedMentions:{parse:[]}}).catch(()=>{});return;}
    used.push(videoUrl);state.promoClaims[promoTicketOwner]=used.slice(-50);state.wallets[promoTicketOwner]=Math.max(0,Number(state.wallets[promoTicketOwner])||0)+5;saveOrgQueueState();await refreshOrgRanking(message.guild.id);await message.reply({content:`✅ Link recebido! Você ganhou **5 pontos de ranking**. Seu saldo agora é **${state.wallets[promoTicketOwner]}** ponto(s).`,allowedMentions:{parse:[]}}).catch(()=>{});sendGuildLog(message.guild,"tickets","🎥 Pontos de divulgação creditados",`Usuário: <@${promoTicketOwner}>\nPontos adicionados: 5\nVídeo: ${videoUrl}`,0x57F287).catch(()=>{});return;
  }
  const orgMatchState=orgGuildState(message.guild.id),orgMatch=orgMatchState.matches.find(item=>item.status==="awaiting-win"&&String(item.channelId||item.resultChannelId||"")===String(message.channel.id)&&item.players?.map(String).includes(message.author.id));
  if(orgMatch&&String(message.content||"").trim().toLocaleUpperCase("en-US")==="WIN"){
    if(orgMatch.winReportedAt)return;
    orgMatch.winReportedAt=new Date().toISOString();orgMatch.winReportedBy=message.author.id;saveOrgQueueState();
    await message.reply({content:"🏁 Resultado registrado. A equipe poderá confirmar o vencedor após 3 minutos.",allowedMentions:{parse:[]}}).catch(()=>{});
    showOrgMatchAdminResultControls(message.guild,orgMatch).catch(error=>console.warn(`Não consegui programar os botões de resultado da partida ${orgMatch.id}:`,error.message));return;
  }
  if(member&&!hasAdminRole(member)&&!hasRole(member,supportRoleName)&&!hasRole(member,sellerRoleName)){
    const mentionsAdminRole=message.mentions.roles?.some(role=>role.name===adminRoleName)||false;
    const mentionsAdminMember=message.mentions.members?.some(mentioned=>hasAdminRole(mentioned))||false;
    if(mentionsAdminRole||mentionsAdminMember){
      const isTeam=PERMISSIONS.some(permission=>can(member,permission));
      if(!isTeam){
        v3Data.adminMentionPunishments=v3Data.adminMentionPunishments||{};
        const strikeKey=`${message.guild.id}:${message.author.id}`,strike=Number(v3Data.adminMentionPunishments[strikeKey]?.count||0)+1;
        v3Data.adminMentionPunishments[strikeKey]={count:strike,lastAt:new Date().toISOString()};saveV3();
        if(strike%2===0){
          const tier=strike/2,timeoutMs=tier===1?60_000:Math.min(tier*60*60_000,28*24*60*60_000),timeoutText=tier===1?"60 segundos":`${tier*60} minutos`;
          if(member.moderatable){
            try{await member.timeout(timeoutMs,"Menções repetidas ao cargo ou membros ADM");await message.reply(`⏳ Você recebeu um castigo de **${timeoutText}** por marcar a equipe ADM repetidamente. As punições aumentam a cada duas ocorrências.`).catch(()=>{});}
            catch(error){console.warn(`Não consegui aplicar timeout por menções repetidas em ${member.user.tag}:`,error.message);}
          }else await message.reply("⚠️ Você atingiu o limite de menções, mas não consegui aplicar o castigo por causa das permissões ou hierarquia de cargos do bot.").catch(()=>{});
        }else{
          const nextTier=(strike+1)/2,nextText=nextTier===1?"60 segundos":`${nextTier*60} minutos`;
          await message.reply(`⚠️ Aviso **1/2**: evite marcar o ADM repetidamente. Na próxima ocorrência, o castigo será de **${nextText}**.`).catch(()=>{});
        }
        return;
      }
    }
  }
  if(!isOwner(message.author.id))return;
  const key=`${message.guild.id}:${message.author.id}`,pending=pendingDownloadUploads.get(key);
  if(!pending)return;
  if(Date.now()>pending.expiresAt){pendingDownloadUploads.delete(key);return;}
  if(message.channelId!==pending.channelId)return;
  const upload=message.attachments.first(),rawLink=String(message.content||"").trim();
  let downloadLink="";
  if(pending.mode==="link"&&upload){await message.reply("Você escolheu **Mandar link**. Volte ao painel e escolha **Selecionar arquivo** para enviar um anexo.").catch(()=>{});return;}
  if(pending.mode==="file"&&!upload){if(rawLink)await message.reply("Você escolheu **Selecionar arquivo**. Anexe o arquivo aqui; para enviar um link, volte ao painel e escolha **Mandar link**.").catch(()=>{});return;}
  if(pending.mode==="link"&&rawLink){
    try{const parsed=new URL(rawLink);if(["http:","https:"].includes(parsed.protocol)&&!parsed.username&&!parsed.password)downloadLink=parsed.href;}catch{}
    if(!downloadLink){await message.reply("Envie um único link começando com http:// ou https://.").catch(()=>{});return;}
  }
  if(!upload&&!downloadLink)return;
  if(upload&&upload.size>25*1024*1024){await message.reply("Esse arquivo passa do limite de 25 MB. A configuração continua aguardando outro arquivo.").catch(()=>{});return;}
  const product=productById(pending.productId),storage=message.channel;
  if(!product){pendingDownloadUploads.delete(key);return message.reply("O produto não existe mais. Faça a seleção novamente.").catch(()=>{});}
  if(downloadLink){
    product.link=downloadLink;delete product.fileDelivery;saveProducts(product.storeId);pendingDownloadUploads.delete(key);
    await message.delete().catch(()=>{});
    await storage.send(`✅ Link de download vinculado ao produto **${product.name}**. O botão 📥 disponibilizará esse link aos compradores com pagamento confirmado.`).catch(()=>{});
    return;
  }
  if(!pending.storageChannelId){await message.reply("Para enviar um arquivo, configure/conecte o canal privado de arquivos primeiro.").catch(()=>{});return;}
  try{
    const response=await fetch(upload.url);if(!response.ok)throw new Error(`Não consegui baixar o anexo original (HTTP ${response.status}).`);
    const buffer=Buffer.from(await response.arrayBuffer());if(!buffer.length||buffer.length>25*1024*1024)throw new Error("O arquivo está vazio ou ultrapassa 25 MB.");
    const stored=await storage.send({content:`📦 Arquivo de entrega do produto **${product.name}** • enviado por <@${message.author.id}>`,files:[new AttachmentBuilder(buffer,{name:upload.name||"produto-download"})]});
    const saved=stored.attachments.first();if(!saved)throw new Error("O Discord não retornou o anexo salvo.");
    product.fileDelivery={channelId:storage.id,messageId:saved.id,fileName:saved.name||upload.name,contentType:saved.contentType||upload.contentType||"application/octet-stream"};saveProducts(product.storeId);pendingDownloadUploads.delete(key);
    await message.delete().catch(()=>{});
    await storage.send(`✅ Download **${saved.name||upload.name}** vinculado ao produto **${product.name}**. As lojas foram atualizadas.`).catch(()=>{});
  }catch(error){console.error("Falha ao vincular download enviado pelo painel:",error.message);await message.reply("Não consegui salvar esse arquivo. Confira se o bot tem permissão para enviar anexos neste canal.").catch(()=>{});}
});
client.on("channelCreate", async channel => {
  if (!channel.guild) return;
  const actor = await auditActor(channel.guild, AuditLogEvent.ChannelCreate, channel.id);
  sendGuildLog(channel.guild, "server", "➕ Canal criado", `Canal: ${channel.name}\nPor: ${actor}\nID: \`${channel.id}\``, 0x57F287);
  if (String(channel.topic || "").startsWith("MSA:cart:")) sendGuildLog(channel.guild, "tickets", "🛒 Carrinho criado", `Canal: <#${channel.id}>\nCliente: <@${String(channel.topic).split(":").pop()}>`, 0x57F287);
  else if (String(channel.topic || "").startsWith("MSA:")) sendGuildLog(channel.guild, "tickets", "🎫 Atendimento/pedido aberto", `Canal: <#${channel.id}>\nCriado para: ${String(channel.topic).split(":").pop()}`, 0x57F287);
});
client.on("channelDelete", async channel => {
  if (!channel.guild) return;
  const actor = await auditActor(channel.guild, AuditLogEvent.ChannelDelete, channel.id);
  sendGuildLog(channel.guild, "server", "➖ Canal excluído", `Canal: ${channel.name}\nPor: ${actor}\nID: \`${channel.id}\``, 0xED4245);
  if (String(channel.topic || "").startsWith("MSA:cart:")) { const userId=String(channel.topic).slice("MSA:cart:".length);sendGuildLog(channel.guild, "tickets", "🛒 Carrinho cancelado", `Canal: ${channel.name}\nCliente: <@${userId}>`, 0xED4245);delete v3Data.cartLifecycle?.[channel.id];if(v3Data.cartPanelMessages?.[userId]?.channelId===channel.id)delete v3Data.cartPanelMessages[userId];saveV3(); }
  else if (String(channel.topic || "").startsWith("MSA:")) sendGuildLog(channel.guild, "tickets", "🔒 Atendimento/pedido encerrado", `Canal: ${channel.name}\nTipo: ${String(channel.topic).split(":")[1] || "não identificado"}`, 0xED4245);
});
client.on("channelUpdate", async (oldChannel, newChannel) => {
  if (!newChannel.guild || oldChannel.name === newChannel.name && oldChannel.parentId === newChannel.parentId) return;
  const actor = await auditActor(newChannel.guild, AuditLogEvent.ChannelUpdate, newChannel.id);
  sendGuildLog(newChannel.guild, "server", "✏️ Canal atualizado", `Canal: <#${newChannel.id}>\nNome: ${oldChannel.name} → ${newChannel.name}\nPor: ${actor}`, 0xFEE75C);
});
client.on("roleCreate", async role => { const actor=await auditActor(role.guild,AuditLogEvent.RoleCreate,role.id); sendGuildLog(role.guild,"server","➕ Cargo criado",`Cargo: ${role.name}\nPor: ${actor}\nID: \`${role.id}\``,0x57F287); });
client.on("roleDelete", async role => { const actor=await auditActor(role.guild,AuditLogEvent.RoleDelete,role.id); sendGuildLog(role.guild,"server","➖ Cargo excluído",`Cargo: ${role.name}\nPor: ${actor}\nID: \`${role.id}\``,0xED4245); });
client.on("roleUpdate", async (oldRole, newRole) => {
  if (oldRole.name === newRole.name && oldRole.color === newRole.color && oldRole.permissions.bitfield === newRole.permissions.bitfield) return;
  const actor=await auditActor(newRole.guild,AuditLogEvent.RoleUpdate,newRole.id);
  sendGuildLog(newRole.guild,"server","✏️ Cargo atualizado",`Cargo: ${oldRole.name} → ${newRole.name}\nPor: ${actor}\nID: \`${newRole.id}\``,0xFEE75C);
});
client.on("messageDelete", message => { if (message.guild && !message.author?.bot) sendGuildLog(message.guild, "server", "🗑️ Mensagem excluída", `Canal: <#${message.channelId}>\nAutor: ${message.author ? `<@${message.author.id}>` : "Não identificado"}\nConteúdo não registrado.`, 0xED4245); });
client.on("guildMemberUpdate", async (oldMember, newMember) => {
  const before=new Set(oldMember.roles.cache.keys()), after=new Set(newMember.roles.cache.keys());
  const added=[...after].filter(id=>!before.has(id)), removed=[...before].filter(id=>!after.has(id));
  if(!added.length && !removed.length) return;
  const logs=await newMember.guild.fetchAuditLogs({type:AuditLogEvent.MemberRoleUpdate,limit:8}).catch(()=>null);
  const entry=logs?.entries.find(e=>e.target?.id===newMember.id && Date.now()-e.createdTimestamp<15000);
  const actor=entry?.executor?`<@${entry.executor.id}> (${entry.executor.tag})`:"Autor não identificado (verifique Ver registro de auditoria)";
  const roleNames=[...added.map(id=>`+ <@&${id}>`),...removed.map(id=>`- <@&${id}>`)];
  sendGuildLog(newMember.guild,"admin","🎭 Cargos de membro alterados",`Membro: <@${newMember.id}>\nAlterações: ${roleNames.join(", ")}\nPor: ${actor}`,0x5865F2);
});

async function replyAfterSelectReset(interaction, payload) {
  const isSelect = interaction.isStringSelectMenu?.() || interaction.isChannelSelectMenu?.() || interaction.isRoleSelectMenu?.() || interaction.isUserSelectMenu?.() || interaction.isMentionableSelectMenu?.();
  if (isSelect && interaction.message?.components?.length && !interaction.deferred && !interaction.replied) {
    // Re-render the original menu before sending the response so the same option can be chosen again.
    await interaction.update({ components: interaction.message.components });
    return interaction.followUp(payload);
  }
  return interaction.reply(payload);
}

async function addSelectedStoreProduct(interaction,storeId,productId){
  const product=productById(productId);
  if(!product||product.storeId!==storeId)return interaction.reply({content:"Produto não encontrado. Atualize a loja.",ephemeral:true});
  if(availableStock(product)<=0)return interaction.reply({content:"📦 Este produto está sem estoque no momento!",components:[new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`stock-alert:${product.id}`).setLabel("🔔 Me avise quando tiver estoque").setStyle(ButtonStyle.Secondary))],ephemeral:true});
  rememberStorePanel(interaction.guildId,interaction.channelId,interaction.message.id,storeId);
  if(interaction.isStringSelectMenu()){
    const components=interaction.message.components.map(row=>({type:1,components:row.components.map(component=>{
      const data=component.toJSON();
      if(data.custom_id!==interaction.customId)return data;
      const base=interaction.customId.split(":").slice(0,3).join(":");
      return {...data,custom_id:base+":"+crypto.randomBytes(4).toString("hex")};
    })}));
    await interaction.update({components});
  }else await interaction.deferUpdate();
  try{
    const result=await addProductToCartChannel(interaction.guild,interaction.user,product,1);
    if(result.duplicate)return interaction.followUp({content:`ℹ️ **${product.name}** já está no seu carrinho. Para alterar a quantidade, use a opção do carrinho.`,ephemeral:true});
    const components=result.firstItem?[new ActionRowBuilder().addComponents(new ButtonBuilder().setLabel("🛒 Ir para o carrinho").setStyle(ButtonStyle.Link).setURL(`https://discord.com/channels/${interaction.guildId}/${result.channel.id}`))]:[];
    return interaction.followUp({content:`✅ **${product.name}** foi adicionado ao seu carrinho.`,...(components.length?{components}:{}),ephemeral:true});
  }catch(error){return interaction.followUp({content:`❌ Não consegui abrir seu carrinho: ${error.message}`,ephemeral:true});}
}

client.on("interactionCreate", async interaction => {
  try {
    if(interaction.isButton?.()&&interaction.customId==="free-key-claim"){
      if(!interaction.guildId)return interaction.reply({content:"Use este botão dentro do servidor da campanha.",ephemeral:true});
      const lockKey=String(interaction.guildId),panel=botSettings.freeKeyPanels?.[lockKey];
      if(!panel)return interaction.reply({content:"Este painel de resgate não está mais ativo.",ephemeral:true});
      panel.redeemedBy=panel.redeemedBy||{};
      const previousRecord=panel.redeemedBy[interaction.user.id],previousClaims=Array.isArray(previousRecord)?previousRecord:(previousRecord?.key?[previousRecord]:[]),oldClaim=panel.onePerPerson===false?null:previousClaims.at(-1);
      if(oldClaim?.key){
        await interaction.reply({content:`Você já resgatou sua key nesta campanha: \`${oldClaim.key}\``,ephemeral:true});
        if(!oldClaim.dmSent){const sent=await interaction.user.send(`🔑 Sua key grátis (${freeKeyDuration(panel).label} após a primeira ativação; válida nos APKs cadastrados):\n\`${oldClaim.key}\``).then(()=>true).catch(()=>false);if(sent){oldClaim.dmSent=true;saveBotSettings();}}
        return;
      }
      if(Number(panel.remaining)<=0)return interaction.reply({content:"As keys desta campanha já acabaram.",ephemeral:true});
      if(freeKeyClaimLocks.has(lockKey))return interaction.reply({content:"Outro resgate está sendo processado. Tente novamente em alguns segundos.",ephemeral:true});
      freeKeyClaimLocks.add(lockKey);await interaction.deferReply({ephemeral:true});
      try{
        const guild=client.guilds.cache.get(lockKey),logChannel=await ensureGeneratedKeyLogChannel(guild),duration=freeKeyDuration(panel),generated=await requestFreeUniversalKey(duration.value,duration.unit,interaction.user.id);
        const claim={key:generated.key,id:generated.id||"",expiresAt:generated.expiresAt||null,generatedAt:generated.generatedAt||new Date().toISOString(),dmSent:false};
        if(panel.onePerPerson===false){const claims=Array.isArray(previousRecord)?previousRecord:(previousRecord?.key?[previousRecord]:[]);claims.push(claim);panel.redeemedBy[interaction.user.id]=claims;}else panel.redeemedBy[interaction.user.id]=claim;panel.remaining=Math.max(0,Number(panel.remaining)-1);saveBotSettings();
        const logEmbed=new EmbedBuilder().setColor(0x9b59b6).setTitle("🎁 Key grátis resgatada").setDescription(`**Usuário:** <@${interaction.user.id}> (${interaction.user.tag})\n**Key:**\n\`\`\`\n${claim.key}\n\`\`\``).addFields({name:"Validade",value:claim.expiresAt?`<t:${Math.floor(new Date(claim.expiresAt).getTime()/1000)}:F>`:`${duration.label} após a primeira ativação`}).setTimestamp(new Date(claim.generatedAt));
        await logChannel.send({embeds:[logEmbed],allowedMentions:{parse:[]}});
        const dmSent=await interaction.user.send(`🔑 Sua key grátis (${duration.label} após a primeira ativação; válida nos APKs cadastrados):\n\`${claim.key}\``).then(()=>true).catch(()=>false);claim.dmSent=dmSent;saveBotSettings();
        await refreshFreeKeyPanel(lockKey);
        return interaction.editReply({content:`✅ Key resgatada${dmSent?" e enviada por DM":""}. Validade: **${duration.label} após a primeira ativação**.${dmSent?"":" Como suas DMs estão fechadas, sua key aparece aqui: "+claim.key}`});
      }catch(error){console.error("Falha no resgate de key grátis:",error.message);return interaction.editReply({content:`❌ Não consegui emitir sua key agora. Tente novamente mais tarde. ${error.message}`});}
      finally{freeKeyClaimLocks.delete(lockKey);}
    }
    if (interaction.isAutocomplete?.() && ["status-produto","configurar-produto-key"].includes(interaction.commandName)) {
      const query=String(interaction.options.getFocused()||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLocaleLowerCase("pt-BR");
      const matches=products.filter(product=>!query||String(product.name||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLocaleLowerCase("pt-BR").includes(query)).slice(0,25).map(product=>({name:String(product.name||"Produto").slice(0,100),value:product.id}));
      return interaction.respond(matches);
    }
    if (interaction.isChatInputCommand()) {
      if(interaction.commandName==="configurar-precos-keys"){
        if(!isOwner(interaction.user.id))return interaction.reply({content:"⛔ Somente o dono pode configurar APKs e preços de keys.",ephemeral:true});
        if(!keyGeneratorBackupToken)return interaction.reply({content:"Configure KEYGEN_BACKUP_TOKEN no .env do bot antes de usar este comando. Ele precisa ser o mesmo BACKUP_TOKEN configurado na API do gerador.",ephemeral:true});
        const modal=new ModalBuilder().setCustomId("owner-key-catalog-apk").setTitle("🔑 Configurar APK e keys");
        modal.addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("app-name").setLabel("Nome visual do APK").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(60)),new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("application-id").setLabel("ID do APK (ex.: com.rdzin.fakelag)").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(160)));
        return interaction.showModal(modal);
      }
      if(interaction.commandName==="configurar-produto-key"){
        if(!isOwner(interaction.user.id))return interaction.reply({content:"⛔ Somente o dono pode configurar a emissão de keys.",ephemeral:true});
        const product=productById(interaction.options.getString("produto",true)),enabled=interaction.options.getBoolean("ativar",true),requestedExpiry=interaction.options.getInteger("validade_horas"),expiry=Number(requestedExpiry||keyGeneratorDefaultExpiryHours);
        if(!product)return interaction.reply({content:"Produto não encontrado. Selecione novamente no autocomplete.",ephemeral:true});
        if(enabled&&Number(product.cents||0)<=0)return interaction.reply({content:`O produto **${product.name}** está sem preço de venda na loja. Edite o produto e defina um valor acima de R$ 0,00 antes de ativar a key.`,ephemeral:true});
        if(enabled&&!keyGeneratorReady())return interaction.reply({content:"Configure KEYGEN_RESELLER_USERNAME, KEYGEN_RESELLER_PASSWORD e KEYGEN_DEFAULT_EXPIRY_HOURS no .env do bot e reinicie antes de ativar a emissão.",ephemeral:true});
        if(enabled&&(!Number.isInteger(expiry)||expiry<1||expiry>87600))return interaction.reply({content:"A validade deve ser de 1 a 87600 horas.",ephemeral:true});
        const requestedAppId=String(interaction.options.getString("application_id")||product.keyApplicationId||keyGeneratorApplicationId||"").trim();
        if(enabled&&!requestedAppId)return interaction.reply({content:"Informe o application_id deste APK, por exemplo com.rdzin.fakelag. Cada produto pode usar um APK diferente.",ephemeral:true});
        if(enabled&&!/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/.test(requestedAppId))return interaction.reply({content:"application_id inválido. Use o package ID Android, por exemplo com.rdzin.fakelag.",ephemeral:true});
        product.keyDelivery=enabled;if(enabled){product.keyExpiryHours=expiry;product.keyApplicationId=requestedAppId;product.keyPriceConfigured=true;}else{delete product.keyExpiryHours;delete product.keyApplicationId;delete product.keyGeneratorProductId;product.keyPriceConfigured=false;}saveProducts(product.storeId);
        addOwnerLog(interaction,"Configurar entrega automática de key",`${product.name} • ${enabled?`APK ${requestedAppId} • validade ${formatKeyDuration(expiry)}`:"desativada"}`);
        return interaction.reply({content:enabled?`✅ **${product.name}** vai gerar uma key por unidade após a confirmação do pagamento. APK: **${requestedAppId}** • validade: **${formatKeyDuration(expiry)}**. A key vai por DM ao comprador e ao canal privado do dono.`:`✅ Emissão automática de key desativada para **${product.name}**.`,ephemeral:true});
      }
      if(interaction.commandName==="publicar-painel-keys-gratis"){
        if(!isOwner(interaction.user.id))return interaction.reply({content:"⛔ Somente o dono pode publicar o resgate grátis de keys.",ephemeral:true});
        if(!interaction.guild)return interaction.reply({content:"Use este comando dentro do servidor.",ephemeral:true});
        if(!keyGeneratorBackupToken)return interaction.reply({content:"Configure KEYGEN_BACKUP_TOKEN no .env do bot com o mesmo BACKUP_TOKEN da API antes de publicar o painel.",ephemeral:true});
        const channel=interaction.options.getChannel("canal",true),durationValue=interaction.options.getInteger("tempo",true),durationUnit=interaction.options.getString("unidade",true),total=interaction.options.getInteger("quantidade",true),onePerPerson=interaction.options.getBoolean("um_por_pessoa",true),duration={value:durationValue,unit:durationUnit,label:`${durationValue} ${{minutes:"minuto(s)",hours:"hora(s)",days:"dia(s)"}[durationUnit]}`};
        await interaction.deferReply({ephemeral:true});
        try{
          const previous=botSettings.freeKeyPanels?.[interaction.guildId];if(previous?.channelId&&previous?.messageId){const oldChannel=await interaction.guild.channels.fetch(String(previous.channelId)).catch(()=>null),oldMessage=oldChannel?.isTextBased()?await oldChannel.messages.fetch(String(previous.messageId)).catch(()=>null):null;if(oldMessage)await oldMessage.edit({embeds:[new EmbedBuilder().setColor(0x747f8d).setTitle("🔑 Campanha de keys encerrada").setDescription("Uma nova publicação de resgate substituiu esta campanha.")],components:[]}).catch(()=>{});}
          const panel={channelId:channel.id,messageId:"",total,remaining:total,durationValue,durationUnit,onePerPerson,redeemedBy:{},createdAt:new Date().toISOString()};const message=await channel.send(freeKeyPanelPayload(panel));panel.messageId=message.id;botSettings.freeKeyPanels=botSettings.freeKeyPanels||{};botSettings.freeKeyPanels[interaction.guildId]=panel;saveBotSettings();const limitText=onePerPerson?"uma key por pessoa":"várias keys por pessoa, até esgotar a campanha";addOwnerLog(interaction,"Publicar painel de keys grátis",`#${channel.name} • ${total} keys • validade ${duration.label} • ${limitText} • todos os APKs`);return interaction.editReply(`✅ Painel publicado em ${channel}. Serão liberadas **${total} keys universais**, com validade de **${duration.label}** e limite de **${limitText}**. Cada resgate gera uma key personalizada para funcionar nos APKs cadastrados, sem descontar créditos da conta de revendedor.`);
        }catch(error){console.error("Falha ao publicar painel de keys grátis:",error.message);return interaction.editReply(`❌ Não consegui publicar o painel: ${error.message}`);}
      }
      if(interaction.commandName==="gerar-keys-automaticas"){
        if(!isOwner(interaction.user.id))return interaction.reply({content:"⛔ Somente o dono pode controlar a geração automática de keys.",ephemeral:true});
        if(!interaction.guild)return interaction.reply({content:"Use este comando dentro do servidor.",ephemeral:true});
        const guildId=String(interaction.guildId),action=interaction.options.getString("acao",true);botSettings.automaticKeyGeneration=botSettings.automaticKeyGeneration||{};let config=botSettings.automaticKeyGeneration[guildId];
        if(action==="status")return interaction.reply({content:config?.active?`🟢 Geração automática ativa em <#${config.channelId}>. Uma key é publicada imediatamente ao iniciar e depois a cada **25 segundos**. Validade: **${formatKeyDuration(Number(config.expiresInHours)||keyGeneratorDefaultExpiryHours)}**.`:config?.lastError?`⏸️ Geração automática pausada. Último erro: ${config.lastError}`:"⚪ Geração automática de keys está parada.",ephemeral:true});
        if(action==="stop"){stopAutomaticKeyGeneration(guildId);if(config){config.active=false;config.stoppedAt=new Date().toISOString();}saveBotSettings();addOwnerLog(interaction,"Parar geração automática de keys",config?.channelId?`Canal <#${config.channelId}>`:"Rotina parada");return interaction.reply({content:"⏹️ Geração automática de keys parada.",ephemeral:true});}
        const channel=interaction.options.getChannel("canal"),expiry=interaction.options.getInteger("validade_horas");if(!channel)return interaction.reply({content:"Escolha o canal de texto no campo **canal** para iniciar.",ephemeral:true});if(channel.type!==ChannelType.GuildText)return interaction.reply({content:"Escolha um canal de texto normal.",ephemeral:true});if(expiry!==null&&(!Number.isInteger(expiry)||expiry<1||expiry>87600))return interaction.reply({content:"A validade deve ser de 1 a 87600 horas.",ephemeral:true});
        await interaction.deferReply({ephemeral:true});
        config=botSettings.automaticKeyGeneration[guildId]={...(config||{}),channelId:channel.id,expiresInHours:expiry||Number(config?.expiresInHours)||keyGeneratorDefaultExpiryHours,active:true,intervalMs:25000};
        try{startAutomaticKeyGeneration(guildId);addOwnerLog(interaction,"Iniciar geração automática de keys",`#${channel.name} • a cada 25 segundos • validade ${formatKeyDuration(config.expiresInHours)}`);return interaction.editReply({content:`✅ Geração automática iniciada em ${channel}. Vou publicar uma key agora e depois outra a cada **25 segundos**. Validade: **${formatKeyDuration(config.expiresInHours)}**. Cada key consome 1 crédito da conta de revendedor. Use \`/gerar-keys-automaticas acao:Parar\` para interromper.`});}catch(error){config.active=false;config.lastError=error.message;saveBotSettings();return interaction.editReply({content:`❌ Não iniciei a rotina: ${error.message}`});}
      }
      if(interaction.commandName==="backup-loja"){
        if(!isOwner(interaction.user.id))return interaction.reply({content:"⛔ Somente o dono pode configurar o backup da loja.",ephemeral:true});
        const action=interaction.options.getString("acao",true),guilds=[...client.guilds.cache.values()].slice(0,25);if(!guilds.length)return interaction.reply({content:"O bot ainda não está conectado a nenhum servidor.",ephemeral:true});
        const row=new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`store-backup-guild:${action}`).setPlaceholder("Selecione o servidor Discord").addOptions(guilds.map(guild=>({label:String(guild.name||"Servidor").slice(0,100),value:guild.id,description:`ID ${guild.id}`}))));
        return interaction.reply({content:`🗄️ **Backup completo da loja**\nEscolha o servidor. Cada servidor mantém seu próprio canal e sua própria mensagem de backup.`,components:[row],ephemeral:true});
      }
      if(interaction.commandName==="backup-gerador"){
        if(!isOwner(interaction.user.id))return interaction.reply({content:"⛔ Somente o dono pode controlar o backup do gerador.",ephemeral:true});
        if(!interaction.guild)return interaction.reply({content:"Use este comando dentro do servidor.",ephemeral:true});
        if(!keyGeneratorBackupToken)return interaction.reply({content:"Configure KEYGEN_BACKUP_TOKEN no .env do bot e BACKUP_TOKEN nas variáveis da API. Use o mesmo segredo nos dois.",ephemeral:true});
        const action=interaction.options.getString("acao",true),channel=interaction.options.getChannel("canal");
        if(action==="configurar"){
          if(!channel)return interaction.reply({content:"Selecione o canal privado no campo canal.",ephemeral:true});
          const everyonePermission=channel.permissionsFor(interaction.guild.roles.everyone),ownerPermission=channel.permissionsFor(interaction.user.id);
          if(everyonePermission?.has(PermissionsBitField.Flags.ViewChannel))return interaction.reply({content:"Esse canal está visível para @everyone. O backup contém dados protegidos; escolha um canal privado.",ephemeral:true});
          if(!ownerPermission?.has(PermissionsBitField.Flags.ViewChannel)||!channel.permissionsFor(client.user.id)?.has(PermissionsBitField.Flags.SendMessages))return interaction.reply({content:"O dono precisa ver o canal e o bot precisa poder enviar mensagens e anexos nele.",ephemeral:true});
          await channel.setTopic("PHZINNN:KEYGEN-BACKUP:OWNER-ONLY").catch(()=>{});
          botSettings.keyGeneratorBackup={...(botSettings.keyGeneratorBackup||{}),guildId:interaction.guildId,channelId:channel.id,configuredAt:new Date().toISOString(),lastError:""};saveBotSettings();
          await interaction.deferReply({ephemeral:true});
          try{const result=await runKeyGeneratorBackup({restoreWhenEmpty:true});startKeyGeneratorBackup();const restoredText=result.restored?.restored?" Também restaurei a cópia de "+new Date(result.restored.createdAt).toLocaleString("pt-BR")+".":"";return interaction.editReply({content:"✅ Backup configurado em "+channel+". Vou salvar uma cópia a cada 10 segundos e restaurar automaticamente se a API iniciar com o banco vazio."+restoredText});}
          catch(error){return interaction.editReply({content:"❌ Configurei o canal, mas o primeiro backup falhou: "+error.message});}
        }
        if(action==="status"){
          try{const state=await keyGeneratorBackupRequest("/backup/status"),config=botSettings.keyGeneratorBackup||{};const channelText=config.channelId?"<#"+config.channelId+">":"não configurado";const savedText=config.lastBackupAt?new Date(config.lastBackupAt).toLocaleString("pt-BR"):"ainda não salvo";return interaction.reply({content:"🔐 Canal: "+channelText+"\nÚltimo backup: "+savedText+"\nBanco da API: "+(state.counts?.users||0)+" revendedor(es), "+(state.counts?.keys||0)+" key(s).\n"+(config.lastError?"Último erro: "+config.lastError:"Sem erro registrado."),ephemeral:true});}
          catch(error){return interaction.reply({content:"❌ Não consegui consultar o backup: "+error.message,ephemeral:true});}
        }
        if(action==="restaurar"){
          await interaction.deferReply({ephemeral:true});
          try{const backupChannel=await keyGeneratorBackupChannel();if(!backupChannel)return interaction.editReply({content:"❌ Configure primeiro o canal privado com /backup-gerador acao:Configurar canal."});const result=await restoreLatestKeyGeneratorBackup(backupChannel,true);if(!result.restored)return interaction.editReply({content:result.reason==="database-not-empty"?"⚠️ O banco ainda tem dados. Para não sobrescrever nada, a restauração só acontece quando o banco está vazio.":"❌ Não encontrei um arquivo de backup no canal configurado."});await runKeyGeneratorBackup({restoreWhenEmpty:false});return interaction.editReply({content:"✅ Dados restaurados do backup de "+new Date(result.createdAt).toLocaleString("pt-BR")+". Revendedores: "+(result.counts?.users||0)+"; keys: "+(result.counts?.keys||0)+". A validade de cada key continua usando sua data original."});}
          catch(error){return interaction.editReply({content:"❌ Não consegui restaurar o backup: "+error.message});}
        }
        if(action==="agora"){
          await interaction.deferReply({ephemeral:true});
          try{const result=await runKeyGeneratorBackup({restoreWhenEmpty:true});startKeyGeneratorBackup();const counts=Object.entries(result.backup.counts||{}).map(([name,count])=>name+": "+count).join(" • ");return interaction.editReply({content:"✅ Backup salvo em <#"+botSettings.keyGeneratorBackup.channelId+">. Registros: "+counts+"."+(result.restored?.restored?" Também restaurei a cópia anterior porque o banco estava vazio.":"")});}
          catch(error){return interaction.editReply({content:"❌ Não consegui salvar o backup: "+error.message});}
        }
      }
      if(interaction.commandName==="automarcacao"){
        if(!isOwner(interaction.user.id))return interaction.reply({content:"⛔ Somente o dono pode configurar a automarcação.",ephemeral:true});
        if(!interaction.guild)return interaction.reply({content:"Use este comando dentro do servidor.",ephemeral:true});
        return interaction.reply({...autoMarkPanel(interaction.guild),ephemeral:true});
      }
      if(interaction.commandName==="publicar-filas-org"){
        if(!isOwner(interaction.user.id))return interaction.reply({content:"⛔ Somente o dono pode publicar as filas da organização.",ephemeral:true});
        if(!interaction.guild)return interaction.reply({content:"Use este comando dentro do servidor.",ephemeral:true});
        if(serverProfile(interaction.guildId)?.type!=="organization")return interaction.reply({content:"Defina primeiro este servidor como **Organização** no Painel do Dono.",ephemeral:true});
        await interaction.deferReply({ephemeral:true});
        try{await publishOrgQueuePanel(interaction.guild);addOwnerLog(interaction,"Criar canais das filas de organização","3 categorias • 18 canais de 1x1 a 6x6");return interaction.editReply("✅ Criei/atualizei 3 categorias, cada uma com 6 canais: **📱 MOBILE** (mob-1x1 a mob-6x6), **🖥️ EMULADOR** (emu-1x1 a emu-6x6) e **🎮 MISTO** (misto-1x1 a misto-6x6). Cada canal aceita apostas de 1 a 100 moedas.");}
        catch(error){return interaction.editReply(`❌ Não consegui publicar as filas: ${error.message}`);}
      }
      if(interaction.commandName==="criar-verificacao-ticket"){
        if(!isOwner(interaction.user.id))return interaction.reply({content:"⛔ Somente o dono pode criar esses canais.",ephemeral:true});
        if(!interaction.guild)return interaction.reply({content:"Use este comando dentro do servidor.",ephemeral:true});
        if(serverProfile(interaction.guildId)?.type!=="organization")return interaction.reply({content:"Defina este servidor como **Organização** no Painel do Dono antes de usar este comando.",ephemeral:true});
        await interaction.deferReply({ephemeral:true});try{const created=await createVerificationAndTicketChannels(interaction.guild);addOwnerLog(interaction,"Criar canais de verificação e ticket",`#${created.verification.channelId} • #${created.ticket.channelId}`);return interaction.editReply(`✅ Pronto. Configurei somente o canal <#${created.verification.channelId}> e o canal <#${created.ticket.channelId}>. O primeiro contém o painel de verificação e o segundo contém o botão para abrir ticket.`);}catch(error){console.error("Falha ao criar canais de verificação/ticket:",error.message);return interaction.editReply(`❌ Não consegui criar os canais: ${error.message}`);}
      }
      if(interaction.commandName==="minhas-moedas"){
        if(!interaction.guild)return interaction.reply({content:"Use este comando dentro do servidor.",ephemeral:true});
        const state=orgGuildState(interaction.guildId),coins=Math.max(0,Number(state.wallets[interaction.user.id])||0),ranked=Object.entries(state.wallets).map(([id,value])=>({id,coins:Number(value)||0})).filter(x=>x.coins>0).sort((a,b)=>b.coins-a.coins),rank=ranked.findIndex(x=>x.id===interaction.user.id)+1;
        return interaction.reply({embeds:[new EmbedBuilder().setColor(0x5865f2).setTitle("🏆 Suas moedas de ranking").setDescription(`Saldo: **${coins}** moeda(s)${rank?`\nPosição: **${rank}º** de ${ranked.length}`:"\nAinda sem posição no ranking."}`).setFooter({text:"As moedas são separadas por servidor."})],ephemeral:true});
      }
      if(interaction.commandName==="meu-convite"){
        if(!interaction.guild)return interaction.reply({content:"Use este comando dentro do servidor.",ephemeral:true});if(serverProfile(interaction.guildId)?.type!=="organization")return interaction.reply({content:"Convites com moedas estão disponíveis nos servidores configurados como Organização.",ephemeral:true});
        try{const link=await personalInviteFor(interaction.member),count=inviteCountFor(interaction.guildId,interaction.user.id);return interaction.reply({content:`🔗 Seu convite pessoal: ${link}\n\nConvites registrados: **${count}**.`,ephemeral:true,allowedMentions:{parse:[]}});}catch(error){return interaction.reply({content:`❌ Não consegui criar seu convite: ${error.message}`,ephemeral:true});}
      }
      if(interaction.commandName==="ranking-org"){
        if(!interaction.guild)return interaction.reply({content:"Use este ranking dentro do servidor.",ephemeral:true});
        const state=orgGuildState(interaction.guildId);let channel=state.rankingPanel?.channelId?await interaction.guild.channels.fetch(String(state.rankingPanel.channelId)).catch(()=>null):null,message=channel?.isTextBased()&&state.rankingPanel?.messageId?await channel.messages.fetch(String(state.rankingPanel.messageId)).catch(()=>null):null;
        if(!message){channel=interaction.channel;if(!channel?.isTextBased())return interaction.reply({content:"Use este comando em um canal de texto para publicar o ranking.",ephemeral:true});message=await channel.send({embeds:[orgRankingEmbed(interaction.guildId)],allowedMentions:{parse:[]}});state.rankingPanel={channelId:channel.id,messageId:message.id};saveOrgQueueState();}
        else await message.edit({embeds:[orgRankingEmbed(interaction.guildId)],allowedMentions:{parse:[]}});
        return interaction.reply({content:`✅ Ranking publicado/atualizado em <#${channel.id}>. A mensagem acompanha automaticamente as mudanças de saldo.`,ephemeral:true});
      }
      if(interaction.commandName==="sala"){
        if(!interaction.guild)return interaction.reply({content:"Use este comando dentro do servidor.",ephemeral:true});
        if(!hasAdminRole(interaction.member))return interaction.reply({content:"⛔ Somente o dono ou um ADM pode publicar os dados da sala.",ephemeral:true});
        const roomId=String(interaction.options.getString("id_sala",true)||"").trim(),password=String(interaction.options.getString("senha",true)||"").trim();
        if(!roomId||!password)return interaction.reply({content:"Informe o ID e a senha da sala.",ephemeral:true});
        const safeRoomId=roomId.replace(/`/g,"ˋ"),safePassword=password.replace(/`/g,"ˋ");
        return interaction.reply({embeds:[new EmbedBuilder().setColor(0x5865f2).setTitle("🎮 Sala aberta").setDescription(`🆔 **ID da sala:** \`${safeRoomId}\`\n🔑 **Senha:** \`${safePassword}\``).setFooter({text:`Publicado por ${interaction.user.tag}`}).setTimestamp()],allowedMentions:{parse:[]}});
      }
      if(interaction.commandName==="moedas-ranking"){
        if(!isOwner(interaction.user.id))return interaction.reply({content:"⛔ Somente o dono pode administrar moedas.",ephemeral:true});
        if(!interaction.guild)return interaction.reply({content:"Use este comando dentro do servidor.",ephemeral:true});
        const member=interaction.options.getUser("membro",true),action=interaction.options.getString("acao",true),amount=interaction.options.getInteger("quantidade",true),state=orgGuildState(interaction.guildId),before=Math.max(0,Number(state.wallets[member.id])||0);
        state.wallets[member.id]=action==="add"?before+amount:Math.max(0,before-amount);saveOrgQueueState();await refreshOrgQueuePanel(interaction.guildId);
        const label=action==="add"?"pontos adicionados":"pontos retirados";addOwnerLog(interaction,"Administrar pontos de ranking",`${member.tag} • ${label} • ${amount} • saldo ${state.wallets[member.id]}`);
        return interaction.reply({content:`✅ ${label} para ${member}. Novo saldo: **${state.wallets[member.id]}** ponto(s) de ranking.`,ephemeral:true});
      }
      if(interaction.commandName==="publicar-card-download"){
        if(!isOwner(interaction.user.id))return interaction.reply({content:"⛔ Somente o dono pode publicar este card.",ephemeral:true});
        if(!interaction.guild)return interaction.reply({content:"Use este comando dentro do servidor.",ephemeral:true});
        const title=interaction.options.getString("titulo",true),body=interaction.options.getString("texto",true),buttonLabel=interaction.options.getString("botao",true),downloadUrl=String(interaction.options.getString("link_download")||"").trim(),downloadFile=interaction.options.getAttachment("arquivo_download"),imageUrl=String(interaction.options.getString("link_imagem")||"").trim(),imageFile=interaction.options.getAttachment("imagem");
        if(Boolean(downloadUrl)===Boolean(downloadFile))return interaction.reply({content:"Informe exatamente um: link_download ou arquivo_download.",ephemeral:true});
        if(Boolean(imageUrl)&&Boolean(imageFile))return interaction.reply({content:"Use link_imagem ou imagem, não os dois.",ephemeral:true});
        let safeDownload="";if(downloadUrl){try{const parsed=new URL(downloadUrl);if(!["https:","http:"].includes(parsed.protocol)||parsed.username||parsed.password)throw new Error();safeDownload=parsed.href;}catch{return interaction.reply({content:"O link de download precisa ser HTTP ou HTTPS válido.",ephemeral:true});}}
        if(imageUrl){try{const parsed=new URL(imageUrl);if(!["https:","http:"].includes(parsed.protocol)||parsed.username||parsed.password)throw new Error();}catch{return interaction.reply({content:"O link da imagem precisa ser HTTP ou HTTPS válido.",ephemeral:true});}}
        await interaction.deferReply({ephemeral:true});
        try{
          const channel=await ensurePublicDownloadChannel(interaction.guild);
          const embed=new EmbedBuilder().setColor(0x3155cc).setTitle(title).setDescription(body.split(/\r?\n/).map(line=>line.trim()?`• ${line.trim()}`:"").join("\n").slice(0,4000));
          const files=[];let bannerName="";
          if(imageFile){const response=await fetch(imageFile.url);if(!response.ok)throw new Error("Não consegui baixar a imagem enviada.");const buffer=Buffer.from(await response.arrayBuffer());if(buffer.length>8*1024*1024)throw new Error("A imagem deve ter até 8 MB.");bannerName=`banner-${Date.now()}-${path.basename(imageFile.name||"banner.png").replace(/[^\w.-]/g,"_")}`;files.push(new AttachmentBuilder(buffer,{name:bannerName}));embed.setImage(`attachment://${bannerName}`);}
          else if(imageUrl)embed.setImage(imageUrl);
          let fileName="";
          if(downloadFile){const response=await fetch(downloadFile.url);if(!response.ok)throw new Error("Não consegui baixar o arquivo enviado.");const buffer=Buffer.from(await response.arrayBuffer());if(!buffer.length||buffer.length>25*1024*1024)throw new Error("O arquivo deve ter até 25 MB.");fileName=downloadFile.name||"download.bin";files.push(new AttachmentBuilder(buffer,{name:fileName}));}
          const row=new ActionRowBuilder().addComponents(new ButtonBuilder().setLabel(buttonLabel).setStyle(ButtonStyle.Link).setURL(safeDownload||"https://discord.com"));
          const posted=await channel.send({embeds:[embed],components:[row],files});
          if(downloadFile){const file=posted.attachments.find(a=>a.name===fileName);if(!file)throw new Error("A publicação foi enviada, mas não encontrei o arquivo anexado para ligar ao botão.");await posted.edit({components:[new ActionRowBuilder().addComponents(new ButtonBuilder().setLabel(buttonLabel).setStyle(ButtonStyle.Link).setURL(file.url))]});}
          addOwnerLog(interaction,"Publicar card de download",`#${channel.name} • ${title} • botão ${buttonLabel}`);return interaction.editReply(`✅ Card **${title}** publicado em ${channel} com o botão **${buttonLabel}**.`);
        }catch(error){console.error("Falha ao publicar card de download:",error.message);return interaction.editReply(`❌ Não consegui publicar o card: ${error.message}`);}
      }
      if(interaction.commandName==="publicar-painel-divulgacao"){
        if(!hasAdminRole(interaction.member))return interaction.reply({content:"⛔ Somente o dono ou a equipe autorizada pode publicar esse painel.",ephemeral:true});
        const channel=interaction.options.getChannel("canal",true);await interaction.deferReply({ephemeral:true});
        try{const posted=await publishPromoterPublicPanel(interaction.guild,channel);addOwnerLog(interaction,"Publicar painel público de divulgação",`Canal #${channel.name} (${channel.id}); mensagem ${posted.id}`);return interaction.editReply(`✅ Painel público publicado ou atualizado em ${channel}. Só membros com cargo Streamer ou Divulgador conseguem abrir o painel individual.`);}
        catch(error){console.error("Falha ao publicar painel de divulgação:",error.message);return interaction.editReply("❌ Não consegui publicar. Confira se o bot pode ver o canal, enviar mensagens e incorporar links.");}
      }
      if(interaction.commandName==="ranking-divulgacao")return interaction.guild?interaction.reply(promoterRankingPayload(interaction.guild)):interaction.reply({content:"Use este ranking dentro do servidor.",ephemeral:true});
      if(interaction.commandName==="cargo-divulgacao"){
        if(!hasAdminRole(interaction.member))return interaction.reply({content:"⛔ Somente o dono ou a equipe autorizada pode gerenciar cargos de divulgação.",ephemeral:true});
        if(!interaction.guild)return interaction.reply({content:"Use este comando dentro do servidor.",ephemeral:true});
        const member=await interaction.guild.members.fetch(interaction.options.getUser("membro",true).id).catch(()=>null),type=interaction.options.getString("tipo",true),action=interaction.options.getString("acao",true);
        if(!member)return interaction.reply({content:"Não encontrei esse membro neste servidor.",ephemeral:true});
        const existingProfile=getPromoterProfile(interaction.guildId,member.id);if(existingProfile?.liveStartedAt)return interaction.reply({content:"Esse membro está com uma live marcada como ao vivo. Peça para encerrar a live antes de trocar ou remover o cargo.",ephemeral:true});
        try{const role=action==="add"?await getOrCreatePromoterRole(interaction.guild,type):findPromoterRole(interaction.guild,type);if(!role)return interaction.reply({content:"Esse cargo ainda não existe. Use a ação Liberar acesso para criá-lo e atribuí-lo.",ephemeral:true});if(action==="add"){const other=findPromoterRole(interaction.guild,type==="streamer"?"divulgador":"streamer");if(other&&member.roles.cache.has(other.id))await member.roles.remove(other,"Atualização do tipo de parceria");await member.roles.add(role,"Acesso ao painel de streamer/divulgador PHZINNN");if(type==="divulgador"){await ensurePromoterTierRoles(interaction.guild);const profile=getPromoterProfile(interaction.guildId,member.id);if(profile){profile.type=type;savePromoterState();await syncPromoterTierRole(interaction.guild,profile);}else{const bronzeId=promoterTierRoleIds[interaction.guildId]?.bronze;if(bronzeId&&!member.roles.cache.has(bronzeId))await member.roles.add(bronzeId,"Cargo inicial de divulgador");}}}else if(member.roles.cache.has(role.id)){await member.roles.remove(role,"Acesso ao painel de streamer/divulgador removido");if(type==="divulgador"){const tierIds=Object.values(promoterTierRoleIds[interaction.guildId]||{}).filter(id=>member.roles.cache.has(id));if(tierIds.length)await member.roles.remove(tierIds,"Acesso de divulgador removido");}}addOwnerLog(interaction,action==="add"?"Cargo de parceria concedido":"Cargo de parceria removido",`${role.name} → ${member.user.tag}`);return interaction.reply({content:action==="add"?`✅ ${role} liberado para ${member}. Agora a pessoa pode usar **/painel-divulgador** e completar o cadastro.`:`✅ O cargo ${role} foi removido de ${member}.`,ephemeral:true});}
        catch(error){console.error("Falha ao gerenciar cargo de divulgação:",error.message);return interaction.reply({content:"❌ Não consegui alterar o cargo. Confira se o bot tem **Gerenciar cargos** e se o cargo do bot está acima do cargo da parceria.",ephemeral:true});}
      }
      if(interaction.commandName==="painel-divulgador"){
        if(!interaction.guild)return interaction.reply({content:"Use este painel dentro do servidor.",ephemeral:true});
        const type=promoterTypeForMember(interaction.member);if(!type)return interaction.reply({content:"🔒 Este painel é exclusivo para Streamers e Divulgadores liberados pela equipe. Peça à equipe para usar **/cargo-divulgacao**.",ephemeral:true});
        const key=promoterProfileKey(interaction.guildId,interaction.user.id),profile=promoterState.profiles[key];
        if(!profile)return interaction.reply({content:`📝 Antes de acessar o painel, complete o cadastro obrigatório de ${type==="streamer"?"Streamer":"Divulgador"}.`,components:[new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`promoter-register:${type}`).setLabel("📝 Fazer cadastro").setStyle(ButtonStyle.Primary))],ephemeral:true});
        profile.type=type;profile.guildId=interaction.guildId;savePromoterState();return interaction.reply({...promoterPanelPayload(profile),ephemeral:true});
      }
      if (interaction.commandName === "status-produto") {
        const product=productById(interaction.options.getString("produto",true));
        if(!product)return interaction.reply({content:"Não encontrei esse produto. Escolha um nome da lista de sugestões.",ephemeral:true});
        const status=productServiceStatus(product),statusText=productServiceStatusLabel(product),store=storeById(product.storeId);
        const stockText=isAccountProduct(product)?`${availableStock(product)} conta(s) disponível(is)`:Number.isInteger(product.stock)?`${availableStock(product)} unidade(s) disponível(is)`:"🔥 Estoque ilimitado";
        const statusColor=({on:0x2ecc71,maintenance:0xe74c3c,off:0xe74c3c,testing:0xf1c40f})[status]||0x5865f2;
        const embed=new EmbedBuilder().setColor(statusColor).setTitle(`📦 ${product.name}`).setDescription(product.description||"Consulte abaixo o status atual deste produto.").addFields({name:"Status",value:statusText,inline:true},{name:"Preço",value:money(product.cents),inline:true},{name:"Estoque",value:stockText,inline:true},{name:"Loja",value:store?.name||"Loja não identificada",inline:true});
        if(status==="testing")embed.addFields({name:"Aviso",value:"🟡 Produto em teste; compras ficam bloqueadas até voltar para ON."});
        else if(status==="maintenance")embed.addFields({name:"Aviso",value:"🔴 Produto em manutenção; compras temporariamente bloqueadas."});
        return interaction.reply({embeds:[embed]});
      }
      if (interaction.commandName === "atualizar-bot") {
        if (!isOwner(interaction.user.id)) return interaction.reply({ content: "⛔ Somente o dono pode recarregar o bot.", ephemeral: true });
        return interaction.reply({ content: "🔄 Para reiniciar ou aplicar uma atualização, use o botão de redeploy no Skyhost.", ephemeral: true });
      }
      if (interaction.commandName === "anti-raid") {
        if (!isOwner(interaction.user.id)) return interaction.reply({ content: "⛔ Somente o dono pode controlar o anti-raid.", ephemeral: true });
        if (!interaction.guild) return interaction.reply({ content: "Use este comando dentro do servidor.", ephemeral: true });
        const guildId=String(interaction.guildId),action=interaction.options.getString("acao",true),current=antiRaidSettingsForGuild(guildId);
        if(action==="status")return interaction.reply({content:`🛡️ Anti-raid: **${current.enabled?"ATIVADO":"DESATIVADO"}**.\nProtege contra entrada em massa de membros (${current.joinThreshold} em ${current.windowSeconds}s). Bots adicionados são mantidos no servidor.`,ephemeral:true});
        const enabled=action==="ativar";botSettings.antiRaidByGuild=botSettings.antiRaidByGuild||{};botSettings.antiRaidByGuild[guildId]={...current,enabled,updatedAt:new Date().toISOString(),updatedBy:interaction.user.id};saveBotSettings();
        if(!enabled){antiRaidActiveUntil.delete(guildId);antiRaidJoinHistory.delete(guildId);}
        addOwnerLog(interaction,enabled?"Ativar anti-raid":"Desativar anti-raid",`Servidor ${interaction.guild.name} (${guildId}); bots adicionados serão mantidos.`);
        return interaction.reply({content:enabled?`🛡️ Anti-raid **ativado** em **${interaction.guild.name}**. Ele monitora entrada em massa de membros e aplica a configuração atual. Bots adicionados serão mantidos; ninguém será expulso ou banido por adicionar um bot.`:`🛡️ Anti-raid **desativado** em **${interaction.guild.name}**. A proteção contra entrada em massa de membros foi desligada. Bots adicionados continuam sendo mantidos.`,ephemeral:true});
      }
      if (interaction.commandName === "proibir-mensagens" || interaction.commandName === "liberar-mensagens") {
        if (!isOwner(interaction.user.id)) return interaction.reply({ content: "⛔ Somente o dono pode configurar o bloqueio de mensagens por cargo.", ephemeral: true });
        if (!interaction.guild) return interaction.reply({ content: "Use este comando dentro do servidor.", ephemeral: true });
        if (!canEditRoleChannelOverwrites(interaction.guild)) return interaction.reply({ content: "⛔ Dê ao bot a permissão **Gerenciar Cargos** no servidor. O Discord exige essa permissão para editar permissões dos canais.", ephemeral: true });
        const role = interaction.options.getRole("cargo", true);
        if (role.id === interaction.guild.id) return interaction.reply({ content: "Por segurança, não é permitido aplicar esse comando ao @everyone.", ephemeral: true });
        if (!roleIsBelowBot(interaction.guild, role)) return interaction.reply({ content: `⛔ Mova o cargo do bot para cima de **${role.name}** na lista de cargos e tente novamente. O cargo selecionado também não pode ser um cargo gerenciado por integração.`, ephemeral: true });
        const action = interaction.commandName === "proibir-mensagens" ? "block" : "allow";
        if (action === "block" && interaction.options.getString("modo") === "all-except-tickets") {
          const confirm = new ButtonBuilder().setCustomId(`role-message-all-confirm:${role.id}`).setLabel("🔒 Bloquear todos menos tickets").setStyle(ButtonStyle.Danger);
          const cancel = new ButtonBuilder().setCustomId("role-message-all-cancel").setLabel("Cancelar").setStyle(ButtonStyle.Secondary);
          return interaction.reply({ content: `⚠️ Isso vai impedir o cargo <@&${role.id}> de enviar mensagens em todos os canais de texto e anúncios deste servidor. Canais de ticket e carrinho do bot serão ignorados. Confirma?`, components: [new ActionRowBuilder().addComponents(confirm, cancel)], ephemeral: true });
        }
        return interaction.reply({ ...roleMessagePicker(interaction.guild, role, action), ephemeral: true });
      }
      if (interaction.commandName === "resetar-rendas") {
        if(!isOwner(interaction.user.id))return interaction.reply({content:"⛔ Somente o dono pode zerar os totais de renda.",ephemeral:true});
        v3Data.revenueResetAt=new Date().toISOString();saveV3();addOwnerLog(interaction,"Zerar totais de renda",`Contagem de renda e pedidos desde ${v3Data.revenueResetAt}; pedidos antigos preservados`);
        return interaction.reply({content:"✅ Totais de renda zerados a partir de agora. Pedidos e histórico continuam salvos; apenas os totais exibidos passam a contar deste momento.",ephemeral:true});
      }
      if (interaction.commandName === "produto-renda") {
        if(!isOwner(interaction.user.id))return interaction.reply({content:"⛔ Somente o dono pode alterar quais produtos entram nas rendas.",ephemeral:true});
        const action=interaction.options.getString("acao",true),excluded=new Set(v3Data.excludedRevenueProductIds||[]);
        const options=products.slice(0,25).map(product=>({label:String(product.name).slice(0,100),description:`Atualmente ${excluded.has(product.id)?"fora das rendas":"conta nas rendas"} • ${money(product.cents)}`.slice(0,100),value:product.id}));
        if(!options.length)return interaction.reply({content:"Não há produtos cadastrados.",ephemeral:true});
        return interaction.reply({content:`Escolha o produto para ${action==="exclude"?"excluir das":"incluir nas"} rendas. O histórico dos pedidos será preservado.`,components:[new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`finance-product-select:${action}`).setPlaceholder("Selecione um produto").addOptions(options))],ephemeral:true});
      }
      if (interaction.commandName === "retirar-produto") {
        if (!canClaimFreeProduct(interaction.user.id, interaction.guildId)) return interaction.reply({ content: "⛔ Você não está autorizado a retirar produtos sem pagamento. Peça ao dono para liberar seu acesso no Painel do Dono.", ephemeral: true });
        const claimable = products.filter(p => p.link || p.fileDelivery?.channelId && p.fileDelivery?.messageId);
        const options = claimable.slice(0, 25).map(p => ({ label: String(p.name).slice(0, 100), description: `Retirada gratuita • ${money(p.cents)}`.slice(0, 100), value: p.id }));
        if (!options.length) return interaction.reply({ content: "Não há produtos com link ou arquivo de entrega configurado.", ephemeral: true });
        return interaction.reply({ content: "🎁 **Retirar produto sem pagamento**\nEscolha o produto. O bot enviará o link ou arquivo somente para você e registrará a retirada nos logs do dono, sem criar cobrança.", components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId("free-product-claim-select").setPlaceholder("Escolha o produto para retirar").addOptions(options))], ephemeral: true });
      }
      if (interaction.commandName === "painel-usuario") {
        if(!isOwner(interaction.user.id))return interaction.reply({content:"⛔ Somente o dono pode publicar o painel do usuário.",ephemeral:true});
        if(!interaction.guild)return interaction.reply({content:"Use este comando dentro do servidor.",ephemeral:true});
        await interaction.deferReply({ephemeral:true});
        try{const channel=await ensureUserPanelChannel(interaction.guild);addOwnerLog(interaction,"Publicar painel do usuário",`Canal ${channel.id}`);return interaction.editReply(`✅ Painel do usuário publicado ou atualizado em ${channel}.`);}
        catch(error){console.error("Falha ao publicar painel do usuário:",error.message);return interaction.editReply("❌ Não consegui criar/publicar o painel. Confira se o bot tem **Gerenciar canais**, **Ver canal**, **Enviar mensagens** e **Incorporar links**.");}
      }
      if (interaction.commandName === "banner-boas-vindas") {
        if(!isOwner(interaction.user.id))return interaction.reply({content:"⛔ Somente o dono pode configurar o banner de boas-vindas.",ephemeral:true});
        const image=interaction.options.getAttachment("imagem",false),rawLink=String(interaction.options.getString("link",false)||"").trim(),remove=interaction.options.getBoolean("remover",false)===true;
        if(remove){if(image||rawLink)return interaction.reply({content:"Escolha remover ou enviar uma imagem/link, não os dois.",ephemeral:true});delete botSettings.welcomeBannerFile;saveBotSettings();addOwnerLog(interaction,"Remover banner de boas-vindas","Voltando ao banner padrão");return interaction.reply({content:"✅ Mídia personalizada removida. O bot voltou ao banner padrão de boas-vindas.",ephemeral:true});}
        if(Boolean(image)===Boolean(rawLink))return interaction.reply({content:"Envie uma imagem/GIF ou informe um link direto; para limpar, use remover=true.",ephemeral:true});
        if(image&&! ["image/png","image/jpeg","image/gif","image/webp"].includes(String(image.contentType||"").toLowerCase()))return interaction.reply({content:"Envie PNG, JPG, GIF ou WEBP.",ephemeral:true});
        await interaction.deferReply({ephemeral:true});
        try{
          let response,fileName;
          if(image){response=await fetch(image.url,{signal:AbortSignal.timeout(15000)});fileName=image.name||"welcome.png";}
          else{let parsed;try{parsed=new URL(rawLink);}catch{}if(!parsed||!["http:","https:"].includes(parsed.protocol)||parsed.username||parsed.password)return interaction.editReply("❌ Informe um link direto HTTP ou HTTPS válido.");response=await fetch(parsed.href,{signal:AbortSignal.timeout(15000)});const mime=String(response.headers.get("content-type")||"").split(";")[0].toLowerCase(),ext={"image/png":".png","image/jpeg":".jpg","image/gif":".gif","image/webp":".webp"}[mime];if(!ext)return interaction.editReply("❌ O link precisa abrir diretamente uma imagem PNG, JPG, GIF ou WEBP.");fileName=path.basename(decodeURIComponent(parsed.pathname))||`welcome${ext}`;if(!path.extname(fileName))fileName+=ext;}
          if(!response.ok)throw new Error(`O endereço respondeu ${response.status}.`);const buffer=Buffer.from(await response.arrayBuffer());const saved=persistWelcomeBanner(buffer,fileName);botSettings.welcomeBannerFile=saved;saveBotSettings();addOwnerLog(interaction,"Configurar banner de boas-vindas",`${saved}${image?" • arquivo enviado":" • link salvo localmente"}`);return interaction.editReply(`✅ Banner de boas-vindas salvo permanentemente (${saved}). Ele será enviado com a menção de cada pessoa que entrar.`);
        }catch(error){console.error("Falha ao salvar banner de boas-vindas:",error.message);return interaction.editReply(`❌ Não consegui salvar a mídia: ${error.message}`);}
      }
      if (interaction.commandName === "banner-loja") {
        if (!isOwner(interaction.user.id)) return interaction.reply({ content: "⛔ Somente o dono pode alterar banners.", ephemeral: true });
        const storeName = interaction.options.getString("loja", true).trim().toLocaleLowerCase("pt-BR");
        const store = stores.find(st => String(st.name).trim().toLocaleLowerCase("pt-BR") === storeName);
        if (!store) return interaction.reply({ content: "Não encontrei essa loja. Use exatamente o nome da loja mostrado no painel de banners.", ephemeral: true });
        const image = interaction.options.getAttachment("imagem", false),rawLink=String(interaction.options.getString("link",false)||"").trim();
        if(Boolean(image)===Boolean(rawLink))return interaction.reply({content:"Escolha apenas uma forma: envie uma imagem no campo imagem ou informe um link no campo link.",ephemeral:true});
        if(image&&! ["image/png","image/jpeg","image/gif","image/webp"].includes(String(image.contentType||"").toLowerCase()))return interaction.reply({ content: "O arquivo precisa ser uma imagem PNG, JPG, GIF ou WEBP.", ephemeral: true });
        let nextUrl=rawLink, nextUpload=null, nextBannerFile=null, nextBannerName="banner.png";
        if(image){
          const storageId=String(botSettings.fileStorageChannelId||process.env.FILE_STORAGE_CHANNEL_ID||"").trim();
          if(!storageId)return interaction.reply({content:"⚠️ Configure o canal privado de armazenamento de arquivos antes de enviar banners. Depois, envie a imagem novamente.",ephemeral:true});
          await interaction.deferReply({ephemeral:true});
          try{
            const storage=await client.channels.fetch(storageId);
            if(!storage?.isTextBased()||typeof storage.send!=="function")throw new Error("Canal de armazenamento inválido ou inacessível.");
            const response=await fetch(image.url);if(!response.ok)throw new Error(`Não consegui baixar a imagem enviada (${response.status}).`);
            const buffer=Buffer.from(await response.arrayBuffer());if(!buffer.length||buffer.length>8*1024*1024)throw new Error("A imagem precisa ter até 8 MB.");
            const fileName=String(image.name||"banner.png").replace(/[^\w.-]/g,"_").slice(0,100);
            nextBannerFile=persistStoreBanner(store,buffer,fileName);nextBannerName=fileName;
            const stored=await storage.send({content:`🖼️ Banner da loja **${store.name}**.`,files:[new AttachmentBuilder(buffer,{name:fileName})]});
            const savedAttachment=stored.attachments.first();if(!savedAttachment)throw new Error("O Discord não retornou o banner armazenado.");
            nextUrl=savedAttachment.url;nextUpload={channelId:storage.id,messageId:stored.id,fileName:savedAttachment.name||fileName};
          }catch(error){console.error("Falha ao armazenar banner da loja:",error);return interaction.editReply(`❌ Não consegui armazenar o banner: ${error.message}`);}
        }else{
          let parsed;try{parsed=new URL(rawLink);}catch{}
          if(!parsed||!["http:","https:"].includes(parsed.protocol)||parsed.username||parsed.password)return interaction.reply({content:"Informe um link direto HTTP ou HTTPS válido para a imagem.",ephemeral:true});
          await interaction.deferReply({ephemeral:true});
          try{
            const response=await fetch(parsed.href,{signal:AbortSignal.timeout(15000)});if(!response.ok)throw new Error(`O link respondeu ${response.status}.`);
            const mime=String(response.headers.get("content-type")||"").split(";")[0].toLowerCase();const extByMime={"image/png":".png","image/jpeg":".jpg","image/gif":".gif","image/webp":".webp"};
            if(!extByMime[mime])throw new Error("O link precisa apontar diretamente para uma imagem PNG, JPG, GIF ou WEBP.");
            const buffer=Buffer.from(await response.arrayBuffer());if(!buffer.length||buffer.length>8*1024*1024)throw new Error("A imagem precisa ter até 8 MB.");
            nextBannerName=path.basename(decodeURIComponent(parsed.pathname))||`banner${extByMime[mime]}`;if(!path.extname(nextBannerName))nextBannerName+=extByMime[mime];
            nextBannerFile=persistStoreBanner(store,buffer,nextBannerName);nextUrl=parsed.href;
          }catch(error){return interaction.editReply(`❌ Não consegui salvar a imagem do link: ${error.message}`);}
        }
        const previous=store.bannerUpload;store.bannerUrl=nextUrl;store.bannerFile=nextBannerFile; if(nextUpload)store.bannerUpload=nextUpload;else delete store.bannerUpload;
        saveStores();await refreshStorePanelsNow(interaction.guildId,store.id);
        if(previous?.channelId&&previous?.messageId){try{const oldChannel=await client.channels.fetch(String(previous.channelId));const oldMessage=await oldChannel.messages.fetch(String(previous.messageId));await oldMessage.delete();}catch(error){console.warn("Não consegui remover o banner anterior do armazenamento:",error.message);}}
        addOwnerLog(interaction, "Banner da loja atualizado", `${store.name}: ${image?.name||store.bannerUrl}`);
        const success=`✅ Banner atualizado em **${store.name}** usando ${image?"imagem enviada":"link direto"}.`;
        return interaction.editReply(success);
      }
      if (interaction.commandName === "produto-arquivo") {
        if (!hasRole(interaction.member, sellerRoleName) && !hasAdminRole(interaction.member) && !can(interaction.member, "manageStock")) return interaction.reply({content:"⛔ Sem permissão para vincular arquivos a produtos.",ephemeral:true});
        const productName = interaction.options.getString("produto", true).trim().toLocaleLowerCase("pt-BR");
        const product = products.find(p => String(p.name || "").trim().toLocaleLowerCase("pt-BR") === productName);
        if (!product) return interaction.reply({content:"Produto não encontrado. Informe o nome exato cadastrado na loja.",ephemeral:true});
        const upload = interaction.options.getAttachment("arquivo", true);
        const storageChannelId = String(botSettings.fileStorageChannelId || process.env.FILE_STORAGE_CHANNEL_ID || "").trim();
        if (!storageChannelId) return interaction.reply({content:"⚠️ Configure FILE_STORAGE_CHANNEL_ID no .env com o ID de um canal privado onde o bot possa enviar e ler arquivos.",ephemeral:true});
        if (upload.size > 25 * 1024 * 1024) return interaction.reply({content:"O arquivo ultrapassa o limite de 25 MB configurado para esta função.",ephemeral:true});
        await interaction.deferReply({ephemeral:true});
        try {
          const storageChannel = await client.channels.fetch(storageChannelId);
          if (!storageChannel?.isTextBased() || typeof storageChannel.send !== "function") throw new Error("Canal de armazenamento inválido ou inacessível.");
          const stored = await storageChannel.send({content:`📦 Arquivo de entrega do produto **${product.name}** • enviado por <@${interaction.user.id}>`,files:[upload.url]});
          const savedAttachment = stored.attachments.first();
          if (!savedAttachment) throw new Error("O Discord não retornou o arquivo armazenado.");
          product.fileDelivery = { channelId: storageChannel.id, messageId: stored.id, fileName: savedAttachment.name || upload.name, contentType: savedAttachment.contentType || upload.contentType || "application/octet-stream" };
          saveProducts();
          addOwnerLog(interaction, "Vincular arquivo ao produto", `${product.name} — ${upload.name}`);
          return interaction.editReply({content:`✅ Arquivo **${upload.name}** vinculado ao produto **${product.name}**. Ele será enviado por DM após a confirmação do pagamento. O produto continua aparecendo apenas uma vez na loja.`});
        } catch (error) {
          console.error("Falha ao armazenar arquivo do produto:", error);
          return interaction.editReply({content:"❌ Não consegui armazenar o arquivo. Confira se o canal privado existe e se o bot tem permissão para ver o canal, enviar mensagens e anexar arquivos."});
        }
      }
      if (interaction.commandName === "loja") {
        if (botSettings.maintenance) return interaction.reply({ content: "🔴 A loja está temporariamente em manutenção. Tente novamente mais tarde.", ephemeral: true });
        await interaction.reply({ ...storePanel() });
        const posted = await interaction.fetchReply().catch(() => null);
        if (posted) { rememberStorePanel(interaction.guildId, posted.channelId, posted.id); const channel = await interaction.guild.channels.fetch(posted.channelId).catch(() => null); await lockStoreChannel(channel); }
        return;
      }
      if (interaction.commandName === "suporte") {
        if (!hasRole(interaction.member, supportRoleName) && !hasRole(interaction.member, sellerRoleName)) return interaction.reply({ content: "Somente ADMs ou a equipe de suporte podem publicar o painel.", ephemeral: true });
        return interaction.reply({ ...supportPanel() });
      }
      if (interaction.commandName === "painel-produtos" || interaction.commandName === "painel-admin") {
        if (!isOwner(interaction.user.id) && !hasAdminRole(interaction.member) && !hasRole(interaction.member, sellerRoleName) && !can(interaction.member, "manageStock")) return interaction.reply({ content: `⛔ Este painel é exclusivo da equipe autorizada (${adminRoleName}).`, ephemeral: true });
        if (isOwner(interaction.user.id)) return interaction.reply({ ...adminPanel(), ephemeral: true });
        if (!adminPanelKey || adminPanelKey === "DEFINA_UMA_KEY_ADMIN_FORTE_AQUI") return interaction.reply({ content: "⚠️ A KEY administrativa não está configurada. Defina ADMIN_PANEL_KEY no arquivo .env e reinicie o bot.", ephemeral: true });
        const target = interaction.commandName === "painel-produtos" ? "products" : "admin";
        const modal = new ModalBuilder().setCustomId(`admin-panel-key-check:${target}`).setTitle("🔐 Acesso ao Painel ADM");
        const input = new TextInputBuilder().setCustomId("admin-panel-key").setLabel("Digite a KEY exclusiva da equipe ADM").setStyle(TextInputStyle.Short).setRequired(true).setMinLength(8).setMaxLength(100);
        modal.addComponents(new ActionRowBuilder().addComponents(input));
        return interaction.showModal(modal);
      }
      if (interaction.commandName === "publicar-paineis") {
        if (!isOwner(interaction.user.id)) return interaction.reply({content:"Somente o dono configurado pode publicar os painéis de acesso.",ephemeral:true});
        const adminChannel = interaction.options.getChannel("canal_adm");
        const ownerChannel = interaction.options.getChannel("canal_dono");
        if (!adminChannel?.isTextBased() || !ownerChannel?.isTextBased()) return interaction.reply({content:"Escolha dois canais de texto válidos.",ephemeral:true});
        await interaction.deferReply({ephemeral:true});
        try {
          const adminMessage = await adminChannel.send(accessPanelMessage("admin"));
          const ownerMessage = await ownerChannel.send(accessPanelMessage("owner"));
          botSettings.accessPanels = { adminChannelId: adminChannel.id, adminMessageId: adminMessage.id, ownerChannelId: ownerChannel.id, ownerMessageId: ownerMessage.id, updatedAt: new Date().toISOString() };
          saveJson(settingsFile, botSettings);
          return interaction.editReply({content:`✅ Painéis publicados!\n• ADM: ${adminChannel}\n• Dono: ${ownerChannel}\n\nA equipe continua usando a KEY do Painel ADM. O Painel do Dono abre apenas para o ID do dono configurado no bot.`});
        } catch (error) {
          return interaction.editReply({content:`Não consegui publicar os painéis. Confira se o bot pode ver os canais e enviar mensagens. Detalhe: ${String(error.message||error).slice(0,300)}`});
        }
      }
      if(interaction.commandName==="publicar-painel-vendedor"){
        if(!isOwner(interaction.user.id)&&!hasAdminRole(interaction.member))return interaction.reply({content:"⛔ Somente o dono ou um ADM pode publicar este painel.",ephemeral:true});
        const channel=interaction.options.getChannel("canal",true);if(!channel?.isTextBased())return interaction.reply({content:"Escolha um canal de texto válido.",ephemeral:true});
        const embed=new EmbedBuilder().setTitle("💳 Pagamento automático").setDescription("O cliente paga pelo Pix do Mercado Pago. O bot verifica a aprovação e entrega o pedido automaticamente. Não é necessário bater ponto ou assumir a compra.").setColor(0x57F287);
        try{await channel.send({embeds:[embed]});return interaction.reply({content:`✅ Aviso de pagamento automático publicado em ${channel}.`,ephemeral:true});}
        catch(error){console.error("Falha ao publicar aviso de pagamento:",error.message);return interaction.reply({content:"❌ Não consegui publicar o aviso.",ephemeral:true});}
      }
      if (interaction.commandName === "painel-dono") {
        if (!isOwner(interaction.user.id)) return interaction.reply({ content: "⛔ Este painel é exclusivo do dono configurado no OWNER_ID.", ephemeral: true });
        return interaction.reply({ ...ownerPanel(interaction.guildId), ephemeral: true });
      }
      if (interaction.commandName === "verificacao") {
        if (!interaction.memberPermissions?.has(PermissionsBitField.Flags.Administrator)) return interaction.reply({ content: "Somente administradores podem publicar o painel de verificação.", ephemeral: true });
        return interaction.reply({ ...verificationPanel() });
      }
      if (interaction.commandName === "bater-ponto" || interaction.commandName === "bater-saida") {
        if (!hasSellerPermission(interaction.member, "clockIn") || !hasSellerPermission(interaction.member, "receiveTickets")) return interaction.reply({ content: "Você precisa das permissões Bater ponto e Receber novos tickets.", ephemeral: true });
        const id = interaction.user.id; sellerState.online = sellerState.online || {}; sellerState.queue = sellerState.queue || [];
        if (interaction.commandName === "bater-ponto") {
          if (sellerState.online[id]) return interaction.reply({ content: `Você já está no ponto.\n\nFila atual:\n${sellerQueueText()}`, ephemeral: true });
          sellerState.online[id] = true; if (!sellerState.queue.includes(id)) sellerState.queue.push(id);
          sellerState.stats[id] = sellerState.stats[id] || { received:0, confirmed:0, refused:0, shifts:[] };
          sellerState.stats[id].shifts.push({ in:new Date().toISOString(), out:null }); saveSellerState();
          refreshOpenSaleTicketControls(interaction.guild).catch(error=>console.warn("Falha ao atualizar pedidos após mudança de ponto:",error.message));
          return interaction.reply({ content: `🟢 Ponto registrado! Você entrou na fila.\n\n${sellerQueueText()}\n\nO primeiro vendedor online recebe os novos pedidos. Tickets já atribuídos continuam com o responsável.`, ephemeral: true });
        }
        if (!sellerState.online[id]) return interaction.reply({ content: "Você não está com o ponto ativo.", ephemeral: true });
        sellerState.online[id] = false; const st=sellerState.stats[id]; if (st?.shifts?.length) { const last=st.shifts[st.shifts.length-1]; if (!last.out) last.out=new Date().toISOString(); }
        sellerState.queue = sellerState.queue.filter(x=>x!==id); saveSellerState();refreshOpenSaleTicketControls(interaction.guild).catch(error=>console.warn("Falha ao atualizar pedidos após mudança de ponto:",error.message));
        return interaction.reply({ content: `🔴 Saída registrada. Você não receberá novos tickets. Os tickets que já estão atribuídos a você continuam sob sua responsabilidade até serem resolvidos.\n\nFila atual:\n${sellerQueueText()}`, ephemeral: true });
      }
      if (interaction.commandName === "pix-vendedor") {
        if (!hasSellerPermission(interaction.member, "clockIn") && !hasAdminRole(interaction.member)) return interaction.reply({content:"Somente vendedores e ADMs autorizados podem cadastrar seus próprios dados Pix.",ephemeral:true});
        const current=sellerState.pix?.[interaction.user.id]||{};
        const modal=new ModalBuilder().setCustomId("seller-pix-settings").setTitle("💳 Meu Pix de vendedor");
        modal.addComponents(
          new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("pix-key").setLabel("Sua chave Pix (não é senha bancária)").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(120).setValue(String(current.key||""))),
          new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("pix-name").setLabel("Nome do recebedor").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(25).setValue(String(current.name||""))),
          new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("pix-city").setLabel("Cidade do recebedor").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(15).setValue(String(current.city||"")))
        ); return interaction.showModal(modal);
      }
      if (interaction.commandName === "configurar-canais-privados") {
        if (!isOwner(interaction.user.id)) return interaction.reply({content:"Somente o dono configurado pode definir canais privados.",ephemeral:true});
        if (!interaction.guild) return interaction.reply({content:"Use este comando dentro do servidor.",ephemeral:true});
        const roles = interaction.guild.roles.cache.filter(r => r.id !== interaction.guild.roles.everyone.id && !r.managed).sort((a,b)=>b.position-a.position).first(25);
        if (!roles.length) return interaction.reply({content:"Não encontrei cargos configuráveis neste servidor.",ephemeral:true});
        const options = roles.map(r=>({label:r.name.slice(0,100),value:r.id,description:`Cargo ${r.name}`.slice(0,100)}));
        privacyWizardSessions.set(`${interaction.guildId}:${interaction.user.id}`, {guildId:interaction.guildId, roleIds:[], channelIds:[]});
        return interaction.reply({content:"🔐 **Configurar canais privados**\n1. Selecione todos os cargos que poderão acessar os canais. Depois você escolherá os canais.",components:[new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId("privacy-wizard-roles").setPlaceholder("Selecione os cargos autorizados").setMinValues(1).setMaxValues(options.length).addOptions(options))],ephemeral:true});
      }
      if (interaction.commandName === "privatizar-servidor") {
        if (!isOwner(interaction.user.id)) return interaction.reply({ content: "Somente o dono configurado pode privatizar os canais.", ephemeral: true });
        if (!verificationSettings.channelId) return interaction.reply({content:"Configure primeiro o canal público em Painel do Dono → Privatizar canais.",ephemeral:true});
        await interaction.deferReply({ephemeral:true});
        const everyone=interaction.guild.roles.everyone; let changed=0;
        for (const ch of interaction.guild.channels.cache.values()) {
          if (ch.id===verificationSettings.channelId) { await ch.permissionOverwrites.edit(everyone,{ViewChannel:true,SendMessages:false,ReadMessageHistory:true}).catch(()=>{}); changed++; continue; }
          await ch.permissionOverwrites.edit(everyone,{ViewChannel:false}).catch(()=>{}); changed++;
          for (const [rid,allowed] of Object.entries(channelAccess)) if (Array.isArray(allowed) && allowed.includes(ch.id)) { const perms=roleAccess[rid]||{}; await ch.permissionOverwrites.edit(rid,{ViewChannel:true,SendMessages:!!(perms.replyTickets||perms.assumeTickets||perms.receiveTickets),ReadMessageHistory:true}).catch(()=>{}); }
        }
        return interaction.editReply({content:`🔒 ${changed} canais configurados como privados. O canal <#${verificationSettings.channelId}> permanece público para verificação. Confira manualmente as permissões de categorias e canais especiais.`});
      }
      if (interaction.commandName === "minhas-vendas") {
        if (!hasSellerPermission(interaction.member, "viewSales")) return interaction.reply({ content: "Você não tem permissão para consultar vendas.", ephemeral: true });
        const mine = Object.values(orders).filter(o => o && (
          o.assignedTo === interaction.user.id ||
          (Array.isArray(o.receivedBy) && o.receivedBy.includes(interaction.user.id)) ||
          o.confirmedBy === interaction.user.id || o.refusedBy === interaction.user.id
        ));
        const received = mine.filter(o => (Array.isArray(o.receivedBy) && o.receivedBy.includes(interaction.user.id)) || o.assignedTo === interaction.user.id || o.confirmedBy === interaction.user.id || o.refusedBy === interaction.user.id).length;
        const confirmed = mine.filter(o => o.confirmedBy === interaction.user.id).length;
        const refused = mine.filter(o => (Array.isArray(o.refusedByUsers) && o.refusedByUsers.includes(interaction.user.id)) || o.refusedBy === interaction.user.id).length;
        const pending = mine.filter(o => o.assignedTo === interaction.user.id && !o.confirmed && !o.cancelled && !o.refusedAt).length;
        const recent = mine.sort((a,b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0)).slice(0, 8)
          .map(o => `• \`${o.id || "pedido"}\` — ${o.confirmedBy === interaction.user.id ? "✅ Confirmada" : o.refusedBy === interaction.user.id ? "❌ Recusada" : o.assignedTo === interaction.user.id ? "🕒 Em atendimento" : "📥 Recebida"} — ${money(o.cents || 0)}`).join("\n") || "Nenhuma venda atribuída ainda.";
        const ownMetric=sellerMetrics()[interaction.user.id]||{sales:0,cents:0,commission:0,commissionPercent:Number(v3Data.sellerCommissionPercent?.[interaction.user.id]??v3Data.commissionPercent??0)};
        return interaction.reply({ embeds: [new EmbedBuilder().setTitle(`📊 Minhas vendas • ${interaction.user.username}`).setDescription(`**Total confirmado:** ${money(ownMetric.cents)}\n**Comissão:** ${ownMetric.commissionPercent}%\n**Comissão estimada:** ${money(ownMetric.commission)}`).setColor(0x5865f2)
          .addFields(
            { name: "📥 Recebidas", value: String(received), inline: true },
            { name: "✅ Confirmadas", value: String(confirmed), inline: true },
            { name: "❌ Recusadas", value: String(refused), inline: true },
            { name: "🕒 Pendentes comigo", value: String(pending), inline: true },
            { name: "Últimos pedidos", value: recent.slice(0, 1024) }
          )], ephemeral: true });
      }
      if (interaction.commandName === "fila-vendas") {
        if (!hasSellerPermission(interaction.member, "viewSales")) return interaction.reply({ content: "Você não tem permissão para consultar vendas.", ephemeral: true });
        const all = Object.entries(orders).map(([id,o]) => ({ id, ...o })).sort((a,b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
        const pending = all.filter(o => !o.confirmed && !o.cancelled && !o.refusedAt);
        const confirmed = all.filter(o => o.confirmed);
        const refused = all.filter(o => o.refusedAt);
        const render = arr => arr.slice(0, 8).map(o => `• \`${o.id}\` — <@${o.userId || "0"}> — ${productById(o.productId)?.name || "Produto removido"} — ${money(o.cents || 0)} — ${o.assignedTo ? `<@${o.assignedTo}>` : "Sem vendedor"}`).join("\n") || "Vazia";
        const embed = new EmbedBuilder().setTitle("🧾 Filas de vendas • PHZINNN").setColor(0x2878d0)
          .addFields(
            { name: "🧑‍💼 Vendedores online", value: sellerQueueText().slice(0, 1024) },
            { name: `🕒 Pendentes (${pending.length})`, value: render(pending).slice(0, 1024) },
            { name: `✅ Confirmadas (${confirmed.length})`, value: render(confirmed).slice(0, 1024) },
            { name: `❌ Recusadas (${refused.length})`, value: render(refused).slice(0, 1024) }
          ).setFooter({ text: "Exibe até 8 pedidos por fila. Dados salvos localmente em orders.json." });
        return interaction.reply({ embeds: [embed], ephemeral: true });
      }


      if (interaction.commandName === "carrinho") {
        const sub=interaction.options.getSubcommand(); const cart=cartFor(interaction.user.id);
        if(sub==="adicionar"){
           if(botSettings.maintenance)return interaction.reply({content:"A loja está em manutenção.",ephemeral:true});
          const name=interaction.options.getString("produto");const qty=interaction.options.getInteger("quantidade");
          const product=products.find(p=>String(p.name).toLowerCase()===String(name).toLowerCase());
          if(!product)return interaction.reply({content:"Não encontrei um produto com esse nome exato. Confira o catálogo /loja.",ephemeral:true});
          if(cart.some(item=>item.productId===product.id))return interaction.reply({content:`ℹ️ **${product.name}** já está no seu carrinho e não foi adicionado novamente. Abra o carrinho e selecione **📦 Alterar quantidade ou remover produto** para ajustar a quantidade.`,ephemeral:true});
          if(availableStock(product)<qty)return interaction.reply({content:`Estoque insuficiente. Disponível: ${availableStock(product)}.`,ephemeral:true});
          if(cart.length>=25)return interaction.reply({content:"O carrinho aceita até 25 produtos diferentes. Remova um produto antes de adicionar outro.",ephemeral:true});
          await interaction.deferReply({ephemeral:true});try{const result=await addProductToCartChannel(interaction.guild,interaction.user,product,qty);const components=result.firstItem?[new ActionRowBuilder().addComponents(new ButtonBuilder().setLabel("🛒 Ir para o carrinho").setStyle(ButtonStyle.Link).setURL(`https://discord.com/channels/${interaction.guildId}/${result.channel.id}`))]:[];return interaction.editReply({content:`✅ **${product.name} × ${qty}** foi adicionado ao seu carrinho.${components.length?` Abra aqui: ${result.channel}`:""}`,...(components.length?{components}:{})});}catch(error){return interaction.editReply({content:`Não consegui adicionar o produto: ${error.message}`});}
        }
        if(sub==="remover"){
          const name=interaction.options.getString("produto");const item=cart.find(i=>String(productById(i.productId)?.name||"").toLowerCase()===String(name).toLowerCase());
          if(!item)return interaction.reply({content:"Esse produto não está no carrinho.",ephemeral:true});
          v3Data.carts[interaction.user.id]=cart.filter(i=>i!==item);saveV3();const channel=cartChannelFor(interaction.guild,interaction.user.id);if(channel)await updateCartChannel(interaction.guild,interaction.user,channel);return interaction.reply({content:`🗑️ **${name}** removido do carrinho.`,ephemeral:true});
        }
        if(sub==="limpar"){v3Data.carts[interaction.user.id]=[];delete v3Data.cartCoupons[interaction.user.id];saveV3();const channel=cartChannelFor(interaction.guild,interaction.user.id);if(channel)await updateCartChannel(interaction.guild,interaction.user,channel);return interaction.reply({content:"🧹 Carrinho esvaziado.",ephemeral:true});}
        if(sub==="ver"){
          if(!cart.length)return interaction.reply({content:"Seu carrinho está vazio. Use /carrinho adicionar.",ephemeral:true});
          const lines=cart.map(i=>{const p=productById(i.productId);return `• **${p?.name||"Produto removido"}** × ${i.quantity} — ${money((p?.cents||0)*i.quantity)}`;}).join("\n");
          await interaction.deferReply({ephemeral:true});try{const channel=await ensureCartChannel(interaction.guild,interaction.user);await updateCartChannel(interaction.guild,interaction.user,channel);return interaction.editReply({content:`Seu carrinho está neste canal: ${channel}`,components:[new ActionRowBuilder().addComponents(new ButtonBuilder().setLabel("🛒 Ir para o carrinho").setStyle(ButtonStyle.Link).setURL(`https://discord.com/channels/${interaction.guildId}/${channel.id}`))]});}catch(error){return interaction.editReply({embeds:[new EmbedBuilder().setTitle("🛒 Seu carrinho • PHZINNN").setDescription(`${lines}\n\n**Total: ${money(cartTotal(cart))}**`).setColor(0x2878d0)]});}
        }
        if(sub==="finalizar"){
          if(!cart.length)return interaction.reply({content:"Seu carrinho está vazio.",ephemeral:true});
          if(botSettings.maintenance)return interaction.reply({content:"A loja está em manutenção.",ephemeral:true});
          return checkoutWithSavedEmail(interaction,"cart");
        }
      }
      if (interaction.commandName === "vip" || interaction.commandName === "meunivel") {
        const profile=v3Data.loyalty[interaction.user.id]||{purchasePoints:0,spentCents:0,orders:0};
        const points=Math.max(0,Number(profile.purchasePoints ?? profile.orders ?? 0));
        const current=loyaltyTierInfo(points);
        const loyaltyDiscount=loyaltyDiscountInfo(interaction.user.id,interaction.guildId);
        const configuredLoyalty=loyaltySettingsForGuild(interaction.guildId);
        const next=LOYALTY_TIERS.find(t=>t.points>points);
        const progress=next?`\n**Próximo nível:** ${next.emoji} ${next.name} — faltam **${next.points-points}** compra(s).`:"\n🏆 Você alcançou o nível máximo!";
        const goals=LOYALTY_TIERS.map(t=>`${t.emoji} **${t.name}** — ${t.points} compra(s) — ${Number(configuredLoyalty.discounts[t.key]||0)}%`).join("\n");
        return interaction.reply({embeds:[new EmbedBuilder().setTitle("🏆 Nível de cliente • PHZINNN").setDescription(`**Nível atual:** ${current ? `${current.emoji} ${current.name}` : "Ainda não possui nível"}\n**Pontos de compra:** ${points}\n**Compras confirmadas:** ${profile.orders||0}\n**Total gasto:** ${money(profile.spentCents||0)}\n**Seu desconto:** ${loyaltyDiscount.percent}%${progress}\n\n**Metas e descontos**\n${goals}\n\nCada compra confirmada vale 1 ponto.`).setColor(0x8b65d6)],ephemeral:true});
      }
      if (interaction.commandName === "configurar-niveis") {
        if (!isOwner(interaction.user.id)) return interaction.reply({content:"⛔ Somente o dono configurado pode definir os cargos de fidelidade.",ephemeral:true});
        v3Data.loyaltyRolesByGuild=v3Data.loyaltyRolesByGuild||{};v3Data.loyaltyDiscountsByGuild=v3Data.loyaltyDiscountsByGuild||{};const guildRoleMap=v3Data.loyaltyRolesByGuild[interaction.guildId]=v3Data.loyaltyRolesByGuild[interaction.guildId]||{},guildDiscountMap=v3Data.loyaltyDiscountsByGuild[interaction.guildId]=v3Data.loyaltyDiscountsByGuild[interaction.guildId]||{};
        const configured=[];
        for (const tier of LOYALTY_TIERS) {
          const role=interaction.options.getRole(tier.key);
          const discount=interaction.options.getNumber(`desconto-${tier.key}`);
          if (role) guildRoleMap[tier.key]=role.id;
          if (discount!==null) { if(!Number.isFinite(discount)||discount<0||discount>90)return interaction.reply({content:"Cada desconto deve ficar entre 0% e 90%.",ephemeral:true});guildDiscountMap[tier.key]=discount; }
          if(role||discount!==null){const current=loyaltySettingsForGuild(interaction.guildId);configured.push(`${tier.emoji} ${tier.name}: ${current.roles[tier.key]?`<@&${current.roles[tier.key]}>`:"cargo não configurado"} • ${Number(current.discounts[tier.key]||0)}%`);}
        }
        if (!configured.length){const current=loyaltySettingsForGuild(interaction.guildId);return interaction.reply({content:`🏆 **Níveis de clientes em ${interaction.guild.name}**\n${LOYALTY_TIERS.map(t=>`${t.emoji} ${t.name}: ${current.roles[t.key]?`<@&${current.roles[t.key]}>`:"cargo não configurado"} — ${t.points} compra(s) — ${Number(current.discounts[t.key]||0)}%`).join("\n")}\n\nUse /configurar-niveis para escolher cargo e desconto de cada nível. Cada compra confirmada vale 1 ponto.`,ephemeral:true});}
        saveV3();
        addOwnerLog(interaction,"Configurar níveis de clientes",configured.join("; "));
        // Sincroniza os cargos dos clientes antigos que já possuem compras registradas.
        for (const [userId, profile] of Object.entries(v3Data.loyalty)) {
          profile.purchasePoints = Math.max(0, Number(profile.purchasePoints ?? profile.orders ?? 0));
          if (profile.purchasePoints > 0) await applyLoyaltyRole(interaction.guildId, userId, profile);
        }
        saveV3();
        return interaction.reply({content:`✅ Cargos e descontos de fidelidade salvos e sincronizados!\n${configured.join("\n")}\n\nCada compra confirmada vale 1 ponto.`,ephemeral:true});
      }
      if (interaction.commandName === "ranking-vendedores") {
        if(!hasSellerPermission(interaction.member,"viewSales"))return interaction.reply({content:"Você não tem permissão para consultar o ranking.",ephemeral:true});
        const metrics=sellerMetrics();const top=Object.entries(metrics).sort((a,b)=>b[1].cents-a[1].cents).slice(0,10);
        const rows=top.map(([id,m],i)=>{const reviews=v3Data.reviews.filter(r=>r.sellerId===id);const avg=reviews.length?(reviews.reduce((n,r)=>n+r.rating,0)/reviews.length).toFixed(1):"sem nota";const goal=v3Data.goals[id]?.targetCents;const progress=goal?` — meta ${Math.min(100,Math.floor(m.cents/goal*100))}%`:"";return `${i+1}. <@${id}> — ${m.sales} venda(s) — ${money(m.cents)} — comissão estimada ${money(m.commission)} — ⭐ ${avg}${progress}`;});
        return interaction.reply({embeds:[new EmbedBuilder().setTitle("🏆 Ranking de vendedores").setDescription(rows.join("\n")||"Ainda não há vendas confirmadas.").setFooter({text:`Comissão padrão: ${v3Data.commissionPercent}% • valores estimados`}).setColor(0xe0a52b)],ephemeral:true});
      }
      if (interaction.commandName === "configurar-feedback") {
        if (!isOwner(interaction.user.id)) return interaction.reply({ content: "⛔ Somente o dono pode configurar o canal de feedback.", ephemeral: true });
        const channel = interaction.options.getChannel("canal", true);
        botSettings.feedbackChannelIds = botSettings.feedbackChannelIds || {};
        botSettings.feedbackChannelIds[interaction.guildId] = channel.id;
        saveJson(settingsFile, botSettings);
        return interaction.reply({ content: `✅ Canal de feedback configurado: ${channel}. As avaliações de compras e atendimentos encerrados serão publicadas lá.`, ephemeral: true });
      }
      if (interaction.commandName === "avaliar-compra") {
        const orderId=interaction.options.getString("pedido");const rating=interaction.options.getInteger("nota");const comment=interaction.options.getString("comentario")||"";const order=orders[orderId];
        if(!order||order.userId!==interaction.user.id||!order.confirmed)return interaction.reply({content:"Só é possível avaliar um pedido seu que já foi confirmado.",ephemeral:true});
        if(v3Data.reviews.some(r=>r.orderId===orderId))return interaction.reply({content:"Esse pedido já recebeu uma avaliação.",ephemeral:true});
        const review={reviewId:`purchase-${orderId}`,orderId,userId:interaction.user.id,guildId:order.guildId||interaction.guildId,type:"compra",sellerId:order.sellerId||order.assignedTo||null,rating,comment:comment.slice(0,500),createdAt:new Date().toISOString()};
        v3Data.reviews.unshift(review);v3Data.reviews=v3Data.reviews.slice(0,2000);saveV3();
        const posted=await publishReview(review);
        return interaction.reply({content:`⭐ Obrigado pela avaliação de ${rating}/5!${posted?" Seu feedback foi publicado no canal #feedback.":" A avaliação foi salva, mas o canal #feedback ainda não está configurado ou não está acessível."}`,ephemeral:true});
      }
      if (interaction.commandName === "relatorio-avancado") {
        if(!isOwner(interaction.user.id)&&!hasSellerPermission(interaction.member,"viewSales"))return interaction.reply({content:"Você não tem permissão para gerar relatórios.",ephemeral:true});
        const all=Object.values(orders);const confirmed=financeRevenueOrders(all);const revenue=confirmed.reduce((n,o)=>n+orderRevenueCents(o),0);const pending=ordersSinceRevenueReset(all).filter(o=>o&&!o.confirmed&&!o.cancelled&&!o.refusedAt).length;const average=confirmed.length?Math.round(revenue/confirmed.length):0;const reviewAvg=v3Data.reviews.length?v3Data.reviews.reduce((n,r)=>n+r.rating,0)/v3Data.reviews.length:0;const metrics=sellerMetrics();const top=Object.entries(metrics).sort((a,b)=>b[1].cents-a[1].cents).slice(0,5).map(([id,m])=>`<@${id}>: ${money(m.cents)}`).join("\n")||"Sem vendas";
        const resetAt=Date.parse(v3Data.revenueResetAt||"")||0;const expenses=(v3Data.expenses||[]).filter(e=>!resetAt||(Date.parse(e.createdAt||"")||0)>resetAt).reduce((n,e)=>n+Number(e.cents||0),0);const netEstimate=revenue-expenses;
        const embed=new EmbedBuilder().setTitle("📊 Relatório avançado • PHZINNN").addFields({name:"Pedidos desde o reset",value:String(ordersSinceRevenueReset(all).length),inline:true},{name:"Confirmados",value:String(confirmed.length),inline:true},{name:"Pendentes",value:String(pending),inline:true},{name:"Faturamento registrado",value:money(revenue),inline:true},{name:"Despesas registradas",value:money(expenses),inline:true},{name:"Resultado estimado",value:money(netEstimate),inline:true},{name:"Ticket médio",value:money(average),inline:true},{name:"Avaliação média",value:reviewAvg?`${reviewAvg.toFixed(2)}/5 (${v3Data.reviews.length})`:"Sem avaliações",inline:true},{name:"Top vendedores",value:top.slice(0,1024)}).setColor(0x2878d0);
        const file=new AttachmentBuilder(Buffer.from("\uFEFF"+createCsvReport(),"utf8"),{name:"phzinn-relatorio-vendas.csv"});return interaction.reply({embeds:[embed],files:[file],ephemeral:true});
      }
      if (interaction.commandName === "configurar-comissao") {
        if(!isOwner(interaction.user.id))return interaction.reply({content:"Somente o dono pode alterar a comissão.",ephemeral:true});
        v3Data.commissionPercent=interaction.options.getNumber("percentual");saveV3();return interaction.reply({content:`✅ Comissão padrão definida em **${v3Data.commissionPercent}%**. Os valores exibidos são estimativas calculadas sobre pedidos confirmados.`,ephemeral:true});
      }
      if (interaction.commandName === "comissao-adm") {
        if(!isOwner(interaction.user.id)) return interaction.reply({content:"Somente o dono pode configurar comissões individuais.",ephemeral:true});
        const adm=interaction.options.getUser("adm"); const pct=interaction.options.getNumber("percentual");
        v3Data.sellerCommissionPercent=v3Data.sellerCommissionPercent||{}; v3Data.sellerCommissionPercent[adm.id]=pct; saveV3();
        const metric=sellerMetrics()[adm.id]; const amount=metric?Math.floor(metric.cents*pct/100):0;
        auditAction(interaction.user.id,"comissao-adm",`${adm.id}: ${pct}%`,interaction.guild);
        return interaction.reply({content:`✅ Comissão de <@${adm.id}> definida em **${pct}%**. ${metric?`Com as vendas confirmadas atuais (${money(metric.cents)}), a comissão estimada é **${money(amount)}**.`:"A comissão será calculada nas próximas vendas confirmadas."}`,ephemeral:true});
      }
      if (interaction.commandName === "produto-concorrente") {
        if(!isOwner(interaction.user.id)) return interaction.reply({content:"Somente o dono pode cadastrar dados de concorrentes.",ephemeral:true});
        const store=interaction.options.getString("loja").trim().slice(0,80); const name=interaction.options.getString("produto").trim().slice(0,100); const price=Math.round(interaction.options.getNumber("preco")*100); const link=interaction.options.getString("link")||"";
        v3Data.competitorProducts=v3Data.competitorProducts||[]; v3Data.competitorProducts.unshift({id:crypto.randomUUID(),store,name,normalized:name.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g,"").replace(/[^a-z0-9]+/g," ").trim(),cents:price,link,updatedAt:new Date().toISOString()}); v3Data.competitorProducts=v3Data.competitorProducts.slice(0,1000); saveV3();
        auditAction(interaction.user.id,"produto-concorrente",`${store}: ${name} ${price}`,interaction.guild);
        return interaction.reply({content:`✅ Produto **${name}** da loja **${store}** registrado por ${money(price)}. A comparação usará os dados cadastrados; atualize-os quando o concorrente mudar o catálogo.`,ephemeral:true});
      }
      if (interaction.commandName === "comparar-lojas") {
        if(!isOwner(interaction.user.id)) return interaction.reply({content:"Somente o dono pode consultar a comparação de lojas.",ephemeral:true});
        const competitors=v3Data.competitorProducts||[]; if(!competitors.length) return interaction.reply({content:"Ainda não há produtos concorrentes cadastrados. Use /produto-concorrente para registrar loja, produto e preço.",ephemeral:true});
        const normalize=x=>String(x||"").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g,"").replace(/[^a-z0-9]+/g," ").trim();
        const own=products.map(p=>({name:p.name,cents:Number(p.cents||0),normalized:normalize(p.name)}));
        const rows=competitors.slice(0,25).map(c=>{const exact=own.find(p=>p.normalized===c.normalized);const match=exact||own.find(p=>p.normalized.includes(c.normalized)||c.normalized.includes(p.normalized));return match?`• **${c.name}** (${c.store}): concorrente ${money(c.cents)} | sua loja ${money(match.cents)} | ${c.cents<match.cents?`sua loja está ${money(match.cents-c.cents)} mais cara`:`sua loja está ${money(c.cents-match.cents)} mais barata ou igual`}`:`• **${c.name}** (${c.store}): ${money(c.cents)} — produto não encontrado no seu catálogo; oportunidade para avaliar.`;});
        return interaction.reply({embeds:[new EmbedBuilder().setTitle("🔎 Comparação de lojas • PHZINNN").setDescription(rows.join("\n").slice(0,4000)).setFooter({text:"Comparação baseada nos produtos e preços cadastrados manualmente. Confira se os itens são equivalentes."}).setColor(0x2878d0)],ephemeral:true});
      }
      if (interaction.commandName === "definir-meta") {
        if(!isOwner(interaction.user.id))return interaction.reply({content:"Somente o dono pode definir metas.",ephemeral:true});
        const user=interaction.options.getUser("vendedor");const target=interaction.options.getInteger("valor")*100;v3Data.goals[user.id]={targetCents:target,updatedAt:new Date().toISOString()};saveV3();return interaction.reply({content:`🎯 Meta de ${money(target)} definida para <@${user.id}>.`,ephemeral:true});
      }
      if (interaction.commandName === "notificacoes") {
        const enabled=interaction.options.getBoolean("ativadas");v3Data.notifications[interaction.user.id]=enabled;saveV3();return interaction.reply({content:enabled?"🔔 Notificações privadas ativadas.":"🔕 Notificações privadas desativadas.",ephemeral:true});
      }
      if (interaction.commandName === "backup-produtos") {
        if (!isOwner(interaction.user.id)) return interaction.reply({ content: "⛔ Somente o dono pode exportar o catálogo.", ephemeral: true });
        const payload = { format: "phzinnn-products", version: 1, createdAt: new Date().toISOString(), products, stores };
        const attachment = new AttachmentBuilder(Buffer.from(JSON.stringify(payload, null, 2), "utf8"), { name: `backup-produtos-${Date.now()}.json` });
        addOwnerLog(interaction, "Exportar produtos", `${products.length} produto(s); ${stores.length} loja(s)`);
        return interaction.reply({ content: "Baixe e guarde este JSON antes de trocar os arquivos do bot. Depois da atualização, use /restaurar-produtos com esse arquivo.", files: [attachment], ephemeral: true });
      }
      if (interaction.commandName === "restaurar-produtos") {
        if (!isOwner(interaction.user.id)) return interaction.reply({ content: "⛔ Somente o dono pode importar o catálogo.", ephemeral: true });
        const attachment = interaction.options.getAttachment("arquivo", true);
        if (attachment.size > 8 * 1024 * 1024) return interaction.reply({ content: "O backup precisa ter no máximo 8 MB.", ephemeral: true });
        await interaction.deferReply({ ephemeral: true });
        try {
          const response = await fetch(attachment.url, { signal: AbortSignal.timeout(15000) });
          if (!response.ok) throw new Error("Não consegui baixar o anexo do Discord.");
          const data = await response.json();
          if (data?.format !== "phzinnn-products" || data?.version !== 1 || !Array.isArray(data.products) || !data.products.length) throw new Error("Este arquivo não é um backup válido criado por /backup-produtos.");
          const importedIds = new Set();
          const importedProducts = data.products.map((p, index) => {
            if (!p || typeof p.id !== "string" || !p.id || typeof p.name !== "string" || !p.name.trim() || !Number.isSafeInteger(p.cents) || p.cents < 1) throw new Error(`Produto inválido na posição ${index + 1}.`);
            if (importedIds.has(p.id)) throw new Error(`O backup contém ID duplicado para o produto ${p.name}.`);
            importedIds.add(p.id);
            if (p.stock !== undefined && p.stock !== null && (!Number.isSafeInteger(p.stock) || p.stock < 0)) throw new Error(`Estoque inválido no produto ${p.name}.`);
            return { ...p, name: p.name.slice(0, 80), category: String(p.category || "Geral").slice(0, 50), storeId: String(p.storeId || "principal") };
          });
          const importedStores = Array.isArray(data.stores) ? data.stores : [];
          for (const [index, store] of importedStores.entries()) if (!store || typeof store.id !== "string" || !store.id || typeof store.name !== "string" || !store.name.trim()) throw new Error(`Loja inválida na posição ${index + 1}.`);
          const mergedStores = [...stores];
          const storeIds = new Set(mergedStores.map(store => store.id));
          for (const store of importedStores) if (!storeIds.has(store.id)) { mergedStores.push({ ...store, name: store.name.slice(0, 80) }); storeIds.add(store.id); }
          if (!storeIds.has("principal")) mergedStores.unshift({ id: "principal", name: "Loja Principal", active: true, bannerUrl: "" });
          const validStoreIds = new Set(mergedStores.map(store => store.id));
          const currentIds = new Set(products.map(product => product.id));
          const toAdd = importedProducts.filter(product => !currentIds.has(product.id)).map(product => validStoreIds.has(product.storeId) ? product : { ...product, storeId: "principal" });
          products = [...products, ...toAdd];
          stores = mergedStores;
          saveProducts();
          saveStores();
          addOwnerLog(interaction, "Restaurar produtos", `${toAdd.length} produto(s) importado(s); ${importedProducts.length - toAdd.length} já existente(s)`);
          return interaction.editReply(`✅ Backup importado. Adicionei ${toAdd.length} produto(s) e ${mergedStores.length} loja(s) estão disponíveis. Produtos com ID já existente foram mantidos sem duplicação.`);
        } catch (error) {
          console.error("Falha ao restaurar produtos:", error);
          return interaction.editReply(`❌ Não restaurei nada: ${error.message}`);
        }
      }
      if (interaction.commandName === "painel-web") {
        if(!isOwner(interaction.user.id))return interaction.reply({content:"Somente o dono pode iniciar o painel web.",ephemeral:true});
        try{startDashboard();const publicDashboard=String(process.env.DASHBOARD_PUBLIC||"").trim().toLowerCase()==="true",publicUrl=String(process.env.DASHBOARD_PUBLIC_URL||"").trim().replace(/\/+$/g,"");if(publicDashboard)return interaction.reply({content:`🌐 Painel administrativo publicado no Skyhost.${publicUrl?`\nAbrir: ${publicUrl}`:" Abra a URL pública do serviço Web no painel Skyhost."}\nAcesso protegido pela senha DASHBOARD_PASSWORD.`,ephemeral:true});const port=Number(process.env.PORT||process.env.DASHBOARD_PORT||8787);return interaction.reply({content:`🌐 Painel administrativo (somente neste PC): http://127.0.0.1:${port}\nO painel não fica disponível para outras pessoas pela internet ou rede local.`,ephemeral:true});}catch(e){return interaction.reply({content:`Não foi possível iniciar o painel: ${e.message}`,ephemeral:true});}
      }
      if(interaction.commandName==="painel-online"){
        if(!isOwner(interaction.user.id))return interaction.reply({content:"Somente o dono pode publicar o painel de keys.",ephemeral:true});
        let panelUrl;try{panelUrl=new URL(keyGeneratorPanelUrl);if(panelUrl.protocol!=="https:")throw new Error("HTTPS obrigatório");}catch{return interaction.reply({content:"O endereço do painel não está configurado. Defina KEYGEN_PANEL_URL nas variáveis do bot.",ephemeral:true});}
        return interaction.reply({content:"🔑 **Painel de keys online**\nEntre com seu usuário e sua key. Na tela de login, marque **Salvar usuário e KEY** se quiser que o navegador lembre os dados neste dispositivo.",components:[new ActionRowBuilder().addComponents(new ButtonBuilder().setLabel("🔐 Abrir painel de keys").setStyle(ButtonStyle.Link).setURL(panelUrl.toString()))],allowedMentions:{parse:[]}});
      }


      if (interaction.commandName === "favoritos") {
        const sub=interaction.options.getSubcommand();
        v3Data.favorites[interaction.user.id]=Array.isArray(v3Data.favorites[interaction.user.id])?v3Data.favorites[interaction.user.id]:[];
        const list=v3Data.favorites[interaction.user.id];
        if(sub==="adicionar"||sub==="remover"){
          const name=interaction.options.getString("produto");const product=products.find(p=>String(p.name).toLowerCase()===name.toLowerCase());
          if(!product)return interaction.reply({content:"Produto não encontrado.",ephemeral:true});
          if(sub==="adicionar"){if(!list.includes(product.id))list.push(product.id);saveV3();return interaction.reply({content:`⭐ **${product.name}** adicionado aos favoritos.`,ephemeral:true});}
          v3Data.favorites[interaction.user.id]=list.filter(id=>id!==product.id);saveV3();return interaction.reply({content:`🗑️ **${product.name}** removido dos favoritos.`,ephemeral:true});
        }
        const names=list.map(id=>productById(id)?.name).filter(Boolean);
        return interaction.reply({content:names.length?`⭐ **Seus favoritos**\n${names.map(n=>`• ${n}`).join("\n")}`:"Você ainda não salvou favoritos.",ephemeral:true});
      }
      if (interaction.commandName === "indicar") {
        const friend=interaction.options.getUser("amigo");
        if(friend.bot||friend.id===interaction.user.id)return interaction.reply({content:"Não é permitido indicar a si mesmo ou bots.",ephemeral:true});
        if(v3Data.referrals[friend.id])return interaction.reply({content:"Essa pessoa já foi indicada anteriormente.",ephemeral:true});
        v3Data.referrals[friend.id]=interaction.user.id;saveV3();auditAction(interaction.user.id,"Indicação registrada",`${interaction.user.id} indicou ${friend.id}`,interaction.guild);
        return interaction.reply({content:`🤝 Indicação registrada. Quando <@${friend.id}> concluir a primeira compra confirmada, você receberá 50 pontos.`,ephemeral:true});
      }
      if (interaction.commandName === "minhas-metas") {
        const target=v3Data.goals[interaction.user.id];if(!target)return interaction.reply({content:"Você ainda não tem uma meta definida pela administração.",ephemeral:true});
        const metric=sellerMetrics()[interaction.user.id]||{cents:0,sales:0};const pct=Math.min(100,metric.cents/target.targetCents*100);
        return interaction.reply({content:`🎯 **Sua meta**\nMeta: ${money(target.targetCents)}\nVendas confirmadas: ${money(metric.cents)}\nProgresso: ${pct.toFixed(1)}%\nPedidos: ${metric.sales}`,ephemeral:true});
      }
      if (interaction.commandName === "previsao-estoque") {
        if(!isOwner(interaction.user.id))return interaction.reply({content:"Somente o dono pode consultar a previsão de estoque.",ephemeral:true});
        const cutoff=Date.now()-30*86400000;const sold={};
        for(const o of Object.values(orders)){if(!o?.confirmed||new Date(o.confirmedAt||o.createdAt||0).getTime()<cutoff)continue;const items=Array.isArray(o.items)?o.items:[{productId:o.productId,quantity:1}];for(const it of items)sold[it.productId]=(sold[it.productId]||0)+Number(it.quantity||1);}
        const rows=products.filter(p=>Number.isInteger(p.stock)).map(p=>{const qty=sold[p.id]||0;const daily=qty/30;const days=daily>0?Math.floor(p.stock/daily):null;return `• **${p.name}** — ${p.stock} em estoque; ${qty} vendido(s) em 30 dias; ${days===null?"sem histórico":`estimativa de ${days} dia(s)`}`;});
        return interaction.reply({content:`📦 **Previsão estimada (30 dias)**\n${rows.join("\n").slice(0,1800)||"Nenhum produto com estoque controlado."}`,ephemeral:true});
      }
      if (interaction.commandName === "registrar-despesa") {
        if(!isOwner(interaction.user.id))return interaction.reply({content:"Somente o dono pode registrar despesas.",ephemeral:true});
        const cents=interaction.options.getInteger("centavos");const description=interaction.options.getString("descricao");
        v3Data.expenses.unshift({cents,description,createdAt:new Date().toISOString(),createdBy:interaction.user.id});v3Data.expenses=v3Data.expenses.slice(0,1000);saveV3();auditAction(interaction.user.id,"Despesa registrada",`${description} — ${money(cents)}`,interaction.guild);
        return interaction.reply({content:`✅ Despesa registrada: **${description}** — ${money(cents)}.`,ephemeral:true});
      }
      if (interaction.commandName === "auditoria") {
        if(!isOwner(interaction.user.id))return interaction.reply({content:"Somente o dono pode consultar a auditoria.",ephemeral:true});
        const rows=ownerLogs.slice(0,15).map(x=>`• <t:${Math.floor(new Date(x.at).getTime()/1000)}:R> — **${x.action}** — ${String(x.details||"").slice(0,90)} — <@${x.userId}>`);
        return interaction.reply({content:`📋 **Auditoria recente**\n${rows.join("\n")||"Nenhuma ação registrada."}`.slice(0,1900),ephemeral:true});
      }
      if (interaction.commandName === "apagar-dm-pedido") {
        if (!hasAdminRole(interaction.member) && !hasSellerPermission(interaction.member, "confirmPayments")) return interaction.reply({ content: "⛔ Somente um ADM autorizado pode apagar a mensagem de entrega.", ephemeral: true });
        const orderId = interaction.options.getString("pedido", true).trim();
        const order = orders[orderId];
        if (!order) return interaction.reply({ content: "Não encontrei esse pedido. Confira o código do pedido.", ephemeral: true });
        if (!/^\d{17,20}$/.test(String(order.userId || ""))) return interaction.reply({ content: "Esse pedido não está vinculado a uma conta Discord para entrega por DM.", ephemeral: true });
        if (order.deliveryDmDeletedAt) return interaction.reply({ content: "A mensagem de DM deste pedido já foi apagada.", ephemeral: true });
        await interaction.deferReply({ ephemeral: true });
        try {
          const buyer = await client.users.fetch(String(order.userId));
          const dm = await buyer.createDM();
          let deliveryMessage = null;
          if (order.deliveryDmChannelId === dm.id && order.deliveryDmMessageId) deliveryMessage = await dm.messages.fetch(String(order.deliveryDmMessageId)).catch(() => null);
          if (!deliveryMessage) {
            const recent = await dm.messages.fetch({ limit: 100 }).catch(() => null);
            deliveryMessage = recent?.find(message => message.author?.id === client.user.id && String(message.content || "").includes(orderId)) || null;
          }
          if (!deliveryMessage || deliveryMessage.author?.id !== client.user.id) return interaction.editReply({ content: "Não encontrei uma mensagem de entrega do bot na DM deste pedido." });
          await deliveryMessage.delete();
          order.deliveryDmDeletedAt = new Date().toISOString();
          order.deliveryDmDeletedBy = interaction.user.id;
          saveJson(ordersFile, orders);
          addOwnerLog(interaction, "Apagar DM de entrega", `Pedido ${orderId}; mensagem removida da DM de <@${order.userId}>.`);
          return interaction.editReply({ content: `✅ A mensagem enviada pelo bot na DM do cliente do pedido **${orderId}** foi apagada.` });
        } catch (error) {
          console.error(`Não consegui apagar a DM do pedido ${orderId}:`, error.message);
          return interaction.editReply({ content: "Não consegui apagar essa mensagem. Confira se a DM ainda existe e tente novamente." });
        }
      }
      if (interaction.commandName === "status-bot") {
        if(!isOwner(interaction.user.id))return interaction.reply({content:"Somente o dono pode consultar o status do bot.",ephemeral:true});
        const guild = interaction.guild;
        const statusEmbed = guild ? botStatusEmbed(guild) : null;
        if (statusEmbed) statusEmbed.addFields({ name: "🗄️ Último backup", value: v3Data.lastBackupAt ? `<t:${Math.floor(new Date(v3Data.lastBackupAt).getTime()/1000)}:R>` : "Ainda não realizado", inline: true });
        return interaction.reply({embeds:statusEmbed?[statusEmbed]:[],content:guild?undefined:`🟢 Bot online • 🏓 ${client.ws.ping} ms • ⏱️ ${Math.floor((client.uptime||0)/60000)} min • 🏠 ${client.guilds.cache.size} servidor(es) • 🛍️ ${products.length} produto(s) • 🧾 ${Object.keys(orders).length} pedido(s)`,ephemeral:true});
      }
      if (interaction.commandName === "enquete") {
        if (!hasAdminRole(interaction.member) && !isOwner(interaction.user.id)) return interaction.reply({ content: "⛔ Somente a equipe autorizada pode publicar enquetes.", ephemeral: true });
        const channel = interaction.options.getChannel("canal") || interaction.channel;
        if (!channel?.isTextBased() || typeof channel.send !== "function") return interaction.reply({ content: "Escolha um canal de texto para publicar a enquete.", ephemeral: true });
        const question = interaction.options.getString("pergunta", true).trim();
        if (!question) return interaction.reply({ content: "Escreva a pergunta da enquete.", ephemeral: true });
        await interaction.deferReply({ ephemeral: true });
        const pollId = crypto.randomUUID().replace(/-/g, "").slice(0, 16);
        const poll = { id: pollId, guildId: interaction.guildId, channelId: channel.id, question, createdBy: interaction.user.id, createdByName: interaction.member?.displayName || interaction.user.globalName || interaction.user.username, support: [], oppose: [], createdAt: new Date().toISOString() };
        try {
          const posted = await channel.send(pollMessagePayload(poll));
          poll.messageId = posted.id;
          polls[pollId] = poll;
          savePolls();
          return interaction.editReply({ content: `✅ Enquete publicada em <#${channel.id}>. Cada pessoa pode votar em uma opção e trocar o voto depois.` });
        } catch (error) {
          console.error("Falha ao publicar enquete:", error.message);
          return interaction.editReply({ content: "❌ Não consegui publicar a enquete. Confira se o bot pode ver o canal e enviar mensagens, embeds e usar botões." });
        }
      }
      if (interaction.commandName === "criar-canais-logs") {
        if (!isOwner(interaction.user.id)) return interaction.reply({ content: "Somente o dono pode criar e configurar os canais de logs.", ephemeral: true });
        if (!interaction.guild) return interaction.reply({ content: "Use este comando dentro do servidor.", ephemeral: true });
        await interaction.deferReply({ ephemeral: true });
        const guild = interaction.guild;
        let category = guild.channels.cache.find(c => c.type === ChannelType.GuildCategory && c.name.toLowerCase() === "📋・logs");
        if (!category) category = await guild.channels.create({ name: "📋・LOGS", type: ChannelType.GuildCategory });
        const definitions = [
          ["sales", "📦・logs-vendas"], ["tickets", "🎫・logs-tickets"],
          ["admin", "🛡️・logs-admin"], ["members", "👥・logs-membros"],
          ["server", "⚙️・logs-servidor"]
        ];
        const overwrite = [
          { id: guild.roles.everyone.id, deny: [PermissionsBitField.Flags.ViewChannel] },
          { id: client.user.id, allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.SendMessages, PermissionsBitField.Flags.EmbedLinks, PermissionsBitField.Flags.ReadMessageHistory, PermissionsBitField.Flags.ManageChannels] }
        ];
        if (ownerId && guild.members.cache.has(ownerId)) overwrite.push({ id: ownerId, allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.SendMessages, PermissionsBitField.Flags.ReadMessageHistory] });
        const connected = {};
        for (const [key, name] of definitions) {
          let channel = guild.channels.cache.find(c => c.type === ChannelType.GuildText && c.parentId === category.id && c.name === name);
          if (!channel) channel = await guild.channels.create({ name, type: ChannelType.GuildText, parent: category.id, permissionOverwrites: overwrite });
          connected[key] = channel.id;
        }
        botSettings.logChannels = botSettings.logChannels || {};
        botSettings.logChannels[guild.id] = connected;
        botSettings.purchaseLogChannelId = connected.sales;
        saveBotSettings();
        const list = definitions.map(([key, name]) => `• ${name} → <#${connected[key]}>`).join("\n");
        await sendGuildLog(guild, "admin", "📋 Sistema de logs ativado", `Configurado por <@${interaction.user.id}>. Os canais foram conectados automaticamente.` , 0x57F287);
        return interaction.editReply(`✅ **Sistema de logs criado e conectado!**\nCategoria: **${category.name}**\n${list}\n\nOs canais ficam privados para a equipe com permissão de administrador e para o dono. O bot precisa de Gerenciar Canais, Ver Canal, Enviar Mensagens e Incorporar Links.`);
      }
      if (interaction.commandName === "configurar-canais") {
        if (!isOwner(interaction.user.id)) return interaction.reply({ content: "⛔ Somente o dono pode configurar os canais automaticamente.", ephemeral: true });
        if (!interaction.guild) return interaction.reply({ content: "Use este comando dentro do servidor.", ephemeral: true });
        const botMember = await interaction.guild.members.fetchMe();
        if (!botMember.permissions.has(PermissionsBitField.Flags.ManageChannels)) return interaction.reply({ content: "O bot precisa da permissão **Gerenciar canais** para fazer a configuração automática.", ephemeral: true });
        await interaction.deferReply({ ephemeral: true });
        try {
          const setup = await setupStoreChannels(interaction.guild);
          const publics = Object.values(setup.publicChannels).map(channel => `• ${channel}`).join("\n");
          const logs = Object.entries(setup.logChannels).map(([type, id]) => `• ${type}: <#${id}>`).join("\n");
          addOwnerLog(interaction, "Configurar canais automaticamente", `Servidor ${interaction.guild.name}; canais públicos, tickets, arquivos e logs conectados`);
          return interaction.editReply(`✅ **Canais criados e conectados**\n\n**Loja e atendimento**\n${publics}\n\n**Logs privados**\n${logs}\n\nO bot também publicou os painéis da loja e do suporte, conectou boas-vindas, notificações, avaliações, tickets e armazenamento de arquivos. Para criar menos canais, use /criar-canais-logs.`);
        } catch (error) {
          console.error("Falha ao configurar canais automaticamente:", error);
          return interaction.editReply(`❌ Não consegui terminar a configuração: ${error.message}. Confira se o bot tem Gerenciar Canais, Ver Canal, Enviar Mensagens e Incorporar Links.`);
        }
      }
      if (interaction.commandName === "canal-notificacoes") {
        if(!isOwner(interaction.user.id))return interaction.reply({content:"Somente o dono pode configurar a central.",ephemeral:true});
        const channel=interaction.options.getChannel("canal");botSettings.notificationChannelId=channel.id;botSettings.disabledChannelIds=(botSettings.disabledChannelIds||[]).filter(id=>String(id)!==channel.id);saveJson(settingsFile,botSettings);return interaction.reply({content:`🔔 Central de notificações configurada em ${channel}.`,ephemeral:true});
      }
      if (interaction.commandName === "prazo-pedidos") {
        if(!isOwner(interaction.user.id))return interaction.reply({content:"Somente o dono pode alterar o prazo.",ephemeral:true});
        v3Data.orderExpiryHours=interaction.options.getInteger("horas");saveV3();return interaction.reply({content:`⌛ Pedidos não confirmados expirarão após **${v3Data.orderExpiryHours} hora(s)**. A reserva de estoque será liberada.`,ephemeral:true});
      }
      if (interaction.commandName === "meus-pedidos") {
        const mine=Object.values(orders).filter(o=>o?.userId===interaction.user.id).sort((a,b)=>new Date(b.createdAt||0)-new Date(a.createdAt||0)).slice(0,10);
        const lines=mine.map(o=>{const names=Array.isArray(o.items)?o.items.map(i=>`${productById(i.productId)?.name||i.productId} × ${i.quantity}`).join(", "):(productById(o.productId)?.name||"Produto");return `• \`${o.id}\` — ${o.confirmed?"✅ Confirmado":o.cancelled?"⌛ Expirado/cancelado":o.refusedAt?"❌ Recusado":"🕒 Pendente"} — ${money(o.cents||0)} — ${names}`;});
        return interaction.reply({embeds:[new EmbedBuilder().setTitle("🧾 Meus pedidos • PHZINNN").setDescription(lines.join("\n")||"Você ainda não fez pedidos.").setColor(0x2878d0)],ephemeral:true});
      }

    }

    if(interaction.isStringSelectMenu()&&interaction.customId==="org-queue-mode"){
      if(!interaction.guild)return interaction.reply({content:"Use esta fila dentro do servidor.",ephemeral:true});
      if(serverProfile(interaction.guildId)?.type!=="organization")return interaction.reply({content:"Estas filas estão disponíveis em servidores configurados como Organização.",ephemeral:true});
      const mode=String(interaction.values[0]||"");if(!/^([1-6])x\1-(?:mobile|emulador|misto)$/.test(mode))return interaction.reply({content:"Modo de fila inválido.",ephemeral:true});
      const state=orgGuildState(interaction.guildId);state.selections[interaction.user.id]={mode,at:Date.now()};saveOrgQueueState();return interaction.reply({content:`✅ Modo escolhido: **${orgQueueModeLabel(mode)}**. Agora clique em **Entrar na fila** e informe a aposta de 1 a 100 moedas.`,ephemeral:true});
    }
    if(interaction.isButton()&&interaction.customId.startsWith("org-queue-join:")){
      if(!interaction.guild)return interaction.reply({content:"Use esta fila dentro do servidor.",ephemeral:true});
      await interaction.deferReply({ephemeral:true});
      const [,mode,stakeRaw,variant]=interaction.customId.split(":"),state=orgGuildState(interaction.guildId),coins=Number(stakeRaw),panel=state.panels?.[mode];
      if(!panel||String(panel.channelId)!==String(interaction.channelId)||!state.stakeValues.includes(coins))return interaction.editReply("Esta opção de fila está desatualizada. Peça ao dono para publicar as filas novamente.");
      if(state.waiting.some(queue=>queue.players.map(String).includes(interaction.user.id))||state.matches.some(match=>["awaiting-confirmation","awaiting-win","awaiting-result"].includes(match.status)&&match.players?.map(String).includes(interaction.user.id)))return interaction.editReply("Você já está em uma fila ou partida ativa. Aguarde ela terminar antes de entrar em outra.");
      const balance=Math.max(0,Number(state.wallets[interaction.user.id])||0),available=balance-reservedOrgCoins(state,interaction.user.id);if(available<coins){const components=balance===0?[new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId("org-promo-open-ticket").setLabel("🎥 Abrir ticket de divulgação (+5 pontos)").setStyle(ButtonStyle.Primary))]:[];return interaction.editReply({content:`Saldo insuficiente de pontos de ranking. Você tem **${balance}** ponto(s), com **${Math.max(0,available)}** livres; a fila requer **${coins}**.${balance===0?" Envie um vídeo divulgando o servidor no ticket para receber 5 pontos automaticamente.":""}`,components});}
      const teamSize=Number(mode[0]);let queue=state.waiting.find(item=>item.mode===mode&&Number(item.coins)===coins&&String(item.variant||"")===variant);
      if(!queue){queue={id:`q-${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`,mode,channelId:interaction.channelId,teamSize,coins,variant,players:[],stakeDeducted:false,stakePaidPlayers:[],createdAt:Date.now()};state.waiting.push(queue);}
      else if(queue.stakeDeducted!==false){queue.stakePaidPlayers=[...queue.players];queue.stakeDeducted=false;}
      queue.players.push(interaction.user.id);let match=null;
      if(queue.players.length>=teamSize*2){const players=[...queue.players].slice(0,teamSize*2).sort(()=>Math.random()-0.5),teamA=players.slice(0,teamSize),teamB=players.slice(teamSize);match={id:`om-${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`,mode,teamSize,coins,variant,pot:coins*teamSize*2,players,teamA,teamB,prepaidPlayers:[...(queue.stakePaidPlayers||[])],stakeDeducted:queue.stakeDeducted===false?false:true,confirmedBy:[],status:"awaiting-confirmation",createdAt:new Date().toISOString()};state.matches.unshift(match);state.matches=state.matches.slice(0,500);state.waiting=state.waiting.filter(item=>item.id!==queue.id);}
        saveOrgQueueState();await updateClickedOrgQueueCard(interaction,mode,coins).catch(error=>console.warn(`Não consegui atualizar o card após entrada na fila ${mode} • ${coins}:`,error.message));await refreshOrgQueuePanel(interaction.guildId,mode,coins);
       if(match){let matchChannel=null;try{matchChannel=await createOrgMatchChannel(interaction.guild,match,interaction.channel);match.channelId=matchChannel.id;match.channelName=matchChannel.name;const posted=await matchChannel.send({embeds:[orgMatchEmbed(match,interaction.guild)],components:orgMatchConfirmComponents(match),allowedMentions:{parse:[]}});match.resultChannelId=posted.channelId;match.resultMessageId=posted.id;saveOrgQueueState();}catch(error){if(matchChannel)await matchChannel.delete("Falha ao publicar partida da fila").catch(()=>{});const returned=match.stakeDeducted===false?(match.prepaidPlayers||[]):match.players;if(match.stakeDeducted!==false||returned.length)for(const id of returned)state.wallets[id]=(Number(state.wallets[id])||0)+coins;match.status="cancelled";match.completedAt=new Date().toISOString();saveOrgQueueState();await refreshOrgQueuePanel(interaction.guildId,mode,coins);console.error("Não consegui criar o canal da partida:",error.message);return interaction.editReply("❌ Não consegui criar o canal da partida. Os pontos já descontados foram devolvidos; tente novamente ou avise a equipe.");}
         return interaction.editReply(`✅ Fila concluída. Criei o canal privado <#${matchChannel.id}> para os jogadores que escolheram **${orgQueueVariantLabel(variant,mode)}**. As duas pessoas foram retiradas da fila pública.`);}
       return interaction.editReply(`✅ Você entrou em **${orgQueueModeLabel(mode)} • ${orgQueueVariantLabel(variant,mode)}**. Seus **${coins} pontos** ficam reservados até o resultado ser confirmado. Saldo atual: **${balance}**.`);
    }
    if(interaction.isButton()&&interaction.customId==="org-rank-me"){
      if(!interaction.guild)return interaction.reply({content:"Use este painel dentro do servidor.",ephemeral:true});const state=orgGuildState(interaction.guildId),coins=Math.max(0,Number(state.wallets[interaction.user.id])||0),ranked=Object.entries(state.wallets).map(([id,value])=>({id,coins:Number(value)||0})).filter(item=>item.coins>0).sort((a,b)=>b.coins-a.coins),position=ranked.findIndex(item=>item.id===interaction.user.id)+1;
      return interaction.reply({embeds:[new EmbedBuilder().setColor(0x5865f2).setTitle("🪙 Seu ranking na Organização").setDescription(`Saldo: **${coins}** moeda(s)${position?`\nPosição: **${position}º** de ${ranked.length}`:"\nAinda sem posição no ranking."}`).setFooter({text:"O ranking usa o saldo atual de moedas."})],ephemeral:true});
    }
    if(interaction.isButton()&&interaction.customId==="org-promo-open-ticket"){
      if(!interaction.guild)return interaction.reply({content:"Use este botão dentro do servidor.",ephemeral:true});
      if(serverProfile(interaction.guildId)?.type!=="organization")return interaction.reply({content:"Este ticket está disponível nos servidores de Organização.",ephemeral:true});
      const state=orgGuildState(interaction.guildId),balance=Math.max(0,Number(state.wallets[interaction.user.id])||0);if(balance>0)return interaction.reply({content:`Você ainda tem **${balance}** ponto(s). O ticket de divulgação libera pontos quando seu saldo estiver zerado.`,ephemeral:true});
      await interaction.deferReply({ephemeral:true});
      try{const config=await ensureOrganizationPromotionChannels(interaction.guild),existing=interaction.guild.channels.cache.find(channel=>channel.type===ChannelType.GuildText&&channel.topic===`ORG:PROMO:${interaction.user.id}`);if(existing)return interaction.editReply(`Você já tem um ticket de divulgação aberto: ${existing}`);const everyone=interaction.guild.roles.everyone,staff=interaction.guild.roles.cache.filter(role=>[adminRoleName,supportRoleName].includes(role.name)&&role.id!==everyone.id),overwrites=[{id:everyone.id,deny:[PermissionsBitField.Flags.ViewChannel]},{id:client.user.id,allow:[PermissionsBitField.Flags.ViewChannel,PermissionsBitField.Flags.SendMessages,PermissionsBitField.Flags.ReadMessageHistory,PermissionsBitField.Flags.EmbedLinks,PermissionsBitField.Flags.ManageChannels]},{id:interaction.user.id,allow:[PermissionsBitField.Flags.ViewChannel,PermissionsBitField.Flags.SendMessages,PermissionsBitField.Flags.ReadMessageHistory,PermissionsBitField.Flags.AttachFiles]},...staff.map(role=>({id:role.id,allow:[PermissionsBitField.Flags.ViewChannel,PermissionsBitField.Flags.SendMessages,PermissionsBitField.Flags.ReadMessageHistory]}))];if(ownerId&&!staff.has(ownerId))overwrites.push({id:ownerId,allow:[PermissionsBitField.Flags.ViewChannel,PermissionsBitField.Flags.SendMessages,PermissionsBitField.Flags.ReadMessageHistory]});const channel=await interaction.guild.channels.create({name:`🎥-divulgacao-${safeName(interaction.user.username)}`,type:ChannelType.GuildText,parent:config.ticketCategory.id,topic:`ORG:PROMO:${interaction.user.id}`,permissionOverwrites:overwrites,reason:`Ticket de divulgação para ${interaction.user.tag}`});await channel.send({content:`<@${interaction.user.id}>`,embeds:[new EmbedBuilder().setColor(0x5865f2).setTitle("🎥 Ticket de divulgação").setDescription("Envie aqui o link do vídeo divulgando o servidor. Com o saldo de ranking em zero, o bot valida o link e adiciona **5 pontos** automaticamente. Cada link enviado só pode ser usado uma vez.")],allowedMentions:{users:[interaction.user.id]}});return interaction.editReply(`✅ Seu ticket de divulgação foi criado: ${channel}`);}catch(error){console.error("Falha ao criar ticket de divulgação:",error.message);return interaction.editReply(`❌ Não consegui abrir o ticket de divulgação: ${error.message}`);}
    }
    if(interaction.isButton()&&interaction.customId.startsWith("org-queue-leave:")){
      if(!interaction.guild)return interaction.reply({content:"Use esta fila dentro do servidor.",ephemeral:true});
      const [,mode,stakeRaw]=interaction.customId.split(":"),stake=Number(stakeRaw),state=orgGuildState(interaction.guildId),queue=state.waiting.find(item=>item.mode===mode&&Number(item.coins)===stake&&item.players.map(String).includes(interaction.user.id));
      if(!queue)return interaction.reply({content:"Você não está nesta fila aguardando jogadores.",ephemeral:true});
      queue.players=queue.players.filter(id=>String(id)!==interaction.user.id);
      const wasCharged=queue.stakeDeducted!==false||(queue.stakePaidPlayers||[]).map(String).includes(interaction.user.id);
      if(wasCharged)state.wallets[interaction.user.id]=Math.max(0,Number(state.wallets[interaction.user.id])||0)+Number(queue.coins||0);
      queue.stakePaidPlayers=(queue.stakePaidPlayers||[]).filter(id=>String(id)!==interaction.user.id);
      if(!queue.players.length)state.waiting=state.waiting.filter(item=>item!==queue);
      saveOrgQueueState();
      const card=orgQueuePanelPayload(interaction.guildId,mode,stake);
      await interaction.update({...card,allowedMentions:{parse:[]}});
      await refreshOrgQueuePanel(interaction.guildId,mode,stake);
      return interaction.followUp({content:wasCharged?`✅ Você saiu da fila e recebeu **${queue.coins}** ponto(s) de volta.`:"✅ Você saiu da fila. Nenhum ponto foi descontado.",ephemeral:true});
    }
    if(interaction.isButton()&&interaction.customId.startsWith("org-match-confirm:")){
      if(!interaction.guild)return interaction.reply({content:"Use esta confirmação dentro do servidor.",ephemeral:true});
      const matchId=interaction.customId.slice("org-match-confirm:".length),state=orgGuildState(interaction.guildId),match=state.matches.find(item=>item.id===matchId);
      if(!match||match.status!=="awaiting-confirmation")return interaction.reply({content:"Esta partida não está mais aguardando confirmação.",ephemeral:true});
      if(!match.players.map(String).includes(interaction.user.id))return interaction.reply({content:"Somente os jogadores desta partida podem confirmar.",ephemeral:true});
      match.confirmedBy=Array.isArray(match.confirmedBy)?match.confirmedBy.map(String):[];
      if(match.confirmedBy.includes(interaction.user.id))return interaction.reply({content:"Você já confirmou esta partida.",ephemeral:true});
      match.confirmedBy.push(interaction.user.id);const allConfirmed=match.players.every(id=>match.confirmedBy.includes(String(id)));
      if(allConfirmed){match.status="awaiting-win";match.confirmedAt=new Date().toISOString();}
      saveOrgQueueState();await interaction.deferUpdate();
      if(allConfirmed)await grantOrgMatchStaffAccess(interaction.guild,interaction.channel);
      await interaction.message.edit({embeds:[orgMatchEmbed(match,interaction.guild)],components:allConfirmed?orgMatchPostConfirmComponents(match):orgMatchConfirmComponents(match),allowedMentions:{parse:[]}});
      return;
    }
    if(interaction.isButton()&&interaction.customId.startsWith("org-match-cancel:")){
      if(!interaction.guild)return interaction.reply({content:"Use esta partida dentro do servidor.",ephemeral:true});
      const matchId=interaction.customId.slice("org-match-cancel:".length),state=orgGuildState(interaction.guildId),match=state.matches.find(item=>item.id===matchId);
      if(!match||!["awaiting-confirmation","awaiting-win","awaiting-result"].includes(match.status))return interaction.reply({content:"Esta partida já foi encerrada.",ephemeral:true});
      const participant=match.players.map(String).includes(interaction.user.id),staff=isOwner(interaction.user.id)||hasAdminRole(interaction.member);
      if(!participant&&!staff)return interaction.reply({content:"Somente os jogadores, o dono ou a equipe ADM podem cancelar esta partida.",ephemeral:true});
      const returned=match.stakeDeducted===false?(match.prepaidPlayers||[]):match.players;
      for(const userId of returned)state.wallets[String(userId)]=Math.max(0,Number(state.wallets[String(userId)])||0)+Number(match.coins||0);
      match.status="cancelled";match.completedAt=new Date().toISOString();match.cancelledBy=interaction.user.id;saveOrgQueueState();
      await interaction.update({embeds:[orgMatchEmbed(match,interaction.guild)],components:[],allowedMentions:{parse:[]}});
      await refreshOrgRanking(interaction.guildId);
      setTimeout(()=>interaction.channel?.delete("Partida cancelada pelos jogadores/equipe").catch(()=>{}),2500).unref?.();
      return;
    }
    if(interaction.isButton()&&interaction.customId.startsWith("org-match-winner:")){
      if(!interaction.guild)return interaction.reply({content:"Use esta confirmação no servidor da organização.",ephemeral:true});
      if(!isOwner(interaction.user.id)&&!hasAdminRole(interaction.member))return interaction.reply({content:"⛔ Somente o dono ou um administrador pode confirmar o vencedor.",ephemeral:true});
      const [,matchId,side]=interaction.customId.split(":"),state=orgGuildState(interaction.guildId),match=state.matches.find(item=>item.id===matchId);if(!match)return interaction.reply({content:"Partida não encontrada.",ephemeral:true});
      if(side==="refund"){
        if(match.status!=="awaiting-result")return interaction.reply({content:"Essa partida já foi encerrada.",ephemeral:true});
        const returned=match.stakeDeducted===false?(match.prepaidPlayers||[]):match.players;if(match.stakeDeducted!==false||returned.length)for(const id of returned)state.wallets[id]=Math.max(0,Number(state.wallets[id])||0)+Number(match.coins||0);match.status="cancelled-refunded";match.completedAt=new Date().toISOString();saveOrgQueueState();addOwnerLog(interaction,"Cancelar fila e reembolsar moedas",`${match.id} • ${match.players.length} jogador(es) • ${returned.length?`${returned.length} aposta(s) devolvida(s)`:"nenhuma aposta descontada"}`);await refreshOrgQueuePanel(interaction.guildId);const embed=EmbedBuilder.from(interaction.message.embeds[0]).setColor(0xed4245).setTitle(returned.length?"❌ Partida cancelada • moedas devolvidas":"❌ Partida cancelada • moedas preservadas").setFooter({text:`Cancelada por ${interaction.user.tag} • ${match.id}`});return interaction.update({embeds:[embed],components:[]});
      }
      try{const payouts=awardOrgMatch(interaction.guildId,match,side),winner=side==="a"?"Time A":"Time B",embed=EmbedBuilder.from(interaction.message.embeds[0]).setColor(0x2ecc71).setTitle(`✅ Resultado confirmado • ${winner}`).setDescription(`${interaction.message.embeds[0]?.description||""}\n\n**Pontos de ranking transferidos:** ${payouts.map(p=>`<@${p.userId}> +${p.coins}`).join(" • ")}.`).setFooter({text:`Confirmado por ${interaction.user.tag} • ${match.id}`});
        addOwnerLog(interaction,"Confirmar resultado de fila de organização",`${match.id} • ${winner} • pote ${match.pot} moedas • ${interaction.user.tag}`);await refreshOrgQueuePanel(interaction.guildId);return interaction.update({embeds:[embed],components:[]});}
      catch(error){return interaction.reply({content:`Não consegui pagar o pote: ${error.message}`,ephemeral:true});}
    }
    if (interaction.isStringSelectMenu() && interaction.customId === "privacy-wizard-roles") {
      if (!isOwner(interaction.user.id)) return replyAfterSelectReset(interaction, {content:"Somente o dono pode configurar canais privados.",ephemeral:true});
      const key=`${interaction.guildId}:${interaction.user.id}`; const session=privacyWizardSessions.get(key);
      if (!session) return replyAfterSelectReset(interaction, {content:"Esta configuração expirou. Execute /configurar-canais-privados novamente.",ephemeral:true});
      session.roleIds=interaction.values;
      const channels=interaction.guild.channels.cache.filter(c=>c.type!==ChannelType.GuildCategory).sort((a,b)=>a.rawPosition-b.rawPosition).first(25);
      if (!channels.length) return interaction.update({content:"Não encontrei canais para selecionar.",components:[]});
      const opts=channels.map(c=>({label:c.name.slice(0,100),value:c.id,description:c.parent?.name?.slice(0,100)||"Canal do servidor"}));
      return interaction.update({content:`Cargos selecionados: ${session.roleIds.map(id=>`<@&${id}>`).join(", ")}\n\n2. Agora selecione os canais que ficarão privados. Somente os cargos escolhidos, o dono e o bot terão acesso de visualização.`,components:[new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId("privacy-wizard-channels").setPlaceholder("Selecione os canais para privatizar").setMinValues(1).setMaxValues(opts.length).addOptions(opts))]});
    }
    if (interaction.isStringSelectMenu() && interaction.customId === "privacy-wizard-channels") {
      if (!isOwner(interaction.user.id)) return replyAfterSelectReset(interaction, {content:"Somente o dono pode configurar canais privados.",ephemeral:true});
      const key=`${interaction.guildId}:${interaction.user.id}`; const session=privacyWizardSessions.get(key);
      if (!session) return replyAfterSelectReset(interaction, {content:"Esta configuração expirou. Execute /configurar-canais-privados novamente.",ephemeral:true});
      session.channelIds=interaction.values;
      await interaction.deferUpdate();
      const guild=interaction.guild; const allowedRoles=session.roleIds;
      let changed=0, failed=0;
      for (const channelId of session.channelIds) {
        const ch=await guild.channels.fetch(channelId).catch(()=>null); if(!ch) {failed++;continue;}
        try {
          await ch.permissionOverwrites.edit(guild.roles.everyone,{ViewChannel:false});
          // Remove permissões explícitas de visualização de outros cargos para manter a seleção restrita.
          for (const [id, overwrite] of ch.permissionOverwrites.cache) {
            if (overwrite.type===0 && id!==guild.roles.everyone.id && id!==client.user.id && id!==ownerId && !allowedRoles.includes(id)) {
              await ch.permissionOverwrites.edit(id,{ViewChannel:false}).catch(()=>{});
            }
          }
          for (const roleId of allowedRoles) await ch.permissionOverwrites.edit(roleId,{ViewChannel:true,ReadMessageHistory:true});
          if (ownerId) await ch.permissionOverwrites.edit(ownerId,{ViewChannel:true,ReadMessageHistory:true}).catch(()=>{});
          await ch.permissionOverwrites.edit(client.user.id,{ViewChannel:true,SendMessages:true,ReadMessageHistory:true,ManageChannels:true}).catch(()=>{});
          changed++;
        } catch (e) { failed++; }
      }
      botSettings.privateChannelAccess=botSettings.privateChannelAccess||{};
      botSettings.privateChannelAccess[guild.id]={channels:session.channelIds,roles:allowedRoles,updatedAt:new Date().toISOString(),updatedBy:interaction.user.id};
      saveBotSettings(); privacyWizardSessions.delete(key);
      await sendGuildLog(guild,"admin","🔒 Privacidade dos canais alterada",`Canais: ${session.channelIds.map(id=>`<#${id}>`).join(", ")}\nCargos autorizados: ${allowedRoles.map(id=>`<@&${id}>`).join(", ")}\nAlterado por: <@${interaction.user.id}>`,0x5865F2);
      return interaction.editReply({content:`🔒 **Configuração aplicada!**\nCanais privatizados: **${changed}**\nCargos autorizados: ${allowedRoles.map(id=>`<@&${id}>`).join(", ")}\n${failed?`⚠️ Não consegui atualizar ${failed} canal(is). Confira as permissões do bot.`:""}\n\nO dono e o bot também mantêm acesso. Administradores do Discord podem continuar vendo os canais por terem permissão administrativa.`,components:[]});
    }
    if (interaction.isStringSelectMenu() && interaction.customId === "owner-role-pick") {
      if (!isOwner(interaction.user.id)) return replyAfterSelectReset(interaction, {content:"Somente o dono pode configurar cargos.",ephemeral:true});
      const roleId=interaction.values[0], role=interaction.guild.roles.cache.get(roleId); if(!role) return replyAfterSelectReset(interaction, {content:"Cargo não encontrado.",ephemeral:true});
      const current=roleAccess[roleId]||{};
      const opts=PERMISSIONS.map(key=>({label:PERMISSION_LABELS[key],value:key,default:current[key]===true}));
      return replyAfterSelectReset(interaction, {content:`🔐 **Permissões de ${role.name}**\nMarque as permissões que esse cargo terá. Desmarcadas serão removidas.`,components:[new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`owner-role-perms:${roleId}`).setPlaceholder("Selecione permissões (múltipla escolha)").setMinValues(0).setMaxValues(PERMISSIONS.length).addOptions(opts))],ephemeral:true});
    }
    if (interaction.isStringSelectMenu() && interaction.customId.startsWith("owner-role-perms:")) {
      if (!isOwner(interaction.user.id)) return replyAfterSelectReset(interaction, {content:"Somente o dono pode configurar cargos.",ephemeral:true});
      const roleId=interaction.customId.split(":")[1]; roleAccess[roleId]={}; for(const key of interaction.values) roleAccess[roleId][key]=true; saveAccess();
      const channels=interaction.guild.channels.cache.filter(c=>c.type!==ChannelType.GuildCategory).first(25);
      return interaction.update({content:`✅ Permissões funcionais salvas para <@&${roleId}>. Agora escolha os canais que esse cargo poderá visualizar.`,components:[new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`owner-role-channels:${roleId}`).setPlaceholder("Canais liberados para este cargo").setMinValues(0).setMaxValues(Math.min(25,channels.length)).addOptions(channels.map(c=>({label:c.name.slice(0,100),value:c.id,default:(channelAccess[roleId]||[]).includes(c.id)}))))]});
    }
    if (interaction.isStringSelectMenu() && interaction.customId.startsWith("owner-role-channels:")) {
      if (!isOwner(interaction.user.id)) return replyAfterSelectReset(interaction, {content:"Somente o dono pode configurar canais.",ephemeral:true});
      const roleId=interaction.customId.split(":")[1]; channelAccess[roleId]=interaction.values; saveChannelAccess();
      for (const ch of interaction.guild.channels.cache.filter(c=>c.type!==ChannelType.GuildCategory).values()) {
        if (interaction.values.includes(ch.id)) await ch.permissionOverwrites.edit(roleId,{ViewChannel:true,ReadMessageHistory:true,SendMessages:!!(roleAccess[roleId]?.replyTickets||roleAccess[roleId]?.assumeTickets||roleAccess[roleId]?.receiveTickets)}).catch(()=>{});
        else if (verificationSettings.channelId && ch.id!==verificationSettings.channelId) await ch.permissionOverwrites.delete(roleId).catch(()=>{});
      }
      return interaction.update({content:`✅ Canais salvos para <@&${roleId}>.`,components:[]});
    }
    if (interaction.isStringSelectMenu() && interaction.customId === "owner-verify-role") {
      if (!isOwner(interaction.user.id)) return replyAfterSelectReset(interaction, {content:"Somente o dono pode configurar a verificação.",ephemeral:true});
      verificationSettings.roleId=interaction.values[0]; saveVerification();
      const role=interaction.guild.roles.cache.get(verificationSettings.roleId);
      return replyAfterSelectReset(interaction, {content:`✅ Cargo de verificação definido: **${role?.name||"cargo"}**. Agora publique novamente /verificacao para atualizar o painel.`,ephemeral:true});
    }
    if (interaction.isStringSelectMenu() && interaction.customId === "owner-public-verify-channel") {
      if (!isOwner(interaction.user.id)) return replyAfterSelectReset(interaction, {content:"Somente o dono pode configurar a privacidade.",ephemeral:true});
      verificationSettings.channelId=interaction.values[0]; saveVerification();
      await interaction.update({content:"🔄 Aplicando a configuração do canal público de verificação...",components:[]});
      const everyone=interaction.guild.roles.everyone;
      let changed=0;
      for (const ch of interaction.guild.channels.cache.values()) {
        if (ch.id===verificationSettings.channelId) { await ch.permissionOverwrites.edit(everyone,{ViewChannel:true,SendMessages:false,ReadMessageHistory:true}).catch(()=>{}); changed++; continue; }
        await ch.permissionOverwrites.edit(everyone,{ViewChannel:false}).catch(()=>{}); changed++;
        for (const [rid,allowed] of Object.entries(channelAccess)) if (Array.isArray(allowed) && allowed.includes(ch.id)) { const perms=roleAccess[rid]||{}; await ch.permissionOverwrites.edit(rid,{ViewChannel:true,SendMessages:!!(perms.replyTickets||perms.assumeTickets||perms.receiveTickets),ReadMessageHistory:true}).catch(()=>{}); }
      }
      return interaction.editReply({content:`🔒 Configuração aplicada em ${changed} canais. Canal público de verificação: <#${verificationSettings.channelId}>. Revise as permissões das categorias e canais privados para garantir que não existam sobrescritas conflitantes.`});
    }
    if (interaction.isStringSelectMenu() && interaction.customId === "public-store-select") { rememberStorePanel(interaction.guildId,interaction.channelId,interaction.message.id,interaction.values[0]); return interaction.update(storePanel(interaction.values[0], 0)); }
    if (interaction.isStringSelectMenu() && interaction.customId.startsWith("store-category-select:")) {
      const storeId = interaction.customId.split(":")[1];
      const category = interaction.values[0] === "__all__" ? null : interaction.values[0];
      rememberStorePanel(interaction.guildId,interaction.channelId,interaction.message.id,storeId);
      return interaction.update(storePanel(storeId, 0, category));
    }

    if (interaction.isStringSelectMenu() && interaction.customId.startsWith("store-product-select:")) {
      const [, selectedStoreId, pageRaw] = interaction.customId.split(":");
      const selected=String(interaction.values[0]||"");
      if(selected.startsWith("__page:")){rememberStorePanel(interaction.guildId,interaction.channelId,interaction.message.id,selectedStoreId);return interaction.update(storePanel(selectedStoreId,Number(selected.slice(7))||0));}
      return addSelectedStoreProduct(interaction,selectedStoreId,selected);
    }


    if(interaction.isButton()&&interaction.customId==="auto-mark-role"){
      if(!isOwner(interaction.user.id))return interaction.reply({content:"⛔ Somente o dono pode configurar a automarcação.",ephemeral:true});
      const menu=new RoleSelectMenuBuilder().setCustomId("auto-mark-role-pick").setPlaceholder("Escolha um cargo para mencionar").setMinValues(1).setMaxValues(1);return interaction.update({content:"👥 Escolha o cargo que será mencionado junto com a mensagem. A menção será removida quando o bot apagar a mensagem.",embeds:[],components:[new ActionRowBuilder().addComponents(menu)]});
    }
    if(interaction.isButton()&&interaction.customId==="auto-mark-role-clear"){
      if(!isOwner(interaction.user.id))return interaction.reply({content:"⛔ Somente o dono pode configurar a automarcação.",ephemeral:true});const config=autoMarkConfig(interaction.guildId);delete config.roleId;saveBotSettings();addOwnerLog(interaction,"Remover cargo mencionado na automarcação","Menção de cargo desativada");return interaction.update(autoMarkPanel(interaction.guild));
    }
    if(interaction.isRoleSelectMenu()&&interaction.customId==="auto-mark-role-pick"){
      if(!isOwner(interaction.user.id))return replyAfterSelectReset(interaction,{content:"⛔ Somente o dono pode configurar a automarcação.",ephemeral:true});const roleId=String(interaction.values[0]||"");if(!roleId||roleId===interaction.guildId||!interaction.guild.roles.cache.has(roleId))return replyAfterSelectReset(interaction,{content:"Escolha um cargo válido, diferente de @everyone.",ephemeral:true});const config=autoMarkConfig(interaction.guildId);config.roleId=roleId;saveBotSettings();addOwnerLog(interaction,"Definir cargo mencionado na automarcação",`<@&${roleId}>`);return interaction.update(autoMarkPanel(interaction.guild));
    }
    if(interaction.isButton()&&interaction.customId==="auto-mark-message-edit"){
      if(!isOwner(interaction.user.id))return interaction.reply({content:"⛔ Somente o dono pode configurar a automarcação.",ephemeral:true});
      const config=autoMarkConfig(interaction.guildId),modal=new ModalBuilder().setCustomId("auto-mark-message-modal").setTitle("✏️ Mensagem da automarcação"),input=new TextInputBuilder().setCustomId("message").setLabel("Texto (use {canal} para o nome do canal)").setStyle(TextInputStyle.Paragraph).setRequired(true).setMinLength(1).setMaxLength(1800);if(config.message)input.setValue(String(config.message).slice(0,1800));modal.addComponents(new ActionRowBuilder().addComponents(input));return interaction.showModal(modal);
    }
    if(interaction.isButton()&&interaction.customId==="auto-mark-interval-edit"){
      if(!isOwner(interaction.user.id))return interaction.reply({content:"⛔ Somente o dono pode configurar a automarcação.",ephemeral:true});
      const config=autoMarkConfig(interaction.guildId),modal=new ModalBuilder().setCustomId("auto-mark-interval-modal").setTitle("⏱️ Intervalo da automarcação"),input=new TextInputBuilder().setCustomId("minutes").setLabel("Intervalo em minutos (10 a 1440)").setStyle(TextInputStyle.Short).setRequired(true).setMinLength(2).setMaxLength(4).setValue(String(config.intervalMinutes));modal.addComponents(new ActionRowBuilder().addComponents(input));return interaction.showModal(modal);
    }
    if(interaction.isButton()&&interaction.customId.startsWith("auto-mark-page:")){
      if(!isOwner(interaction.user.id))return interaction.reply({content:"⛔ Somente o dono pode configurar a automarcação.",ephemeral:true});
      if(interaction.customId==="auto-mark-page:close")return interaction.update(autoMarkPanel(interaction.guild));
      const [,mode,page]=interaction.customId.split(":");return interaction.update(autoMarkChannelPicker(interaction.guild,mode,Number(page)));
    }
    if (interaction.isButton() && ["auto-mark-add", "auto-mark-remove", "auto-mark-clear"].includes(interaction.customId)) {
      if(!isOwner(interaction.user.id))return interaction.reply({content:"⛔ Somente o dono pode configurar a automarcação.",ephemeral:true});
      if(!interaction.guild)return interaction.reply({content:"Use este painel dentro do servidor.",ephemeral:true});
      if(interaction.customId==="auto-mark-clear") { const config=autoMarkConfig(interaction.guildId);config.channelIds=[];config.enabled=false;config.nextRunAt=0;saveBotSettings();addOwnerLog(interaction,"Limpar automarcação de canais","Canais removidos e automarcação pausada");return interaction.update(autoMarkPanel(interaction.guild)); }
      const mode=interaction.customId==="auto-mark-add"?"add":"remove";return interaction.update(autoMarkChannelPicker(interaction.guild,mode,0));
    }
    if(interaction.isModalSubmit()&&interaction.customId==="owner-key-catalog-apk"){
      if(!isOwner(interaction.user.id))return interaction.reply({content:"⛔ Somente o dono pode configurar APKs e preços de keys.",ephemeral:true});
      const name=interaction.fields.getTextInputValue("app-name").trim(),applicationId=interaction.fields.getTextInputValue("application-id").trim();
      if(name.length<2||name.length>60)return interaction.reply({content:"O nome visual precisa ter de 2 a 60 caracteres.",ephemeral:true});
      if(!/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/.test(applicationId))return interaction.reply({content:"O ID precisa ser o package ID Android, por exemplo com.rdzin.fakelag.",ephemeral:true});
      const activeStores=stores.filter(store=>store.active!==false).slice(0,25);if(!activeStores.length)return interaction.reply({content:"Cadastre ou ative uma loja antes de configurar as keys.",ephemeral:true});
      ownerKeyCatalogWizard.set(interaction.user.id,{name,applicationId,guildId:interaction.guildId||"",startedAt:Date.now()});
      const menu=new StringSelectMenuBuilder().setCustomId(`owner-key-catalog-store:${interaction.user.id}`).setPlaceholder("Agora selecione a loja").addOptions(activeStores.map(store=>({label:String(store.name).slice(0,100),value:store.id,description:`${productsForStore(store.id).length} produto(s)`})));
      return interaction.reply({content:`✅ APK **${name}** registrado nesta configuração. ID: \`${applicationId}\`\n\nAgora escolha em qual loja os seis produtos de key serão cadastrados.`,components:[new ActionRowBuilder().addComponents(menu)],ephemeral:true});
    }
    if(interaction.isModalSubmit()&&interaction.customId.startsWith("owner-key-catalog-prices:")){
      if(!isOwner(interaction.user.id))return interaction.reply({content:"⛔ Somente o dono pode configurar preços de keys.",ephemeral:true});
      const session=ownerKeyCatalogWizard.get(interaction.user.id);if(!session?.storeId)return interaction.reply({content:"Esta configuração expirou. Execute /configurar-precos-keys novamente.",ephemeral:true});
      const presets=[{id:"1h",label:"1 hora",hours:1,days:null},{id:"10h",label:"10 horas",hours:10,days:null},{id:"1d",label:"1 dia",hours:null,days:1},{id:"5d",label:"5 dias",hours:null,days:5},{id:"15d",label:"15 dias",hours:null,days:15},{id:"30d",label:"30 dias",hours:null,days:30}];
      const rows=interaction.fields.getTextInputValue("prices").split(/\r?\n/).map(line=>line.trim()).filter(Boolean),parsed=new Map();
      for(const line of rows){const parts=line.split("|").map(part=>part.trim());if(parts.length!==3)return interaction.reply({content:`Linha inválida: \`${line}\`. Use **validade | preço da loja em R$ | créditos consumidos**, por exemplo: \`1h | 2,00 | 2\`.`,ephemeral:true});const id=parts[0].toLowerCase(),price=Number(parts[1].replace(/^r\$\s*/i,"").replace(",",".")),credits=Number(parts[2]);if(parsed.has(id)||!Number.isFinite(price)||price<=0||price>100000||!Number.isInteger(credits)||credits<1||credits>100000)return interaction.reply({content:`Confira a validade e os valores desta linha: \`${line}\`.`,ephemeral:true});parsed.set(id,{price,credits});}
      if(parsed.size!==presets.length||presets.some(preset=>!parsed.has(preset.id)))return interaction.reply({content:`Preencha exatamente as seis validades: **${presets.map(preset=>preset.id).join(", ")}**.`,ephemeral:true});
      await interaction.deferReply({ephemeral:true});
      try{
        const catalog=await keyGeneratorBackupRequest("/backup/key-catalog"),applications=Array.isArray(catalog.applications)?catalog.applications:[],keyProducts=Array.isArray(catalog.keyProducts)?catalog.keyProducts:[];
        const sameApp=applications.find(app=>String(app.applicationId||app.application_id||"").toLowerCase()===session.applicationId.toLowerCase());
        if(!sameApp&&applications.some(app=>String(app.name||"").toLowerCase()===session.name.toLowerCase()))throw new Error("Já existe outro APK com esse nome visual. Escolha um nome diferente ou atualize o cadastro existente.");
        const nextApplications=applications.filter(app=>String(app.applicationId||app.application_id||"").trim());
        const appRecord={name:session.name,applicationId:session.applicationId,enabled:true};
        if(sameApp){const index=nextApplications.findIndex(app=>String(app.applicationId||app.application_id||"").toLowerCase()===session.applicationId.toLowerCase());if(index>=0)nextApplications[index]=appRecord;else nextApplications.push(appRecord);}else nextApplications.push(appRecord);
        const apiProducts=[...keyProducts],store=storeById(session.storeId);if(!store)throw new Error("A loja escolhida não está mais disponível.");
        const localProducts=[];
        for(const preset of presets){
          const price=parsed.get(preset.id),existingIndex=apiProducts.findIndex(item=>String(item.applicationId||item.application_id||"").toLowerCase()===session.applicationId.toLowerCase()&&Number(item.hours||0)===Number(preset.hours||0)&&Number(item.days||0)===Number(preset.days||0)&&item.unlimited!==true);
          const apiId=existingIndex>=0?String(apiProducts[existingIndex].id):`dc_${session.applicationId.toLowerCase().replace(/[^a-z0-9_-]/g,"").slice(0,14)}_${preset.id}`.slice(0,32);
          const apiProduct={id:apiId,label:`${preset.label} • ${session.name}`.slice(0,40),hours:preset.hours,days:preset.days,unlimited:false,credits:price.credits,enabled:true,applicationId:session.applicationId};
          if(existingIndex>=0)apiProducts[existingIndex]=apiProduct;else apiProducts.push(apiProduct);
          let product=products.find(item=>String(item.storeId||"principal")===store.id&&item.keyDelivery===true&&String(item.keyApplicationId||"").toLowerCase()===session.applicationId.toLowerCase()&&Number(item.keyExpiryHours)===preset.hours+(preset.days||0)*24);
          const productName=`Key ${session.name} • ${preset.label}`.slice(0,80),description=`Key para ${session.name} com validade de ${preset.label}. Entrega automática após confirmar o pagamento.`;
          if(product){Object.assign(product,{name:productName,description,category:"Keys",cents:Math.round(price.price*100),active:true,serviceStatus:"on",keyDelivery:true,keyExpiryHours:preset.hours||preset.days*24,keyApplicationId:session.applicationId,keyApplicationName:session.name,keyGeneratorProductId:apiId,keyPriceConfigured:true});}
          else{product={id:`${Date.now()}-${crypto.randomBytes(4).toString("hex")}`,name:productName,description,category:"Keys",cents:Math.round(price.price*100),link:"",stock:null,storeId:store.id,active:true,serviceStatus:"on",keyDelivery:true,keyExpiryHours:preset.hours||preset.days*24,keyApplicationId:session.applicationId,keyApplicationName:session.name,keyGeneratorProductId:apiId,keyPriceConfigured:true};products.push(product);}
          localProducts.push({product,preset,price});
        }
        if(apiProducts.length>300)throw new Error("O gerador atingiu o limite de 300 opções de key. Remova opções antigas no painel do gerador antes de continuar.");
        await keyGeneratorBackupRequest("/backup/key-catalog",{method:"PUT",body:JSON.stringify({applications:nextApplications,keyProducts:apiProducts})});
        const staleDefaultKeys=products.filter(item=>String(item.storeId||"principal")===store.id&&item.keyDelivery===true&&!String(item.keyApplicationId||"").trim()&&item.keyPriceConfigured===false);
        if(staleDefaultKeys.length){const staleIds=new Set(staleDefaultKeys.map(item=>item.id));products=products.filter(item=>!staleIds.has(item.id));}
        saveProducts(store.id);ownerKeyCatalogWizard.delete(interaction.user.id);
        addOwnerLog(interaction,"Configurar preços e APK de keys",`${session.name} • ${session.applicationId} • ${store.name} • ${localProducts.length} validades`);
        const summary=localProducts.map(({product,preset,price})=>`• **${preset.label}** — loja **${money(product.cents)}**; geração **${price.credits} créditos**`).join("\n");
        return interaction.editReply(`✅ Configurei **${session.name}** (\`${session.applicationId}\`) na loja **${store.name}**.\n\n${summary}\n\nOs seis produtos foram salvos na loja e as validades/custos em créditos foram enviados ao gerador.${staleDefaultKeys.length?` Removi também ${staleDefaultKeys.length} produto(s) antigo(s) de key que estavam OFF e sem APK vinculado.`:""}\n\nPara a emissão funcionar, o bot precisa estar com KEYGEN_BACKUP_TOKEN válido e a conta configurada no gerador.`);
      }catch(error){return interaction.editReply(`❌ Não consegui salvar esta configuração: ${String(error.message||error).slice(0,700)}\nExecute /configurar-precos-keys para tentar de novo.`);}
    }
    if(interaction.isModalSubmit()&&interaction.customId==="auto-mark-message-modal"){
      if(!isOwner(interaction.user.id))return interaction.reply({content:"⛔ Somente o dono pode configurar a automarcação.",ephemeral:true});
      const message=interaction.fields.getTextInputValue("message").trim();if(!message||message.length>1800)return interaction.reply({content:"A mensagem precisa ter entre 1 e 1800 caracteres.",ephemeral:true});const config=autoMarkConfig(interaction.guildId);config.message=message;saveBotSettings();addOwnerLog(interaction,"Editar mensagem da automarcação",message.slice(0,300));return interaction.reply({...autoMarkPanel(interaction.guild),ephemeral:true});
    }
    if(interaction.isModalSubmit()&&interaction.customId==="auto-mark-interval-modal"){
      if(!isOwner(interaction.user.id))return interaction.reply({content:"⛔ Somente o dono pode configurar a automarcação.",ephemeral:true});
      const minutes=Number(interaction.fields.getTextInputValue("minutes").trim());if(!Number.isInteger(minutes)||minutes<10||minutes>1440)return interaction.reply({content:"Escolha um intervalo de 10 a 1440 minutos.",ephemeral:true});const config=autoMarkConfig(interaction.guildId);config.intervalMinutes=minutes;if(config.enabled)config.nextRunAt=Date.now()+minutes*60*1000;saveBotSettings();addOwnerLog(interaction,"Alterar intervalo da automarcação",`${minutes} minutos`);return interaction.reply({...autoMarkPanel(interaction.guild),ephemeral:true});
    }
    if(interaction.isButton()&&interaction.customId.startsWith("auto-mark-toggle:")){
      if(!isOwner(interaction.user.id))return interaction.reply({content:"⛔ Somente o dono pode configurar a automarcação.",ephemeral:true});
      const config=autoMarkConfig(interaction.guildId),enabled=interaction.customId.endsWith(":on");if(enabled&&!config.channelIds.length)return interaction.reply({content:"Selecione pelo menos um canal antes de ativar.",ephemeral:true});config.enabled=enabled;config.nextRunAt=enabled?Date.now():0;saveBotSettings();addOwnerLog(interaction,enabled?"Ativar automarcação":"Pausar automarcação",`${config.channelIds.length} canal(is); intervalo de ${config.intervalMinutes} minutos`);await interaction.update(autoMarkPanel(interaction.guild));if(enabled)runAutoMarkForGuild(interaction.guild).catch(error=>console.warn("Falha no envio inicial da automarcação:",error.message));return;
    }
    if (interaction.isButton() && interaction.customId === "owner-free-product-access") {
      if (!isOwner(interaction.user.id)) return interaction.reply({ content: "⛔ Somente o dono pode autorizar ADMs para retirada gratuita.", ephemeral: true });
      const ids = freeProductAdminIds(interaction.guildId), list = ids.length ? ids.map(id => `• <@${id}>`).join("\n") : "Nenhum ADM autorizado ainda.";
      const rows = [new ActionRowBuilder().addComponents(new UserSelectMenuBuilder().setCustomId("free-product-admin-add").setPlaceholder("Escolha um ADM para autorizar").setMinValues(1).setMaxValues(1))];
      if (ids.length) rows.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId("free-product-admin-remove").setPlaceholder("Remover autorização de um ADM").addOptions(ids.slice(0,25).map(id => ({label:`ADM ${id}`.slice(0,100),value:id})))));
      return interaction.reply({ content: `🧑‍💼 **ADMs autorizados a retirar produtos sem pagamento**\n${list}\n\nA pessoa autorizada poderá usar apenas **/retirar-produto**; isso não libera as outras funções do Painel do Dono.`, components: rows, ephemeral: true });
    }
    if (interaction.isUserSelectMenu() && interaction.customId === "free-product-admin-add") {
      if (!isOwner(interaction.user.id)) return replyAfterSelectReset(interaction, { content: "⛔ Somente o dono pode autorizar ADMs para retirada gratuita.", ephemeral: true });
      const targetId = String(interaction.values[0] || "");
      if (!targetId || targetId === interaction.user.id) return replyAfterSelectReset(interaction, { content: "Escolha outro membro do servidor para autorizar.", ephemeral: true });
      const ids = freeProductAdminIds(interaction.guildId);
      if (!ids.includes(targetId)) ids.push(targetId);
      botSettings.freeProductAdmins[interaction.guildId] = ids;
      saveBotSettings();
      addOwnerLog(interaction, "Autorizar ADM para retirada gratuita", `<@${targetId}> poderá usar /retirar-produto`);
      return replyAfterSelectReset(interaction, { content: `✅ <@${targetId}> foi autorizado a retirar produtos sem pagamento. A pessoa pode usar **/retirar-produto**.`, ephemeral: true });
    }
    if (interaction.isStringSelectMenu() && interaction.customId === "free-product-admin-remove") {
      if (!isOwner(interaction.user.id)) return replyAfterSelectReset(interaction, { content: "⛔ Somente o dono pode remover essa autorização.", ephemeral: true });
      const targetId = String(interaction.values[0] || ""), ids = freeProductAdminIds(interaction.guildId).filter(id => id !== targetId);
      botSettings.freeProductAdmins[interaction.guildId] = ids;
      saveBotSettings();
      addOwnerLog(interaction, "Remover autorização de retirada gratuita", `Autorização removida de <@${targetId}>`);
      return replyAfterSelectReset(interaction, { content: `✅ A autorização de <@${targetId}> foi removida.`, ephemeral: true });
    }
    if (interaction.isStringSelectMenu() && ["owner-claim-product-select", "free-product-claim-select"].includes(interaction.customId)) {
      if (!canClaimFreeProduct(interaction.user.id, interaction.guildId)) return replyAfterSelectReset(interaction, { content: "⛔ Você não está autorizado a retirar produtos sem pagamento.", ephemeral: true });
      const product = productById(interaction.values[0]);
      if (!product || !(product.link || product.fileDelivery?.channelId && product.fileDelivery?.messageId)) return replyAfterSelectReset(interaction, { content: "Produto ou entrega não encontrado. Atualize o painel e tente novamente.", ephemeral: true });
      const action = async () => {
        const file = product.fileDelivery;
        if (file?.channelId && file?.messageId) {
          await interaction.deferReply({ephemeral:true});
          try {
            const storage = await client.channels.fetch(String(file.channelId));
            const stored = storage?.isTextBased() ? await storage.messages.fetch(String(file.messageId)) : null;
            const attachment = stored?.attachments?.first();
            if (!attachment) throw new Error("Arquivo não encontrado no armazenamento.");
            const response = await fetch(attachment.url);
            if (!response.ok) throw new Error("Falha ao preparar o arquivo.");
            const buffer = Buffer.from(await response.arrayBuffer());
            await interaction.editReply({content:`🎁 **${product.name}** • retirada sem pagamento para <@${interaction.user.id}>.`,files:[new AttachmentBuilder(buffer,{name:attachment.name||file.fileName||"produto-download"})]});
          } catch(error) {
            console.error("Falha na retirada gratuita de arquivo:",error.message);
            return interaction.editReply({content:"❌ Não consegui entregar o arquivo. Nenhuma retirada foi registrada; tente novamente ou avise o dono."});
          }
        } else {
          await interaction.reply({content:`🎁 **${product.name}**\n🔗 ${product.link}\n\nRetirada sem pagamento. Nenhum pedido ou cobrança foi criado.`,ephemeral:true});
        }
        addOwnerLog(interaction, "Retirada gratuita de produto", `${product.name} (${product.id}) • valor cadastrado ${money(product.cents)} • responsável <@${interaction.user.id}> • sem cobrança`);
        return true;
      };
      try { await action(); return; }
      catch(error) { console.error("Falha ao entregar retirada gratuita:",error); if(!interaction.replied&&!interaction.deferred)return replyAfterSelectReset(interaction,{content:"❌ Não consegui concluir a retirada. Nenhuma cobrança foi criada.",ephemeral:true}); }
    }

    if (interaction.isStringSelectMenu() && interaction.customId.startsWith("owner-category-remove:")) {
      if (!isOwner(interaction.user.id)) return replyAfterSelectReset(interaction,{content:"⛔ Somente o dono pode usar esta opção.",ephemeral:true});
      const storeId=interaction.customId.slice("owner-category-remove:".length),store=storeById(storeId),category=String(interaction.values[0]||"");
      if(!store)return replyAfterSelectReset(interaction,{content:"Loja não encontrada. Abra o painel e tente novamente.",ephemeral:true});
      const affected=products.filter(p=>p.storeId===store.id&&String(p.category??"Geral").trim().toLocaleLowerCase("pt-BR")===category.toLocaleLowerCase("pt-BR"));
      if(!affected.length)return replyAfterSelectReset(interaction,{content:"Não há produtos nessa categoria.",ephemeral:true});
      for(const product of affected)product.category="";
      saveProducts(store.id);addOwnerLog(interaction,"Categoria removida",`${category} da loja ${store.name}; ${affected.length} produto(s) ficaram sem categoria`);
      return replyAfterSelectReset(interaction,{content:`✅ Categoria **${category}** removida da loja **${store.name}**. ${affected.length} produto(s) ficaram sem categoria; os painéis de loja serão atualizados automaticamente.`,ephemeral:true});
    }

    if (interaction.isStringSelectMenu() && interaction.customId === "owner-category-store") {
      if(!isOwner(interaction.user.id))return replyAfterSelectReset(interaction,{content:"⛔ Somente o dono pode usar esta opção.",ephemeral:true});
      const store=storeById(interaction.values[0]);if(!store)return replyAfterSelectReset(interaction,{content:"Loja não encontrada.",ephemeral:true});
      const categories=[...new Set(products.filter(p=>p.storeId===store.id).map(p=>p.category===""?"":String(p.category??"Geral").trim()).filter(Boolean))].sort((a,b)=>a.localeCompare(b,"pt-BR"));
      if(!categories.length)return replyAfterSelectReset(interaction,{content:`A loja **${store.name}** não tem categorias para remover.`,ephemeral:true});
      return replyAfterSelectReset(interaction,{content:`🗂️ Selecione a categoria que deseja remover da loja **${store.name}**. Os produtos serão mantidos sem categoria.`,components:[new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`owner-category-remove:${store.id}`).setPlaceholder("Escolha a categoria").addOptions(categories.slice(0,25).map(name=>({label:name.slice(0,100),value:name}))))],ephemeral:true});
    }

    if (interaction.isStringSelectMenu() && interaction.customId.startsWith("owner-download-product:")) {
      if (!isOwner(interaction.user.id)) return replyAfterSelectReset(interaction,{content:"⛔ Somente o dono pode configurar downloads.",ephemeral:true});
      const mode=interaction.customId.slice("owner-download-product:".length);
      if(!["file","link"].includes(mode))return replyAfterSelectReset(interaction,{content:"Opção de download inválida. Abra o painel novamente.",ephemeral:true});
      const product=productById(interaction.values[0]),storageId=String(botSettings.fileStorageChannelId||process.env.FILE_STORAGE_CHANNEL_ID||"");
      if(!product)return replyAfterSelectReset(interaction,{content:"Produto não encontrado.",ephemeral:true});
      const storage=interaction.guild?.channels.cache.get(storageId);
      const validStorage=mode==="file"&&storage?.type===ChannelType.GuildText?storage:null;
      if(mode==="file"&&!validStorage)return replyAfterSelectReset(interaction,{content:"Canal privado de arquivos não configurado. Use **Conectar canais automaticamente** no painel ou configure FILE_STORAGE_CHANNEL_ID no .env.",ephemeral:true});
      const channelId=validStorage?.id||interaction.channelId;
      pendingDownloadUploads.set(`${interaction.guildId}:${interaction.user.id}`,{guildId:interaction.guildId,userId:interaction.user.id,productId:product.id,mode,channelId,storageChannelId:validStorage?.id||null,expiresAt:Date.now()+5*60*1000});
      if(mode==="file")return replyAfterSelectReset(interaction,{content:`📁 Para **${product.name}**, anexe o arquivo no canal privado <#${validStorage.id}> nos próximos 5 minutos. Aceita ZIP de até 25 MB. O bot apagará sua mensagem após salvar.`,ephemeral:true});
      return replyAfterSelectReset(interaction,{content:`🔗 Para **${product.name}**, cole um único link http(s) neste canal <#${interaction.channelId}> nos próximos 5 minutos. O bot apagará sua mensagem após salvar.`,ephemeral:true});
    }

    if(interaction.isStringSelectMenu()&&interaction.customId==="finance-product-toggle"){
      if(!isOwner(interaction.user.id))return replyAfterSelectReset(interaction,{content:"⛔ Somente o dono pode alterar quais produtos entram nas rendas.",ephemeral:true});
      const [action,...idParts]=interaction.values[0].split("|"),product=productById(idParts.join("|"));if(!product||!["exclude","include"].includes(action))return replyAfterSelectReset(interaction,{content:"Produto ou ação inválida.",ephemeral:true});
      v3Data.excludedRevenueProductIds=Array.isArray(v3Data.excludedRevenueProductIds)?v3Data.excludedRevenueProductIds:[];
      if(action==="exclude"&&!v3Data.excludedRevenueProductIds.includes(product.id))v3Data.excludedRevenueProductIds.push(product.id);
      if(action==="include")v3Data.excludedRevenueProductIds=v3Data.excludedRevenueProductIds.filter(id=>id!==product.id);
      saveV3();addOwnerLog(interaction,action==="exclude"?"Excluir produto das rendas":"Incluir produto nas rendas",`${product.name} (${product.id})`);
      return replyAfterSelectReset(interaction,{content:action==="exclude"?`✅ **${product.name}** não contará mais nos totais de renda. Os pedidos continuam no histórico.`:`✅ **${product.name}** voltou a contar nos totais de renda.`,ephemeral:true});
    }
    if (interaction.isStringSelectMenu() && interaction.customId.startsWith("finance-product-select:")) {
      if(!isOwner(interaction.user.id))return replyAfterSelectReset(interaction,{content:"⛔ Somente o dono pode alterar quais produtos entram nas rendas.",ephemeral:true});
      const action=interaction.customId.split(":")[1],product=productById(interaction.values[0]);if(!product||!['exclude','include'].includes(action))return replyAfterSelectReset(interaction,{content:"Produto ou ação inválida.",ephemeral:true});
      v3Data.excludedRevenueProductIds=Array.isArray(v3Data.excludedRevenueProductIds)?v3Data.excludedRevenueProductIds:[];
      if(action==="exclude"&&!v3Data.excludedRevenueProductIds.includes(product.id))v3Data.excludedRevenueProductIds.push(product.id);
      if(action==="include")v3Data.excludedRevenueProductIds=v3Data.excludedRevenueProductIds.filter(id=>id!==product.id);
      saveV3();addOwnerLog(interaction,action==="exclude"?"Excluir produto das rendas":"Incluir produto nas rendas",`${product.name} (${product.id})`);
      return replyAfterSelectReset(interaction,{content:action==="exclude"?`✅ **${product.name}** não contará mais nos totais de renda. Os pedidos continuam no histórico.`:`✅ **${product.name}** voltou a contar nos totais de renda.`,ephemeral:true});
    }
    if(interaction.isStringSelectMenu()&&interaction.customId.startsWith("store-backup-guild:")){
      if(!isOwner(interaction.user.id))return replyAfterSelectReset(interaction,{content:"⛔ Somente o dono pode controlar os backups da loja.",ephemeral:true});
      const action=interaction.customId.split(":")[1],guildId=String(interaction.values[0]||""),guild=client.guilds.cache.get(guildId);if(!guild)return replyAfterSelectReset(interaction,{content:"O bot não está conectado ao servidor selecionado.",ephemeral:true});
      await interaction.deferUpdate();
      try{
        if(action==="configurar"){
          const channel=await ensureStoreBackupChannel(guild),config=storeBackupConfig(guildId);config.active=true;config.lastError="";await channel.setTopic(storeBackupTag(guildId,true)).catch(()=>{});saveBotSettings();const result=await runStoreBackupForGuild(guildId,{force:true});startStoreBackupScheduler();return interaction.editReply({content:`✅ Backup configurado para **${guild.name}** em <#${channel.id}>. Há uma única mensagem com o arquivo completo, atualizada a cada **10 segundos**.${result?.missingMedia?.length?`\n⚠️ ${result.missingMedia.length} mídia(s) não puderam ser incluídas; consulte /backup-loja → Status.`:""}`,components:[]});
        }
        const config=storeBackupConfig(guildId);
        if(action==="status")return interaction.editReply({content:`🗄️ **Backup de ${guild.name}**\nCanal: ${config?.channelId?`<#${config.channelId}>`:"não configurado"}\nMensagem: ${config?.messageId?`[abrir](https://discord.com/channels/${guildId}/${config.channelId}/${config.messageId})`:"ainda não criada"}\nRotina: ${config?.active?"ativa • atualiza a cada 10 segundos":"pausada ou não configurada"}\nÚltimo salvamento: ${config?.lastBackupAt?new Date(config.lastBackupAt).toLocaleString("pt-BR"):"ainda não salvo"}${config?.lastError?`\nÚltimo erro: ${config.lastError}`:""}${config?.lastMissingMedia?.length?`\nMídias indisponíveis: ${config.lastMissingMedia.length}`:""}`,components:[]});
        if(action==="pausar"){
          if(!config)return interaction.editReply({content:"Este servidor ainda não tem backup configurado.",components:[]});config.active=false;const channel=await guild.channels.fetch(String(config.channelId)).catch(()=>null);if(channel)await channel.setTopic(storeBackupTag(guildId,false)).catch(()=>{});saveBotSettings();startStoreBackupScheduler();return interaction.editReply({content:`⏸️ Backup automático pausado para **${guild.name}**. A mensagem existente e o último arquivo continuam no canal.`,components:[]});
        }
        if(action==="agora"){
          if(!config?.channelId)return interaction.editReply({content:"Configure primeiro com /backup-loja → Configurar backup automático.",components:[]});const result=await runStoreBackupForGuild(guildId,{force:true});return interaction.editReply({content:result?.skipped?"⚠️ O backup já está sendo atualizado; aguarde alguns segundos.":`✅ Backup de **${guild.name}** atualizado em <#${config.channelId}>. ${result?.missingMedia?.length?`${result.missingMedia.length} mídia(s) indisponíveis.`:"Produtos, configurações e mídias foram incluídos."}`,components:[]});
        }
        return interaction.editReply({content:"Ação de backup desconhecida.",components:[]});
      }catch(error){return interaction.editReply({content:`❌ Não consegui concluir o backup de **${guild.name}**: ${error.message}`,components:[]});}
    }
    if(interaction.isButton()&&interaction.customId==="owner-server-type-edit"){
      if(!isOwner(interaction.user.id))return interaction.reply({content:"⛔ Somente o dono pode mudar o tipo deste servidor.",ephemeral:true});
      return interaction.update(ownerPanel(interaction.guildId,true));
    }
    if(interaction.isStringSelectMenu()&&interaction.customId==="owner-server-type"){
      if(!isOwner(interaction.user.id))return replyAfterSelectReset(interaction,{content:"⛔ Somente o dono pode mudar o tipo deste servidor.",ephemeral:true});
      const type=interaction.values[0];if(!SERVER_PROFILE_TYPES.has(type))return replyAfterSelectReset(interaction,{content:"Escolha um tipo válido.",ephemeral:true});
      setServerProfile(interaction.guildId,type);addOwnerLog(interaction,"Definir tipo do servidor",({organization:"Organização",store:"Loja",community:"Comunidade",custom:"Personalizado"})[type]);
      return interaction.update(ownerPanel(interaction.guildId));
    }
    if (interaction.isStringSelectMenu() && interaction.customId === "owner-panel-action") {
      if (!isOwner(interaction.user.id)) return replyAfterSelectReset(interaction, { content: "⛔ Somente o dono pode usar este painel.", ephemeral: true });
      const action = interaction.values[0];
      if(action==="server-profile-required")return replyAfterSelectReset(interaction,{content:"🏷️ Primeiro escolha o tipo deste servidor no menu de cima do Painel do Dono.",ephemeral:true});
      if(action==="org-queues"){
        if(serverProfile(interaction.guildId)?.type!=="organization")return replyAfterSelectReset(interaction,{content:"Configure este servidor como Organização antes de criar as filas.",ephemeral:true});
        await interaction.deferReply({ephemeral:true});try{const created=await publishOrgQueuePanel(interaction.guild);addOwnerLog(interaction,"Criar canais das filas de organização","3 categorias • 18 canais de 1x1 a 6x6");return interaction.editReply(`✅ Criei/atualizei ${Object.keys(created.categories).length} categorias e ${Object.keys(created.panels).length} canais de fila.`);}catch(error){return interaction.editReply({content:`❌ Não consegui criar as filas: ${error.message}\nConfira as permissões do bot e tente novamente.`});}
      }
      if(action==="org-coins")return replyAfterSelectReset(interaction,{content:"🪙 **Administrar pontos de ranking**\nEscolha qualquer membro, inclusive você mesmo. Depois, informe se deseja adicionar ou retirar pontos e a quantidade (de 0 a 1.000.000).",components:[new ActionRowBuilder().addComponents(new UserSelectMenuBuilder().setCustomId("org-coins-user-select").setPlaceholder("Escolha quem vai receber ou perder pontos"))],ephemeral:true});
      if(action==="org-stake-values"){
        const values=orgGuildState(interaction.guildId).stakeValues,modal=new ModalBuilder().setCustomId("org-stake-values-modal").setTitle("⚙️ Valores das filas (1 a 100)");
        modal.addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("org-stake-values-input").setLabel("Moedas, da maior para a menor").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(40).setValue(values.join(", ")).setPlaceholder("100, 50, 25, 15, 10, 5, 1")));
        return interaction.showModal(modal);
      }
      if(action==="org-basic-channels"){
        if(serverProfile(interaction.guildId)?.type!=="organization")return replyAfterSelectReset(interaction,{content:"Configure este servidor como Organização antes de criar os canais.",ephemeral:true});
        await interaction.deferReply({ephemeral:true});try{const created=await createVerificationAndTicketChannels(interaction.guild);addOwnerLog(interaction,"Criar canais de verificação e ticket",`#${created.verification.channelId} • #${created.ticket.channelId}`);return interaction.editReply(`✅ Configurei somente <#${created.verification.channelId}> e <#${created.ticket.channelId}>.`);}catch(error){return interaction.editReply({content:`❌ Não consegui criar os canais: ${error.message}\nConfira as permissões do bot e tente novamente.`});}
      }
      if (action === "loyalty-settings") {
        const settings=loyaltySettingsForGuild(interaction.guildId),lines=LOYALTY_TIERS.map(t=>`${t.emoji} **${t.name}** — ${t.points} compra(s) — ${settings.roles[t.key]?`<@&${settings.roles[t.key]}>`:"cargo não configurado"} — **${Number(settings.discounts[t.key]||0)}% OFF**`).join("\n");
        return replyAfterSelectReset(interaction, {content:`🏆 **Níveis e descontos de clientes • ${interaction.guild.name}**\nCada compra confirmada vale 1 ponto. Descontos do nível não acumulam com cupom: o cliente recebe o maior dos dois.\n\n${lines}\n\nUse /configurar-niveis para selecionar cargo e desconto de cada nível.`,ephemeral:true});
      }
      if (action === "manage-products") {
        return replyAfterSelectReset(interaction, { ...adminPanel(), ephemeral: true });
      }
      if (action === "manage-downloads") {
        if(!products.length)return replyAfterSelectReset(interaction,{content:"Cadastre um produto primeiro.",ephemeral:true});
        return replyAfterSelectReset(interaction,{content:"📥 **Download do botão de suporte**\nEscolha como deseja configurar a entrega:",components:[new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId("owner-download-mode:file").setLabel("📁 Selecionar arquivo").setStyle(ButtonStyle.Primary),new ButtonBuilder().setCustomId("owner-download-mode:link").setLabel("🔗 Mandar link").setStyle(ButtonStyle.Secondary))],ephemeral:true});
      }
      if (action === "remove-category") {
        const options=stores.slice(0,25).map(store=>({label:String(store.name).slice(0,100),description:`${products.filter(p=>p.storeId===store.id).length} produto(s)`,value:store.id}));
        if(!options.length)return replyAfterSelectReset(interaction,{content:"Não há lojas cadastradas.",ephemeral:true});
        return replyAfterSelectReset(interaction,{content:"🗂️ **Remover categoria**\nPrimeiro escolha a loja. Depois, selecione a categoria dessa loja que deseja remover.",components:[new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId("owner-category-store").setPlaceholder("Escolha a loja").addOptions(options))],ephemeral:true});
      }
      if (action === "manage-stores") {
        const list = stores.map((st, i) => `${i + 1}. **${st.name}** — ${st.active ? "🟢 Ativa" : "🔴 Inativa"}`).join("\n") || "Nenhuma loja cadastrada.";
        return replyAfterSelectReset(interaction, { content: `🏪 **Gerenciamento de lojas**\n${list}\n\nEscolha uma ação:`, components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId("store-management-action").setPlaceholder("Gerenciar lojas").addOptions({ label: "Criar loja", value: "create", emoji: "➕" }, { label: "Ativar/desativar loja", value: "toggle", emoji: "🔄" }, { label: "Ativar/desativar categorias", value: "categories", emoji: "🗂️" }, { label: "Excluir loja", value: "delete", emoji: "🗑️" }))], ephemeral: true });
      }
      if (action === "claim-product") {
        const claimable = products.filter(p => p.link || p.fileDelivery?.channelId && p.fileDelivery?.messageId);
        if (!claimable.length) return replyAfterSelectReset(interaction, { content: "Ainda não há produtos com link ou arquivo de entrega configurado.", ephemeral: true });
        const options = claimable.slice(0, 25).map(p => ({ label: String(p.name).slice(0, 100), description: `Receber sem pagamento • ${money(p.cents)}`.slice(0, 100), value: p.id }));
        return replyAfterSelectReset(interaction, { content: "👑 **Retirada de produto sem pagamento**\nSelecione o produto. O bot enviará o link ou arquivo somente para você, sem criar pedido ou cobrança.", components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId("owner-claim-product-select").setPlaceholder("Escolha o produto que deseja receber").addOptions(options))], ephemeral: true });
      }
      if (action === "stock-history") {
        const lines = stockMovements.slice(0, 15).map(m => `• <t:${Math.floor(new Date(m.at).getTime()/1000)}:f> — **${m.productName}** — ${m.type} (${m.quantity > 0 ? "+" : ""}${m.quantity}) — ${m.before} → ${m.after} — <@${m.userId}>`).join("\n");
        return replyAfterSelectReset(interaction, { embeds: [new EmbedBuilder().setTitle("📚 Histórico de estoque").setDescription((lines || "Nenhuma movimentação registrada ainda.").slice(0, 4000)).setColor(0x5865f2).setFooter({ text: "Últimas 15 movimentações • histórico salvo em stock-movements.json" })], ephemeral: true });
      }
      if (action === "finance") {
        const entries = Object.entries(orders).sort((a,b) => new Date(b[1]?.confirmedAt || b[1]?.createdAt || 0) - new Date(a[1]?.confirmedAt || a[1]?.createdAt || 0));
        const confirmed = entries.filter(([,o]) => orderRevenueCents(o)>0);
        const total = confirmed.reduce((sum, [,o]) => sum + orderRevenueCents(o), 0);
        const statusMenu = new StringSelectMenuBuilder().setCustomId("owner-orders-filter").setPlaceholder("Filtrar pedidos").addOptions(
          { label: "Todos", value: "all" }, { label: "Pendentes", value: "pending" }, { label: "Pagos", value: "paid" }, { label: "Cancelados", value: "cancelled" }, { label: "Recusados", value: "refused" }
        );
        const recent = entries.slice(0, 10).map(([id,o]) => `• ${o.confirmed ? "✅" : o.cancelled ? "⚫" : o.refusedAt ? "❌" : "🕒"} \`${id}\` — <@${o.userId || "0"}> — ${productById(o.productId)?.name || "Produto removido"} — ${o.confirmed ? "Pago" : o.cancelled ? "Cancelado" : o.refusedAt ? "Recusado" : "Pendente"}`).join("\n") || "Nenhum pedido registrado.";
        const excluded=(v3Data.excludedRevenueProductIds||[]).map(id=>productById(id)?.name||id).slice(0,10);
        const rows=[new ActionRowBuilder().addComponents(statusMenu),new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId("finance-reset-start").setLabel("Zerar totais de renda").setStyle(ButtonStyle.Danger),new ButtonBuilder().setCustomId("finance-product-settings").setLabel("Produtos incluídos nas rendas").setStyle(ButtonStyle.Secondary))];
        return replyAfterSelectReset(interaction, { embeds: [new EmbedBuilder().setTitle("💰 Financeiro e pedidos").setColor(0x2ecc71).addFields({name:"Vendas contabilizadas desde o reset",value:String(confirmed.length),inline:true},{name:"Renda contabilizada",value:money(total),inline:true},{name:"Pedidos desde o reset",value:String(ordersSinceRevenueReset(entries.map(([,order])=>order)).length),inline:true},{name:"Produtos fora da renda",value:excluded.join(", ").slice(0,1024)||"Nenhum",inline:false},{name:"Pedidos recentes",value:recent.slice(0, 1024)})], components: rows, ephemeral: true });
      }
      if (action === "tickets") {
        const tickets = interaction.guild.channels.cache.filter(c => c.type === ChannelType.GuildText && String(c.topic || "").startsWith("MSA:") && !String(c.topic || "").startsWith("MSA:cart:"));
        const lines = tickets.map(c => `• ${c.topic.startsWith("MSA:sale:") ? "🛒 Venda" : "🎧 Suporte"}: ${c} — <#${c.id}>`).slice(0, 25);
        return replyAfterSelectReset(interaction, { embeds: [new EmbedBuilder().setTitle("🎟️ Tickets abertos").setDescription(lines.join("\n") || "Não encontrei tickets abertos no servidor.").setColor(0x3498db)], ephemeral: true });
      }
      if (action === "logs") {
        const lines = ownerLogs.slice(0, 15).map(l => `• <t:${Math.floor(new Date(l.at).getTime()/1000)}:f> — <@${l.userId}> — **${l.action}**: ${l.details}`).join("\n");
        return replyAfterSelectReset(interaction, { embeds: [new EmbedBuilder().setTitle("📋 Registro de ações administrativas").setDescription((lines || "Ainda não há ações registradas.").slice(0, 4000)).setColor(0x5865f2)], ephemeral: true });
      }
      if (action === "moderation") {
        return replyAfterSelectReset(interaction, { content: "🛡️ **Moderação de usuários** — escolha uma ação:", components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId("owner-moderation-action").setPlaceholder("Escolha a ação").addOptions(
          { label: "Banir usuário", value: "ban-user", emoji: "🔨" },
          { label: "Desbanir usuário", value: "unban-user", emoji: "🔓" },
          { label: "Aplicar timeout", value: "timeout-user", emoji: "⏳" }
        ))], ephemeral: true });
      }
      if (action === "announcement") {
        const config = recurringNotificationConfig();
        const menu = new StringSelectMenuBuilder().setCustomId("owner-notification-menu").setPlaceholder("Configurar notificações").addOptions(
          { label: "Editar texto e intervalo", value: "edit", emoji: "✏️" },
          { label: "Escolher canal de envio", value: "channel", emoji: "#️⃣" },
          { label: config.enabled ? "Pausar mensagens recorrentes" : "Ativar mensagens recorrentes", value: "toggle", emoji: config.enabled ? "⏸️" : "▶️" },
          { label: "Enviar anúncio agora", value: "send-now", emoji: "📣" }
        );
        const status = config.enabled ? "Ativas" : "Pausadas";
        const text = String(config.message || "(nenhum texto definido)").slice(0, 700);
        const channel = botSettings.notificationChannelId ? `<#${botSettings.notificationChannelId}>` : "não configurado";
        return replyAfterSelectReset(interaction, { content: `📢 **Painel de notificações**\nStatus: **${status}** • Intervalo: **${Math.max(30, Number(config.intervalMinutes) || 30)} min**\nCanal: ${channel}\nTexto atual: ${text}\n\nDMs recorrentes só vão para quem ativar com o comando notificacoes ativadas:true.`, components: [new ActionRowBuilder().addComponents(menu)], ephemeral: true });
      }
      if (action === "pix-settings") {
        const modal = new ModalBuilder().setCustomId("owner-pix-settings").setTitle("💳 Configurações do Pix");
        modal.addComponents(
          new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("pix-key").setLabel("Chave Pix (CPF, e-mail, telefone ou aleatória)").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(200).setValue(String(pixSettings.key || "").slice(0, 200))),
          new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("pix-name").setLabel("Nome do recebedor").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(25).setValue(String(pixSettings.name || "").slice(0, 25))),
          new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("pix-city").setLabel("Cidade do recebedor").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(15).setValue(String(pixSettings.city || "CAMPO GRANDE").slice(0, 15)))
        );
        return interaction.showModal(modal);
      }
      if (action === "manage-coupons") {
        const list = Object.values(coupons).slice(0, 15).map(c => `• **${c.code}** — ${c.percent}% de desconto — resgates: ${c.used || 0}/${c.maxUses} — ${c.expiresAt && Date.now() >= new Date(c.expiresAt).getTime() ? "Expirado" : "Ativo"}`).join("\n") || "Nenhum cupom cadastrado.";
        return replyAfterSelectReset(interaction, { content: `🎟️ **Gerenciamento de cupons**\n${list}\n\nEscolha uma ação:`, components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId("coupon-admin-action").setPlaceholder("Gerenciar cupons").addOptions(
          { label: "Criar cupom", value: "create", emoji: "➕" },
          { label: "Excluir cupom", value: "delete", emoji: "🗑️" }
        ))], ephemeral: true });
      }
      if (action === "advanced-stats") {
        const confirmed = financeRevenueOrders();
        const revenue = confirmed.reduce((sum, o) => sum + orderRevenueCents(o), 0);
        const customers = new Set(confirmed.map(o => o.userId).filter(Boolean));
        const counts = {},excluded=new Set(v3Data.excludedRevenueProductIds||[]);
        for (const o of confirmed) for(const item of (Array.isArray(o.items)&&o.items.length?o.items:[{productId:o.productId,quantity:1}])) if(!excluded.has(String(item.productId||""))) counts[item.productId] = (counts[item.productId] || 0) + Math.max(1,Number(item.quantity||1));
        const top = Object.entries(counts).sort((a,b) => b[1]-a[1]).slice(0,5).map(([id,n]) => `• ${productById(id)?.name || "Produto removido"}: ${n} venda(s)`).join("\n") || "Sem vendas confirmadas.";
        return replyAfterSelectReset(interaction, { embeds: [new EmbedBuilder().setTitle("📊 Estatísticas avançadas").setColor(0x5865f2).addFields(
          { name: "Faturamento confirmado", value: money(revenue), inline: true },
          { name: "Vendas confirmadas", value: String(confirmed.length), inline: true },
          { name: "Clientes únicos", value: String(customers.size), inline: true },
          { name: "Produtos cadastrados", value: String(products.length), inline: true },
          { name: "Mais vendidos", value: top }
        )], ephemeral: true });
      }
      if (action === "team" || action === "role-access") {
        const roles = interaction.guild.roles.cache.filter(r=>r.id!==interaction.guild.id).sort((a,b)=>b.position-a.position).first(25);
        const options = roles.map(r=>({label:r.name.slice(0,100),value:r.id,description:`${Object.entries(roleAccess[r.id]||{}).filter(([,v])=>v).length} permissões ativas`}));
        return replyAfterSelectReset(interaction, { content: "👥 **Gerenciador de cargos e permissões**\nCrie um cargo novo ou selecione um cargo existente para definir o que ele pode fazer. A confirmação de pagamento é uma permissão separada.", components:[new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId("owner-role-pick").setPlaceholder("Escolha o cargo para configurar").addOptions(options)), new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId("owner-create-role").setLabel("➕ Criar cargo").setStyle(ButtonStyle.Success))], ephemeral:true });
      }
      if (action === "verification-config") {
        const roles=interaction.guild.roles.cache.filter(r=>r.id!==interaction.guild.id).sort((a,b)=>b.position-a.position).first(25);
        const channels=interaction.guild.channels.cache.filter(c=>c.type===ChannelType.GuildText).first(25);
        return replyAfterSelectReset(interaction, {content:"🛡️ **Configurar verificação**\nEscolha primeiro o cargo que será entregue quando a pessoa clicar no botão.",components:[new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId("owner-verify-role").setPlaceholder("Cargo que será entregue").addOptions(roles.map(r=>({label:r.name.slice(0,100),value:r.id}))))],ephemeral:true});
      }
      if (action === "privacy") {
        const channels=interaction.guild.channels.cache.filter(c=>c.type===ChannelType.GuildText).first(25);
        return replyAfterSelectReset(interaction, {content:"🔒 **Privatizar canais**\nSelecione o canal que continuará público para a verificação. Os demais canais terão @everyone sem acesso; cargos com permissão de visualização configurada poderão acessar os canais selecionados.",components:[new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId("owner-public-verify-channel").setPlaceholder("Canal público de verificação").addOptions(channels.map(c=>({label:c.name.slice(0,100),value:c.id}))))],ephemeral:true});
      }
      if (action === "seller-queue") {
        const rows=Object.entries(sellerState.stats||{}).map(([id,st])=>`• <@${id}> — recebidas: ${st.received||0} | confirmadas: ${st.confirmed||0} | recusadas: ${st.refused||0}`).join("\n")||"Sem dados de vendedores ainda.";
        return replyAfterSelectReset(interaction, {content:`🧑‍💼 **Fila de vendedores**\n${sellerQueueText()}\n\n**Métricas**\n${rows}`.slice(0,1900),ephemeral:true});
      }
      if (action === "maintenance") {
        botSettings.maintenance = !botSettings.maintenance;
        saveJson(settingsFile, botSettings);
        addOwnerLog(interaction, botSettings.maintenance ? "Modo manutenção ativado" : "Modo manutenção desativado", "Controle de compras da loja");
        return replyAfterSelectReset(interaction, { content: botSettings.maintenance ? "🔴 Modo manutenção ativado. Novas compras serão bloqueadas." : "🟢 Modo manutenção desativado. As compras estão liberadas.", ephemeral: true });
      }
      if (action === "backup") {
        const snapshot = { createdAt: new Date().toISOString(), products, orders, coupons, pixSettings, botSettings, ownerLogs };
        const file = new AttachmentBuilder(Buffer.from(JSON.stringify(snapshot, null, 2), "utf8"), { name: `phzinnn-backup-${Date.now()}.json` });
        return replyAfterSelectReset(interaction, { content: "💾 Backup dos dados atuais. Guarde o arquivo em local seguro; ele contém configurações comerciais e dados de pedidos.", files: [file], ephemeral: true });
      }
      if (action === "export-report") {
        const rows = [["pedido","usuario","produto","valor_centavos","confirmado","criado_em","confirmado_em"]];
        for (const [id,o] of Object.entries(orders)) rows.push([id,o.userId || "",productById(o.productId)?.name || "Produto removido",orderRevenueCents(o),Boolean(o.confirmed),o.createdAt || "",o.confirmedAt || ""]);
        const csv = rows.map(row => row.map(v => `"${String(v ?? "").replace(/"/g,'""')}"`).join(",")).join("\r\n");
        const file = new AttachmentBuilder(Buffer.from("\uFEFF" + csv, "utf8"), { name: `relatorio-phzinnn-${Date.now()}.csv` });
        return replyAfterSelectReset(interaction, { content: "📈 Relatório de pedidos exportado em CSV.", files: [file], ephemeral: true });
      }
      if (action === "store-banner") {
        const menu = new StringSelectMenuBuilder()
          .setCustomId("owner-store-banner-pick")
          .setPlaceholder("Escolha em qual loja o banner aparecerá")
          .addOptions(stores.slice(0, 25).map(st => ({
            label: st.name.slice(0, 100),
            value: st.id,
            description: st.bannerUrl ? "Já possui banner — selecionar para trocar/remover" : "Sem banner cadastrado"
          })));
        return replyAfterSelectReset(interaction, {
          content: "🖼️ **Banner por loja**\\nSelecione a loja que receberá o banner. Cada loja pode ter seu próprio banner.",
          components: [new ActionRowBuilder().addComponents(menu)],
          ephemeral: true
        });
      }
      if (action === "channel-settings") {
        const menu = new StringSelectMenuBuilder().setCustomId("owner-channel-management").setPlaceholder("Escolha uma ação de canais").addOptions(
          { label: "Configurar boas-vindas e compras", value: "configure", emoji: "⚙️" },
          { label: "Remover configuração de um canal", value: "clear", emoji: "🧹" },
          { label: "Excluir canal do servidor", value: "delete", emoji: "🗑️" }
        );
        return replyAfterSelectReset(interaction, { content: "📣 **Gerenciar canais**\nEscolha se deseja alterar as configurações, limpar as referências do bot ou excluir um canal do servidor.", components: [new ActionRowBuilder().addComponents(menu)], ephemeral: true });
      }
      if (action === "create-product") {
        const modal = new ModalBuilder().setCustomId("product-add-owner").setTitle("👑 Criar produto");
        modal.addComponents(
          new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("name").setLabel("Nome do produto").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(80)),
          new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("price").setLabel("Preço em reais (ex.: 9,90)").setStyle(TextInputStyle.Short).setRequired(true)),
          new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("link").setLabel("Link ou domínio (opcional)").setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(400)),
          new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("quantity").setLabel("Quantidade inicial em estoque (0 se esgotado)").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(7).setValue("0")),
          new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("category").setLabel("Categoria do produto").setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(50))
        );
        return interaction.showModal(modal);
      }
      if (action === "ban-user") {
        const modal = new ModalBuilder().setCustomId("owner-ban-user").setTitle("🔨 Banir usuário");
        modal.addComponents(
          new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("user-id").setLabel("ID do usuário Discord").setStyle(TextInputStyle.Short).setRequired(true).setMinLength(17).setMaxLength(20)),
          new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("reason").setLabel("Motivo do banimento").setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(400))
        );
        return interaction.showModal(modal);
      }
    }

    if(interaction.isUserSelectMenu()&&interaction.customId==="org-coins-user-select"){
      if(!isOwner(interaction.user.id))return replyAfterSelectReset(interaction,{content:"⛔ Somente o dono pode administrar moedas.",ephemeral:true});
      const userId=interaction.values[0],modal=new ModalBuilder().setCustomId(`org-coins-edit:${userId}`).setTitle("🪙 Pontos de ranking");
      modal.addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("org-coins-action").setLabel("Ação: adicionar ou retirar").setStyle(TextInputStyle.Short).setRequired(true).setPlaceholder("adicionar")),new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("org-coins-amount").setLabel("Quantidade de pontos (0 a 1.000.000)").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(7).setPlaceholder("Ex.: 25")));
      return interaction.showModal(modal);
    }
    if(interaction.isModalSubmit()&&interaction.customId==="org-stake-values-modal"){
      if(!isOwner(interaction.user.id))return interaction.reply({content:"⛔ Somente o dono pode configurar os valores das filas.",ephemeral:true});
      let values;try{values=parseOrgStakeValues(interaction.fields.getTextInputValue("org-stake-values-input"));}catch(error){return interaction.reply({content:`❌ ${error.message}`,ephemeral:true});}
      const state=orgGuildState(interaction.guildId);state.stakeValues=values;saveOrgQueueState();await interaction.deferReply({ephemeral:true});
      let updated="";if(Object.keys(state.panels||{}).length){const result=await publishOrgQueuePanel(interaction.guild);updated=` Atualizei as filas em ${Object.keys(result.panels).length} canais.`;}
      addOwnerLog(interaction,"Configurar valores das filas",values.join(", "));return interaction.editReply(`✅ Valores salvos em ordem decrescente: **${values.join(", ")}** moedas.${updated}`);
    }
    if(interaction.isModalSubmit()&&interaction.customId.startsWith("org-coins-edit:")){
      if(!isOwner(interaction.user.id))return interaction.reply({content:"⛔ Somente o dono pode administrar moedas.",ephemeral:true});
      const userId=interaction.customId.slice("org-coins-edit:".length),raw=String(interaction.fields.getTextInputValue("org-coins-action")||"").trim().toLocaleLowerCase("pt-BR"),amount=Number(interaction.fields.getTextInputValue("org-coins-amount")),actions={dar:"add",conceder:"add",adicionar:"add",somar:"add",remover:"remove",retirar:"remove",subtrair:"remove"},action=actions[raw];
      if(!action||!Number.isInteger(amount)||amount<0||amount>1000000)return interaction.reply({content:"Ação inválida. Use adicionar ou retirar e informe uma quantidade de 0 a 1.000.000.",ephemeral:true});
      const state=orgGuildState(interaction.guildId),before=Math.max(0,Number(state.wallets[userId])||0);state.wallets[userId]=action==="add"?before+amount:Math.max(0,before-amount);saveOrgQueueState();await refreshOrgQueuePanel(interaction.guildId);
      const member=await interaction.guild.members.fetch(userId).catch(()=>null),verb=action==="add"?"adicionados":"retirados";addOwnerLog(interaction,"Administrar pontos de ranking",`${member?.user?.tag||userId} • ${raw} ${amount} • saldo ${state.wallets[userId]}`);return interaction.reply({content:`✅ **${amount}** ponto(s) ${verb} de ${member||`<@${userId}>`}. Novo saldo: **${state.wallets[userId]}** ponto(s).`,ephemeral:true});
    }

    if (interaction.isStringSelectMenu() && interaction.customId === "owner-orders-filter") {
      if (!isOwner(interaction.user.id)) return replyAfterSelectReset(interaction, { content: "⛔ Somente o dono pode consultar pedidos.", ephemeral: true });
      const status = interaction.values[0];
      const entries = Object.entries(orders).filter(([, order]) => {
        if (status === "paid") return Boolean(order?.confirmed);
        if (status === "cancelled") return Boolean(order?.cancelled);
        if (status === "refused") return Boolean(order?.refusedAt);
        if (status === "pending") return Boolean(order && !order.confirmed && !order.cancelled && !order.refusedAt);
        return Boolean(order);
      }).sort((a,b) => new Date(b[1]?.confirmedAt || b[1]?.createdAt || 0) - new Date(a[1]?.confirmedAt || a[1]?.createdAt || 0)).slice(0, 15);
      const labels = { all: "Todos", pending: "Pendentes", paid: "Pagos", cancelled: "Cancelados", refused: "Recusados" };
      const rows = entries.map(([id, order]) => `• ${order.confirmed ? "✅ Pago" : order.cancelled ? "⚫ Cancelado" : order.refusedAt ? "❌ Recusado" : "🕒 Pendente"} — \`${id}\` — <@${order.userId || "0"}> — ${productById(order.productId)?.name || "Produto removido"} — ${money(order.cents ?? productById(order.productId)?.cents ?? 0)}`).join("\n") || "Nenhum pedido encontrado nesse filtro.";
      const menu = new StringSelectMenuBuilder().setCustomId("owner-orders-filter").setPlaceholder("Filtrar pedidos").addOptions(
        { label: "Todos", value: "all" }, { label: "Pendentes", value: "pending" }, { label: "Pagos", value: "paid" }, { label: "Cancelados", value: "cancelled" }, { label: "Recusados", value: "refused" }
      );
      return interaction.update({ content: `🧾 **${labels[status] || "Pedidos"}** • mostrando até 15\n${rows.slice(0, 1700)}`, components: [new ActionRowBuilder().addComponents(menu)] });
    }
    if (interaction.isStringSelectMenu() && interaction.customId === "support-quick-reply-select") {
      if (!interaction.channel || !String(interaction.channel.topic || "").startsWith("MSA:support:")) return replyAfterSelectReset(interaction, { content: "Respostas rápidas só funcionam em tickets de suporte.", ephemeral: true });
      if (!can(interaction.member, "replyTickets") && !hasRole(interaction.member, supportRoleName)) return replyAfterSelectReset(interaction, { content: "⛔ Só a equipe de suporte pode enviar respostas rápidas.", ephemeral: true });
      const replies = {
        received: "Recebemos sua mensagem. Vamos verificar e responder por aqui.",
        checking: "Estamos analisando seu caso. Obrigado por aguardar.",
        details: "Pode enviar mais detalhes ou uma captura de tela. Não compartilhe senhas nem dados pessoais.",
        resolved: "Seu atendimento foi concluído. Se ainda precisar de ajuda, abra um novo ticket."
      };
      const message = replies[interaction.values[0]];
      if (!message) return replyAfterSelectReset(interaction, { content: "Resposta rápida inválida.", ephemeral: true });
      await interaction.channel.send({ content: message, allowedMentions: { parse: [] } });
      return replyAfterSelectReset(interaction, { content: "✅ Resposta enviada no ticket.", ephemeral: true });
    }
    if (interaction.isStringSelectMenu() && interaction.customId === "customer-download-select") {
      return sendPurchasedProductDownload(interaction,interaction.values[0]);
    }
    if(interaction.isUserSelectMenu()&&interaction.customId==="user-referral-select"){
      const friend=await client.users.fetch(interaction.values[0]).catch(()=>null);
      if(!friend||friend.bot||friend.id===interaction.user.id)return replyAfterSelectReset(interaction,{content:"Escolha outra pessoa. Não é possível indicar a si mesmo ou bots.",ephemeral:true});
      if(v3Data.referrals[friend.id])return replyAfterSelectReset(interaction,{content:"Essa pessoa já foi indicada anteriormente.",ephemeral:true});
      v3Data.referrals[friend.id]=interaction.user.id;saveV3();auditAction(interaction.user.id,"Indicação registrada",`${interaction.user.id} indicou ${friend.id}`,interaction.guild);
      return replyAfterSelectReset(interaction,{content:`🤝 Indicação registrada. Quando <@${friend.id}> concluir a primeira compra confirmada, você receberá 50 pontos.`,ephemeral:true});
    }
    if(interaction.isStringSelectMenu()&&interaction.customId==="user-favorite-add"){
      const product=productById(interaction.values[0]);if(!product)return replyAfterSelectReset(interaction,{content:"Produto não encontrado.",ephemeral:true});
      const list=v3Data.favorites[interaction.user.id]=Array.isArray(v3Data.favorites[interaction.user.id])?v3Data.favorites[interaction.user.id]:[];
      if(!list.includes(product.id))list.push(product.id);saveV3();return replyAfterSelectReset(interaction,{content:`⭐ **${product.name}** adicionado aos seus favoritos.`,ephemeral:true});
    }
    if(interaction.isStringSelectMenu()&&interaction.customId==="user-favorite-remove"){
      const product=productById(interaction.values[0]);if(!product)return replyAfterSelectReset(interaction,{content:"Produto não encontrado.",ephemeral:true});
      v3Data.favorites[interaction.user.id]=(v3Data.favorites[interaction.user.id]||[]).filter(id=>id!==product.id);saveV3();return replyAfterSelectReset(interaction,{content:`🗑️ **${product.name}** removido dos seus favoritos.`,ephemeral:true});
    }
    if(interaction.isStringSelectMenu()&&interaction.customId==="cart-add-product"){
      const ownerId=String(interaction.channel?.topic||"").startsWith("MSA:cart:")?String(interaction.channel.topic).slice("MSA:cart:".length):"";
      if(ownerId!==interaction.user.id)return replyAfterSelectReset(interaction,{content:"Este carrinho pertence a outra pessoa.",ephemeral:true});
      const product=productById(interaction.values[0]);if(!product)return replyAfterSelectReset(interaction,{content:"Produto não encontrado.",ephemeral:true});
      await interaction.deferUpdate();
      try{const result=await addProductToCartChannel(interaction.guild,interaction.user,product,1);return interaction.followUp({content:result.duplicate?`ℹ️ **${product.name} já está no seu carrinho.**`:`✅ **${product.name}** adicionado ao carrinho.`,ephemeral:true});}
      catch(error){return interaction.followUp({content:`❌ ${error.message}`,ephemeral:true});}
    }
    if(interaction.isStringSelectMenu()&&interaction.customId==="cart-edit-product"){
      const ownerId=String(interaction.channel?.topic||"").startsWith("MSA:cart:")?String(interaction.channel.topic).slice("MSA:cart:".length):"";
      if(ownerId!==interaction.user.id)return replyAfterSelectReset(interaction,{content:"Este carrinho pertence a outra pessoa.",ephemeral:true});
      const product=productById(interaction.values[0]),item=cartFor(interaction.user.id).find(entry=>entry.productId===product?.id);if(!product||!item)return replyAfterSelectReset(interaction,{content:"Produto não encontrado no carrinho.",ephemeral:true});
      const modal=new ModalBuilder().setCustomId(`cart-edit-quantity:${product.id}`).setTitle("📦 Editar produto do carrinho");
      modal.addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("quantity").setLabel("Nova quantidade (0 remove o produto)").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(3).setValue(String(item.quantity))));
      return interaction.showModal(modal);
    }
    if(interaction.isStringSelectMenu()&&interaction.customId==="user-cart-add-product"){
      const product=productById(interaction.values[0]);if(!product)return replyAfterSelectReset(interaction,{content:"Produto não encontrado.",ephemeral:true});
      await interaction.deferUpdate();try{const result=await addProductToCartChannel(interaction.guild,interaction.user,product,1);if(result.duplicate)return interaction.followUp({content:`ℹ️ **${product.name}** já está no seu carrinho e não foi adicionado outra vez. Para mudar a quantidade, abra a opção de editar quantidade no carrinho.`,ephemeral:true});const components=result.firstItem?[new ActionRowBuilder().addComponents(new ButtonBuilder().setLabel("🛒 Ir para o carrinho").setStyle(ButtonStyle.Link).setURL(`https://discord.com/channels/${interaction.guildId}/${result.channel.id}`))]:[];return interaction.followUp({content:`✅ **${product.name}** foi adicionado ao seu carrinho.`,...(components.length?{components}:{}),ephemeral:true});}catch(error){return interaction.followUp({content:`❌ ${error.message}`,ephemeral:true});}
    }
    if(interaction.isStringSelectMenu()&&interaction.customId==="user-cart-edit-quantity"){
      const product=productById(interaction.values[0]),item=cartFor(interaction.user.id).find(entry=>entry.productId===product?.id);if(!product||!item)return replyAfterSelectReset(interaction,{content:"Produto não encontrado no carrinho.",ephemeral:true});
      const modal=new ModalBuilder().setCustomId(`user-cart-edit-quantity:${product.id}`).setTitle("📦 Alterar quantidade");
      modal.addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("quantity").setLabel("Nova quantidade (0 remove o produto)").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(3).setValue(String(item.quantity))));
      return interaction.showModal(modal);
    }
    if(interaction.isStringSelectMenu()&&interaction.customId==="user-cart-remove-product"){
      const cart=cartFor(interaction.user.id),item=cart.find(i=>i.productId===interaction.values[0]);if(!item)return replyAfterSelectReset(interaction,{content:"Esse produto não está mais no carrinho.",ephemeral:true});
      v3Data.carts[interaction.user.id]=cart.filter(i=>i!==item);saveV3();const channel=cartChannelFor(interaction.guild,interaction.user.id);if(channel)await updateCartChannel(interaction.guild,interaction.user,channel);return replyAfterSelectReset(interaction,{content:`🗑️ **${productById(item.productId)?.name||"Produto"}** removido do carrinho.`,ephemeral:true});
    }
    if(interaction.isStringSelectMenu()&&interaction.customId==="user-review-order"){
      const order=orders[interaction.values[0]];if(!order||order.userId!==interaction.user.id||!order.confirmed||v3Data.reviews.some(r=>r.orderId===order.id))return replyAfterSelectReset(interaction,{content:"Esse pedido não pode ser avaliado ou já recebeu uma avaliação.",ephemeral:true});
      return replyAfterSelectReset(interaction,{content:`⭐ Avalie o pedido **${order.id}** de 1 a 5 estrelas:`,components:[new ActionRowBuilder().addComponents([1,2,3,4,5].map(rating=>new ButtonBuilder().setCustomId(`user-review-rate:${order.id}:${rating}`).setLabel("⭐ ".repeat(rating).trim()).setStyle(rating>=4?ButtonStyle.Success:ButtonStyle.Secondary)))] ,ephemeral:true});
    }
    if (interaction.isStringSelectMenu() && interaction.customId.startsWith("ticket-download-select:")) {
      const orderId=interaction.customId.slice("ticket-download-select:".length),order=orders[orderId],productId=interaction.values[0];
      if(!order||!order.confirmed||order.userId!==interaction.user.id)return replyAfterSelectReset(interaction,{content:"Este download não está disponível para esta conta.",ephemeral:true});
      const item=(order.items||[{productId:order.productId,quantity:1}]).find(x=>x.productId===productId),product=item?.productSnapshot||order.productSnapshot||productById(productId),file=product?.fileDelivery;
      if(!item)return replyAfterSelectReset(interaction,{content:"Produto não encontrado neste pedido.",ephemeral:true});
      if(!file?.channelId||!file?.messageId){const link=String(product?.link||"");if(/^https?:\/\//i.test(link))return replyAfterSelectReset(interaction,{content:`🔗 **${product.name||"Produto"}**\n${link}`,ephemeral:true});return replyAfterSelectReset(interaction,{content:"Não encontrei o arquivo desse produto. Fale com o suporte pelo ticket.",ephemeral:true});}
      await interaction.deferReply({ephemeral:true});
      try{const storage=await client.channels.fetch(file.channelId),stored=storage?.isTextBased()?await storage.messages.fetch(file.messageId):null,attachment=stored?.attachments?.first();if(!attachment)throw new Error("Arquivo não encontrado no armazenamento.");const response=await fetch(attachment.url);if(!response.ok)throw new Error("Falha ao baixar arquivo.");const buffer=Buffer.from(await response.arrayBuffer());return interaction.editReply({content:`📥 **${product.name||"Produto"}** • arquivo enviado com segurança.`,files:[new AttachmentBuilder(buffer,{name:attachment.name||file.fileName||"produto-download"})]});}
      catch(error){console.error("Falha no download pelo ticket:",error.message);return interaction.editReply({content:"Não consegui preparar o download agora. Peça ajuda no ticket ou acesse sua biblioteca no site."});}
    }
    if (interaction.isStringSelectMenu() && interaction.customId === "owner-notification-menu") {
      if (!isOwner(interaction.user.id)) return replyAfterSelectReset(interaction, { content: "⛔ Somente o dono pode configurar notificações.", ephemeral: true });
      const action = interaction.values[0];
      if (action === "edit") {
        const config = recurringNotificationConfig();
        const modal = new ModalBuilder().setCustomId("owner-recurring-message").setTitle("📢 Texto e intervalo");
        modal.addComponents(
          new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("message").setLabel("Texto da mensagem recorrente").setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(1800).setValue(String(config.message || "").slice(0, 1800))),
          new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("interval").setLabel("Intervalo em minutos (mínimo 30)").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(5).setValue(String(Math.max(30, Number(config.intervalMinutes) || 30))))
        );
        return interaction.showModal(modal);
      }
      if (action === "channel") {
        const menu = new ChannelSelectMenuBuilder().setCustomId("owner-recurring-channel").setPlaceholder("Escolha o canal que receberá a mensagem").setMinValues(1).setMaxValues(1);
        return replyAfterSelectReset(interaction, { content: "📢 Selecione o canal de texto para os avisos recorrentes.", components: [new ActionRowBuilder().addComponents(menu)], ephemeral: true });
      }
      if (action === "toggle") {
        const config = recurringNotificationConfig();
        if (!config.enabled && (!String(config.message || "").trim() || !botSettings.notificationChannelId)) return replyAfterSelectReset(interaction, { content: "Configure primeiro o texto e o canal de envio.", ephemeral: true });
        config.enabled = !config.enabled;
        config.intervalMinutes = Math.max(30, Number(config.intervalMinutes) || 30);
        config.nextSendAt = config.enabled ? Date.now() + config.intervalMinutes * 60 * 1000 : 0;
        saveBotSettings();
        addOwnerLog(interaction, config.enabled ? "Ativar avisos recorrentes" : "Pausar avisos recorrentes", `${config.intervalMinutes} minuto(s)`);
        return replyAfterSelectReset(interaction, { content: config.enabled ? `✅ Avisos ativados. A primeira mensagem será enviada em ${config.intervalMinutes} minutos; depois, nesse intervalo.` : "⏸️ Avisos recorrentes pausados.", ephemeral: true });
      }
      if (action === "send-now") {
        const modal = new ModalBuilder().setCustomId("owner-announcement").setTitle("📢 Enviar anúncio");
        modal.addComponents(
          new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("channel-id").setLabel("ID do canal de texto").setStyle(TextInputStyle.Short).setRequired(true).setMinLength(17).setMaxLength(20)),
          new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("title").setLabel("Título do anúncio").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(200)),
          new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("message").setLabel("Mensagem do anúncio").setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(3000))
        );
        return interaction.showModal(modal);
      }
    }
    if(interaction.isButton()&&interaction.customId==="promoter-public-panel-open"){
      const type=promoterTypeForMember(interaction.member);if(!type)return interaction.reply({content:"🔒 O painel é exclusivo para quem possui o cargo **Streamer** ou **Divulgador**.",ephemeral:true});
      const profile=getPromoterProfile(interaction.guildId,interaction.user.id);if(!profile)return interaction.reply({content:`📝 Para liberar seu painel, complete primeiro o cadastro obrigatório de ${type==="streamer"?"Streamer":"Divulgador"}.`,components:[new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`promoter-register:${type}`).setLabel("📝 Fazer cadastro").setStyle(ButtonStyle.Primary))],ephemeral:true});
      profile.type=type;savePromoterState();return interaction.reply({...promoterPanelPayload(profile),ephemeral:true});
    }
    if(interaction.isButton()&&interaction.customId.startsWith("promoter-apply:")){
      const type=interaction.customId.split(":")[1];if(!["streamer","divulgador"].includes(type))return interaction.reply({content:"Tipo de candidatura inválido.",ephemeral:true});const key=promoterApplicationKey(interaction.guildId,interaction.user.id),existing=promoterState.applications[key];if(getPromoterProfile(interaction.guildId,interaction.user.id))return interaction.reply({content:"✅ Você já foi aprovado. Use **/painel-divulgador** para abrir seu painel.",ephemeral:true});if(existing?.status==="pending")return interaction.reply({content:"⏳ Você já tem uma candidatura pendente. A equipe analisará as respostas antes de liberar qualquer cargo.",ephemeral:true});if(promoterTypeForMember(interaction.member))return interaction.reply({content:"Você já possui cargo de parceria. Use **/painel-divulgador**.",ephemeral:true});return interaction.showModal(promoterSignupModal(type,null,`promoter-application:${type}`));
    }
    if(interaction.isButton()&&interaction.customId.startsWith("promoter-register:")){
      const type=interaction.customId.split(":")[1];if(promoterTypeForMember(interaction.member)!==type)return interaction.reply({content:"Seu cargo de parceria não está ativo. Peça à equipe para liberar seu acesso novamente.",ephemeral:true});return interaction.showModal(promoterSignupModal(type));
    }
    if(interaction.isButton()&&interaction.customId.startsWith("promoter-edit:")){
      const type=interaction.customId.split(":")[1],profile=getPromoterProfile(interaction.guildId,interaction.user.id);if(!profile||promoterTypeForMember(interaction.member)!==type)return interaction.reply({content:"Cadastro ou cargo de parceria não encontrado. Execute /painel-divulgador novamente.",ephemeral:true});return interaction.showModal(promoterSignupModal(type,profile));
    }
    if(interaction.isButton()&&interaction.customId==="promoter-invite-link"){
      const profile=getPromoterProfile(interaction.guildId,interaction.user.id);if(!profile||promoterTypeForMember(interaction.member)!==profile.type)return interaction.reply({content:"Cadastro ou cargo de parceria não encontrado. Execute /painel-divulgador novamente.",ephemeral:true});try{const link=await personalInviteFor(interaction.member);return interaction.reply({content:`🔗 Seu convite pessoal: ${link}\nConvites registrados: **${inviteCountFor(interaction.guildId,interaction.user.id)}**.`,ephemeral:true,allowedMentions:{parse:[]}});}catch(error){return interaction.reply({content:`Não consegui criar o link. Confira se o bot pode criar convites: ${error.message}`,ephemeral:true});}
    }
    if(interaction.isButton()&&interaction.customId==="promoter-live-start"){
      const profile=getPromoterProfile(interaction.guildId,interaction.user.id);if(!profile||promoterTypeForMember(interaction.member)!==profile.type)return interaction.reply({content:"Cadastro e cargo de parceria não conferem. Execute /painel-divulgador novamente.",ephemeral:true});if(profile.liveStartedAt)return interaction.reply({content:"Sua live já está marcada como ao vivo no painel.",ephemeral:true});
      const modal=new ModalBuilder().setCustomId("promoter-live-link").setTitle("🔴 Iniciar live").addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("live-link").setLabel("Link da live (Twitch, YouTube etc.)").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(1000)));return interaction.showModal(modal);
    }
    if(interaction.isButton()&&interaction.customId==="promoter-live-stop"){
      const profile=getPromoterProfile(interaction.guildId,interaction.user.id);if(!profile||promoterTypeForMember(interaction.member)!==profile.type)return interaction.reply({content:"Cadastro e cargo de parceria não conferem. Execute /painel-divulgador novamente.",ephemeral:true});if(!profile.liveStartedAt)return interaction.reply({content:"Sua live já está marcada como offline.",ephemeral:true});
      const guild=interaction.guild,startedAt=profile.liveStartedAt,durationMs=Math.max(0,Date.now()-new Date(startedAt).getTime()),destination=promoterAnnouncementChannel(guild),typeName=profile.type==="streamer"?"Streamer":"Divulgador",publicName=String(profile.displayName||interaction.user.username).replace(/@/g,"@\u200b").replace(/[<>]/g,"");let announcementError="";
      if(destination?.isTextBased()&&typeof destination.send==="function")try{await destination.send({content:`📴 **${typeName} ${publicName} ficou offline.**\n⏱️ Tempo de live: **${formatLiveDuration(durationMs)}**\n🔗 Link da live: ${profile.liveLink||"não informado"}`,allowedMentions:{parse:[]}});}catch(error){announcementError=error.message;}
      else announcementError="canal de anúncios de live não configurado";
      profile.totalLiveMs=Number(profile.totalLiveMs||0)+durationMs;profile.liveHistory=Array.isArray(profile.liveHistory)?profile.liveHistory:[];profile.liveHistory.unshift({startedAt,endedAt:new Date().toISOString(),durationMs,link:profile.liveLink||""});profile.liveHistory=profile.liveHistory.slice(0,100);profile.liveStartedAt=null;profile.liveLink="";savePromoterState();let tierProgress=null;try{tierProgress=await syncPromoterTierRole(guild,profile);}catch(error){console.warn("Não consegui atualizar cargo de level após a live:",error.message);}sendGuildLog(guild,"members","📴 Live encerrada",`${typeName} **${profile.displayName}** ficou offline. Tempo: ${formatLiveDuration(durationMs)}. Link: ${profile.liveHistory[0]?.link||"não informado"}.`,0x5865F2).catch(()=>{});
      return interaction.update({...promoterPanelPayload(profile),content:(announcementError?`⚠️ Status salvo, mas não consegui publicar o aviso: ${announcementError}.`:`✅ Aviso de offline publicado em ${destination}, sem marcar todos.`)+(tierProgress?`\n🏆 Cargo atualizado: ${tierProgress.tier.name}.`:(profile.type==="divulgador"?"\n⚠️ Não consegui atualizar o cargo de level; confira a posição dos cargos do bot.":""))});
    }
    if (interaction.isButton() && interaction.customId.startsWith("role-message-all-confirm:")) {
      if (!isOwner(interaction.user.id)) return interaction.update({ content: "⛔ Somente o dono pode aplicar esse bloqueio geral.", components: [], embeds: [] });
      if (!canEditRoleChannelOverwrites(interaction.guild)) return interaction.update({ content: "⛔ Dê ao bot a permissão **Gerenciar Cargos** no servidor e tente novamente.", components: [], embeds: [] });
      const roleId = interaction.customId.split(":")[1];
      const role = interaction.guild?.roles.cache.get(roleId);
      if (!role || role.id === interaction.guild.id) return interaction.update({ content: "Cargo inválido. Execute o comando novamente.", components: [], embeds: [] });
      if (!roleIsBelowBot(interaction.guild, role)) return interaction.update({ content: `⛔ Mova o cargo do bot para cima de **${role.name}** na lista de cargos e tente novamente.`, components: [], embeds: [] });
      await interaction.deferUpdate();
      const channels = [...interaction.guild.channels.cache.values()].filter(channel => [ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type) && !isTicketOrCartChannel(channel));
      let updated = 0, alreadyBlocked = 0, failed = 0, processed = 0;
      for (let i = 0; i < channels.length; i += 8) {
        const batch = channels.slice(i, i + 8);
        const results = await Promise.allSettled(batch.map(async channel => {
          const existing = channel.permissionOverwrites.cache.get(role.id);
          if (existing?.deny.has(PermissionsBitField.Flags.SendMessages)) return "already";
          await channel.permissionOverwrites.edit(role.id, { SendMessages: false, SendMessagesInThreads: false, CreatePublicThreads: false, CreatePrivateThreads: false });
          return "updated";
        }));
        for (const result of results) {
          processed++;
          if (result.status === "rejected") failed++;
          else if (result.value === "already") alreadyBlocked++;
          else updated++;
        }
        if (processed < channels.length && processed % 40 === 0) await interaction.editReply({ content: `🔒 Aplicando o bloqueio geral para <@&${role.id}>… **${processed}/${channels.length}** canais verificados. Tickets e carrinhos estão sendo ignorados.`, components: [] });
      }
      addOwnerLog(interaction, "Bloquear cargo em todos os canais fora dos tickets", `Cargo ${role.name} (${role.id}); bloqueados agora: ${updated}; já bloqueados: ${alreadyBlocked}; falhas: ${failed}; tickets/carrinhos excluídos.`);
      return interaction.editReply({ content: `🔒 Bloqueio geral concluído para <@&${role.id}>.\n✅ Bloqueados agora: **${updated}** canal(is).\nJá estavam bloqueados: **${alreadyBlocked}**.\n🎫 Tickets e carrinhos ignorados: **${channels.length ? interaction.guild.channels.cache.filter(channel => [ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type) && isTicketOrCartChannel(channel)).size : 0}**.\n${failed ? `⚠️ Falhas: **${failed}**; confira se o bot tem **Gerenciar Canais**.` : ""}`, components: [], embeds: [] });
    }
    if (interaction.isButton() && interaction.customId === "role-message-all-cancel") {
      if (!isOwner(interaction.user.id)) return interaction.update({ content: "⛔ Somente o dono pode cancelar essa configuração.", components: [], embeds: [] });
      return interaction.update({ content: "✅ Bloqueio geral cancelado.", components: [], embeds: [] });
    }
    if (interaction.isStringSelectMenu() && interaction.customId.startsWith("role-message-pick:")) {
      if (!isOwner(interaction.user.id)) return interaction.update({ content: "⛔ Somente o dono pode configurar mensagens por cargo.", components: [], embeds: [] });
      if (!canEditRoleChannelOverwrites(interaction.guild)) return interaction.update({ content: "⛔ Dê ao bot a permissão **Gerenciar Cargos** no servidor e tente novamente.", components: [], embeds: [] });
      const [, action, roleId] = interaction.customId.split(":");
      const role = interaction.guild?.roles.cache.get(roleId);
      if (!role) return interaction.update({ content: "Não encontrei esse cargo no servidor. Execute o comando novamente.", components: [], embeds: [] });
      if (!roleIsBelowBot(interaction.guild, role)) return interaction.update({ content: `⛔ Mova o cargo do bot para cima de **${role.name}** na lista de cargos e tente novamente.`, components: [], embeds: [] });
      await interaction.deferUpdate();
      const failed = [];
      for (const channelId of interaction.values) {
        const channel = interaction.guild.channels.cache.get(channelId);
        if (!channel || ![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type)) { failed.push(channelId); continue; }
        try {
          if (action === "block") await channel.permissionOverwrites.edit(role.id, { SendMessages: false, SendMessagesInThreads: false, CreatePublicThreads: false, CreatePrivateThreads: false });
          else await channel.permissionOverwrites.edit(role.id, { SendMessages: true, SendMessagesInThreads: true, CreatePublicThreads: true, CreatePrivateThreads: true });
        } catch (error) {
          console.warn(`Não consegui ${action === "block" ? "bloquear" : "liberar"} o cargo ${role.id} em #${channel.name}:`, error.message);
          failed.push(channelId);
        }
      }
      const succeeded = interaction.values.length - failed.length;
      const actionLabel = action === "block" ? "Bloquear" : "Liberar";
      if (succeeded) addOwnerLog(interaction, `${actionLabel} mensagens de cargo`, `Cargo ${role.name} (${role.id}); canais: ${interaction.values.filter(id => !failed.includes(id)).map(id => `<#${id}>`).join(", ")}`);
      const notice = `${action === "block" ? "🔒 Bloqueio aplicado" : "✅ Bloqueio removido"} em **${succeeded}** canal(is).${failed.length ? ` Não consegui alterar: ${failed.map(id => `<#${id}>`).join(", ")}.` : ""}`;
      return interaction.editReply(roleMessagePicker(interaction.guild, role, action, 0, notice));
    }
    if (interaction.isButton() && interaction.customId.startsWith("role-message-page:")) {
      if (!isOwner(interaction.user.id)) return interaction.update({ content: "⛔ Somente o dono pode configurar mensagens por cargo.", components: [], embeds: [] });
      const [, action, roleId, page] = interaction.customId.split(":");
      const role = interaction.guild?.roles.cache.get(roleId);
      if (!role) return interaction.update({ content: "Não encontrei esse cargo no servidor. Execute o comando novamente.", components: [], embeds: [] });
      return interaction.update(roleMessagePicker(interaction.guild, role, action, page));
    }
    if(interaction.isStringSelectMenu()&&interaction.customId.startsWith("auto-mark-pick:")){
      if(!isOwner(interaction.user.id))return replyAfterSelectReset(interaction,{content:"⛔ Somente o dono pode configurar a automarcação.",ephemeral:true});
      const [,mode,pageRaw]=interaction.customId.split(":"),page=Number(pageRaw)||0,config=autoMarkConfig(interaction.guildId),selected=interaction.values.map(String);
      if(mode==="add"){const next=[...new Set([...config.channelIds,...selected])];if(next.length>100)return replyAfterSelectReset(interaction,{content:"O limite é 100 canais. Remova alguns antes de adicionar outros.",ephemeral:true});config.channelIds=next;}
      else config.channelIds=config.channelIds.filter(id=>!selected.includes(id));
      saveBotSettings();addOwnerLog(interaction,mode==="add"?"Adicionar canais à automarcação":"Remover canais da automarcação",`${selected.length} canal(is)`);return interaction.update(autoMarkChannelPicker(interaction.guild,mode,page,mode==="add"?`✅ ${selected.length} canal(is) adicionado(s) ou mantido(s).`:`✅ ${selected.length} canal(is) removido(s).`));
    }
    if (interaction.isChannelSelectMenu() && interaction.customId === "owner-recurring-channel") {
      if (!isOwner(interaction.user.id)) return replyAfterSelectReset(interaction, { content: "⛔ Somente o dono pode configurar notificações.", ephemeral: true });
      const channelId = interaction.values[0];
      const channel = await client.channels.fetch(channelId).catch(() => null);
      if (!channel?.isTextBased() || typeof channel.send !== "function") return replyAfterSelectReset(interaction, { content: "Escolha um canal de texto acessível pelo bot.", ephemeral: true });
      botSettings.notificationChannelId = channelId;
      botSettings.disabledChannelIds = (botSettings.disabledChannelIds || []).filter(id => String(id) !== channelId);
      saveBotSettings();
      addOwnerLog(interaction, "Configurar canal de notificações", channelId);
      return interaction.update({ content: `✅ Canal de avisos definido: <#${channelId}>.`, components: [], embeds: [] });
    }
    if (interaction.isStringSelectMenu() && interaction.customId === "owner-channel-management") {
      if (!isOwner(interaction.user.id)) return replyAfterSelectReset(interaction, { content: "⛔ Somente o dono pode gerenciar canais.", ephemeral: true });
      const action = interaction.values[0];
      if (action === "configure") {
        const modal = new ModalBuilder().setCustomId("owner-channel-settings").setTitle("📣 Configurar canais");
        modal.addComponents(
          new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("welcome-channel").setLabel("ID do canal de boas-vindas (vazio desativa)").setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(20).setValue(String(botSettings.welcomeChannelId || "").slice(0,20))),
          new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("purchase-channel").setLabel("ID do canal de compras (vazio desativa)").setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(20).setValue(String(botSettings.purchaseLogChannelId || "").slice(0,20))),
          new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("status-channel").setLabel("ID do canal de status do bot (opcional)").setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(20).setValue(String(botSettings.statusChannels?.[interaction.guildId]?.channelId || "").slice(0,20)))
        );
        return interaction.showModal(modal);
      }
      if (!interaction.guild) return replyAfterSelectReset(interaction, { content: "Use essa opção dentro do servidor em que está o canal.", ephemeral: true });
      const customId = action === "clear" ? "owner-channel-clear-pick" : "owner-channel-delete-pick";
      const menu = new ChannelSelectMenuBuilder().setCustomId(customId).setPlaceholder(action === "clear" ? "Selecione o canal cujas configurações serão removidas" : "Selecione o canal que deseja excluir").setMinValues(1).setMaxValues(1);
      const warning = action === "clear" ? "Isso remove do bot as configurações que apontam para o canal selecionado." : "Você precisará confirmar a exclusão. O canal será apagado do servidor.";
      return replyAfterSelectReset(interaction, { content: `📣 ${warning}`, components: [new ActionRowBuilder().addComponents(menu)], ephemeral: true });
    }
    if (interaction.isChannelSelectMenu() && ["owner-channel-clear-pick", "owner-channel-delete-pick"].includes(interaction.customId)) {
      if (!isOwner(interaction.user.id)) return replyAfterSelectReset(interaction, { content: "⛔ Somente o dono pode gerenciar canais.", ephemeral: true });
      const channelId = interaction.values[0];
      if (interaction.customId === "owner-channel-clear-pick") {
        const removed = clearChannelConfiguration(channelId);
        addOwnerLog(interaction, "Limpar configuração de canal", `${channelId}; ${removed} referência(s) removida(s)`);
        return interaction.update({ content: removed ? `✅ Limpei ${removed} referência(s) do bot para <#${channelId}>. As permissões manuais do canal no Discord não foram alteradas.` : `Não encontrei configurações do bot apontando para <#${channelId}>.`, components: [], embeds: [] });
      }
      const channel = await interaction.guild?.channels.fetch(channelId).catch(() => null);
      if (!channel) return replyAfterSelectReset(interaction, { content: "Canal não encontrado neste servidor.", ephemeral: true });
      return interaction.update({ content: `⚠️ Confirme para excluir <#${channel.id}> do servidor. Essa ação não pode ser desfeita.`, components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`owner-channel-delete-confirm:${channel.id}`).setLabel("Excluir canal").setStyle(ButtonStyle.Danger), new ButtonBuilder().setCustomId("owner-channel-delete-cancel").setLabel("Cancelar").setStyle(ButtonStyle.Secondary))] });
    }
    if (interaction.isStringSelectMenu() && interaction.customId === "store-management-action") {
      if (!hasAdminRole(interaction.member)) return replyAfterSelectReset(interaction, { content: "⛔ Sem permissão para gerenciar lojas.", ephemeral: true });
      const action = interaction.values[0];
      if (action === "create") {
        const modal = new ModalBuilder().setCustomId("store-create-modal").setTitle("🏪 Criar nova loja");
        modal.addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("store-name").setLabel("Nome da loja (ex.: Loja 2)").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(80)));
        return interaction.showModal(modal);
      }
      if (stores.length <= 1 && action === "delete") return replyAfterSelectReset(interaction, { content: "A loja principal não pode ser excluída.", ephemeral: true });
      if (!stores.length) return replyAfterSelectReset(interaction, { content: "Nenhuma loja cadastrada.", ephemeral: true });
      const menu = new StringSelectMenuBuilder().setCustomId(`store-management-pick:${action}`).setPlaceholder("Selecione a loja").addOptions(stores.slice(0, 25).map(st => ({ label: st.name.slice(0, 100), value: st.id, description: st.active ? "Ativa" : "Inativa" })));
      return replyAfterSelectReset(interaction, { content: action === "toggle" ? "Escolha a loja para ativar/desativar:" : action === "categories" ? "Escolha a loja para ativar/desativar o menu de categorias:" : "Escolha a loja que deseja excluir:", components: [new ActionRowBuilder().addComponents(menu)], ephemeral: true });
    }
    if (interaction.isStringSelectMenu() && interaction.customId.startsWith("store-management-pick:")) {
      if (!hasAdminRole(interaction.member)) return replyAfterSelectReset(interaction, { content: "⛔ Sem permissão.", ephemeral: true });
      const action = interaction.customId.split(":")[1];
      const store = stores.find(st => st.id === interaction.values[0]);
      if (!store) return replyAfterSelectReset(interaction, { content: "Loja não encontrada.", ephemeral: true });
      if (action === "toggle") { store.active = !store.active; saveStores(store.id); addOwnerLog(interaction, "Status de loja alterado", `${store.name}: ${store.active ? "ativa" : "inativa"}`); return replyAfterSelectReset(interaction, { content: `✅ ${store.name} agora está ${store.active ? "ativa" : "inativa"}.`, ephemeral: true }); }
      if (action === "categories") { store.categoriesEnabled = store.categoriesEnabled === false; saveStores(store.id); addOwnerLog(interaction, "Categorias de loja alteradas", `${store.name}: ${store.categoriesEnabled ? "ativadas" : "desativadas"}`); return replyAfterSelectReset(interaction, { content: `✅ Menu de categorias ${store.categoriesEnabled ? "ativado" : "desativado"} na loja **${store.name}**. Os produtos continuam cadastrados.`, ephemeral: true }); }
      if (action === "delete") { if (store.id === "principal") return replyAfterSelectReset(interaction, { content: "A loja principal não pode ser excluída.", ephemeral: true }); stores = stores.filter(st => st.id !== store.id); saveStores(store.id); addOwnerLog(interaction, "Loja excluída", store.name); return replyAfterSelectReset(interaction, { content: `🗑️ Loja **${store.name}** excluída. Os produtos vinculados a ela foram preservados no arquivo de dados, mas não aparecem em outras lojas.`, ephemeral: true }); }
    }
    if(interaction.isModalSubmit()&&interaction.customId.startsWith("promoter-application:")){
      const type=interaction.customId.split(":")[1];if(!interaction.guild||!["streamer","divulgador"].includes(type))return interaction.reply({content:"Candidatura inválida. Abra novamente o painel público.",ephemeral:true});
      const age=Number(interaction.fields.getTextInputValue("age").trim()),cpf=interaction.fields.getTextInputValue("cpf").replace(/\D/g,""),followersRaw=interaction.fields.getTextInputValue("followers").trim(),followers=Number(followersRaw.replace(/[, .\s]/g,"")),guardianPhone=interaction.fields.getTextInputValue("guardian-phone").replace(/\D/g,""),linkRaw=interaction.fields.getTextInputValue("display-name").trim(),tiktok=parseTikTokProfileLink(linkRaw),tiktokAccount=tiktok?.handle||"",tiktokUrl=tiktok?.url||"",displayName=tiktokAccount||interaction.user.globalName||interaction.user.username;
      if(!Number.isInteger(age)||age<13||age>99)return interaction.reply({content:"Informe uma idade válida entre 13 e 99 anos.",ephemeral:true});if(!isValidCpf(cpf))return interaction.reply({content:"Informe um CPF válido com 11 números.",ephemeral:true});if(!/^\d{1,10}$/.test(followersRaw.replace(/[, .\s]/g,""))||!Number.isSafeInteger(followers)||followers<0||followers>1000000000)return interaction.reply({content:"Informe a quantidade de seguidores usando números.",ephemeral:true});if(!/^\d{10,13}$/.test(guardianPhone))return interaction.reply({content:"Informe o telefone do responsável com DDD (10 a 13 números).",ephemeral:true});if(linkRaw&&!tiktok)return interaction.reply({content:"O link informado não parece um perfil TikTok válido. Deixe vazio ou use https://www.tiktok.com/@usuario.",ephemeral:true});
      const key=promoterApplicationKey(interaction.guildId,interaction.user.id),previous=promoterState.applications[key];if(previous?.status==="pending")return interaction.reply({content:"Você já tem uma candidatura pendente.",ephemeral:true});const application={guildId:interaction.guildId,userId:interaction.user.id,type,displayName,tiktokAccount,tiktokUrl,age,cpf,followers,guardianPhone,stayPlan:"Não informado",status:"pending",submittedAt:new Date().toISOString()};promoterState.applications[key]=application;const settings=promoterApprovalConfig(interaction.guildId);let profile=null;
      if(settings.autoApprove&&promoterApplicationMeetsCriteria(application,settings)){try{profile=await approvePromoterApplication(interaction.guild,application,"auto");}catch(error){console.warn("Falha na aprovação automática de parceria:",error.message);}}
      savePromoterState();sendGuildLog(interaction.guild,"members",profile?"✅ Candidatura de parceria aprovada automaticamente":"📝 Nova candidatura de parceria",`${type==="streamer"?"Streamer":"Divulgador"}: ${displayName} (<@${interaction.user.id}>) • ${age} anos • ${followers.toLocaleString("pt-BR")} seguidores • status: ${profile?"aprovada automaticamente":"pendente para análise"}.`,profile?0x2ecc71:0xf1c40f).catch(()=>{});
      if(profile){client.users.fetch(interaction.user.id).then(user=>user.send("✅ Sua candidatura foi aprovada automaticamente. Você já recebeu o cargo e pode abrir /painel-divulgador no servidor.")).catch(()=>{});return interaction.reply({content:"✅ Sua candidatura foi aprovada automaticamente pelos critérios configurados. Você recebeu o cargo; use **/painel-divulgador** para abrir seu painel.",...promoterPanelPayload(profile),ephemeral:true});}
      return interaction.reply({content:"🕒 Candidatura enviada para análise. Seus dados foram registrados de forma privada; a equipe avisará quando houver uma decisão.",ephemeral:true});
    }
    if(interaction.isModalSubmit()&&interaction.customId.startsWith("promoter-signup:")){
      const type=interaction.customId.split(":")[1],memberType=promoterTypeForMember(interaction.member);if(!["streamer","divulgador"].includes(type)||memberType!==type)return interaction.reply({content:"Seu cargo de parceria não está ativo. Peça à equipe para liberar seu acesso.",ephemeral:true});
      const age=Number(interaction.fields.getTextInputValue("age").trim()),cpf=interaction.fields.getTextInputValue("cpf").replace(/\D/g,""),followersRaw=interaction.fields.getTextInputValue("followers").trim(),followers=Number(followersRaw.replace(/[, .\s]/g,"")),guardianPhone=interaction.fields.getTextInputValue("guardian-phone").replace(/\D/g,""),linkRaw=interaction.fields.getTextInputValue("display-name").trim(),tiktok=parseTikTokProfileLink(linkRaw),tiktokAccount=tiktok?.handle||"",tiktokUrl=tiktok?.url||"",displayName=tiktokAccount||interaction.user.globalName||interaction.user.username;
      if(!Number.isInteger(age)||age<13||age>99)return interaction.reply({content:"Informe uma idade válida entre 13 e 99 anos.",ephemeral:true});if(!isValidCpf(cpf))return interaction.reply({content:"Informe um CPF válido com 11 números.",ephemeral:true});if(!/^\d{1,10}$/.test(followersRaw.replace(/[, .\s]/g,""))||!Number.isSafeInteger(followers)||followers<0||followers>1000000000)return interaction.reply({content:"Informe a quantidade de seguidores usando somente números (até 1 bilhão).",ephemeral:true});if(!/^\d{10,13}$/.test(guardianPhone))return interaction.reply({content:"Informe o telefone do responsável com DDD (10 a 13 números).",ephemeral:true});if(linkRaw&&!tiktok)return interaction.reply({content:"O link informado não parece um perfil TikTok válido. Deixe vazio ou use https://www.tiktok.com/@usuario.",ephemeral:true});
      const key=promoterProfileKey(interaction.guildId,interaction.user.id),previous=promoterState.profiles[key]||{};promoterState.profiles[key]={...previous,guildId:interaction.guildId,userId:interaction.user.id,type,displayName,tiktokAccount,tiktokUrl,age,cpf,followers,guardianPhone,stayPlan:"Não informado",registeredAt:previous.registeredAt||new Date().toISOString(),updatedAt:new Date().toISOString(),totalLiveMs:Number(previous.totalLiveMs||0),liveHistory:Array.isArray(previous.liveHistory)?previous.liveHistory:[]};savePromoterState();const profile=promoterState.profiles[key];if(profile.type==="divulgador")await syncPromoterTierRole(interaction.guild,profile).catch(error=>console.warn("Não consegui atribuir o level inicial:",error.message));sendGuildLog(interaction.guild,"members","📝 Cadastro de divulgação atualizado",`${type==="streamer"?"Streamer":"Divulgador"}: ${displayName} (<@${interaction.user.id}>) • ${followers.toLocaleString("pt-BR")} seguidores.`,0x5865F2).catch(()=>{});return interaction.reply({content:"✅ Cadastro salvo. Seus dados ficam disponíveis para a equipe no painel privado.",...promoterPanelPayload(profile),ephemeral:true});
    }
    if(interaction.isModalSubmit()&&interaction.customId==="promoter-live-link"){
      const profile=getPromoterProfile(interaction.guildId,interaction.user.id);if(!profile||promoterTypeForMember(interaction.member)!==profile.type)return interaction.reply({content:"Cadastro ou cargo de parceria não encontrado. Execute /painel-divulgador novamente.",ephemeral:true});if(profile.liveStartedAt)return interaction.reply({content:"Sua live já está marcada como ao vivo.",ephemeral:true});
      const rawLink=interaction.fields.getTextInputValue("live-link").trim();let parsed;try{parsed=new URL(rawLink);}catch{}if(!parsed||!["http:","https:"].includes(parsed.protocol)||parsed.username||parsed.password||rawLink.length>1000)return interaction.reply({content:"Informe um link público HTTP ou HTTPS válido para a live.",ephemeral:true});
      const destination=promoterAnnouncementChannel(interaction.guild);if(!destination?.isTextBased()||typeof destination.send!=="function")return interaction.reply({content:"Configure o canal de avisos de lives no Painel do Dono. Sem canal, não consigo publicar seu aviso.",ephemeral:true});
      const typeName=profile.type==="streamer"?"Streamer":"Divulgador",publicName=String(profile.displayName||interaction.user.username).replace(/@/g,"@\u200b").replace(/[<>]/g,"");try{await destination.send({content:`🔴 **${typeName} ${publicName} está online!**\n🔗 Link da live: ${parsed.href}`,allowedMentions:{parse:[]}});}catch(error){console.error("Falha ao anunciar live:",error.message);return interaction.reply({content:`Não consegui publicar o aviso em ${destination}. Confira se o bot pode enviar mensagens.`,ephemeral:true});}
      profile.liveStartedAt=new Date().toISOString();profile.liveLink=parsed.href;savePromoterState();sendGuildLog(interaction.guild,"members","🔴 Live iniciada",`${typeName} **${profile.displayName}** está online. Link: ${parsed.href}.`,0x2ECC71).catch(()=>{});return interaction.reply({content:`✅ Live marcada como online. O aviso sem marcar todos foi publicado em ${destination}.`,...promoterPanelPayload(profile),ephemeral:true});
    }
    if (interaction.isModalSubmit() && interaction.customId.startsWith("review-comment:")) {
      const [, reviewId, ratingRaw] = interaction.customId.split(":");
      const rating = Number(ratingRaw);
      const request = v3Data.reviewRequests?.[reviewId];
      if (!request || request.userId !== interaction.user.id || request.status !== "pending") return interaction.reply({ content: "Esse convite de avaliação não está mais disponível.", ephemeral: Boolean(interaction.guildId) });
      if (v3Data.reviews.some(r => r.reviewId === reviewId || (request.orderId && r.orderId === request.orderId))) return interaction.reply({ content: "Essa avaliação já foi registrada. Obrigado!", ephemeral: Boolean(interaction.guildId) });
      const comment = interaction.fields.getTextInputValue("review-comment-text").trim().slice(0, 500);
      const { posted } = await recordReview(request, reviewId, rating, comment);
      return interaction.reply({ content: `⭐ Obrigado! Sua avaliação de ${rating}/5 foi registrada.${posted ? " Ela já chegou ao canal #feedback." : " Ela foi salva, mas o canal #feedback ainda precisa ser configurado pelo dono com /configurar-feedback."}`, ephemeral: Boolean(interaction.guildId) });
    }
    if (interaction.isModalSubmit() && interaction.customId === "store-create-modal") {
      if (!hasAdminRole(interaction.member)) return interaction.reply({ content: "⛔ Sem permissão.", ephemeral: true });
      const name = interaction.fields.getTextInputValue("store-name").trim();
      if (!name) return interaction.reply({ content: "Informe um nome válido.", ephemeral: true });
      if (stores.some(st => st.name.toLowerCase() === name.toLowerCase())) return interaction.reply({ content: "Já existe uma loja com esse nome.", ephemeral: true });
      const store = { id: crypto.randomBytes(6).toString("hex"), name, active: true, bannerUrl: "" };
      stores.push(store); saveStores(store.id); addOwnerLog(interaction, "Loja criada", `${name} (${store.id})`);
      return interaction.reply({ content: `✅ Loja **${name}** criada e salva. O catálogo começa vazio; cadastre produtos escolhendo essa loja no Painel ADM ou no Painel do Dono.`, ephemeral: true });
    }

    if (interaction.isStringSelectMenu() && interaction.customId === "owner-moderation-action") {
      if (!hasAdminRole(interaction.member)) return replyAfterSelectReset(interaction, { content: `⛔ Este painel é exclusivo do cargo **${adminRoleName}**.`, ephemeral: true });
      const action = interaction.values[0];
      if (action === "ban-user") {
        const modal = new ModalBuilder().setCustomId("owner-ban-user").setTitle("🔨 Banir usuário");
        modal.addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("user-id").setLabel("ID do usuário Discord").setStyle(TextInputStyle.Short).setRequired(true).setMinLength(17).setMaxLength(20)), new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("reason").setLabel("Motivo do banimento").setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(400)));
        return interaction.showModal(modal);
      }
      if (action === "unban-user") {
        const modal = new ModalBuilder().setCustomId("owner-unban-user").setTitle("🔓 Desbanir usuário");
        modal.addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("user-id").setLabel("ID do usuário Discord").setStyle(TextInputStyle.Short).setRequired(true).setMinLength(17).setMaxLength(20)), new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("reason").setLabel("Motivo do desbanimento").setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(400)));
        return interaction.showModal(modal);
      }
      if (action === "timeout-user") {
        const modal = new ModalBuilder().setCustomId("owner-timeout-user").setTitle("⏳ Aplicar timeout");
        modal.addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("user-id").setLabel("ID do membro no servidor").setStyle(TextInputStyle.Short).setRequired(true).setMinLength(17).setMaxLength(20)), new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("minutes").setLabel("Duração em minutos (1 a 40320)").setStyle(TextInputStyle.Short).setRequired(true)), new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("reason").setLabel("Motivo").setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(400)));
        return interaction.showModal(modal);
      }
    }

    if (interaction.isModalSubmit() && interaction.customId.startsWith("admin-panel-key-check:")) {
      if (isOwner(interaction.user.id)) return interaction.reply({ ...adminPanel(), ephemeral: true });
      if (!hasAdminRole(interaction.member) && !hasRole(interaction.member, sellerRoleName) && !can(interaction.member, "manageStock")) return interaction.reply({ content: "⛔ Você não possui o cargo autorizado para o Painel ADM.", ephemeral: true });
      const submittedKey = interaction.fields.getTextInputValue("admin-panel-key");
      if (!secureStringEqual(submittedKey, adminPanelKey)) return interaction.reply({ content: "❌ KEY administrativa incorreta. Acesso negado.", ephemeral: true });
      const target = interaction.customId.split(":")[1];
      return interaction.reply({ ...adminPanel(), ephemeral: true });
    }

    if (interaction.isStringSelectMenu() && interaction.customId === "owner-store-banner-pick") {
      if (!isOwner(interaction.user.id)) return replyAfterSelectReset(interaction, { content: "⛔ Somente o dono pode alterar banners.", ephemeral: true });
      const store = storeById(interaction.values[0]);
      if (!store) return replyAfterSelectReset(interaction, { content: "Loja não encontrada.", ephemeral: true });
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`owner-store-banner-upload:${store.id}`).setLabel("Escolher imagem").setEmoji("🖼️").setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(`owner-store-banner-link:${store.id}`).setLabel("Usar link").setEmoji("🔗").setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`owner-store-banner-remove:${store.id}`).setLabel("Remover banner").setEmoji("🗑️").setStyle(ButtonStyle.Danger).setDisabled(!store.bannerUrl),
        new ButtonBuilder().setCustomId("owner-store-banner-back").setLabel("Escolher loja").setEmoji("↩️").setStyle(ButtonStyle.Secondary)
      );
      return interaction.update({ content: `🖼️ **Banner de ${store.name}**\nEscolha uma imagem do seu dispositivo. Não precisa copiar link: o próprio Discord hospeda o arquivo.`, components: [row] });
    }

    if (interaction.isButton() && interaction.customId.startsWith("owner-store-banner-upload:")) {
      if (!isOwner(interaction.user.id)) return interaction.reply({ content: "⛔ Somente o dono pode alterar banners.", ephemeral: true });
      const storeId = interaction.customId.slice("owner-store-banner-upload:".length);
      const store = storeById(storeId);
      if (!store) return interaction.reply({ content: "Loja não encontrada.", ephemeral: true });
      return interaction.reply({ content: `Use **/banner-loja** para escolher a loja e selecionar uma imagem do dispositivo no campo **imagem**.`, ephemeral: true });
    }

    if (interaction.isButton() && interaction.customId.startsWith("owner-store-banner-link:")) {
      if (!isOwner(interaction.user.id)) return interaction.reply({content:"⛔ Somente o dono pode alterar banners.",ephemeral:true});
      const storeId=interaction.customId.slice("owner-store-banner-link:".length),store=storeById(storeId);if(!store)return interaction.reply({content:"Loja não encontrada.",ephemeral:true});
      const modal=new ModalBuilder().setCustomId(`owner-store-banner-link-modal:${store.id}`).setTitle("🔗 Link do banner");modal.addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("banner-url").setLabel("Link direto HTTP ou HTTPS da imagem").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(1000).setValue(String(store.bannerUrl||"").slice(0,1000))));return interaction.showModal(modal);
    }

    if (interaction.isButton() && interaction.customId.startsWith("owner-store-banner-remove:")) {
      if (!isOwner(interaction.user.id)) return interaction.reply({ content: "⛔ Somente o dono pode alterar banners.", ephemeral: true });
      const storeId = interaction.customId.slice("owner-store-banner-remove:".length);
      const store = storeById(storeId);
      if (!store) return interaction.reply({ content: "Loja não encontrada.", ephemeral: true });
      store.bannerUrl = "";delete store.bannerFile;delete store.bannerUpload;
      saveStores();await refreshStorePanelsNow(interaction.guildId,store.id);
      addOwnerLog(interaction, "Banner da loja removido", `${store.name}: Imagem removida`);
      const row = new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId("owner-store-banner-back").setLabel("Escolher loja").setEmoji("↩️").setStyle(ButtonStyle.Secondary));
      return interaction.update({ content: `✅ Banner removido de **${store.name}**. Execute \`/loja\` novamente para atualizar o painel.`, components: [row] });
    }

    if (interaction.isButton() && interaction.customId === "owner-store-banner-back") {
      if (!isOwner(interaction.user.id)) return interaction.reply({ content: "⛔ Somente o dono pode alterar banners.", ephemeral: true });
      const menu = new StringSelectMenuBuilder()
        .setCustomId("owner-store-banner-pick")
        .setPlaceholder("Escolha em qual loja o banner aparecerá")
        .addOptions(stores.slice(0, 25).map(st => ({
          label: st.name.slice(0, 100),
          value: st.id,
          description: st.bannerUrl ? "Já possui banner — selecionar para trocar/remover" : "Sem banner cadastrado"
        })));
      return interaction.update({ content: "🖼️ **Banner por loja**\nSelecione uma loja. Você pode voltar aqui para escolher novamente.", components: [new ActionRowBuilder().addComponents(menu)] });
    }

    if (interaction.isModalSubmit() && interaction.customId.startsWith("owner-store-banner:")) {
      if (!isOwner(interaction.user.id)) return interaction.reply({ content: "⛔ Somente o dono pode alterar banners.", ephemeral: true });
      const storeId = interaction.customId.slice("owner-store-banner:".length);
      const store = storeById(storeId);
      if (!store) return interaction.reply({ content: "Loja não encontrada.", ephemeral: true });
      const image = interaction.fields.getUploadedFiles("banner-image", true).first();
      if (!image || !String(image.contentType || "").startsWith("image/")) return interaction.reply({ content: "Envie um arquivo de imagem válido para o banner.", ephemeral: true });
      const response=await fetch(image.url);if(!response.ok)return interaction.reply({content:"Não consegui baixar a imagem enviada. Tente novamente.",ephemeral:true});const buffer=Buffer.from(await response.arrayBuffer());
      try{store.bannerFile=persistStoreBanner(store,buffer,image.name||"banner.png");}catch(error){return interaction.reply({content:error.message,ephemeral:true});}
      store.bannerUrl = image.url;delete store.bannerUpload;
      saveStores();await refreshStorePanelsNow(interaction.guildId,store.id);
      addOwnerLog(interaction, "Banner da loja atualizado", `${store.name}: ${image.name || image.url}`);
      return interaction.reply({ content: `✅ Imagem salva como banner de **${store.name}**! Execute \`/loja\` novamente para publicar/atualizar o painel dessa loja.`, ephemeral: true });
    }

    if(interaction.isModalSubmit()&&interaction.customId.startsWith("owner-store-banner-link-modal:")){
      if(!isOwner(interaction.user.id))return interaction.reply({content:"⛔ Somente o dono pode alterar banners.",ephemeral:true});const store=storeById(interaction.customId.slice("owner-store-banner-link-modal:".length));if(!store)return interaction.reply({content:"Loja não encontrada.",ephemeral:true});const rawLink=interaction.fields.getTextInputValue("banner-url").trim();let parsed;try{parsed=new URL(rawLink);}catch{}if(!parsed||!["http:","https:"].includes(parsed.protocol)||parsed.username||parsed.password)return interaction.reply({content:"Informe um link HTTP ou HTTPS válido.",ephemeral:true});
      await interaction.deferReply({ephemeral:true});try{const response=await fetch(parsed.href,{signal:AbortSignal.timeout(15000)});if(!response.ok)throw new Error(`O link respondeu ${response.status}.`);const mime=String(response.headers.get("content-type")||"").split(";")[0].toLowerCase(),extension={"image/png":".png","image/jpeg":".jpg","image/gif":".gif","image/webp":".webp"}[mime];if(!extension)throw new Error("O link precisa apontar diretamente para uma imagem PNG, JPG, GIF ou WEBP.");const buffer=Buffer.from(await response.arrayBuffer());let fileName=path.basename(decodeURIComponent(parsed.pathname))||`banner${extension}`;if(!path.extname(fileName))fileName+=extension;store.bannerFile=persistStoreBanner(store,buffer,fileName);}catch(error){return interaction.editReply(`❌ Não consegui salvar a imagem do link: ${error.message}`);}
      store.bannerUrl=parsed.href;delete store.bannerUpload;saveStores();await refreshStorePanelsNow(interaction.guildId,store.id);addOwnerLog(interaction,"Banner da loja atualizado",`${store.name}: link direto`);return interaction.editReply(`✅ Banner da loja **${store.name}** atualizado pelo link.`);
    }

    if (interaction.isModalSubmit() && interaction.customId === "owner-recurring-message") {
      if (!isOwner(interaction.user.id)) return interaction.reply({ content: "⛔ Somente o dono pode configurar notificações.", ephemeral: true });
      const message = interaction.fields.getTextInputValue("message").trim();
      const intervalMinutes = Number(interaction.fields.getTextInputValue("interval").trim());
      if (!message) return interaction.reply({ content: "Escreva o texto que o bot deve enviar.", ephemeral: true });
      if (!Number.isSafeInteger(intervalMinutes) || intervalMinutes < 30 || intervalMinutes > 10080) return interaction.reply({ content: "O intervalo deve ser um número inteiro entre 30 minutos e 7 dias (10080 minutos).", ephemeral: true });
      const config = recurringNotificationConfig();
      config.message = message.slice(0, 1800);
      config.intervalMinutes = intervalMinutes;
      if (config.enabled) config.nextSendAt = Date.now() + intervalMinutes * 60 * 1000;
      saveBotSettings();
      addOwnerLog(interaction, "Editar aviso recorrente", `Intervalo: ${intervalMinutes} minuto(s)`);
      return interaction.reply({ content: `✅ Texto salvo. O bot enviará a mensagem a cada ${intervalMinutes} minutos quando os avisos estiverem ativados.`, ephemeral: true });
    }

    if (interaction.isModalSubmit() && interaction.customId === "owner-announcement") {
      if (!hasAdminRole(interaction.member)) return interaction.reply({ content: `⛔ Este recurso é exclusivo do cargo **${adminRoleName}**.`, ephemeral: true });
      const channelId = interaction.fields.getTextInputValue("channel-id").trim();
      const title = interaction.fields.getTextInputValue("title").trim();
      const message = interaction.fields.getTextInputValue("message").trim();
      if (!/^\d{17,20}$/.test(channelId)) return interaction.reply({ content: "ID do canal inválido.", ephemeral: true });
      try {
        const channel = await client.channels.fetch(channelId);
        if (!channel || !channel.isTextBased() || !channel.send) return interaction.reply({ content: "Não encontrei um canal de texto acessível pelo bot.", ephemeral: true });
        await channel.send({ embeds: [new EmbedBuilder().setTitle(title).setDescription(message).setColor(0x3155cc).setFooter({ text: "PHZINNN" })], allowedMentions: { parse: [] } });
        addOwnerLog(interaction, "Enviar anúncio", `Canal ${channelId} — ${title}`);
        return interaction.reply({ content: `📢 Anúncio enviado para <#${channelId}>.`, ephemeral: true });
      } catch (announcementError) {
        console.error("Falha ao enviar anúncio:", announcementError.message);
        return interaction.reply({ content: "Não consegui enviar o anúncio. Confira o ID do canal e as permissões Ver canal/Enviar mensagens.", ephemeral: true });
      }
    }

    if (interaction.isModalSubmit() && (interaction.customId === "owner-unban-user" || interaction.customId === "owner-timeout-user")) {
      if (!hasAdminRole(interaction.member)) return interaction.reply({ content: `⛔ Este recurso é exclusivo do cargo **${adminRoleName}**.`, ephemeral: true });
      if (!interaction.guild) return interaction.reply({ content: "Use este painel dentro do servidor.", ephemeral: true });
      const userId = interaction.fields.getTextInputValue("user-id").trim();
      const reason = interaction.fields.getTextInputValue("reason").trim();
      if (!/^\d{17,20}$/.test(userId)) return interaction.reply({ content: "ID inválido. Informe o ID numérico do usuário.", ephemeral: true });
      try {
        if (interaction.customId === "owner-unban-user") {
          const botMember = await interaction.guild.members.fetchMe();
          if (!botMember.permissions.has(PermissionsBitField.Flags.BanMembers)) return interaction.reply({ content: "O bot precisa da permissão Banir membros para desbanir.", ephemeral: true });
          await interaction.guild.members.unban(userId, `Solicitado por ${interaction.user.tag}: ${reason}`);
          addOwnerLog(interaction, "Desbanir usuário", `${userId} — ${reason}`);
          return interaction.reply({ content: `🔓 Usuário ${userId} desbanido. Motivo: ${reason}`, ephemeral: true });
        }
        const minutes = Number(interaction.fields.getTextInputValue("minutes").trim());
        if (!Number.isInteger(minutes) || minutes < 1 || minutes > 40320) return interaction.reply({ content: "A duração precisa ser de 1 a 40320 minutos (até 28 dias).", ephemeral: true });
        const member = await interaction.guild.members.fetch(userId);
        const botMember = await interaction.guild.members.fetchMe();
        if (!botMember.permissions.has(PermissionsBitField.Flags.ModerateMembers)) return interaction.reply({ content: "O bot precisa da permissão Moderar membros.", ephemeral: true });
        await member.timeout(minutes * 60 * 1000, `Solicitado por ${interaction.user.tag}: ${reason}`);
        addOwnerLog(interaction, "Aplicar timeout", `${userId} por ${minutes} min — ${reason}`);
        return interaction.reply({ content: `⏳ Timeout aplicado em ${member.user.tag} por ${minutes} minuto(s).`, ephemeral: true });
      } catch (modError) {
        console.error("Falha na moderação:", modError.message);
        return interaction.reply({ content: "Não consegui concluir a ação. Confira o ID, as permissões do bot e a hierarquia de cargos.", ephemeral: true });
      }
    }

    if (interaction.isModalSubmit() && interaction.customId === "owner-ban-user") {
      if (!hasAdminRole(interaction.member)) return interaction.reply({ content: `⛔ Este recurso é exclusivo do cargo **${adminRoleName}**.`, ephemeral: true });
      if (!interaction.guild) return interaction.reply({ content: "Use este painel dentro do servidor.", ephemeral: true });
      const botMember = await interaction.guild.members.fetchMe();
      if (!botMember.permissions.has(PermissionsBitField.Flags.BanMembers)) return interaction.reply({ content: "O bot precisa da permissão **Banir membros** para fazer isso.", ephemeral: true });
      const userId = interaction.fields.getTextInputValue("user-id").trim();
      const reason = interaction.fields.getTextInputValue("reason").trim();
      if (!/^\d{17,20}$/.test(userId)) return interaction.reply({ content: "ID inválido. Copie o ID numérico do usuário com o Modo de Desenvolvedor do Discord.", ephemeral: true });
      try {
        await interaction.guild.members.ban(userId, { reason: `Solicitado por ${interaction.user.tag} (${interaction.user.id}): ${reason}` });
        addOwnerLog(interaction, "Banir usuário", `${userId} — ${reason}`);
        return interaction.reply({ content: `🔨 Usuário com ID \`${userId}\` banido do servidor.\n**Motivo:** ${reason}`, ephemeral: true });
      } catch (banError) {
        console.error("Falha ao banir usuário:", banError.message);
        return interaction.reply({ content: "Não consegui banir esse usuário. Confira se o ID está correto e se o bot tem a permissão Banir membros.", ephemeral: true });
      }
    }

    if (interaction.isModalSubmit() && interaction.customId === "owner-create-role-modal") {
      if (!isOwner(interaction.user.id)) return interaction.reply({content:"Somente o dono pode criar cargos.",ephemeral:true});
      const name=interaction.fields.getTextInputValue("role-name").trim(); if(!name) return interaction.reply({content:"Informe um nome válido.",ephemeral:true});
      if(!interaction.guild.members.me?.permissions.has(PermissionsBitField.Flags.ManageRoles)) return interaction.reply({content:"O bot precisa da permissão Gerenciar cargos.",ephemeral:true});
      const role=await interaction.guild.roles.create({name, reason:`Cargo criado pelo painel PHZINNN por ${interaction.user.tag}`});
      roleAccess[role.id]={}; saveAccess();
      const opts=PERMISSIONS.map(key=>({label:PERMISSION_LABELS[key],value:key}));
      return interaction.reply({content:`✅ Cargo <@&${role.id}> criado. Agora marque as permissões que ele terá.`,components:[new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`owner-role-perms:${role.id}`).setPlaceholder("Permissões do novo cargo").setMinValues(0).setMaxValues(PERMISSIONS.length).addOptions(opts))],ephemeral:true});
    }
    if (interaction.isModalSubmit() && interaction.customId === "seller-pix-settings") {
      if (!hasSellerPermission(interaction.member, "clockIn") && !hasAdminRole(interaction.member)) return interaction.reply({content:"Você não tem permissão para cadastrar Pix.",ephemeral:true});
      const key=interaction.fields.getTextInputValue("pix-key").trim(), name=interaction.fields.getTextInputValue("pix-name").trim(), city=interaction.fields.getTextInputValue("pix-city").trim();
      if(!key||!name||!city||/[<>`]/.test(key+name+city)) return interaction.reply({content:"Confira os campos. Não use <, > ou crase.",ephemeral:true});
      sellerState.pix=sellerState.pix||{}; sellerState.pix[interaction.user.id]={key,name,city}; saveSellerState();
      return interaction.reply({content:"✅ Seus dados Pix foram salvos. Quando você assumir um pedido, o bot mostrará seu QR Code e sua chave Pix ao cliente. O pagamento ainda precisa ser conferido manualmente no aplicativo bancário por um responsável autorizado.",ephemeral:true});
    }
    if (interaction.isModalSubmit() && interaction.customId === "owner-pix-settings") {
      if (!hasAdminRole(interaction.member)) return interaction.reply({ content: `⛔ Este recurso é exclusivo do cargo **${adminRoleName}**.`, ephemeral: true });
      const key = interaction.fields.getTextInputValue("pix-key").trim();
      const name = interaction.fields.getTextInputValue("pix-name").trim();
      const city = interaction.fields.getTextInputValue("pix-city").trim();
      if (!key || !name || !city) return interaction.reply({ content: "Preencha os três campos do Pix.", ephemeral: true });
      if (/[<>`]/.test(key) || /[<>`]/.test(name) || /[<>`]/.test(city)) return interaction.reply({ content: "Remova os caracteres especiais < > e ` dos campos.", ephemeral: true });
      pixSettings = { key, name, city };
      saveJson(pixSettingsFile, pixSettings);
      addOwnerLog(interaction, "Atualizar configurações Pix", `Recebedor: ${name}; cidade: ${city}; chave alterada`);
      return interaction.reply({ content: `✅ **Configurações Pix salvas!**\n\nEsses dados são usados no checkout pelo site. Nos pedidos do Discord, o Pix será o do ADM/vendedor que assumir o ticket.\n\n⚠️ Esta configuração gera o Pix para pagamento, mas a confirmação continua manual: um ADM precisa conferir o recebimento no banco e confirmar o pedido no Discord.`, ephemeral: true });
    }

    if (interaction.isModalSubmit() && interaction.customId === "product-add-owner") {
      if (!hasAdminRole(interaction.member)) return interaction.reply({ content: `⛔ Este recurso é exclusivo do cargo **${adminRoleName}**.`, ephemeral: true });
      const name = interaction.fields.getTextInputValue("name").trim();
      const price = Number(interaction.fields.getTextInputValue("price").trim().replace(",", "."));
      const link = normalizeProductLink(interaction.fields.getTextInputValue("link"));
      const quantity = Number(interaction.fields.getTextInputValue("quantity").trim());
      const category = interaction.fields.getTextInputValue("category").trim().slice(0,50) || "Geral";
      if (!Number.isSafeInteger(quantity) || quantity < 0 || quantity > 1000000) return interaction.reply({ content: "Quantidade inválida. Use um inteiro entre 0 e 1.000.000.", ephemeral: true });
      if (!name) return interaction.reply({ content: "Informe o nome do produto.", ephemeral: true });
      if (!Number.isFinite(price) || price <= 0 || price > 100000) return interaction.reply({ content: "Preço inválido. Informe um valor maior que zero, como 9,90.", ephemeral: true });
      if ((link && !/^https?:\/\//i.test(link))) return interaction.reply({ content: "Informe um endereço válido ou deixe o campo vazio.", ephemeral: true });
      const product = { id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, name: name.slice(0, 80), category, cents: Math.round(price * 100), link, stock: quantity, storeId: "principal" };
      products.push(product);
      saveProducts(product.storeId);
      addOwnerLog(interaction, "Criar produto", `${product.name} — ${money(product.cents)} — estoque inicial ${quantity}`);
      addStockMovement(interaction, product, "cadastro", quantity, 0, quantity);
      return interaction.reply({ content: `✅ Produto criado: **${product.name}** — ${money(product.cents)} — estoque: **${quantity}** unidade(s). Ele já foi salvo na loja.`, ephemeral: true });
    }

    if(interaction.isModalSubmit()&&interaction.customId==="save-payment-email"){
      const email=interaction.fields.getTextInputValue("payer-email").trim().toLowerCase();
      if(!validPaymentEmail(email))return interaction.reply({content:"Informe um e-mail válido.",ephemeral:true});
      savePaymentEmail(interaction.user.id,email);
      return interaction.reply({content:"✅ E-mail salvo para suas próximas compras Pix.",ephemeral:true});
    }
    if(interaction.isModalSubmit()&&interaction.customId.startsWith("mp-checkout:")){
      if(!mercadoPagoAccessToken)return interaction.reply({content:"⛔ O pagamento automático está indisponível: configure MERCADOPAGO_ACCESS_TOKEN nas variáveis do bot.",ephemeral:true});
      const payerEmail=interaction.fields.getTextInputValue("payer-email").trim(),target=interaction.customId.slice("mp-checkout:".length);
      if(!validPaymentEmail(payerEmail))return interaction.reply({content:"Informe um e-mail válido.",ephemeral:true});
      savePaymentEmail(interaction.user.id,payerEmail.toLowerCase());
      if(target==="cart"){const cart=cartFor(interaction.user.id);if(!cart.length)return interaction.reply({content:"Seu carrinho está vazio.",ephemeral:true});if(botSettings.maintenance)return interaction.reply({content:"A loja está em manutenção.",ephemeral:true});return createCartTicket(interaction,cart,"",payerEmail);}
      if(target.startsWith("product:")){const product=productById(target.slice("product:".length));if(!product)return interaction.reply({content:"Produto não encontrado. Atualize a loja e tente novamente.",ephemeral:true});if(botSettings.maintenance)return interaction.reply({content:"A loja está em manutenção.",ephemeral:true});return createTicket(interaction,"sale",product,"",payerEmail);}
      return interaction.reply({content:"Checkout inválido. Volte à loja e tente novamente.",ephemeral:true});
    }
    if (interaction.isModalSubmit() && interaction.customId.startsWith("ticket-explanation:")) {
      const target=interaction.customId.slice("ticket-explanation:".length);
      if(target==="support"){
        const explanation=validTicketExplanation(interaction.fields.getTextInputValue("ticket-explanation"));
        if(!explanation)return interaction.reply({content:"A explicação é obrigatória e precisa conter pelo menos 5 letras.",ephemeral:true});
        return createTicket(interaction,"support",null,explanation);
      }
      if(target==="cart"){
        const cart=cartFor(interaction.user.id);
        if(!cart.length)return interaction.reply({content:"Seu carrinho está vazio.",ephemeral:true});
        if(botSettings.maintenance)return interaction.reply({content:"A loja está em manutenção.",ephemeral:true});
        return checkoutWithSavedEmail(interaction,"cart");
      }
      if(target.startsWith("buy:")){
        if(botSettings.maintenance)return interaction.reply({content:"A loja está em manutenção e não está aceitando novas compras.",ephemeral:true});
        const product=productById(target.slice(4));
        if(!product)return interaction.reply({content:"Produto não encontrado. Avise um ADM.",ephemeral:true});
        if(availableStock(product)<=0)return interaction.reply({content:"Este produto está esgotado no momento.",ephemeral:true});
        return checkoutWithSavedEmail(interaction,"product:"+product.id);
      }
    }
    if (interaction.isModalSubmit() && interaction.customId === "cart-coupon-modal") {
      const ownerId=String(interaction.channel?.topic||"").startsWith("MSA:cart:")?String(interaction.channel.topic).slice("MSA:cart:".length):"";
      if(ownerId!==interaction.user.id)return interaction.reply({content:"Este carrinho pertence a outra pessoa ou já foi finalizado.",ephemeral:true});
      const code=interaction.fields.getTextInputValue("coupon-code").trim().toUpperCase(),claim=await claimCouponForUser(interaction,code),coupon=claim.coupon;
      if(claim.error)return interaction.reply({content:`❌ ${claim.error}`,ephemeral:true});
      const subtotal=cartTotal(cartFor(interaction.user.id));v3Data.cartCoupons[interaction.user.id]=code;saveV3();await updateCartChannel(interaction.guild,interaction.user,interaction.channel);
      const details=cartCouponDetails(interaction.user.id,subtotal,interaction.guildId);
      if(details.minimumNotMet)return interaction.reply({content:`✅ Cupom **${code}** salvo. Ele exige compra mínima de ${money(couponMinCents(coupon))}; o desconto será aplicado quando o carrinho atingir esse valor. Seu desconto de nível permanece ativo.`,ephemeral:true});
      return interaction.reply({content:details.appliedCoupon?`✅ Cupom **${code}** aplicado: **${coupon.percent}% de desconto** (${money(details.discount)}). Novo total: **${money(details.total)}**.`:`✅ Cupom **${code}** resgatado. Seu desconto de nível atual é maior, então mantive o desconto do nível sem acumular os dois. Novo total: **${money(details.total)}**.`,ephemeral:true});
    }

    if (interaction.isModalSubmit() && (interaction.customId.startsWith("cart-edit-quantity:") || interaction.customId.startsWith("user-cart-edit-quantity:"))) {
      const fromUserPanel=interaction.customId.startsWith("user-cart-edit-quantity:");
      const ownerId=String(interaction.channel?.topic||"").startsWith("MSA:cart:")?String(interaction.channel.topic).slice("MSA:cart:".length):"";
      if(!fromUserPanel&&ownerId!==interaction.user.id)return interaction.reply({content:"Este carrinho pertence a outra pessoa ou já foi finalizado.",ephemeral:true});
      const prefix=fromUserPanel?"user-cart-edit-quantity:":"cart-edit-quantity:",product=productById(interaction.customId.slice(prefix.length)),cart=cartFor(interaction.user.id),item=cart.find(entry=>entry.productId===product?.id);
      if(!product||!item)return interaction.reply({content:"Produto não encontrado no carrinho.",ephemeral:true});
      const quantity=Number(interaction.fields.getTextInputValue("quantity").trim());
      if(!Number.isInteger(quantity)||quantity<0||quantity>100)return interaction.reply({content:"Informe um número inteiro de 0 a 100. Use 0 para remover.",ephemeral:true});
      if(quantity>availableStock(product))return interaction.reply({content:`Estoque insuficiente. Disponível: ${availableStock(product)} unidade(s).`,ephemeral:true});
      if(quantity===0)v3Data.carts[interaction.user.id]=cart.filter(entry=>entry!==item);else item.quantity=quantity;
      saveV3();await updateCartChannel(interaction.guild,interaction.user,fromUserPanel?undefined:interaction.channel);
      return interaction.reply({content:quantity===0?`🗑️ **${product.name}** removido do carrinho.`:`✅ Quantidade de **${product.name}** atualizada para **${quantity}**.`,ephemeral:true});
    }

    if (interaction.isButton() && interaction.customId === "public-coupon-claim") {
      if(serverProfile(interaction.guildId)?.type==="organization")return interaction.reply({content:"Este servidor está configurado como Organização e não usa resgate público de cupons.",ephemeral:true});
      const settings=botSettings.couponPanelSettings||{},coupon=settings.couponCode?coupons[String(settings.couponCode).toUpperCase()]:null;
      if(!coupon)return interaction.reply({content:"🎟️ Não há cupom ativo para resgatar no momento.",ephemeral:true});
      const result=await claimCouponForUser(interaction,coupon.code);
      if(result.error)return interaction.reply({content:`❌ ${result.error}`,ephemeral:true});
      const cart=cartFor(interaction.user.id),alreadyInCart=cart.length>0;
      return interaction.reply({content:`✅ Cupom **${coupon.code}** resgatado: **${coupon.percent}% de desconto**. ${alreadyInCart?"Já apliquei ao seu carrinho.":"Ele será aplicado à sua próxima compra neste servidor."}`,ephemeral:true});
    }

    if (interaction.isButton() && interaction.customId === "apply-coupon") {
      const modal = new ModalBuilder().setCustomId("apply-coupon-modal").setTitle("🎟️ Usar cupom de desconto");
      modal.addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("coupon-code").setLabel("Código do cupom").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(32)));
      return interaction.showModal(modal);
    }

    if (interaction.isModalSubmit() && interaction.customId === "apply-coupon-modal") {
      const code = interaction.fields.getTextInputValue("coupon-code").trim().toUpperCase();
      const result=await claimCouponForUser(interaction,code);
      if(result.error)return interaction.reply({ content: `❌ ${result.error}`, ephemeral: true });
      return interaction.reply({ content: `✅ Cupom **${code}** resgatado e aplicado. Você terá **${result.coupon.percent}% de desconto** na próxima compra.`, ephemeral: true });
    }

    if (interaction.isStringSelectMenu() && interaction.customId === "coupon-admin-action") {
      if (!hasAdminRole(interaction.member)) return replyAfterSelectReset(interaction, { content: `⛔ Este recurso é exclusivo do cargo **${adminRoleName}**.`, ephemeral: true });
      if (interaction.values[0] === "create") {
        const modal = new ModalBuilder().setCustomId("coupon-create-modal").setTitle("➕ Criar cupom de desconto");
        modal.addComponents(
          new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("code").setLabel("Código (ex.: MS10)").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(32)),
          new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("percent").setLabel("Desconto em porcentagem (1 a 100)").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(3)),
          new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("hours").setLabel("Duração em horas (ex.: 24)").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(6)),
          new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("max-uses").setLabel("Máximo de pessoas que podem resgatar").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(6))
        );
        return interaction.showModal(modal);
      }
      const options = Object.values(coupons).slice(0,25);
      if (!options.length) return replyAfterSelectReset(interaction, { content: "Não há cupons para excluir.", ephemeral: true });
      return replyAfterSelectReset(interaction, { content: "Selecione o cupom que deseja excluir:", components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId("coupon-delete-select").setPlaceholder("Escolha o cupom").addOptions(options.map(c => ({ label: c.code, value: c.code }))))], ephemeral: true });
    }

    if (interaction.isStringSelectMenu() && interaction.customId === "coupon-delete-select") {
      if (!hasAdminRole(interaction.member)) return replyAfterSelectReset(interaction, { content: `⛔ Este recurso é exclusivo do cargo **${adminRoleName}**.`, ephemeral: true });
      const code = interaction.values[0];
      delete coupons[code]; saveCoupons();
      if(botSettings.couponPanelSettings?.couponCode===code){botSettings.couponPanelSettings.couponCode=Object.values(coupons).find(c=>activeCoupon(c.code))?.code||"";saveBotSettings();}
      addOwnerLog(interaction, "Excluir cupom", code);
      await Promise.all([...client.guilds.cache.keys()].map(id=>refreshCouponRedemptionPanel(id).catch(()=>false)));
      return interaction.update({ content: `🗑️ Cupom **${code}** excluído.`, components: [], embeds: [] });
    }

    if (interaction.isModalSubmit() && interaction.customId === "coupon-create-modal") {
      if (!hasAdminRole(interaction.member)) return interaction.reply({ content: `⛔ Este recurso é exclusivo do cargo **${adminRoleName}**.`, ephemeral: true });
      const code = interaction.fields.getTextInputValue("code").trim().toUpperCase().replace(/\s+/g, "");
      const percent = Number(interaction.fields.getTextInputValue("percent").trim());
      const hours = Number(interaction.fields.getTextInputValue("hours").trim());
      const maxUses = Number(interaction.fields.getTextInputValue("max-uses").trim());
      if (!/^[A-Z0-9_-]{2,32}$/.test(code)) return interaction.reply({ content: "Código inválido. Use de 2 a 32 letras, números, hífen ou underline.", ephemeral: true });
      if (!Number.isInteger(percent) || percent < 1 || percent > 99) return interaction.reply({ content: "O desconto deve ser um número inteiro entre 1 e 99% para manter um valor de pagamento positivo.", ephemeral: true });
      if (!Number.isInteger(hours) || hours < 1 || hours > 8760) return interaction.reply({ content: "A duração deve ser de 1 a 8760 horas.", ephemeral: true });
      if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 100000) return interaction.reply({ content: "O limite de resgates deve ser de 1 a 100000 pessoas.", ephemeral: true });
      if (coupons[code]) return interaction.reply({ content: "Já existe um cupom com esse código. Escolha outro.", ephemeral: true });
      coupons[code] = { code, percent, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + hours * 3600000).toISOString(), durationHours: hours, maxUses, used: 0, usedUsers: [], redeemedUsers: [], redemptions: [], createdBy: interaction.user.id };
      if(!botSettings.couponPanelSettings?.couponCode){botSettings.couponPanelSettings={...(botSettings.couponPanelSettings||{}),couponCode:code};saveBotSettings();}
      saveCoupons(); addOwnerLog(interaction, "Criar cupom", `${code} — ${percent}% — ${hours}h — limite ${maxUses}`);
      await Promise.all([...client.guilds.cache.keys()].map(id=>refreshCouponRedemptionPanel(id).catch(()=>false)));
      return interaction.reply({ content: `✅ Cupom **${code}** criado!\n• Desconto: **${percent}%**\n• Validade: **${hours} hora(s)** (até <t:${Math.floor(new Date(coupons[code].expiresAt).getTime()/1000)}:f>)\n• Limite: **${maxUses} pessoa(s)**. Só conta como resgatado quando o pagamento for confirmado.`, ephemeral: true });
    }


    if (interaction.isModalSubmit() && interaction.customId === "owner-channel-settings") {
      if (!hasAdminRole(interaction.member)) return interaction.reply({ content: `⛔ Este recurso é exclusivo do cargo **${adminRoleName}**.`, ephemeral: true });
      const welcomeId = interaction.fields.getTextInputValue("welcome-channel").trim();
      const purchaseId = interaction.fields.getTextInputValue("purchase-channel").trim();
      const statusId = interaction.fields.getTextInputValue("status-channel").trim();
      for (const [label, id] of [["boas-vindas", welcomeId], ["compras", purchaseId], ["status", statusId]]) {
        if (id && !/^\d{17,20}$/.test(id)) return interaction.reply({ content: `ID do canal de ${label} inválido. Cole o ID numérico do canal ou deixe vazio para desativar.`, ephemeral: true });
      }
      botSettings.welcomeChannelId = welcomeId;
      botSettings.purchaseLogChannelId = purchaseId;
      if (interaction.guildId) {
        botSettings.statusChannels = botSettings.statusChannels || {};
        if (statusId) botSettings.statusChannels[interaction.guildId] = { ...(botSettings.statusChannels[interaction.guildId] || {}), channelId: statusId };
        else delete botSettings.statusChannels[interaction.guildId];
      }
      const configuredIds = new Set([welcomeId, purchaseId, statusId].filter(Boolean));
      botSettings.disabledChannelIds = (botSettings.disabledChannelIds || []).filter(id => !configuredIds.has(String(id)));
      saveJson(settingsFile, botSettings);
      addOwnerLog(interaction, "Configurar canais", `Boas-vindas: ${welcomeId || "desativado"}; compras: ${purchaseId || "desativado"}; status: ${statusId || "desativado"}`);
      if (statusId) { const guild = interaction.guild; if (guild) refreshGuildBotStatus(guild, "online", "Canal de status configurado.").catch(error => console.warn("Não consegui publicar o painel de status:", error.message)); }
      return interaction.reply({ content: "✅ Canais salvos! O status completo do bot será atualizado automaticamente no canal configurado. Confira se o bot pode ver e enviar mensagens nesses canais.", ephemeral: true });
    }

    if(interaction.isStringSelectMenu()&&interaction.customId.startsWith("owner-key-catalog-store:")){
      if(!isOwner(interaction.user.id))return replyAfterSelectReset(interaction,{content:"⛔ Somente o dono pode configurar preços de keys.",ephemeral:true});
      const session=ownerKeyCatalogWizard.get(interaction.user.id);if(!session)return replyAfterSelectReset(interaction,{content:"Esta configuração expirou. Execute /configurar-precos-keys novamente.",ephemeral:true});
      const store=storeById(interaction.values[0]);if(!store)return replyAfterSelectReset(interaction,{content:"Loja não encontrada. Inicie a configuração novamente.",ephemeral:true});session.storeId=store.id;
      const modal=new ModalBuilder().setCustomId(`owner-key-catalog-prices:${interaction.user.id}`).setTitle("Preços das seis validades");
      const input=new TextInputBuilder().setCustomId("prices").setLabel("Validade | preço loja R$ | custo em créditos").setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(1000).setPlaceholder("1h | 2,00 | 2\n10h | 4,00 | 4\n1d | 8,00 | 8\n5d | 16,00 | 16\n15d | 32,00 | 32\n30d | 60,00 | 60");
      return interaction.showModal(modal.addComponents(new ActionRowBuilder().addComponents(input)));
    }
    if (interaction.isStringSelectMenu() && interaction.customId === "product-store-pick") {
      if (!hasRole(interaction.member, sellerRoleName) && !hasAdminRole(interaction.member) && !can(interaction.member, "manageStock")) return replyAfterSelectReset(interaction, { content: "Sem permissão.", ephemeral: true });
      if (interaction.values[0] === "manage-stores") {
        const list = stores.map((st,i) => `${i+1}. **${st.name}** — ${st.active ? "🟢 Ativa" : "🔴 Inativa"}`).join("\n");
        return replyAfterSelectReset(interaction, { content: `🏪 **Gerenciamento de lojas**\n${list}\n\nEscolha uma ação:`, components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId("store-management-action").setPlaceholder("Gerenciar lojas").addOptions({label:"Criar loja",value:"create",emoji:"➕"},{label:"Ativar/desativar loja",value:"toggle",emoji:"🔄"},{label:"Ativar/desativar categorias",value:"categories",emoji:"🗂️"},{label:"Excluir loja",value:"delete",emoji:"🗑️"}))], ephemeral:true });
      }
      return interaction.update({ ...adminPanel(interaction.values[0]), ephemeral: true });
    }
    if (interaction.isStringSelectMenu() && interaction.customId.startsWith("product-admin-action:")) {
      if (!hasRole(interaction.member, sellerRoleName) && !hasAdminRole(interaction.member) && !can(interaction.member, "manageStock")) return replyAfterSelectReset(interaction, { content: "Sem permissão.", ephemeral: true });
      const selectedStoreId = interaction.customId.split(":")[1];
      if (!storeById(selectedStoreId)) return replyAfterSelectReset(interaction, { content: "Loja não encontrada.", ephemeral: true });
      const action = interaction.values[0];
      if (action === "manage-stores") return replyAfterSelectReset(interaction, { content: "Use Gerenciar lojas pelo painel principal.", ephemeral: true });
      if(action==="key-products"){
        if(!isOwner(interaction.user.id))return replyAfterSelectReset(interaction,{content:"Somente o dono pode criar produtos ligados ao gerador de keys.",ephemeral:true});
        const result=addDefaultKeyProducts(selectedStoreId);addOwnerLog(interaction,"Criar produtos de key",`${storeById(selectedStoreId)?.name||selectedStoreId} • ${result.added.length} criados • ${result.existing.length} já existiam`);
        return replyAfterSelectReset(interaction,{content:`✅ Cadastrei ${result.added.length} produto(s) de key na loja **${storeById(selectedStoreId)?.name||"selecionada"}**.\n${DEFAULT_KEY_PRODUCT_PRESETS.map(item=>`• ${item.name} — ${formatKeyDuration(item.hours)}`).join("\n")}\n\nEles ficam ocultos até você editar o preço de cada um. Depois de definir o preço pelo painel de produtos, a emissão fica pronta.`,ephemeral:true});
      }
      if (action === "add" || action === "bulk-add") {
        const modal = new ModalBuilder().setCustomId(`product-${action}:${selectedStoreId}`).setTitle((action === "add" ? `Produto • ${storeById(selectedStoreId).name}` : `Cadastro em lote • ${storeById(selectedStoreId).name}`).slice(0, 45));
        if (action === "add") modal.addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("name").setLabel("Nome do produto").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(80)), new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("price").setLabel("Preço em reais (ex.: 9,90)").setStyle(TextInputStyle.Short).setRequired(true)), new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("link").setLabel("Link ou domínio (opcional)").setStyle(TextInputStyle.Short).setRequired(false)), new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("quantity").setLabel("Quantidade inicial em estoque (0 se esgotado)").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(7).setValue("0")), new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("category").setLabel("Categoria do produto").setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(50)));
        else modal.addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("items").setLabel("Nome | preço | link | estoque | categoria opcional").setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(4000).setPlaceholder("Produto A | 9,90 | exemplo.com/a | 10 | Básicos\nProduto B | 15,00 | - | 5 | Premium")));
        return interaction.showModal(modal);
      }
      const storeProducts = productsForStore(selectedStoreId);
      if (!storeProducts.length) return replyAfterSelectReset(interaction, { content: "Esta loja ainda não possui produtos.", ephemeral: true });
      const menu = new StringSelectMenuBuilder().setCustomId(`product-pick:${action}:${selectedStoreId}`).setPlaceholder("Selecione um produto").addOptions(storeProducts.slice(0,25).map(p => ({ label:p.name.slice(0,100), description: stockLabel(p).slice(0,100), value:p.id })));
      const prompt = action === "edit" ? "Selecione o produto para editar:" : action === "stock-add" ? "Selecione o produto para adicionar estoque:" : "Selecione o produto para excluir:";
      return replyAfterSelectReset(interaction, { content: prompt, components:[new ActionRowBuilder().addComponents(menu)], ephemeral:true });
    }

    if (interaction.isStringSelectMenu() && interaction.customId === "product-admin-action") {
      if (!hasRole(interaction.member, sellerRoleName) && !hasAdminRole(interaction.member) && !can(interaction.member, "manageStock")) return replyAfterSelectReset(interaction, { content: "Sem permissão.", ephemeral: true });
      const action = interaction.values[0];
      if(action==="key-products"){
        if(!isOwner(interaction.user.id))return replyAfterSelectReset(interaction,{content:"Somente o dono pode criar produtos ligados ao gerador de keys.",ephemeral:true});
        const result=addDefaultKeyProducts("principal");addOwnerLog(interaction,"Criar produtos de key",`Loja Principal • ${result.added.length} criados • ${result.existing.length} já existiam`);
        return replyAfterSelectReset(interaction,{content:`✅ Cadastrei ${result.added.length} produto(s) de key na Loja Principal.\n${DEFAULT_KEY_PRODUCT_PRESETS.map(item=>`• ${item.name} — ${formatKeyDuration(item.hours)}`).join("\n")}\n\nEles ficam ocultos até você editar o preço de cada um. Depois de definir o preço pelo painel de produtos, a emissão fica pronta.`,ephemeral:true});
      }
      if (action === "manage-stores") {
        const list = stores.map((st, i) => `${i + 1}. **${st.name}** — ${st.active ? "🟢 Ativa" : "🔴 Inativa"}`).join("\n") || "Nenhuma loja cadastrada.";
        return replyAfterSelectReset(interaction, { content: `🏪 **Gerenciamento de lojas**\n${list}\n\nEscolha uma ação:`, components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId("store-management-action").setPlaceholder("Gerenciar lojas").addOptions({ label: "Criar loja", value: "create", emoji: "➕" }, { label: "Ativar/desativar loja", value: "toggle", emoji: "🔄" }, { label: "Ativar/desativar categorias", value: "categories", emoji: "🗂️" }, { label: "Excluir loja", value: "delete", emoji: "🗑️" }))], ephemeral: true });
      }
      if (action === "add") {
        const modal = new ModalBuilder().setCustomId("product-add").setTitle("Adicionar produto");
        modal.addComponents(
          new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("name").setLabel("Nome do produto").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(80)),
          new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("price").setLabel("Preço em reais (ex.: 9,90)").setStyle(TextInputStyle.Short).setRequired(true)),
          new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("link").setLabel("Link ou domínio (opcional)").setStyle(TextInputStyle.Short).setRequired(false)),
          new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("quantity").setLabel("Quantidade inicial em estoque (0 se esgotado)").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(7).setValue("0")),
          new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("category").setLabel("Categoria do produto").setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(50))
        );
        return interaction.showModal(modal);
      }
      if (action === "bulk-add") {
        const modal = new ModalBuilder().setCustomId("product-bulk-add").setTitle("Adicionar vários produtos");
        modal.addComponents(new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId("items").setLabel("Nome | preço | link | estoque | categoria opcional")
            .setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(4000)
            .setPlaceholder("Produto A | 9,90 | exemplo.com/a | 10 | Básicos\nProduto B | 15,00 | - | 5 | Premium")
        ));
        return interaction.showModal(modal);
      }
      if (!products.length) return replyAfterSelectReset(interaction, { content: "Não há produtos cadastrados.", ephemeral: true });
      const menu = new StringSelectMenuBuilder().setCustomId(`product-pick:${action}`).setPlaceholder("Selecione o produto").addOptions(products.slice(0, 25).map(p => ({ label: p.name.slice(0, 100), value: p.id })));
      return replyAfterSelectReset(interaction, { content: action === "edit" ? "Selecione o produto para editar:" : "Selecione o produto para excluir:", components: [new ActionRowBuilder().addComponents(menu)], ephemeral: true });
    }

    if (interaction.isStringSelectMenu() && interaction.customId.startsWith("product-pick:")) {
      if (!hasRole(interaction.member, sellerRoleName) && !hasAdminRole(interaction.member) && !can(interaction.member, "manageStock")) return replyAfterSelectReset(interaction, { content: "Sem permissão.", ephemeral: true });
      const [, action, selectedStoreId] = interaction.customId.split(":"), p = productById(interaction.values[0]);
      if (!p || (selectedStoreId && p.storeId !== selectedStoreId)) return replyAfterSelectReset(interaction, { content: "Produto não encontrado nesta loja.", ephemeral: true });
      if (action === "delete") {
        products = products.filter(x => x.id !== p.id); saveProducts(p.storeId);
        if (hasAdminRole(interaction.member)) addOwnerLog(interaction, "Excluir produto", p.name);
        return interaction.update({ content: `Produto **${p.name}** excluído.`, components: [], embeds: [] });
      }
      if (action === "stock-add") {
        const modal = new ModalBuilder().setCustomId(`product-stock-add:${p.id}`).setTitle("Adicionar estoque");
        modal.addComponents(new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId("quantity").setLabel("Quantidade para adicionar").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(7).setPlaceholder("Ex.: 10")
        ));
        return interaction.showModal(modal);
      }
      const modal = new ModalBuilder().setCustomId(`product-edit:${p.id}`).setTitle("Editar produto");
      modal.addComponents(
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("name").setLabel("Nome do produto").setStyle(TextInputStyle.Short).setRequired(true).setValue(p.name).setMaxLength(80)),
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("price").setLabel("Preço em reais (ex.: 9,90)").setStyle(TextInputStyle.Short).setRequired(true).setValue((p.cents / 100).toFixed(2).replace(".", ","))),
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("link").setLabel("Link ou domínio (opcional)").setStyle(TextInputStyle.Short).setRequired(false).setValue(String(p.link || "").slice(0,400)).setMaxLength(400)),
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("quantity").setLabel("Estoque total (0 = esgotado)").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(7).setValue(String(Number.isInteger(p.stock) ? p.stock : 0))),
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("category").setLabel("Categoria do produto").setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(50).setValue(String(p.category || "Geral").slice(0,50)))
      );
      return interaction.showModal(modal);
    }

    if (interaction.isModalSubmit() && interaction.customId.startsWith("store-search-modal:")) {
      const storeId = interaction.customId.split(":")[1];
      const query = interaction.fields.getTextInputValue("query").trim().toLocaleLowerCase("pt-BR");
      const matches = productsForStore(storeId).filter(p => `${p.name} ${p.category || "Geral"}`.toLocaleLowerCase("pt-BR").includes(query)).slice(0,25);
      if (!matches.length) return interaction.reply({ content: "Não encontrei produtos com esse nome ou palavra-chave.", ephemeral: true });
      const menu = new StringSelectMenuBuilder().setCustomId(`store-product-select:${storeId}:search`).setPlaceholder("Escolha um resultado para ver").addOptions(matches.map(p => ({ label: String(p.name).slice(0,100), description: `${p.category || "Geral"} • ${money(p.cents)} • ${stockLabel(p)}`.slice(0,100), value: p.id })));
      return interaction.reply({ content: `🔎 Encontrei ${matches.length} resultado(s) para **${query}**:`, components: [new ActionRowBuilder().addComponents(menu)], allowedMentions: { parse: [] }, ephemeral: true });
    }

    if (interaction.isModalSubmit() && interaction.customId.startsWith("product-stock-add:")) {
      if (!hasRole(interaction.member, sellerRoleName) && !hasAdminRole(interaction.member) && !can(interaction.member, "manageStock")) return interaction.reply({ content: "Sem permissão.", ephemeral: true });
      const id = interaction.customId.split(":")[1];
      const p = productById(id);
      if (!p) return interaction.reply({ content: "Produto não encontrado.", ephemeral: true });
      const raw = interaction.fields.getTextInputValue("quantity").trim();
      const quantity = Number(raw);
      if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 1000000) {
        return interaction.reply({ content: "Quantidade inválida. Informe um número inteiro entre 1 e 1.000.000.", ephemeral: true });
      }
      const previous = Number.isInteger(p.stock) ? p.stock : 0;
      p.stock = previous + quantity;
      saveProducts(p.storeId);
      addStockMovement(interaction, p, "entrada", quantity, previous, p.stock);
      addOwnerLog(interaction, "Adicionar estoque", `${p.name}: +${quantity}; total ${p.stock}`);
      return interaction.reply({ content: `✅ Estoque atualizado para **${p.name}**.\nAdicionado: **${quantity}** unidade(s).\nEstoque total: **${p.stock}**.`, ephemeral: true });
    }

    if (interaction.isModalSubmit() && (interaction.customId === "product-add" || interaction.customId === "product-bulk-add" || interaction.customId.startsWith("product-add:") || interaction.customId.startsWith("product-bulk-add:") || interaction.customId.startsWith("product-edit:"))) {
      if (!hasRole(interaction.member, sellerRoleName) && !hasAdminRole(interaction.member) && !can(interaction.member, "manageStock")) return interaction.reply({ content: "Sem permissão.", ephemeral: true });
      if (interaction.customId === "product-bulk-add" || interaction.customId.startsWith("product-bulk-add:")) {
        const rawItems = interaction.fields.getTextInputValue("items");
        const lines = rawItems.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
        const parsed = [];
        const errors = [];
        for (let i = 0; i < lines.length; i++) {
          const parts = lines[i].split("|").map(part => part.trim());
          if (parts.length < 3) { errors.push(`Linha ${i + 1}: use Nome | preço | link HTTP/HTTPS ou - | quantidade`); continue; }
          const name = parts[0].slice(0, 80), price = Number(parts[1].replace(",", ".")), link = parts[2].trim() === "-" ? "" : normalizeProductLink(parts[2]), stock = parts[3] === undefined || parts[3] === "" ? 0 : Number(parts[3]), category = (parts[4] || "Geral").slice(0,50);
          if (!name || !Number.isFinite(price) || price <= 0 || price > 100000 || !Number.isSafeInteger(stock) || stock < 0 || stock > 1000000 || (link && !/^https?:\/\//i.test(link))) {
            errors.push(`Linha ${i + 1}: nome, preço ou link HTTP/HTTPS inválido (ou use - para arquivo direto)`); continue;
          }
          parsed.push({ id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, name, category, cents: Math.round(price * 100), link, stock, storeId: interaction.customId.split(":")[1] || "principal" });
        }
        if (!parsed.length) return interaction.reply({ content: `Nenhum produto foi adicionado.\n${errors.slice(0, 10).join("\n") || "Confira as linhas e tente novamente."}`, ephemeral: true });
        products.push(...parsed); saveProducts([...new Set(parsed.map(product => product.storeId))]);
        for (const p of parsed) addStockMovement(interaction, p, "cadastro", p.stock, 0, p.stock);
        if (hasAdminRole(interaction.member)) addOwnerLog(interaction, "Cadastro em lote", `${parsed.length} produto(s)`);
        let response = `✅ ${parsed.length} produto(s) adicionado(s):\n${parsed.map(p => `• ${p.name} — ${money(p.cents)} — estoque ${p.stock}`).join("\n")}`;
        if (errors.length) response += `\n\n⚠️ Linhas ignoradas:\n${errors.slice(0, 8).join("\n")}`;
        return interaction.reply({ content: response.slice(0, 1900), ephemeral: true });
      }
      const name = interaction.fields.getTextInputValue("name").trim();
      const priceRaw = interaction.fields.getTextInputValue("price").trim().replace(",", ".");
      const link = normalizeProductLink(interaction.fields.getTextInputValue("link"));
      const quantity = Number(interaction.fields.getTextInputValue("quantity").trim());
      const category = interaction.fields.getTextInputValue("category").trim().slice(0,50) || "Geral";
      const price = Number(priceRaw);
      if (!Number.isFinite(price) || price <= 0 || price > 100000) return interaction.reply({ content: "Preço inválido. Exemplo: 9,90", ephemeral: true });
      if (!Number.isSafeInteger(quantity) || quantity < 0 || quantity > 1000000) return interaction.reply({ content: "Quantidade inválida. Use um inteiro entre 0 e 1.000.000.", ephemeral: true });
      if ((link && !/^https?:\/\//i.test(link))) return interaction.reply({ content: "Informe um endereço válido ou deixe o campo vazio.", ephemeral: true });
      if (interaction.customId === "product-add" || interaction.customId.startsWith("product-add:")) {
        const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const product = { id, name, category, cents: Math.round(price * 100), link, stock: quantity, storeId: interaction.customId.split(":")[1] || "principal" };
        products.push(product);
        addStockMovement(interaction, product, "cadastro", quantity, 0, quantity);
      } else {
        const id = interaction.customId.split(":")[1], p = productById(id);
        if (!p) return interaction.reply({ content: "Produto não encontrado.", ephemeral: true });
        const previousStock = Number.isInteger(p.stock) ? p.stock : 0;
        Object.assign(p, { name, category, cents: Math.round(price * 100), link, stock: quantity });if(p.keyDelivery===true)p.keyPriceConfigured=p.cents>0;
        if (previousStock !== quantity) addStockMovement(interaction, p, "ajuste", quantity - previousStock, previousStock, quantity);
      }
      saveProducts(interaction.customId.startsWith("product-add:") ? interaction.customId.split(":")[1] || "principal" : productById(interaction.customId.split(":")[1])?.storeId);
      if (hasAdminRole(interaction.member)) addOwnerLog(interaction, (interaction.customId === "product-add" || interaction.customId.startsWith("product-add:")) ? "Criar produto" : "Editar produto", `${name} — ${money(Math.round(price * 100))} — estoque ${quantity}`);
      return interaction.reply({ content: `✅ Produto ${(interaction.customId === "product-add" || interaction.customId.startsWith("product-add:")) ? "adicionado" : "atualizado"}: **${name}** — ${money(Math.round(price * 100))} — estoque: **${quantity}** unidade(s).`, ephemeral: true });
    }

    if (interaction.isButton()) {
      if(["seller-panel-clock-in","seller-panel-clock-out"].includes(interaction.customId)){
        return interaction.reply({content:"O ponto de vendas foi desativado. Os pagamentos são automáticos.",ephemeral:true});
      }
      if(interaction.customId==="seller-panel-pix"){
        if(!hasSellerPermission(interaction.member,"clockIn")&&!hasAdminRole(interaction.member))return interaction.reply({content:"⛔ Apenas vendedores e ADMs autorizados podem cadastrar o próprio Pix.",ephemeral:true});
        const current=sellerState.pix?.[interaction.user.id]||{},modal=new ModalBuilder().setCustomId("seller-pix-settings").setTitle("💳 Meu Pix de atendimento");
        modal.addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("pix-key").setLabel("Sua chave Pix (não é senha bancária)").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(120).setValue(String(current.key||""))),new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("pix-name").setLabel("Nome do recebedor").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(25).setValue(String(current.name||""))),new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("pix-city").setLabel("Cidade do recebedor").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(15).setValue(String(current.city||""))));
        return interaction.showModal(modal);
      }
      if (interaction.customId.startsWith("poll-vote:")) {
        if (interaction.user.bot) return interaction.reply({ content: "Bots não podem votar nesta enquete.", ephemeral: true });
        const [, choice, pollId] = interaction.customId.split(":");
        const poll = polls[pollId];
        if (!poll || String(poll.guildId) !== String(interaction.guildId) || String(poll.messageId) !== String(interaction.message.id)) return interaction.reply({ content: "Esta enquete não foi encontrada ou não está mais ativa.", ephemeral: true });
        poll.support = Array.isArray(poll.support) ? poll.support : [];
        poll.oppose = Array.isArray(poll.oppose) ? poll.oppose : [];
        const selected = choice === "support" ? poll.support : choice === "oppose" ? poll.oppose : null;
        if (!selected) return interaction.reply({ content: "Opção de voto inválida.", ephemeral: true });
        if (selected.includes(interaction.user.id)) return interaction.reply({ content: "✅ Seu voto já está contado. Você pode clicar na outra opção para trocar de voto.", ephemeral: true });
        poll.support = poll.support.filter(id => id !== interaction.user.id);
        poll.oppose = poll.oppose.filter(id => id !== interaction.user.id);
        selected.push(interaction.user.id);
        savePolls();
        return interaction.update(pollMessagePayload(poll));
      }
      if (interaction.customId === "admin-seller-pix") {
        if (!hasSellerPermission(interaction.member, "clockIn") && !hasAdminRole(interaction.member)) return interaction.reply({ content: "⛔ Apenas vendedores e ADMs autorizados podem cadastrar o próprio Pix.", ephemeral: true });
        const current = sellerState.pix?.[interaction.user.id] || {};
        const modal = new ModalBuilder().setCustomId("seller-pix-settings").setTitle("💳 Meu Pix de atendimento");
        modal.addComponents(
          new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("pix-key").setLabel("Sua chave Pix (não é senha bancária)").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(120).setValue(String(current.key || ""))),
          new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("pix-name").setLabel("Nome do recebedor").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(25).setValue(String(current.name || ""))),
          new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("pix-city").setLabel("Cidade do recebedor").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(15).setValue(String(current.city || "")))
        );
        return interaction.showModal(modal);
      }
      if(["finance-reset-start","finance-reset-confirm","finance-reset-cancel","finance-product-settings"].includes(interaction.customId)&&!isOwner(interaction.user.id))return interaction.reply({content:"⛔ Somente o dono pode alterar as rendas.",ephemeral:true});
      if(interaction.customId==="finance-reset-start")return interaction.reply({content:"Zerar a renda e a contagem de pedidos a partir de agora? O histórico e os pedidos antigos serão mantidos. Confirma?",components:[new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId("finance-reset-confirm").setLabel("Confirmar reset").setStyle(ButtonStyle.Danger),new ButtonBuilder().setCustomId("finance-reset-cancel").setLabel("Cancelar").setStyle(ButtonStyle.Secondary))],ephemeral:true});
      if(interaction.customId==="finance-reset-cancel")return interaction.update({content:"Reset cancelado. Nenhum dado foi alterado.",components:[],embeds:[]});
      if(interaction.customId==="finance-reset-confirm"){
        v3Data.revenueResetAt=new Date().toISOString();saveV3();addOwnerLog(interaction,"Zerar totais de renda",`Contagem de renda e pedidos desde ${v3Data.revenueResetAt}; pedidos antigos preservados`);
        return interaction.update({content:"✅ Totais de renda e pedidos zerados a partir de agora. O histórico dos pedidos foi mantido.",components:[],embeds:[]});
      }
      if(interaction.customId==="finance-product-settings"){
        const excluded=new Set(v3Data.excludedRevenueProductIds||[]),options=products.slice(0,25).map(product=>({label:String(product.name).slice(0,100),description:`${excluded.has(product.id)?"Fora das rendas — clique para incluir":"Conta nas rendas — clique para excluir"} • ${money(product.cents)}`.slice(0,100),value:`${excluded.has(product.id)?"include":"exclude"}|${product.id}`}));
        if(!options.length)return interaction.reply({content:"Não há produtos cadastrados.",ephemeral:true});
        return interaction.reply({content:"Selecione um produto para alternar se o valor dele entra nas rendas. Os pedidos ficam no histórico.",components:[new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId("finance-product-toggle").setPlaceholder("Excluir ou incluir produto nas rendas").addOptions(options))],ephemeral:true});
      }
      if(interaction.customId.startsWith("stock-alert:")){
        const product=productById(interaction.customId.slice("stock-alert:".length));if(!product)return interaction.reply({content:"Produto não encontrado.",ephemeral:true});
        if(availableStock(product)>0)return interaction.reply({content:"✅ Este produto já voltou ao estoque. Selecione-o na loja para adicionar ao carrinho.",ephemeral:true});
        v3Data.stockAlerts=v3Data.stockAlerts||{};const list=v3Data.stockAlerts[product.id]=Array.isArray(v3Data.stockAlerts[product.id])?v3Data.stockAlerts[product.id]:[];
        if(!list.includes(interaction.user.id))list.push(interaction.user.id);saveV3();return interaction.reply({content:`🔔 Avisaremos você por mensagem privada quando **${product.name}** voltar ao estoque.`,ephemeral:true});
      }
      if(["cart-pay","cart-coupon","cart-cancel"].includes(interaction.customId)){
        const ownerId=String(interaction.channel?.topic||"").startsWith("MSA:cart:")?String(interaction.channel.topic).slice("MSA:cart:".length):"";
        if(ownerId!==interaction.user.id)return interaction.reply({content:"Este carrinho pertence a outra pessoa ou já foi finalizado.",ephemeral:true});
        const cart=cartFor(interaction.user.id);
        if(interaction.customId==="cart-pay"){
          if(!cart.length)return interaction.reply({content:"Seu carrinho está vazio.",ephemeral:true});
          if(botSettings.maintenance)return interaction.reply({content:"A loja está em manutenção.",ephemeral:true});
          return checkoutWithSavedEmail(interaction,"cart");
        }
        if(interaction.customId==="cart-coupon"){
          if(!cart.length)return interaction.reply({content:"Adicione um produto antes de aplicar um cupom.",ephemeral:true});
          const modal=new ModalBuilder().setCustomId("cart-coupon-modal").setTitle("💸 Inserir cupom");
          modal.addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("coupon-code").setLabel("Código do cupom").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(32).setValue(String(v3Data.cartCoupons[interaction.user.id]||""))));
          return interaction.showModal(modal);
        }
        v3Data.carts[interaction.user.id]=[];delete v3Data.cartCoupons[interaction.user.id];delete v3Data.cartPanelMessages[interaction.user.id];saveV3();
        await interaction.reply({content:"🛒 Pedido cancelado e carrinho esvaziado.",ephemeral:true});
        return interaction.channel.delete(`Carrinho cancelado pelo cliente ${interaction.user.id}`);
      }
      if (interaction.customId.startsWith("owner-download-mode:")) {
        if (!isOwner(interaction.user.id)) return interaction.reply({content:"⛔ Somente o dono pode configurar downloads.",ephemeral:true});
        const mode=interaction.customId.slice("owner-download-mode:".length);
        if(!["file","link"].includes(mode))return interaction.reply({content:"Opção de download inválida. Abra o painel novamente.",ephemeral:true});
        if(!products.length)return interaction.reply({content:"Cadastre um produto primeiro.",ephemeral:true});
        if(mode==="file"){
          const storageId=String(botSettings.fileStorageChannelId||process.env.FILE_STORAGE_CHANNEL_ID||"");
          const storage=interaction.guild?.channels.cache.get(storageId);
          if(storage?.type!==ChannelType.GuildText)return interaction.reply({content:"Para enviar um arquivo, conecte o canal privado de arquivos pelo painel ou configure FILE_STORAGE_CHANNEL_ID no .env. A opção **Mandar link** funciona sem esse canal.",ephemeral:true});
        }
        const options=products.slice(0,25).map(p=>({label:String(p.name).slice(0,100),description:p.fileDelivery?"Arquivo atual: "+String(p.fileDelivery.fileName||"arquivo").slice(0,70):p.link?"Link de entrega configurado":"Sem entrega configurada",value:p.id}));
        const label=mode==="file"?"arquivo":"link";
        return interaction.reply({content:`Escolha o produto que receberá o ${label}:`,components:[new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`owner-download-product:${mode}`).setPlaceholder("Escolha o produto").addOptions(options))],ephemeral:true});
      }
      if(interaction.customId==="user-ranking"){
        const profile=v3Data.loyalty[interaction.user.id]||{purchasePoints:0,spentCents:0,orders:0},points=Math.max(0,Number(profile.purchasePoints??profile.orders??0)),ranked=Object.entries(v3Data.loyalty).map(([id,p])=>({id,points:Math.max(0,Number(p.purchasePoints??p.orders??0)),spent:Number(p.spentCents||0)})).filter(p=>p.points>0).sort((a,b)=>b.points-a.points||b.spent-a.spent),position=ranked.findIndex(p=>p.id===interaction.user.id)+1,current=loyaltyTierInfo(points),next=LOYALTY_TIERS.find(t=>t.points>points),top=ranked.slice(0,10).map((p,i)=>`${i+1}. <@${p.id}> — ${p.points} ponto(s)`).join("\n")||"Ainda não há clientes no ranking.";
        const embed=new EmbedBuilder().setTitle("🏆 Ranking e fidelidade • PHZINNN").setDescription(`**Sua posição:** ${position?`${position}º de ${ranked.length}`:"Ainda sem posição"}\n**Nível:** ${current?`${current.emoji} ${current.name}`:"Sem nível"}\n**Pontos:** ${points} • **Compras confirmadas:** ${profile.orders||0}\n**Total gasto:** ${money(profile.spentCents||0)}${next?`\n**Próximo nível:** ${next.emoji} ${next.name} em ${next.points-points} compra(s).`:"\n🏆 Nível máximo alcançado!"}\n\n**Top clientes**\n${top}`).setColor(0x8b65d6);
        return interaction.reply({embeds:[embed],ephemeral:true});
      }
      if(interaction.customId==="user-orders"){
        const mine=Object.values(orders).filter(o=>o?.userId===interaction.user.id).sort((a,b)=>new Date(b.createdAt||0)-new Date(a.createdAt||0)).slice(0,10),lines=mine.map(o=>{const items=o.items||[{productId:o.productId,quantity:1}],names=items.map(i=>`${i.productSnapshot?.name||productById(i.productId)?.name||i.productId} × ${i.quantity||1}`).join(", ");return `• \`${o.id}\` — ${o.confirmed?"✅ Confirmado":o.cancelled?"⌛ Expirado/cancelado":o.refusedAt?"❌ Recusado":"🕒 Pendente"} — ${money(o.cents||0)} — ${names}`;});
        return interaction.reply({embeds:[new EmbedBuilder().setTitle("🧾 Minhas compras • PHZINNN").setDescription(lines.join("\n").slice(0,4000)||"Você ainda não fez pedidos.").setColor(0x2878d0)],ephemeral:true});
      }
      if(interaction.customId==="user-goal"){
        const target=v3Data.goals[interaction.user.id];if(!target)return interaction.reply({content:"Você ainda não tem uma meta definida pela administração.",ephemeral:true});
        const metric=sellerMetrics()[interaction.user.id]||{cents:0,sales:0},pct=Math.min(100,metric.cents/target.targetCents*100);
        return interaction.reply({content:`🎯 **Sua meta**\nMeta: ${money(target.targetCents)}\nVendas confirmadas: ${money(metric.cents)}\nProgresso: ${pct.toFixed(1)}%\nPedidos: ${metric.sales}`,ephemeral:true});
      }
      if(interaction.customId==="user-favorites"){
        const currentIds=v3Data.favorites[interaction.user.id]||[],currentNames=currentIds.map(id=>productById(id)?.name).filter(Boolean),available=products.filter(p=>p.active!==false&&storeById(p.storeId)?.active!==false).slice(0,25),removeOptions=currentIds.map(id=>productById(id)).filter(Boolean).slice(0,25);
        const components=[];if(available.length)components.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId("user-favorite-add").setPlaceholder("Adicionar produto favorito").addOptions(available.map(p=>({label:String(p.name).slice(0,100),value:p.id})))));
        if(removeOptions.length)components.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId("user-favorite-remove").setPlaceholder("Remover produto favorito").addOptions(removeOptions.map(p=>({label:String(p.name).slice(0,100),value:p.id})))));
        return interaction.reply({content:`⭐ **Seus favoritos**\n${currentNames.map(name=>`• ${name}`).join("\n")||"Você ainda não salvou favoritos."}`,components,ephemeral:true});
      }
      if(interaction.customId==="user-notifications"){
        const enabled=v3Data.notifications[interaction.user.id]===false;v3Data.notifications[interaction.user.id]=enabled;saveV3();return interaction.reply({content:enabled?"🔔 Notificações privadas ativadas.":"🔕 Notificações privadas desativadas.",ephemeral:true});
      }
      if(interaction.customId==="user-referral"){
        const picker=new UserSelectMenuBuilder().setCustomId("user-referral-select").setPlaceholder("Escolha a pessoa que você indicará").setMinValues(1).setMaxValues(1);
        return interaction.reply({content:"🤝 Selecione uma pessoa. Se ela concluir a primeira compra confirmada, você recebe 50 pontos.",components:[new ActionRowBuilder().addComponents(picker)],ephemeral:true});
      }
      if(interaction.customId==="user-review"){
        const eligible=Object.values(orders).filter(o=>o?.userId===interaction.user.id&&o.confirmed&&!v3Data.reviews.some(r=>r.orderId===o.id)).sort((a,b)=>new Date(b.confirmedAt||b.createdAt||0)-new Date(a.confirmedAt||a.createdAt||0)).slice(0,25);
        if(!eligible.length)return interaction.reply({content:"Você não tem compras confirmadas aguardando avaliação.",ephemeral:true});
        const options=eligible.map(o=>({label:String((o.items?.[0]?.productSnapshot?.name||productById(o.productId)?.name||o.id)).slice(0,100),description:`Pedido ${o.id}`.slice(0,100),value:o.id}));
        return interaction.reply({content:"⭐ Escolha a compra que deseja avaliar:",components:[new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId("user-review-order").setPlaceholder("Selecione uma compra").addOptions(options))],ephemeral:true});
      }
      if(interaction.customId==="user-payment-email"){
        return interaction.showModal(paymentEmailModal("save-payment-email",savedPaymentEmail(interaction.user.id)));
      }
      if(interaction.customId==="user-cart"){
        const cart=cartFor(interaction.user.id),lines=cart.map(item=>{const p=productById(item.productId);return `• **${p?.name||"Produto removido"}** × ${item.quantity} — ${money((p?.cents||0)*item.quantity)}`;}).join("\n"),components=[],available=products.filter(p=>p.active!==false&&storeById(p.storeId)?.active!==false).slice(0,25),editable=cart.map(i=>productById(i.productId)).filter(Boolean).slice(0,25),removable=editable;
        if(available.length)components.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId("user-cart-add-product").setPlaceholder("Adicionar um produto").addOptions(available.map(p=>({label:String(p.name).slice(0,100),value:p.id})))));
        if(editable.length)components.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId("user-cart-edit-quantity").setPlaceholder("📦 Alterar quantidade de um produto").addOptions(editable.map(p=>({label:String(p.name).slice(0,100),description:`Quantidade atual: ${cart.find(i=>i.productId===p.id)?.quantity||1}`,value:p.id})))));
        if(removable.length)components.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId("user-cart-remove-product").setPlaceholder("Remover um produto").addOptions(removable.map(p=>({label:String(p.name).slice(0,100),value:p.id})))));
        components.push(new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId("user-cart-finalize").setLabel("✅ Finalizar compra").setStyle(ButtonStyle.Success).setDisabled(!cart.length),new ButtonBuilder().setCustomId("user-cart-clear").setLabel("🧹 Limpar carrinho").setStyle(ButtonStyle.Secondary).setDisabled(!cart.length)));
        return interaction.reply({content:`🛒 **Seu carrinho**\n${lines||"Seu carrinho está vazio."}\n\n**Total: ${money(cartTotal(cart))}**`,components,ephemeral:true});
      }
      if(interaction.customId==="user-cart-clear"){
        v3Data.carts[interaction.user.id]=[];delete v3Data.cartCoupons[interaction.user.id];saveV3();const channel=cartChannelFor(interaction.guild,interaction.user.id);if(channel)await updateCartChannel(interaction.guild,interaction.user,channel);return interaction.reply({content:"🧹 Carrinho esvaziado.",ephemeral:true});
      }
      if(interaction.customId==="user-cart-finalize"){
        const cart=cartFor(interaction.user.id);if(!cart.length)return interaction.reply({content:"Seu carrinho está vazio.",ephemeral:true});if(botSettings.maintenance)return interaction.reply({content:"A loja está em manutenção.",ephemeral:true});return checkoutWithSavedEmail(interaction,"cart");
      }
      if(interaction.customId.startsWith("user-review-rate:")){
        const [,orderId,ratingRaw]=interaction.customId.split(":"),order=orders[orderId],rating=Number(ratingRaw);
        if(!order||order.userId!==interaction.user.id||!order.confirmed||!Number.isInteger(rating)||rating<1||rating>5||v3Data.reviews.some(r=>r.orderId===orderId))return interaction.reply({content:"Esse pedido não pode ser avaliado ou já recebeu uma avaliação.",ephemeral:true});
        const reviewId=`purchase-${orderId}`;v3Data.reviewRequests=v3Data.reviewRequests||{};v3Data.reviewRequests[reviewId]={reviewId,userId:interaction.user.id,guildId:order.guildId||interaction.guildId,orderId,sellerId:order.sellerId||order.assignedTo||null,type:"compra",createdAt:new Date().toISOString(),status:"pending"};saveV3();
        const quickMessages=["Atendimento excelente!","Produto muito bom!","Entrega rápida!","Recomendo a loja!"];const buttons=quickMessages.map((text,index)=>new ButtonBuilder().setCustomId(`review-quick:${reviewId}:${rating}:${index}`).setLabel(text).setStyle(ButtonStyle.Secondary));buttons.push(new ButtonBuilder().setCustomId(`review-write:${reviewId}:${rating}`).setLabel("✍️ Escrever comentário").setStyle(ButtonStyle.Primary));
        return interaction.update({content:`⭐ Você avaliou com **${rating}/5**. Escolha uma mensagem rápida ou escreva a sua:`,components:[new ActionRowBuilder().addComponents(buttons)]});
      }
      if (interaction.customId === "open-downloads") {
        const ownedProducts=new Map();
        for(const order of Object.values(orders)){
          if(!order?.confirmed||order.userId!==interaction.user.id)continue;
          for(const item of order.items||[{productId:order.productId,productSnapshot:order.productSnapshot}]){
            const savedProduct=item.productSnapshot||order.productSnapshot||productById(item.productId),currentProduct=productById(item.productId);
            if(savedProduct?.fileDelivery?.messageId||savedProduct?.link||currentProduct?.fileDelivery?.messageId||currentProduct?.link)ownedProducts.set(item.productId,currentProduct||savedProduct);
          }
        }
        const options=[...ownedProducts.entries()].slice(0,25).map(([id,p])=>({label:String(p.name||"Produto").slice(0,100),description:p.fileDelivery?.messageId||productById(id)?.fileDelivery?.messageId?"Arquivo para baixar":"Abrir link de entrega",value:id}));
        if(!options.length)return interaction.reply({content:"📥 Ainda não há downloads disponíveis para você. Depois que um pagamento for confirmado, seus produtos aparecerão aqui.",ephemeral:true});
        return interaction.reply({content:"📥 **Meus downloads**\nEscolha o produto que deseja receber. Só você poderá ver o arquivo ou link.",components:[new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId("customer-download-select").setPlaceholder("Selecione um produto comprado").addOptions(options))],ephemeral:true});
      }
      if (interaction.customId.startsWith("download-product:")) {
        return sendPurchasedProductDownload(interaction,interaction.customId.slice("download-product:".length));
      }
      if (interaction.customId.startsWith("order-download:")) {
        const orderId=interaction.customId.slice("order-download:".length),order=orders[orderId];
        if(!order||order.userId!==interaction.user.id)return interaction.reply({content:"Esse botão está disponível somente para quem fez o pedido.",ephemeral:true});
        if(!order.confirmed)return interaction.reply({content:"Os downloads ficam disponíveis depois que a equipe confirmar o pagamento.",ephemeral:true});
        const items=order.items||[{productId:order.productId,quantity:1}],options=items.filter(item=>{const p=item.productSnapshot||order.productSnapshot||productById(item.productId);return Boolean(p?.fileDelivery?.messageId||p?.link)}).slice(0,25).map(item=>{const p=item.productSnapshot||order.productSnapshot||productById(item.productId);return {label:String(p?.name||"Produto").slice(0,100),description:p?.fileDelivery?.messageId?"Baixar arquivo":"Abrir link de entrega",value:item.productId};});
        if(!options.length)return interaction.reply({content:"Este pedido não tem arquivos ou links de entrega configurados.",ephemeral:true});
        return interaction.reply({content:"📥 **Downloads do seu pedido**\nSelecione o produto que deseja receber. Só você consegue ver o arquivo.",components:[new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`ticket-download-select:${orderId}`).setPlaceholder("Escolha um produto").addOptions(options))],ephemeral:true});
      }
      if (String(interaction.customId||"").startsWith("panel-back-")) return interaction.update({content:"Este botão foi removido.",components:[],embeds:[]});
      if (interaction.customId === "owner-channel-delete-cancel") {
        if (!isOwner(interaction.user.id)) return interaction.reply({ content: "⛔ Somente o dono pode gerenciar canais.", ephemeral: true });
        return interaction.update({ content: "Exclusão cancelada.", components: [], embeds: [] });
      }
      if (interaction.customId.startsWith("owner-channel-delete-confirm:")) {
        if (!isOwner(interaction.user.id)) return interaction.reply({ content: "⛔ Somente o dono pode excluir canais.", ephemeral: true });
        if (!interaction.guild) return interaction.reply({ content: "Use essa opção dentro do servidor em que está o canal.", ephemeral: true });
        const channelId = interaction.customId.split(":")[1];
        const channel = await interaction.guild.channels.fetch(channelId).catch(() => null);
        if (!channel) return interaction.update({ content: "O canal não foi encontrado; talvez já tenha sido excluído.", components: [], embeds: [] });
        await interaction.deferUpdate();
        try {
          const channelName = channel.name;
          await channel.delete(`Excluído pelo dono ${interaction.user.tag} pelo painel do bot`);
          const removed = clearChannelConfiguration(channelId);
          addOwnerLog(interaction, "Excluir canal do servidor", `${channelName} (${channelId}); ${removed} referência(s) de configuração removida(s)`);
          return interaction.editReply({ content: `✅ Canal **#${channelName}** excluído do servidor e referências do bot limpas.`, components: [], embeds: [] });
        } catch (error) {
          console.error("Falha ao excluir canal pelo painel:", error);
          return interaction.editReply({ content: "Não consegui excluir o canal. Confira se o bot tem a permissão **Gerenciar canais**.", components: [], embeds: [] });
        }
      }
      if (interaction.customId.startsWith("review-rate:")) {
        const [, reviewId, ratingRaw] = interaction.customId.split(":");
        const rating = Number(ratingRaw);
        const request = v3Data.reviewRequests?.[reviewId];
        if (!request || request.userId !== interaction.user.id || request.status !== "pending" || !Number.isInteger(rating) || rating < 1 || rating > 5) return interaction.reply({ content: "Esse convite de avaliação não é válido ou já foi utilizado.", ephemeral: Boolean(interaction.guildId) });
        const quickMessages=["Atendimento excelente!","Produto muito bom!","Entrega rápida!","Recomendo a loja!"];
        const buttons=quickMessages.map((text,index)=>new ButtonBuilder().setCustomId(`review-quick:${reviewId}:${rating}:${index}`).setLabel(text).setStyle(ButtonStyle.Secondary));
        buttons.push(new ButtonBuilder().setCustomId(`review-write:${reviewId}:${rating}`).setLabel("✍️ Escrever comentário").setStyle(ButtonStyle.Primary));
        return interaction.update({content:`⭐ Você avaliou com **${rating}/5**. Escolha uma mensagem rápida ou escreva a sua:`,embeds:[],components:[new ActionRowBuilder().addComponents(buttons)]});
      }
      if (interaction.customId.startsWith("review-quick:") || interaction.customId.startsWith("review-write:")) {
        const quick=interaction.customId.startsWith("review-quick:"),parts=interaction.customId.split(":"),reviewId=parts[1],rating=Number(parts[2]),request=v3Data.reviewRequests?.[reviewId];
        if(!request||request.userId!==interaction.user.id||request.status!=="pending"||!Number.isInteger(rating)||rating<1||rating>5)return interaction.reply({content:"Esse convite de avaliação não está mais disponível.",ephemeral:Boolean(interaction.guildId)});
        if(v3Data.reviews.some(r=>r.reviewId===reviewId||(request.orderId&&r.orderId===request.orderId)))return interaction.reply({content:"Essa avaliação já foi registrada. Obrigado!",ephemeral:Boolean(interaction.guildId)});
        if(!quick){const modal=new ModalBuilder().setCustomId(`review-comment:${reviewId}:${rating}`).setTitle("⭐ Conte como foi sua experiência");modal.addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("review-comment-text").setLabel("Comentário (opcional)").setPlaceholder("Escreva sua opinião sobre a compra ou atendimento").setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(500)));return interaction.showModal(modal)}
        const quickMessages=["Atendimento excelente!","Produto muito bom!","Entrega rápida!","Recomendo a loja!"],message=quickMessages[Number(parts[3])];
        if(!message)return interaction.reply({content:"Mensagem rápida inválida.",ephemeral:Boolean(interaction.guildId)});
        const {posted}=await recordReview(request,reviewId,rating,message);
        return interaction.update({content:`⭐ Obrigado! Sua avaliação de **${rating}/5** foi registrada.${posted?" Seu feedback foi publicado no canal de avaliações.":" Sua avaliação foi salva."}`,embeds:[],components:[]});
      }
      if (interaction.customId === "access-admin-panel") {
        if (isOwner(interaction.user.id)) return interaction.reply({...adminPanel(),ephemeral:true});
        if (!hasAdminRole(interaction.member) && !hasRole(interaction.member, sellerRoleName) && !can(interaction.member, "manageStock")) return interaction.reply({content:`⛔ Este acesso é exclusivo da equipe autorizada (${adminRoleName}).`,ephemeral:true});
        if (!adminPanelKey || adminPanelKey === "DEFINA_UMA_KEY_ADMIN_FORTE_AQUI") return interaction.reply({content:"⚠️ A KEY administrativa não está configurada no .env.",ephemeral:true});
        const modal=new ModalBuilder().setCustomId("admin-panel-key-check:admin").setTitle("🔐 Acesso ao Painel ADM");
        modal.addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("admin-panel-key").setLabel("Digite a KEY exclusiva da equipe ADM").setStyle(TextInputStyle.Short).setRequired(true).setMinLength(8).setMaxLength(100)));
        return interaction.showModal(modal);
      }
      if (interaction.customId === "access-owner-panel") {
        if (!isOwner(interaction.user.id)) return interaction.reply({content:"⛔ Somente o dono configurado pode acessar este painel.",ephemeral:true});
        return interaction.reply({...ownerPanel(interaction.guildId),ephemeral:true});
      }
      if (interaction.customId === "owner-create-role") {
        if (!isOwner(interaction.user.id)) return interaction.reply({content:"Somente o dono pode criar cargos.",ephemeral:true});
        const modal=new ModalBuilder().setCustomId("owner-create-role-modal").setTitle("➕ Criar cargo para equipe");
        modal.addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("role-name").setLabel("Nome do cargo").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(90)));
        return interaction.showModal(modal);
      }
      if (interaction.customId.startsWith("store-page:")) {
        const [, storeId, pageRaw, token] = interaction.customId.split(":");
        const category = catalogCategoryTokens.get(`${storeId}:${token}`) || null;
        rememberStorePanel(interaction.guildId,interaction.channelId,interaction.message.id,storeId);
        return interaction.update(storePanel(storeId, Number(pageRaw) || 0, category));
      }
      if (interaction.customId.startsWith("store-search:")) {
        const storeId = interaction.customId.split(":")[1];
        const modal = new ModalBuilder().setCustomId(`store-search-modal:${storeId}`).setTitle("🔎 Buscar produto");
        modal.addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("query").setLabel("Nome ou palavra-chave").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(80)));
        return interaction.showModal(modal);
      }
      if (interaction.customId === "public-store-back") { rememberStorePanel(interaction.guildId,interaction.channelId,interaction.message.id,null); return interaction.update(storePanel()); }
      if (interaction.customId === "verify-member") {
        const role = verificationSettings.roleId ? interaction.guild.roles.cache.get(verificationSettings.roleId) : interaction.guild.roles.cache.find(r => r.name === verifiedRoleName);
        if (!role) return interaction.reply({ content: `Não encontrei o cargo selecionado no painel do dono. Configure novamente a verificação.`, ephemeral: true });
        const botMember = await interaction.guild.members.fetchMe();
        if (!botMember.permissions.has(PermissionsBitField.Flags.ManageRoles)) return interaction.reply({ content: "O bot precisa da permissão **Gerenciar cargos** para concluir a verificação.", ephemeral: true });
        if (role.position >= botMember.roles.highest.position) return interaction.reply({ content: "O cargo do bot precisa ficar acima do cargo de verificado na lista de cargos do Discord.", ephemeral: true });
        const member = await interaction.guild.members.fetch(interaction.user.id);
        if (member.roles.cache.has(role.id)) return interaction.reply({ content: "Você já está verificado! ✅", ephemeral: true });
        await member.roles.add(role, "Verificação pelo painel PHZINNN");
        return interaction.reply({ content: `✅ Verificação concluída! Você recebeu o cargo **${role.name}**.`, ephemeral: true });
      }
      if (interaction.customId.startsWith("buy:")) {
        if (botSettings.maintenance) return interaction.reply({ content: "🔴 A loja está em manutenção e não está aceitando novas compras.", ephemeral: true });
        const p = productById(interaction.customId.slice(4));
        if (!p) return interaction.reply({ content: "Produto não encontrado. Avise um ADM.", ephemeral: true });
        if (availableStock(p) <= 0) return interaction.reply({ content: "⛔ Este produto está esgotado no momento.", ephemeral: true });
        return checkoutWithSavedEmail(interaction,"product:"+p.id);
      }
      if (interaction.customId === "cancel-buy") {
        return interaction.update({ content: "Compra cancelada. Você pode selecionar outro produto na loja quando quiser.", embeds: [], components: [] });
      }
      if (interaction.customId === "support-quick-replies") {
        if (!interaction.channel || !String(interaction.channel.topic || "").startsWith("MSA:support:")) return interaction.reply({ content: "Este botão só funciona em um ticket de suporte.", ephemeral: true });
        if (!can(interaction.member, "replyTickets") && !hasRole(interaction.member, supportRoleName)) return interaction.reply({ content: "⛔ Só a equipe de suporte pode usar respostas rápidas.", ephemeral: true });
        const menu = new StringSelectMenuBuilder().setCustomId("support-quick-reply-select").setPlaceholder("Escolha uma resposta pronta").addOptions(
          { label: "Recebemos sua mensagem", value: "received" },
          { label: "Estamos verificando", value: "checking" },
          { label: "Pedir mais detalhes", value: "details" },
          { label: "Atendimento concluído", value: "resolved" }
        );
        return interaction.reply({ content: "💬 Escolha a resposta para enviar no ticket:", components: [new ActionRowBuilder().addComponents(menu)], ephemeral: true });
      }
      if (interaction.customId === "open-support") return interaction.showModal(ticketExplanationModal("ticket-explanation:support","🎧 Explique seu atendimento"));
      if (interaction.customId === "assume-support" || interaction.customId.startsWith("assume-sale:")) {
        const isSale = interaction.customId.startsWith("assume-sale:");
        if(isSale)return interaction.reply({content:"Este pedido usa pagamento automático e não precisa ser assumido.",ephemeral:true});
        const requiredRole = isSale ? sellerRoleName : supportRoleName;
        if(isSale&&!sellerState.online?.[interaction.user.id])return interaction.reply({content:"⏱️ Bata o ponto no painel de vendedores antes de assumir um pedido.",ephemeral:true});
        if (!(isSale ? hasSellerPermission(interaction.member, "assumeTickets") || hasSellerPermission(interaction.member, "receiveTickets") || hasAdminRole(interaction.member) : can(interaction.member, "assumeTickets") || hasRole(interaction.member, requiredRole))) {
          return interaction.reply({ content: `Somente a equipe autorizada (${requiredRole}) ou um administrador pode assumir este ticket.`, ephemeral: true });
        }
        if (isSale) {
          const orderId = interaction.customId.slice("assume-sale:".length);
          const order = orders[orderId];
          if (!order) return interaction.reply({ content: "Não encontrei o pedido deste ticket.", ephemeral: true });
          if (order.assignedTo && order.assignedTo !== interaction.user.id) {
            return interaction.reply({ content: `Este ticket já foi assumido por <@${order.assignedTo}>.`, ephemeral: true });
          }
          if (order.pixAssignedAt) return interaction.reply({ content: `O Pix deste pedido já foi publicado para <@${order.assignedTo}>.`, ephemeral: true });
          if (pendingSaleClaims.has(orderId)) return interaction.reply({ content: "Outro ADM já está assumindo este pedido. Aguarde um instante.", ephemeral: true });
          const sellerPix = sellerState.pix?.[interaction.user.id];
          if (!sellerPix || !pixReady(sellerPix)) return interaction.reply({ content: "Configure sua chave, nome do recebedor e cidade em **/pix-vendedor** antes de assumir o pedido. O Pix geral da loja não substitui os dados do ADM neste atendimento.", ephemeral: true });
          pendingSaleClaims.add(orderId);
          await interaction.deferReply({ ephemeral: true });
          try {
            const payload = makePixPayload(Number(order.cents || 0) / 100, orderId, sellerPix);
            if (payload.length > 1010) throw new Error("O código Pix ficou maior que o limite permitido pelo Discord.");
            const qrBuffer = await QRCode.toBuffer(payload, { type: "png", width: 360, margin: 2, errorCorrectionLevel: "M" });
            const embed = interaction.message.embeds[0] ? EmbedBuilder.from(interaction.message.embeds[0]) : new EmbedBuilder().setTitle("🛒 Ticket de compra");
            const previousDescription = String(embed.data.description || "");
            const paidInstructions = `**Pagamento:** O Pix abaixo pertence ao ADM que assumiu este pedido (<@${interaction.user.id}>). Confira o valor de ${money(order.cents || 0)} antes de pagar.`;
            embed.setDescription(previousDescription.includes(PAYMENT_WAITING_FOR_ASSIGNEE) ? previousDescription.replace(PAYMENT_WAITING_FOR_ASSIGNEE, paidInstructions) : `${previousDescription}\n\n${paidInstructions}`);
            const fields = Array.isArray(embed.data.fields) ? embed.data.fields.filter(field => field && typeof field.name === "string") : [];
            embed.setFields(fields);
            const oldFieldIndex = fields.findIndex(field => field.name === "🙋 Responsável pelo atendimento" || field.name === "🙋 Responsável");
            const assignmentField = { name: "🙋 Responsável pelo atendimento", value: `Assumido por <@${interaction.user.id}>` };
            if (oldFieldIndex >= 0) embed.spliceFields(oldFieldIndex, 1, assignmentField); else embed.addFields(assignmentField);
            embed.addFields(
              { name: "💳 Recebedor Pix", value: `${sellerPix.name}\nADM: <@${interaction.user.id}>`, inline: true },
              { name: "🔑 Chave Pix", value: `\`\`\`${String(sellerPix.key).slice(0, 120)}\`\`\``, inline: true },
              { name: "📋 Pix Copia e Cola", value: `\`\`\`${payload}\`\`\``, inline: false }
            );
            embed.setImage("attachment://pix-qrcode.png");
            await interaction.message.edit({ embeds: [embed], files: [new AttachmentBuilder(qrBuffer, { name: "pix-qrcode.png" })], components: ticketControls(orderId,true,true) });
            const wasReceived = Array.isArray(order.receivedBy) && order.receivedBy.includes(interaction.user.id);
            order.assignedTo = interaction.user.id;
            order.sellerName = interaction.user.globalName||interaction.user.username;
            order.assignedAt = new Date().toISOString();
            order.pixAssignedAt = order.assignedAt;
            order.pixReceiverName = sellerPix.name;
            order.refusedAt = null; order.refusedBy = null;
            order.receivedBy = Array.isArray(order.receivedBy) ? order.receivedBy : [];
            if (!wasReceived) { order.receivedBy.push(interaction.user.id); addSellerStat(interaction.user.id, "received"); }
            saveJson(ordersFile, orders);
            stopSaleQueueReminder(orderId);
            return interaction.editReply({ content: `✅ Você assumiu o pedido. O QR Code e a chave Pix de **${sellerPix.name}** foram publicados no ticket.` });
          } catch (error) {
            console.error(`Não consegui publicar o Pix do pedido ${orderId}:`, error.stack || error.message);
            return interaction.editReply({ content: "Não consegui publicar o Pix. O ticket continua aberto; confira as permissões do bot e tente novamente." });
          } finally {
            pendingSaleClaims.delete(orderId);
          }
        }
        const topic = interaction.channel?.topic || "";
        if (!topic.startsWith("MSA:support:")) return interaction.reply({ content: "Este botão só funciona em um ticket de suporte.", ephemeral: true });
        const alreadyAssigned = interaction.message.embeds[0]?.fields?.find(f => f.name === "🙋 Responsável pelo atendimento")?.value;
        const match = alreadyAssigned?.match(/<@(\d+)>/);
        if (match && match[1] !== interaction.user.id) return interaction.reply({ content: `Este ticket já foi assumido por <@${match[1]}>.`, ephemeral: true });
        const embed = interaction.message.embeds[0] ? EmbedBuilder.from(interaction.message.embeds[0]) : new EmbedBuilder().setTitle("🎧 Atendimento de suporte");
        const oldFieldIndex = embed.data.fields?.findIndex(f => f.name === "🙋 Responsável pelo atendimento") ?? -1;
        const assignmentField = { name: "🙋 Responsável pelo atendimento", value: `Assumido por <@${interaction.user.id}>` };
        if (oldFieldIndex >= 0) embed.spliceFields(oldFieldIndex, 1, assignmentField); else embed.addFields(assignmentField);
        await interaction.message.edit({ embeds: [embed], components: interaction.message.components });
        v3Data.supportTicketAssignees=v3Data.supportTicketAssignees||{};v3Data.supportTicketAssignees[interaction.channel.id]=interaction.user.id;delete v3Data.supportReminderMessageIds?.[interaction.channel.id];saveV3();
        return interaction.reply({ content: "✅ Você assumiu o ticket de suporte!", ephemeral: true });
      }
      if (interaction.customId.startsWith("refuse:")) {
        if(!sellerState.online?.[interaction.user.id])return interaction.reply({content:"⏱️ Bata o ponto no painel de vendedores antes de recusar um pedido.",ephemeral:true});
        if (!hasSellerPermission(interaction.member, "refuseOrders")) return interaction.reply({ content: "Você não tem permissão para recusar pedidos.", ephemeral: true });
        const orderId = interaction.customId.slice("refuse:".length);
        const order = orders[orderId];
        if (!order || order.confirmed || order.cancelled) return interaction.reply({ content: "Pedido não encontrado ou já finalizado.", ephemeral: true });
        if (order.assignedTo !== interaction.user.id && !isOwner(interaction.user.id)) return interaction.reply({ content: "Só o vendedor responsável pode recusar este pedido.", ephemeral: true });
        order.refusedBy = interaction.user.id;
        order.refusedByUsers = Array.isArray(order.refusedByUsers) ? order.refusedByUsers : [];
        if (!order.refusedByUsers.includes(interaction.user.id)) order.refusedByUsers.push(interaction.user.id);
        order.refusedAt = new Date().toISOString();
        addSellerStat(interaction.user.id, "refused");
        order.assignedTo = null;
        order.pixAssignedAt=null;order.assignedAt=null;order.pixReceiverName=null;order.sellerName=null;
        saveJson(ordersFile, orders);
        const old = interaction.message.embeds[0] ? EmbedBuilder.from(interaction.message.embeds[0]) : new EmbedBuilder().setTitle("🛒 Ticket de compra");
        old.setColor(0xe74c3c).addFields({ name: "❌ Pedido recusado", value: `Recusado por <@${interaction.user.id}>. O pedido voltou para a fila e pode ser assumido por outro vendedor.` });
        const nextControls = ticketControls(orderId,true);
        await interaction.message.edit({ embeds: [old], components: nextControls });
        await startSaleQueueReminder(orderId,true);
        return interaction.reply({ content: "Pedido recusado e devolvido à fila para outro vendedor.", ephemeral: true });
      }
      if (interaction.customId === "close-ticket") {
        const topic = interaction.channel?.topic || "";
        const isServerOwner=interaction.guild?.ownerId===interaction.user.id;
        if (!isServerOwner&&!hasAdminRole(interaction.member) && !hasRole(interaction.member, supportRoleName))
          return interaction.reply({ content: "Somente o suporte, um ADM autorizado ou o dono pode fechar este ticket.", ephemeral: true });
        await interaction.deferReply({ephemeral:true});
        const transcript=await saveTicketTranscript(interaction.channel,interaction.user);
        sendGuildLog(interaction.guild,"tickets","🔒 Ticket fechado e transcrito",`Canal: #${interaction.channel.name}\nFechado por: ${interaction.user.globalName||interaction.user.username}\nMensagens transcritas: ${transcript.messageCount}\nArquivo: ${transcript.fileName}`,0xED4245).catch(()=>{});
        const linkedOrder = Object.values(orders).find(o => o && o.channelId === interaction.channelId && !o.confirmed && !o.cancelled);
        if (linkedOrder) {
          linkedOrder.cancelled = true;
          linkedOrder.cancelledAt = new Date().toISOString();
          saveJson(ordersFile, orders);
          stopSaleQueueReminder(linkedOrder.id);
        }
        const supportMatch = topic.match(/^MSA:support:(\d+)$/);
        if (supportMatch) await sendReviewPrompt(interaction.guildId, supportMatch[1], { type: "suporte", reviewId: `support-${interaction.channelId}` });
        await interaction.editReply(supportMatch ? `Transcrição salva (${transcript.fileName}). Ticket será fechado em 5 segundos. Enviei um convite para avaliar o atendimento por mensagem privada.` : `Transcrição salva (${transcript.fileName}). Ticket será fechado em 5 segundos. Se havia uma reserva de estoque, ela foi liberada.`);
        setTimeout(() => interaction.channel?.delete("Ticket fechado").catch(() => {}), 5000);
        return;
      }
      if (interaction.customId.startsWith("confirm:")) {
        return interaction.reply({content:"A confirmação manual foi desativada. O Mercado Pago atualiza e confirma o pedido automaticamente depois que o pagamento for aprovado.",ephemeral:true});
        const ownerCanConfirm=isOwner(interaction.user.id);
        if(!ownerCanConfirm&&!sellerState.online?.[interaction.user.id])return interaction.reply({content:"⏱️ Bata o ponto no painel de vendedores antes de confirmar um pagamento.",ephemeral:true});
        if (!ownerCanConfirm&&!hasSellerPermission(interaction.member, "confirmPayments") && !hasAdminRole(interaction.member)) return interaction.reply({ content: "Você não tem permissão para confirmar pagamentos.", ephemeral: true });
        const orderId = interaction.customId.slice("confirm:".length);
        const order = orders[orderId];
        if (!order || order.confirmed || order.cancelled) return interaction.reply({ content: "Pedido não encontrado, já confirmado ou expirado/cancelado.", ephemeral: true });
        if(!ownerCanConfirm&&!order.assignedTo)return interaction.reply({content:"O pedido precisa ser assumido antes da confirmação.",ephemeral:true});
        if(!ownerCanConfirm&&order.assignedTo!==interaction.user.id)return interaction.reply({content:`Este pedido foi assumido por <@${order.assignedTo}>. Somente o responsável pode confirmar.`,ephemeral:true});
        if(!ownerCanConfirm&&order.userId===interaction.user.id)return interaction.reply({content:"Você não pode confirmar a própria compra.",ephemeral:true});
        const buyerMember=await interaction.guild.members.fetch(order.userId).catch(()=>null);
        if(!buyerMember&&!ownerCanConfirm)return interaction.reply({content:"Não consegui verificar o comprador no servidor. Confira o pedido antes de confirmar.",ephemeral:true});
        if(!ownerCanConfirm&&buyerMember&&hasAdminRole(buyerMember))return interaction.reply({content:"Compras feitas por ADMs não podem ser confirmadas por outro ADM.",ephemeral:true});
        // A equipe pode confirmar após conferir o recebimento diretamente no banco.
        const product = productById(order.productId);
        if (!product) return interaction.reply({ content: "Produto não encontrado. Verifique o cadastro.", ephemeral: true });

        // Responde logo ao Discord para evitar expiração da interação enquanto enviamos DM/log.
        await interaction.deferReply({ ephemeral: true });
        const orderItems = Array.isArray(order.items) && order.items.length ? order.items : [{ productId: product.id, quantity: 1 }];
        for (const item of orderItems) {
          const itemProduct = productById(item.productId);
          const quantity = Math.max(1, Number(item.quantity || 1));
          if (!itemProduct) return interaction.editReply({ content: `⛔ Produto ${item.productId} não encontrado. Corrija o catálogo antes de confirmar.` });
          if (productServiceStatus(itemProduct)!=="on") return interaction.editReply({ content: `⛔ ${itemProduct.name} está OFF ou em manutenção.` });
          if (isAccountProduct(itemProduct) && availableAccountCount(itemProduct)<quantity) return interaction.editReply({ content: `⛔ Contas insuficientes para ${itemProduct.name}. Disponíveis: ${availableAccountCount(itemProduct)}.` });
          if (Number.isInteger(itemProduct.stock) && itemProduct.stock < quantity) return interaction.editReply({ content: `⛔ Estoque insuficiente para ${itemProduct.name}. Disponível no estoque: ${itemProduct.stock}; solicitado: ${quantity}.` });
        }
        try{await ensureOrderGeneratedKeys(order,orderItems,interaction.guild);}catch(error){console.error(`Falha ao gerar/registrar keys para o pedido ${orderId}:`,error.message);return interaction.editReply({content:`⛔ Não consegui gerar ou registrar as keys. O pedido continua pendente para tentar novamente. ${error.message}`});}
        for (const item of orderItems) {
          const itemProduct = productById(item.productId); const quantity = Math.max(1, Number(item.quantity || 1));
          if (isAccountProduct(itemProduct)) item.deliveredAccounts=itemProduct.accountInventory.splice(0,quantity);
          if (Number.isInteger(itemProduct.stock)) { const before=itemProduct.stock; itemProduct.stock-=quantity; addStockMovement(interaction,itemProduct,"venda",-quantity,before,itemProduct.stock); checkLowStock(itemProduct); }
        }
        order.stockDeducted = true; saveProducts();
        order.confirmed = true;
        stopSaleQueueReminder(orderId);
        order.confirmedBy = interaction.user.id;
        order.confirmedByName = interaction.user.globalName||interaction.user.username;
        order.confirmedAt = new Date().toISOString();
        order.sellerId = order.assignedTo || interaction.user.id;
        addSellerStat(order.sellerId, "confirmed");
        const loyaltyProfile = addLoyaltyPoints(order.userId, order.cents || 0, order);
        saveJson(ordersFile, orders);
        if (loyaltyProfile) {
          const promotion = await applyLoyaltyRole(order.guildId || interaction.guildId, order.userId, loyaltyProfile);
          if (promotion?.tier) {
            const previousTier = loyaltyTierInfo(Math.max(0, Number(loyaltyProfile.purchasePoints || 0) - 1));
            if (promotion.assigned && promotion.tier.name !== previousTier?.name) {
              client.users.fetch(order.userId).then(u=>u.send(`🎉 Parabéns! Você alcançou o nível **${promotion.tier.name}** na PHZINNN! Seu cargo foi atualizado no servidor. 🏆`)).catch(()=>{});
            }
          }
        }
        if (awardReferral(order.userId)) {
          const inviterId=v3Data.referrals[order.userId];
          client.users.fetch(inviterId).then(u=>u.send("🎁 Você recebeu 50 pontos bônus de indicação PHZINNN! Eles são separados dos pontos de nível, que são ganhos com compras confirmadas.")).catch(()=>{});
        }
        order.refusedAt = null;
        order.refusedBy = null;
        if (order.couponCode && coupons[order.couponCode] && !order.couponCounted) {
          const coupon = coupons[order.couponCode];
          coupon.usageByUser=coupon.usageByUser||{};coupon.usageByUser[String(order.userId)]=couponUserUseCount(coupon,order.userId)+1;
          coupon.usedUsers = Array.isArray(coupon.usedUsers) ? coupon.usedUsers : [];
          if (!coupon.usedUsers.includes(order.userId)) coupon.usedUsers.push(order.userId);
          coupon.used = Object.values(coupon.usageByUser).reduce((sum,count)=>sum+Number(count||0),0);
          order.couponCounted = true;
          saveCoupons();
        }
        saveJson(ordersFile, orders);
        await sendCentralNotification(order.guildId,`✅ Pedido ${orderId} confirmado por <@${interaction.user.id}>. Comprador: <@${order.userId}>. Vendedor: <@${order.sellerId}>. Valor: ${money(order.cents||0)}.`);

        let dmSent = false;
        let logSent = false;
        try {
          if (v3Data.notifications[order.userId] !== false || orderItems.some(item=>(Array.isArray(item.deliveredAccounts)&&item.deliveredAccounts.length)||(Array.isArray(item.generatedKeys)&&item.generatedKeys.length))) {
            const buyer = await client.users.fetch(order.userId);
            const deliveryLines = [];
            const deliveryFiles = [];
            for (const item of orderItems) {
              const p = productById(item.productId);
              if (Array.isArray(item.generatedKeys) && item.generatedKeys.length) {
                deliveryLines.push(`• **${p?.name||"Produto"}** — key(s) gerada(s):\n${item.generatedKeys.map((entry,index)=>`  ${index+1}. \`${entry.key}\` ${entry.expiresAt?`(expira <t:${Math.floor(new Date(entry.expiresAt).getTime()/1000)}:F>)`:""}`).join("\n")}`);
              } else if (Array.isArray(item.deliveredAccounts) && item.deliveredAccounts.length) {
                const accountMode=item.productSnapshot?.accountDeliveryMode||order.productSnapshot?.accountDeliveryMode||p?.accountDeliveryMode||"name";
                if(accountMode==="https")deliveryLines.push(`• **${p?.name||"Produto"}** — links das contas:\n${item.deliveredAccounts.map((account,index)=>`  ${index+1}. ${account}`).join("\n")}`);
                else{const accountText=item.deliveredAccounts.map((account,index)=>`Conta ${index+1}\n${account}`).join("\n\n");deliveryFiles.push(new AttachmentBuilder(Buffer.from(accountText,"utf8"),{name:`contas-${orderId}.txt`}));deliveryLines.push(`• **${p?.name||"Produto"}** — ${item.deliveredAccounts.length} conta(s) individual(is) no arquivo anexado.`);}
              } else if (p?.fileDelivery?.channelId && p?.fileDelivery?.messageId) {
                const storage = await client.channels.fetch(p.fileDelivery.channelId);
                const storedMessage = storage?.isTextBased() ? await storage.messages.fetch(p.fileDelivery.messageId) : null;
                const storedAttachment = storedMessage?.attachments?.first();
                if (!storedAttachment) throw new Error(`Arquivo de entrega ausente para ${p?.name || item.productId}.`);
                const response = await fetch(storedAttachment.url);
                if (!response.ok) throw new Error(`Falha ao baixar arquivo de entrega (${response.status}).`);
                const buffer = Buffer.from(await response.arrayBuffer());
                deliveryFiles.push(new AttachmentBuilder(buffer, { name: storedAttachment.name || p.fileDelivery.fileName || "produto-download" }));
                deliveryLines.push(`• **${p.name}** × ${item.quantity || 1} — arquivo anexado: **${storedAttachment.name || p.fileDelivery.fileName}**`);
              } else {
                deliveryLines.push(`• **${p?.name || "Produto"}** × ${item.quantity || 1}\n🔗 ${p?.link || "Link indisponível — contate o suporte"}`);
              }
            }
            const deliveryMessage = await buyer.send({content:`💎 **PHZINNN — Pagamento confirmado!**\n\nSeu pedido **${orderId}** foi confirmado pela equipe.\n${deliveryLines.join("\n")}\n\nGuarde os arquivos e links recebidos e não os publique em canais públicos.`, files:deliveryFiles});
            order.deliveryDmChannelId = deliveryMessage.channelId;
            order.deliveryDmMessageId = deliveryMessage.id;
            saveJson(ordersFile, orders);
            dmSent = true;
          }
        } catch (dmError) {
          order.dmFailed = true;
          console.warn(`Não consegui enviar a DM do pedido ${orderId}:`, dmError.message);
          const accounts=orderItems.flatMap(item=>(item.deliveredAccounts||[]).map((value,index)=>`Produto ${productById(item.productId)?.name||"Produto"} • Conta ${index+1}\n${value}`));
          if(accounts.length&&interaction.channel?.isTextBased())await interaction.channel.send({content:`<@${order.userId}> Não consegui enviar as contas por mensagem privada; deixei a entrega neste ticket fechado para você consultar.`,files:[new AttachmentBuilder(Buffer.from(accounts.join("\n\n"),"utf8"),{name:`contas-${orderId}.txt`})],allowedMentions:{users:[order.userId]}}).catch(error=>console.warn("Também não consegui enviar as contas no ticket:",error.message));
        }

        const envPurchaseChannelId = String(process.env.PURCHASE_LOG_CHANNEL_ID || "").trim();
        const disabledChannelIds = new Set((botSettings.disabledChannelIds || []).map(String));
        const purchaseChannelId = String(botSettings.purchaseLogChannelId || (disabledChannelIds.has(envPurchaseChannelId) ? "" : envPurchaseChannelId)).trim();
        let logFailureReason = "";
        if (purchaseChannelId) {
          try {
            // Busca no servidor do ticket primeiro para validar o canal correto.
            let logChannel = interaction.guild ? await interaction.guild.channels.fetch(purchaseChannelId).catch(() => null) : null;
            if (!logChannel) logChannel = await client.channels.fetch(purchaseChannelId).catch(() => null);
            if (!logChannel || !logChannel.isTextBased() || typeof logChannel.send !== "function") {
              throw new Error("O ID configurado não corresponde a um canal de texto acessível. Confira se copiou o ID do canal de vendas correto.");
            }
            // O canal de registro de vendas é restringido ao dono e ao próprio bot.
            if (interaction.guild && logChannel.guildId === interaction.guild.id && ownerId) {
              for (const overwrite of logChannel.permissionOverwrites.cache.values()) if (![interaction.guild.roles.everyone.id, ownerId, client.user.id].includes(overwrite.id)) await logChannel.permissionOverwrites.delete(overwrite.id).catch(()=>{});
              await logChannel.permissionOverwrites.edit(interaction.guild.roles.everyone,{ViewChannel:false}).catch(()=>{});
              await logChannel.permissionOverwrites.edit(ownerId,{ViewChannel:true,ReadMessageHistory:true,SendMessages:true}).catch(()=>{});
              await logChannel.permissionOverwrites.edit(client.user.id,{ViewChannel:true,ReadMessageHistory:true,SendMessages:true,EmbedLinks:true}).catch(()=>{});
            }
            const confirmedDate = new Date(order.confirmedAt);
            const when = confirmedDate.toLocaleString("pt-BR", {
              timeZone: "America/Campo_Grande",
              dateStyle: "short",
              timeStyle: "short"
            });
            const announcement = new EmbedBuilder()
              .setTitle("🛍️ Nova compra confirmada — PHZINNN")
              .setColor(0x2ecc71)
              .addFields(
                { name: "👤 Cliente", value: `<@${order.userId}>`, inline: true },
                { name: "📦 Produto(s) comprado(s)", value: String(orderItems.map(i=>`${productById(i.productId)?.name || i.productId} × ${i.quantity || 1}`).join("\n")).slice(0, 1024), inline: true },
                { name: "💰 Valor pago", value: money(order.cents ?? product.cents), inline: true },
                { name: "🕒 Data e hora", value: when, inline: true },
                { name: "🧑‍💼 Vendedor responsável", value: `<@${order.sellerId || interaction.user.id}>`, inline: true },
                { name: "✅ Pagamento confirmado por", value: `<@${interaction.user.id}>`, inline: true }
              )
              .setFooter({ text: "PHZINNN • Compra confirmada" });
            try {
              await logChannel.send({ embeds: [announcement], allowedMentions: { users: [...new Set([order.userId, interaction.user.id].filter(Boolean))] } });
            } catch (embedError) {
              // Se o bot não puder enviar embeds, tenta uma mensagem de texto simples.
              console.warn("Falha ao enviar embed no canal de compras; tentando texto simples:", embedError.message);
              await logChannel.send({
                content: `🛍️ **Nova compra confirmada — PHZINNN**\n👤 Cliente: <@${order.userId}>\n📦 Produto: **${String(product.name).slice(0, 150)}**\n💰 Valor: **${money(order.cents ?? product.cents)}**\n🕒 Data: ${when}\n✅ Confirmado por: <@${interaction.user.id}>`,
                allowedMentions: { users: [...new Set([order.userId, interaction.user.id].filter(Boolean))] }
              });
            }
            logSent = true;
            order.announcedAt = new Date().toISOString();
          } catch (logError) {
            logFailureReason = String(logError.message || logError).slice(0, 300);
            console.error("Não consegui publicar a compra no canal de registros:", logFailureReason);
          }
        } else {
          logFailureReason = "Canal de compras não configurado. Abra /painel-admin → Canais de boas-vindas e compras e cole o ID do canal de vendas.";
        }
        saveJson(ordersFile, orders);
        await sendReviewPrompt(order.guildId || interaction.guildId, order.userId, { type: "compra", orderId, sellerId: order.sellerId, reviewId: `purchase-${orderId}` });

        let result = `✅ Pagamento confirmado para o produto **${product.name}**.`;
        result += dmSent ? ` Link enviado por DM para <@${order.userId}>.` : ` ⚠️ Não consegui enviar a DM para <@${order.userId}>; confira as configurações de mensagens privadas.`;
        if (logSent) result += " 📣 A compra foi anunciada no canal de vendas/registros.";
        else result += ` ⚠️ Não consegui anunciar a compra no canal de vendas. Motivo: ${logFailureReason || "erro não identificado"} Confira se o bot tem Ver canal e Enviar mensagens; se for usar embed, também Incorporar links. `;

        let ticketCloseNote = "";
        v3Data.carts[order.userId] = [];
        delete v3Data.cartCoupons[order.userId];
        delete v3Data.cartPanelMessages[order.userId];
        saveV3();
        // Registra a transcrição e fecha o ticket/carrinho após mostrar a confirmação.
        try {
          const ticketChannel = await client.channels.fetch(order.channelId);
          if (ticketChannel && ticketChannel.isTextBased()) {
            const ticketMessages = await ticketChannel.messages.fetch({ limit: 20 });
            const ticketMessage = ticketMessages.find(m => m.author.id === client.user.id && m.embeds.some(e => e.title === "🛒 Ticket de compra" || e.title === "🛒 Pedido com carrinho • PHZINNN"));
            if (ticketMessage) {
              const paidEmbed = ticketMessage.embeds[0] ? EmbedBuilder.from(ticketMessage.embeds[0]) : new EmbedBuilder().setTitle("🛒 Ticket de compra");
              paidEmbed.setColor(0x2ecc71).addFields({ name: "✅ Venda finalizada", value: `Comprador: <@${order.userId}>\nVendedor: <@${order.sellerId}>\nConfirmado por: <@${interaction.user.id}>\nEste canal será fechado em 5 segundos.` });
              const finalRows = ticketMessage.components.map(row => {
                const rowBuilder = ActionRowBuilder.from(row);
                rowBuilder.components = rowBuilder.components.map(component => {
                  const button = ButtonBuilder.from(component);
                  button.setDisabled(true);
                  return button;
                });
                return rowBuilder;
              });
              await ticketMessage.edit({ embeds: [paidEmbed], components: finalRows });
            }
            const transcript = await saveTicketTranscript(ticketChannel, interaction.user);
            ticketCloseNote = ` Transcrição salva: ${transcript.fileName}.`;
            setTimeout(() => ticketChannel.delete("Pagamento confirmado; ticket e carrinho finalizados").catch(() => {}), 5000);
          }
        } catch (closeError) {
          console.warn("Não consegui transcrever ou fechar o ticket após confirmar:", closeError.message);
        }
        const staleCartChannel = interaction.guild?.channels.cache.find(channel => channel.type === ChannelType.GuildText && channel.topic === `MSA:cart:${order.userId}` && channel.id !== order.channelId);
        if (staleCartChannel) {
          saveTicketTranscript(staleCartChannel, interaction.user).catch(error => console.warn("Não consegui transcrever o carrinho antigo:", error.message));
          setTimeout(() => staleCartChannel.delete("Pagamento confirmado; carrinho finalizado").catch(() => {}), 5000);
        }
        await interaction.editReply({ content: result + ` O ticket e o carrinho serão fechados em 5 segundos.${ticketCloseNote}` });
        return;
      }
    }
  } catch (e) {
    console.error("Erro de interação:", e);
    if (interaction.isRepliable() && interaction.deferred && !interaction.replied)
      await interaction.editReply({ content: "Não consegui concluir esta opção. Tente novamente e confira as permissões do bot." }).catch(() => {});
    else if (interaction.isRepliable() && !interaction.replied)
      await interaction.reply({ content: "Ocorreu um erro nesta opção. Tente novamente e confira as permissões do bot.", ephemeral: true }).catch(() => {});
  }
});


client.on("guildMemberAdd", async member => {
  const channelId = String(botSettings.welcomeChannelId || "").trim();
  if (!channelId) return;
  try {
    const channel = await member.guild.channels.fetch(channelId);
    if (!channel || !channel.isTextBased() || !channel.send) return;
    const welcomeDirectory = dataPath("welcome-banners");
    const customBannerName = path.basename(String(botSettings.welcomeBannerFile || ""));
    const customBannerPath = customBannerName && customBannerName === botSettings.welcomeBannerFile ? path.join(welcomeDirectory, customBannerName) : "";
    const defaultBannerPath = path.join(__dirname, "welcome-banners", "welcome-phzinn-1k.png");
    const welcomeBannerPath = customBannerPath && fs.existsSync(customBannerPath) ? customBannerPath : defaultBannerPath;
    const welcomeBannerName = fs.existsSync(welcomeBannerPath) ? path.basename(welcomeBannerPath) : "";
    const welcomeFiles = welcomeBannerName ? [new AttachmentBuilder(welcomeBannerPath, { name: welcomeBannerName })] : [];
    const welcome = new EmbedBuilder()
      .setTitle("🏹 Bem-vindo(a) à PHZINNN!")
      .setDescription(`Olá, <@${member.id}>! Seja muito bem-vindo(a) ao nosso servidor. 💙\n\nLeia as regras e, se necessário, use o painel de verificação para liberar seu acesso. Aproveite a comunidade!`)
      .setColor(0x2878d0)
      .setThumbnail(member.user.displayAvatarURL({ size: 256 }))
      .setFooter({ text: `Agora somos ${member.guild.memberCount} membros!` });
    if (welcomeFiles.length) welcome.setImage(`attachment://${welcomeBannerName}`);
    await channel.send({ embeds: [welcome], files: welcomeFiles, allowedMentions: { users: [member.id] } });
  } catch (e) { console.error("Falha ao enviar boas-vindas:", e.message); }
});

client.on("channelCreate", channel => {
  if (!channel?.guild || !threadPermissionChannelTypes.has(channel.type)) return;
  setTimeout(() => preventPublicThreadCreation(channel).catch(error => console.warn(`Não consegui bloquear tópicos no novo canal #${channel.name}:`, error.message)), 1500);
});

client.on("error", error => console.error("Erro do cliente Discord:", error));

client.login(token);
