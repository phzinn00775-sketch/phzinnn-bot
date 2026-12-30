const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const { spawn } = require("child_process");
require("dotenv").config({ path: path.join(__dirname, ".env"), quiet: true });

const root = __dirname;
const entry = path.join(root, "index.js");
const runtimeDir = path.join(os.tmpdir(), "phzinnn-bot-runtime");
fs.mkdirSync(runtimeDir, { recursive: true });
const pidFile = path.join(runtimeDir, ".phzinnn-supervisor.pid");
const stopFile = path.join(runtimeDir, ".phzinnn-supervisor.stop");
const reloadFile = path.join(runtimeDir, ".phzinnn-supervisor.reload");
const updateNoticeFile = path.join(runtimeDir, ".phzinnn-update-notice");
const logFile = path.join(runtimeDir, "bot-supervisor.log");
const runtimeLogFile = path.join(runtimeDir, "bot-runtime.log");
let child = null;
let stopping = false;
let restartDelay = 2000;
let restartTimer = null;
let updateDebounce = null;
let restartingForUpdate = false;
let statusMarkedOffline = false;
let lastSourceSignature = sourceSignature();

function sourceSignature() {
  const watched = [];
  const ignoredDirectories = new Set(["node_modules", "backups", "ticket-transcripts", ".git"]);
  const ignoredFiles = new Set([
    "products.json", "orders.json", "coupons.json", "polls.json", "pix-settings.json", "bot-settings.json",
    "stores.json", "owner-logs.json", "stock-movements.json", "seller-state.json", "role-access.json",
    "channel-access.json", "verification-settings.json", "v3-data.json", "web-accounts.json",
    "org-queue-state.json", "invite-rewards.json", "promoter-state.json",
    "dashboard-admin-sessions.json", "system-logs.json"
  ]);
  const sourceExtensions = new Set([".js", ".html", ".css", ".json", ".vbs", ".bat"]);
  function collect(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!ignoredDirectories.has(entry.name.toLowerCase())) collect(path.join(directory, entry.name));
        continue;
      }
      const relative = path.relative(root, path.join(directory, entry.name)).split(path.sep).join("/");
      const baseName = path.basename(entry.name).toLowerCase();
      if (baseName.startsWith(".phzinnn-") || ignoredFiles.has(baseName)) continue;
      if (relative.toLowerCase() === ".env" || sourceExtensions.has(path.extname(baseName))) watched.push(relative);
    }
  }
  collect(root);
  watched.sort((a, b) => a.localeCompare(b));
  const hash = crypto.createHash("sha256");
  for (const name of watched) hash.update(name).update(fs.readFileSync(path.join(root, name)));
  return hash.digest("hex");
}

