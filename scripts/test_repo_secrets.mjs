import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Критерий 11: в репозитории нет секретов, пример конфига безопасен, версия MCP закреплена (F-10).
// Запускать из корня репозитория. Использование: node scripts/test_repo_secrets.mjs [--break=имя]
const breakName = process.argv.slice(2).find((arg) => arg.startsWith("--break="))?.slice("--break=".length);

const breaks = ["example-extra-key", "example-valid-token", "gitignore-open", "config-tracked", "token-in-history", "htaccess-open", "htaccess-backups", "gitignore-backups", "mcp-latest"];

let failed = 0;
function check(name, ok) {
  console.log(ok ? `ОК: ${name}` : `ПРОВАЛ: ${name}`);
  if (!ok) failed += 1;
}
if (breakName && !breaks.includes(breakName)) check(`есть что ломать для "${breakName}"`, false);

// --- Файлы репозитория (с намеренной поломкой, если она запрошена) ---
// pairs: список пар [что искать, на что заменить]; для обычного запуска список пуст.
function read(path, pairs = []) {
  let text = readFileSync(path, "utf8");
  for (const [from, to] of pairs) {
    if (text.includes(from)) text = text.split(from).join(to);
    else check(`в ${path} есть что ломать для "${breakName}"`, false);
  }
  return text;
}
const examplePairs = {
  "example-extra-key": [["];", "    'EXTRA' => 'x',\n];"]],
  "example-valid-token": [["PASTE_TELEGRAM_BOT_TOKEN_HERE", "123456:ABCdef"], ["PASTE_TELEGRAM_CHAT_ID_HERE", "12345"]],
};
const exampleText = read("config.example.php", examplePairs[breakName]);
const htaccessPairs = {
  "htaccess-open": [["(config(\\.example)?\\.php|", "("]],
  "htaccess-backups": [["(config(\\.example)?\\.php|\\.env)", "^(config\\.php|config\\.example\\.php|\\.env)$"]],
};
const htaccessText = read(".htaccess", htaccessPairs[breakName]);
// Поломка mcp-latest заменяет любую закреплённую версию на latest, поэтому не зависит от номера версии.
const mcpRaw = read(".vscode/mcp.json");
const mcpText = breakName === "mcp-latest" ? mcpRaw.replace(/@\d+\.\d+\.\d+/g, "@latest") : mcpRaw;

// --- 1. Пример конфига: массив из двух ключей ---
const tmp = mkdtempSync(join(tmpdir(), "reposecrets-"));
writeFileSync(join(tmp, "example.php"), exampleText);
const loaded = spawnSync("php", ["-r", "echo json_encode(require getenv('CFG_PATH'));"], {
  encoding: "utf8",
  env: { ...process.env, CFG_PATH: join(tmp, "example.php") },
});
let keys = null;
try { keys = Object.keys(JSON.parse(loaded.stdout)).sort(); } catch { keys = null; }
check("config.example.php возвращает массив из двух ключей: TELEGRAM_BOT_TOKEN и TELEGRAM_CHAT_ID", JSON.stringify(keys) === JSON.stringify(["TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID"]));

