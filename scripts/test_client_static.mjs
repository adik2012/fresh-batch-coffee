import { readPage } from "./lib/read_page.mjs";

// Критерии 3 и 6 (клиент): в index.html и assets/app.js нет хранилищ и опасных способов вставки HTML.
// Использование: node scripts/test_client_static.mjs [index.html] [--break=имя]
const args = process.argv.slice(2);
const path = args.find((arg) => !arg.startsWith("--")) ?? "index.html";
const breakName = args.find((arg) => arg.startsWith("--break="))?.slice("--break=".length);

// Намеренные поломки: [что искать, на что заменить].
const anchor = "async function sendOrderToServer() {";
const mutations = {
  localstorage: [anchor, `localStorage.setItem("order", "x");\n${anchor}`],
  sessionstorage: [anchor, `sessionStorage.setItem("order", "x");\n${anchor}`],
  cookie: [anchor, `document.cookie = "order=x";\n${anchor}`],
  indexeddb: [anchor, `indexedDB.open("orders");\n${anchor}`],
  innerhtml: [
    'document.querySelector("[data-message-preview]").textContent = orderReceiptMessage;',
    'document.querySelector("[data-message-preview]").innerHTML = orderReceiptMessage;',
  ],
  "messenger-link": [anchor, `document.querySelector("a").href = "https://wa.me/74950000000?text=x";\n${anchor}`],
};

let failed = 0;
function check(name, ok) {
  console.log(ok ? `ОК: ${name}` : `ПРОВАЛ: ${name}`);
  if (!ok) failed += 1;
}

const page = readPage(path);
let source = page.js; // код скрипта: assets/app.js (в старой раскладке сам index.html)
if (breakName && !["field-no-name", "first-order-claim", "form-grid"].includes(breakName)) {
  const mutation = mutations[breakName];
  if (!mutation || !source.includes(mutation[0])) {
    check(`есть что ломать для "${breakName}"`, false);
    source = "";
  } else {
    source = source.split(mutation[0]).join(mutation[1]);
  }
}

// Проверяем оба файла: разметку index.html и код скрипта (в старой раскладке это один файл).
const files = page.jsPath ? [["index.html", page.html], ["assets/app.js", source]] : [["index.html", source]];

// Ищет по строкам и возвращает «файл:номер: фрагмент» для каждого совпадения.
function find(patterns) {
  const hits = [];
  for (const [name, text] of files) {
    text.split("\n").forEach((line, index) => {
      if (patterns.some((pattern) => pattern.test(line))) hits.push(`${name}:${index + 1}: ${line.trim().slice(0, 90)}`);
    });
  }
  return hits;
}

check("index.html и скрипт прочитаны и не пусты", page.html.length > 0 && source.length > 0);

// Критерий 3: в хранилищах браузера нет ничего, в том числе персональных данных.
const storageHits = find([/localStorage/, /sessionStorage/, /indexedDB/, /document\.cookie/, /openDatabase/, /cookieStore/]);
check(`нет хранилищ и кук (localStorage, sessionStorage, indexedDB, cookie): ${storageHits.length} вхождений`, source.length > 0 && storageHits.length === 0);
storageHits.slice(0, 5).forEach((hit) => console.log("  " + hit));

// Критерий 6: текст покупателя вставляется только как текст, а не как HTML.
const sinkHits = find([/\binnerHTML\b/, /\bouterHTML\b/, /insertAdjacentHTML/, /document\.write/, /createContextualFragment/, /\beval\s*\(/, /new Function\s*\(/, /\bsrcdoc\b/, /setAttribute\(\s*["']on/]);
check(`нет опасных способов вставки HTML (innerHTML, insertAdjacentHTML, document.write, eval…): ${sinkHits.length} вхождений`, source.length > 0 && sinkHits.length === 0);
sinkHits.slice(0, 5).forEach((hit) => console.log("  " + hit));

// Решение по каналу: заказ уходит только через send.php, в коде скрипта нет ссылок на мессенджеры с текстом заказа.
const messengerHits = [];
source.split("\n").forEach((line, index) => {
  if (/t\.me|wa\.me|whatsapp|[?&]text=/i.test(line)) messengerHits.push(`assets/app.js:${index + 1}: ${line.trim().slice(0, 90)}`);
});
check(`в коде скрипта нет ссылок на мессенджеры с текстом заказа (t.me, wa.me, WhatsApp, ?text=): ${messengerHits.length} вхождений`, source.length > 0 && messengerHits.length === 0);
messengerHits.slice(0, 5).forEach((hit) => console.log("  " + hit));

// F-22: у каждого поля формы в index.html есть id или name (без них Chrome предупреждает, а автозаполнение не работает).
let htmlText = page.html;
if (breakName === "field-no-name") {
  const broken = ' name="address"';
  if (htmlText.split(broken).length !== 2) check('есть что ломать для "field-no-name"', false);
  else htmlText = htmlText.replace(broken, "");
}
let fieldsTotal = 0;
const fieldHits = [];
for (const match of htmlText.matchAll(/<(input|select|textarea)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi)) {
  const attrs = match[2];
  if (/\btype\s*=\s*["']?hidden\b/i.test(attrs)) continue;
  fieldsTotal += 1;
  if (/\s(?:id|name)\s*=\s*(?:"[^"]+"|'[^']+')/i.test(attrs)) continue;
  const line = htmlText.slice(0, match.index).split("\n").length;
  const label = attrs.match(/aria-label="([^"]*)"/)?.[1];
  fieldHits.push(`index.html:${line}: <${match[1]}>${label ? ` aria-label="${label}"` : ""}`);
}
check(`у каждого поля формы (input, select, textarea, кроме hidden) в index.html есть id или name: без них ${fieldHits.length} из ${fieldsTotal}`, fieldsTotal > 0 && fieldHits.length === 0);
fieldHits.slice(0, 6).forEach((hit) => console.log("  " + hit));

// F-13: страница не утверждает правило «первый заказ»: сайт его не проверяет (промокод общий, учётных записей нет).
if (breakName === "first-order-claim") htmlText += "\n<p>Первый заказ?</p>";
const firstOrderHits = [];
htmlText.split("\n").forEach((line, index) => {
  const found = line.match(/.{0,30}(?:перв(?:ый|ого|ом|ому)\s+заказ|новым\s+клиентам).{0,20}/i);
  if (found) firstOrderHits.push(`index.html:${index + 1}: …${found[0].trim()}…`);
});
check(`страница не утверждает правило «первый заказ» (его никто не проверяет): ${firstOrderHits.length} вхождений`, htmlText.length > 0 && firstOrderHits.length === 0);
firstOrderHits.slice(0, 5).forEach((hit) => console.log("  " + hit));

// F-37: без grid-cols-1 колонка сетки формы растягивается по самому широкому содержимому и на телефоне обрезается.
let formHtml = page.html;
if (breakName === "form-grid") {
  const fixed = "max-w-7xl grid-cols-1 items-center";
  if (formHtml.split(fixed).length !== 2) check('есть что ломать для "form-grid"', false);
  else formHtml = formHtml.replace(fixed, "max-w-7xl items-center");
}
const formGrid = formHtml.slice(formHtml.indexOf('id="form"')).match(/class="([^"]*\blg:grid-cols-2\b[^"]*)"/)?.[1] ?? "";
check("у сетки блока формы задана одна колонка для узких экранов (grid-cols-1)", formGrid.split(/\s+/).includes("grid-cols-1"));

process.exitCode = failed === 0 ? 0 : 1;