function log(message) {
  try { fs.appendFileSync(logFile, `[${new Date().toISOString()}] ${message}\r\n`, "utf8"); } catch {}
}
async function markConfiguredStatusesOffline(reason) {
  const token = String(process.env.DISCORD_TOKEN || "").trim();
  if (!token || typeof fetch !== "function") return;
  let settings;
  try { settings = JSON.parse(fs.readFileSync(path.join(root, "bot-settings.json"), "utf8")); } catch { return; }
  const headers = { Authorization: `Bot ${token}`, "Content-Type": "application/json" };
  for (const [guildId, entry] of Object.entries(settings.statusChannels || {})) {
    const channelId = String(entry?.channelId || ""), messageId = String(entry?.messageId || "");
    if (!/^\d{17,20}$/.test(channelId)) continue;
    try {
      let oldEmbeds = [];
      if (messageId) {
        const current = await fetch(`https://discord.com/api/v10/channels/${channelId}/messages/${messageId}`, { headers, signal: AbortSignal.timeout(4500) });
        if (current.ok) oldEmbeds = (await current.json()).embeds || [];
      }
      const old = oldEmbeds[0] || {};
      const description = `🔴 **OFFLINE**\n${String(reason || "O bot foi encerrado ou está reiniciando.").slice(0, 250)}\nÚltimo sinal: <t:${Math.floor(Date.now() / 1000)}:F>`;
      const embed = { ...old, title: old.title || "📊 Status completo do bot", description, color: 15158332, footer: { text: `Servidor ${guildId} • Aguardando o bot voltar` } };
      let response;
      if (messageId) response = await fetch(`https://discord.com/api/v10/channels/${channelId}/messages/${messageId}`, { method: "PATCH", headers, body: JSON.stringify({ embeds: [embed], allowed_mentions: { parse: [] } }), signal: AbortSignal.timeout(4500) });
      if (!messageId || response?.status === 404) response = await fetch(`https://discord.com/api/v10/channels/${channelId}/messages`, { method: "POST", headers, body: JSON.stringify({ embeds: [embed], allowed_mentions: { parse: [] } }), signal: AbortSignal.timeout(4500) });
      if (response?.ok && oldEmbeds.length === 0) {
        const created = await response.json().catch(() => null);
        if (created?.id) { settings.statusChannels[guildId] = { channelId, messageId: created.id }; fs.writeFileSync(path.join(root, "bot-settings.json"), JSON.stringify(settings, null, 2), "utf8"); }
      }
    } catch (error) { log(`Não consegui atualizar o status offline do servidor ${guildId}: ${error.message}`); }
  }
}
function openRuntimeLog() {
  try {
    if (fs.existsSync(runtimeLogFile) && fs.statSync(runtimeLogFile).size >= 5 * 1024 * 1024) {
      const previous = `${runtimeLogFile}.1`;
      try { fs.unlinkSync(previous); } catch (error) { if (error.code !== "ENOENT") throw error; }
      fs.renameSync(runtimeLogFile, previous);
    }
    return fs.openSync(runtimeLogFile, "a");
  } catch (error) {
    log(`Não consegui abrir o registro de saída do bot: ${error.message}`);
    return "ignore";
  }
}
function pidIsSupervisor(pid) {
  try {
    if (process.platform === "win32") {
      const script = `$p=Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}'; if($p){@{ExecutablePath=$p.ExecutablePath;CommandLine=$p.CommandLine}|ConvertTo-Json -Compress}`;
      const info = JSON.parse(require("child_process").execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 4000 }).trim());
      return /node(\.exe)?$/i.test(path.basename(info.ExecutablePath || "")) && String(info.CommandLine || "").toLowerCase().includes("bot-supervisor.js");
    }
    return fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").includes("bot-supervisor.js");
  } catch { return false; }
}
function lockSupervisor() {
  try {
    const fd = fs.openSync(pidFile, "wx");
    fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }), "utf8");
    fs.closeSync(fd);
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    let record = null;
    try { record = JSON.parse(fs.readFileSync(pidFile, "utf8")); } catch {}
    const pid = Number(record?.pid);
    if (Number.isSafeInteger(pid) && pid > 0 && pid !== process.pid && pidIsSupervisor(pid)) return false;
    try { fs.unlinkSync(pidFile); } catch {}
    return lockSupervisor();
  }
  return true;
}
function releaseLock() {
  try { const current = JSON.parse(fs.readFileSync(pidFile, "utf8")); if (Number(current.pid) === process.pid) fs.unlinkSync(pidFile); } catch {}
}
async function stop() {
  if (stopping) return;
  stopping = true;
  if (restartTimer) clearTimeout(restartTimer);
  log("Supervisor encerrado por solicitação.");
  await markConfiguredStatusesOffline("O bot está desligando.");
  statusMarkedOffline = true;
  try { if (child && child.exitCode === null) child.kill(); } catch {}
  if (!child) { releaseLock(); setTimeout(() => process.exit(0), 100); }
}
function startBot() {
  if (stopping) return;
  statusMarkedOffline = false;
  try { if (fs.existsSync(stopFile)) fs.unlinkSync(stopFile); } catch {}
  log("Iniciando o bot.");
  const runtimeLogFd = openRuntimeLog();
  child = spawn(process.execPath, [entry], { cwd: root, windowsHide: true, stdio: ["ignore", runtimeLogFd, runtimeLogFd] });
  child.once("close", () => { if (typeof runtimeLogFd === "number") { try { fs.closeSync(runtimeLogFd); } catch {} } });
  child.once("error", error => {
    log(`Falha ao iniciar: ${error.message}`);
    scheduleRestart();
  });
  child.once("exit", async (code, signal) => {
    child = null;
    if (!statusMarkedOffline) await markConfiguredStatusesOffline(stopping ? "O supervisor foi encerrado." : restartingForUpdate ? "O bot está reiniciando para carregar alterações." : `O processo do bot foi encerrado (código ${code ?? "—"}).`);
    statusMarkedOffline = false;
    if (stopping) { releaseLock(); process.exit(0); return; }
    if (restartingForUpdate) {
      restartingForUpdate = false;
      log("A nova versão foi carregada; iniciando o bot atualizado.");
      restartTimer = setTimeout(() => { restartTimer = null; startBot(); }, 700);
      return;
    }
    log(`Bot encerrado (código ${code ?? "—"}, sinal ${signal || "—"}); reinício em ${Math.round(restartDelay / 1000)}s.`);
    scheduleRestart();
  });
}
function checkForUpdate() {
  let nextSignature;
  try { nextSignature = sourceSignature(); } catch { return; }
  if (nextSignature === lastSourceSignature) return;
  lastSourceSignature = nextSignature;
  if (updateDebounce) clearTimeout(updateDebounce);
  updateDebounce = setTimeout(() => {
    updateDebounce = null;
    let settledSignature;
    try { settledSignature = sourceSignature(); } catch { return; }
    if (settledSignature !== lastSourceSignature) {
      lastSourceSignature = settledSignature;
      updateDebounce = setTimeout(() => { updateDebounce = null; restartForUpdatedFiles(); }, 1200);
      return;
    }
    restartForUpdatedFiles();
  }, 1200);
}
function restartForUpdatedFiles() {
    let settledSignature;
    try { settledSignature = sourceSignature(); } catch { return; }
    if (settledSignature !== lastSourceSignature) {
      lastSourceSignature = settledSignature;
      updateDebounce = setTimeout(() => { updateDebounce = null; restartForUpdatedFiles(); }, 1200);
      return;
    }
    requestBotRestart("Detectei arquivos atualizados; encerrando a versão antiga para carregar a nova.");
}
function requestBotRestart(reason) {
    if (stopping || restartingForUpdate) return;
    if (updateDebounce) { clearTimeout(updateDebounce); updateDebounce = null; }
    try { fs.writeFileSync(updateNoticeFile, JSON.stringify({ requestedAt: new Date().toISOString(), reason: String(reason || "") }), "utf8"); }
    catch (error) { log(`Não consegui registrar o aviso da atualização: ${error.message}`); }
    log(reason);
    restartDelay = 2000;
    restartingForUpdate = true;
    if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; }
    markConfiguredStatusesOffline("O bot vai reiniciar para carregar as alterações.").then(() => {
      statusMarkedOffline = true;
      if (child && child.exitCode === null) {
        try { child.kill(); } catch (error) { log(`Não consegui encerrar a versão anterior: ${error.message}`); }
      } else {
        restartingForUpdate = false;
        statusMarkedOffline = false;
        restartTimer = setTimeout(() => { restartTimer = null; startBot(); }, 500);
      }
    }).catch(error => {
      log(`Não consegui atualizar o status antes da reinicialização: ${error.message}`);
      if (child && child.exitCode === null) child.kill();
      else { restartingForUpdate = false; restartTimer = setTimeout(() => { restartTimer = null; startBot(); }, 500); }
    });
}
function scheduleRestart() {
  if (stopping || restartTimer) return;
  restartTimer = setTimeout(() => {
    restartTimer = null;
    restartDelay = Math.min(restartDelay * 2, 60000);
    startBot();
  }, restartDelay);
}

if (!lockSupervisor()) {
  log("Já existe um supervisor ativo; esta cópia foi ignorada.");
  process.exit(0);
}
try { if (fs.existsSync(stopFile)) fs.unlinkSync(stopFile); } catch {}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
process.on("exit", releaseLock);
try { fs.watch(root, { recursive: true }, () => checkForUpdate()); }
catch (error) { log(`Monitoramento recursivo indisponível; a verificação periódica continuará ativa: ${error.message}`); }
setInterval(checkForUpdate, 3000).unref();
setInterval(() => {
  if (!fs.existsSync(reloadFile)) return;
  try { fs.unlinkSync(reloadFile); } catch { return; }
  requestBotRestart("Recarregamento solicitado pelo comando do Discord.");
}, 1000).unref();
setInterval(() => {
  if (fs.existsSync(stopFile)) {
    try { fs.unlinkSync(stopFile); } catch {}
    stop();
  }
}, 1000).unref();
startBot();