// --- 2. Забытая копия примера: сервер отвечает 503 и ничего не отправляет ---
// Адрес Telegram в копии заменён на закрытый локальный порт: наружу ничего не уходит.
const telegramUrl = "https://api.telegram.org/bot";
const sendSource = readFileSync("send.php", "utf8");
if (!sendSource.includes(telegramUrl)) {
  check("в send.php есть адрес Telegram, который можно подменить", false);
} else {
  writeFileSync(join(tmp, "send.php"), sendSource.replace(telegramUrl, "http://127.0.0.1:1/bot"));
  writeFileSync(join(tmp, "config.php"), exampleText);
  const port = 23000 + Math.floor(Math.random() * 1000);
  // opcache выключен: иначе PHP может держать прежнюю версию config.php, пока файл перезаписывается.
  const server = spawn("php", ["-d", "opcache.enable=0", "-S", `127.0.0.1:${port}`, "-t", tmp], { stdio: "ignore", env: { ...process.env, TMPDIR: tmp, TMP: tmp, TEMP: tmp } });
  let startError = null;
  server.on("error", (error) => { startError = error; });
  const url = `http://127.0.0.1:${port}/send.php`;
  const order = { name: "Тест", phone: "+7 (900) 000-00-00", fulfillment: "pickup", address: "", payment: "on-receipt", messenger_confirmation: true, personal_data_consent: true, promo_code: "", items: [{ id: "ethiopia-irghacheff", quantity: 1, grind: "В зёрнах" }] };
  const post = async () => {
    try {
      return (await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(order) })).status;
    } catch { return null; }
  };
  let ready = false;
  for (let i = 0; i < 150 && !startError && !ready; i += 1) {
    try { await fetch(url); ready = true; } catch { await new Promise((resolve) => setTimeout(resolve, 100)); }
  }
  check("сервер php запустился и отвечает", ready);
  if (startError) console.log(`  ошибка запуска: ${startError.message}`);
  if (ready) {
    const forgotten = await post();
    check("забытая копия примера как config.php: ответ 503 (плейсхолдеры не принимаются)", forgotten === 503);
    if (forgotten !== 503) console.log(`  ответ ${forgotten}, ожидали 503`);
    // Контроль: конфиг правильного формата сервер принимает (до закрытого порта Telegram, ответ 502).
    writeFileSync(join(tmp, "config.php"), "<?php\nreturn ['TELEGRAM_BOT_TOKEN' => '123456:TESTTOKEN', 'TELEGRAM_CHAT_ID' => '1'];\n");
    const configured = await post();
    check("контроль: конфиг правильного формата проходит проверку (ответ 502, а не 503)", configured === 502);
    if (configured !== 502) console.log(`  ответ ${configured}, ожидали 502`);
  }
  if (!startError) {
    await new Promise((resolve) => { server.once("close", resolve); server.kill(); });
  }
}
rmSync(tmp, { recursive: true, force: true });

