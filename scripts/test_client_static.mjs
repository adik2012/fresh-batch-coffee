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
  "href-raw": ["https://wa.me/74950000000?text=${encodedMessage}", "https://wa.me/74950000000?text=${orderReceiptMessage}"],
};

let failed = 0;
function check(name, ok) {
  console.log(ok ? `ОК: ${name}` : `ПРОВАЛ: ${name}`);
  if (!ok) failed += 1;
}

const page = readPage(path);
let source = page.js; // код скрипта: assets/app.js (в старой раскладке сам index.html)
if (breakName) {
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

// Ссылки мессенджеров содержат текст заказа: он должен проходить через encodeURIComponent.
const encodedDefined = source.includes("const encodedMessage = encodeURIComponent(");
const hrefs = [...source.matchAll(/\.href\s*=\s*`([^`]*)`/g)].map((match) => match[1]);
const unsafeHrefs = hrefs.filter((href) => !href.includes("${encodedMessage}") && !href.includes("encodeURIComponent("));
check(`ссылки мессенджеров (${hrefs.length}) собираются из текста, закодированного encodeURIComponent`, encodedDefined && hrefs.length > 0 && unsafeHrefs.length === 0);
unsafeHrefs.slice(0, 3).forEach((href) => console.log(`  без кодирования: ${href.slice(0, 80)}`));

process.exitCode = failed === 0 ? 0 : 1;