// --- 3-6. Git: игнор, отслеживание, история, токены ---
const git = (cwd, ...gitArgs) => spawnSync("git", gitArgs, { cwd, encoding: "utf8" });
const commit = (cwd, message) => git(cwd, "-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "-m", message);
const isSecretName = (name) => /(^|\/)([^/]*config\.php[^/]*|\.env[^/]*|[^/]*\.(pem|key))$/i.test(name) && !/\.(example|sample)$/i.test(name);
const tokenPattern = "[0-9]{8,10}:[A-Za-z0-9_-]{35}";
const keyPattern = "BEGIN [A-Z ]*PRIVATE KEY";

// Для поломок проверяется временный репозиторий с подложенной проблемой, иначе настоящий.
let repo = ".";
let repoTemp = null;
if (["gitignore-open", "gitignore-backups", "config-tracked", "token-in-history"].includes(breakName)) {
  repoTemp = mkdtempSync(join(tmpdir(), "reposecrets-git-"));
  repo = repoTemp;
  git(repo, "init", "-q");
  const realIgnore = readFileSync(".gitignore", "utf8");
  const brokenIgnore = { "gitignore-open": "", "gitignore-backups": "config.php" }[breakName];
  writeFileSync(join(repo, ".gitignore"), brokenIgnore === undefined ? realIgnore : realIgnore.split("\n").map((line) => (line.trim() === "*config.php*" ? brokenIgnore : line)).join("\n"));
  git(repo, "add", ".gitignore");
  commit(repo, "init");
  if (breakName === "config-tracked") {
    writeFileSync(join(repo, "config.php"), "<?php\nreturn [];\n");
    git(repo, "add", "-f", "config.php");
    commit(repo, "add config");
  }
  if (breakName === "token-in-history") {
    writeFileSync(join(repo, "notes.txt"), `token ${"123456789:" + "A".repeat(35)}\n`);
    git(repo, "add", "notes.txt");
    commit(repo, "add notes");
    git(repo, "rm", "-q", "notes.txt");
    commit(repo, "remove notes");
  }
}

const secretFiles = ["config.php", "config.php.bak", "config.php~", ".config.php.swp", ".env", ".env.local"];
const notIgnored = secretFiles.filter((name) => git(repo, "check-ignore", "-q", name).status !== 0);
check("git игнорирует config.php, .env и их копии", notIgnored.length === 0);
notIgnored.forEach((name) => console.log("  не игнорируется: " + name));
const tracked = git(repo, "ls-files").stdout.split("\n").filter((name) => name && isSecretName(name));
check(`в git не отслеживаются секретные файлы (config.php, .env, ключи): ${tracked.length}`, git(repo, "ls-files").status === 0 && tracked.length === 0);
tracked.forEach((name) => console.log("  отслеживается: " + name));
const historyNames = [...new Set(git(repo, "log", "--all", "--name-only", "--format=").stdout.split("\n").filter((name) => name && isSecretName(name)))];
check(`секретные файлы никогда не попадали в историю: ${historyNames.length}`, historyNames.length === 0);
historyNames.forEach((name) => console.log("  было в истории: " + name));
const tokenCommits = git(repo, "log", "--all", "--format=%h", "-G", tokenPattern).stdout.split("\n").filter(Boolean);
const keyCommits = git(repo, "log", "--all", "--format=%h", "-G", keyPattern).stdout.split("\n").filter(Boolean);
const treeHits = git(repo, "grep", "-nE", "--untracked", "-e", tokenPattern, "-e", keyPattern).stdout.split("\n").filter(Boolean);
check(`в истории и в файлах нет токенов Telegram и приватных ключей (коммитов: ${tokenCommits.length + keyCommits.length}, строк в файлах: ${treeHits.length})`, tokenCommits.length + keyCommits.length + treeHits.length === 0);
[...tokenCommits, ...keyCommits].slice(0, 3).forEach((hash) => console.log("  коммит: " + hash));
treeHits.slice(0, 3).forEach((hit) => console.log("  " + hit.slice(0, 80)));
if (repoTemp) rmSync(repoTemp, { recursive: true, force: true });

// --- 7. .htaccess: секретные файлы и служебные папки закрыты ---
const deniedRules = [...htaccessText.matchAll(/<FilesMatch\s+"([^"]+)">\s*Require all denied/g)].map((match) => new RegExp(match[1]));
const isDenied = (name) => deniedRules.some((rule) => rule.test(name));
const mustClose = ["config.php", "config.example.php", ".env", "config.php.bak", "config.php~", "config.php.save", ".config.php.swp", "#config.php#", ".env.local"];
const mustOpen = ["index.html", "politika.html", "soglasie.html", "send.php", "app.js", "app.css"];
const wrong = [...mustClose.filter((name) => !isDenied(name)), ...mustOpen.filter(isDenied)];
const dotDirsClosed = /RedirectMatch 404 "[^"]*git\|github\|claude\|vscode/.test(htaccessText);
check("в .htaccess закрыты config.php, .env, их копии и служебные папки (.git, .github, .claude, .vscode), а страницы открыты", wrong.length === 0 && dotDirsClosed);
wrong.forEach((name) => console.log("  неверный доступ: " + name));

// --- 8. F-10: версия MCP закреплена ---
let specs = [];
try {
  specs = Object.values(JSON.parse(mcpText).servers ?? {}).filter((server) => server.command === "npx").flatMap((server) => (server.args ?? []).filter((arg) => !arg.startsWith("-")));
} catch { specs = []; }
const unpinned = specs.filter((spec) => !/@\d+\.\d+\.\d+$/.test(spec));
check(`все MCP-серверы через npx закреплены на точной версии (${specs.join(", ") || "не найдены"})`, specs.length > 0 && unpinned.length === 0);

process.exitCode = failed === 0 ? 0 : 1;
