import { readFileSync } from "node:fs";
import { readPage } from "./lib/read_page.mjs";

// Использование: node scripts/test_parity_catalog.mjs [index.html] [send.php] [--break=имя]
const args = process.argv.slice(2);
const files = args.filter((a) => !a.startsWith("--"));
const htmlPath = files[0] ?? "index.html";
const phpPath = files[1] ?? "send.php";
const breakName = args.find((a) => a.startsWith("--break="))?.slice(8);

// Намеренные поломки: [файл, что искать, на что заменить]
const mutations = {
  "html-price": ["html", 'data-price="750"', 'data-price="751"'],
  "js-price": ["html", 'name: "Бразилия Серрадо", price: 590', 'name: "Бразилия Серрадо", price: 600'],
  "php-price": ["php", "'price' => 750", "'price' => 751"],
  "php-name": ["php", "'name' => 'Пробник дрипа'", "'name' => 'Пробник'"],
  "addr-html": ["html", "г. Москва, ул. Покровка, 24, стр. 2 — центр", "г. Москва, ул. Тверская, 24, стр. 2 — центр"],
  "addr-js": ["html", 'const pickupAddress = "г. Москва, ул. Покровка', 'const pickupAddress = "г. Москва, ул. Тверская'],
  "addr-receipt": ["html", '"Самовывоз: г. Москва, ул. Покровка', '"Самовывоз: г. Москва, ул. Тверская'],
  "addr-php": ["php", "htmlText('г. Москва, ул. Покровка", "htmlText('г. Москва, ул. Тверская"],
  "php-extra": ["php", "'drip-sample' =>", "'ghost' => ['name' => 'Призрак', 'price' => 1],\n    'drip-sample' =>"],
};

let failed = 0;
function check(name, ok) {
  console.log(ok ? `ОК: ${name}` : `ПРОВАЛ: ${name}`);
  if (!ok) failed += 1;
}

let html = readPage(htmlPath).all;
let php = readFileSync(phpPath, "utf8");
if (breakName) {
  const m = mutations[breakName];
  const text = m?.[0] === "html" ? html : php;
  if (!m || !text.includes(m[1])) {
    check(`есть что ломать для "${breakName}"`, false);
  } else if (m[0] === "html") {
    html = html.split(m[1]).join(m[2]);
  } else {
    php = php.split(m[1]).join(m[2]);
  }
}

// Источник 1: кнопки с data-product-id / data-name / data-price.
const fromAttrs = [...html.matchAll(/data-product-id="([^"]+)"\s+data-name="([^"]*)"\s+data-price="(\d+)"/g)]
  .map((m) => ({ id: m[1], name: m[2], price: Number(m[3]), where: "data-price" }));
// Источник 2: объекты в JS вида { id: "...", name: "...", price: N }.
const fromJs = [...html.matchAll(/id:\s*"([^"]+)",\s*name:\s*"([^"]*)",\s*price:\s*(\d+)/g)]
  .map((m) => ({ id: m[1], name: m[2], price: Number(m[3]), where: "JS-объект" }));
// Источник 3: $catalog в send.php.
const catalogBlock = php.match(/\$catalog\s*=\s*\[([\s\S]*?)\n\];/)?.[1] ?? "";
const catalog = new Map(
  [...catalogBlock.matchAll(/'([a-z0-9-]+)'\s*=>\s*\['name'\s*=>\s*'([^']*)',\s*'price'\s*=>\s*(\d+)\]/g)]
    .map((m) => [m[1], { name: m[2], price: Number(m[3]) }]),
);

check(`в index.html найдены цены в кнопках (${fromAttrs.length}) и в JS (${fromJs.length})`, fromAttrs.length > 0 && fromJs.length > 0);
check(`в send.php найден каталог (${catalog.size} товаров)`, catalog.size > 0);

if (catalog.size > 0) {
  const client = [...fromAttrs, ...fromJs];
  const bad = [];
  for (const item of client) {
    const server = catalog.get(item.id);
    if (!server) bad.push(`${item.where}: товара "${item.id}" нет в $catalog`);
    else if (server.price !== item.price) bad.push(`${item.where}: "${item.id}" цена ${item.price}, в PHP ${server.price}`);
    else if (server.name !== item.name) bad.push(`${item.where}: "${item.id}" название "${item.name}", в PHP "${server.name}"`);
  }
  check(`цена и название каждого клиентского товара совпадают с $catalog (${client.length} записей)`, bad.length === 0);
  bad.slice(0, 5).forEach((line) => console.log("  " + line));

  const shown = new Set(client.map((item) => item.id));
  const hidden = [...catalog.keys()].filter((id) => !shown.has(id));
  check("каждый товар из $catalog есть на витрине или в JS", hidden.length === 0);
  hidden.forEach((id) => console.log(`  нет на клиенте: ${id}`));
}
// Адрес самовывоза: во всех местах, где он написан, он должен быть одинаковым.
const addressPattern = /г\. [А-Яа-яЁё-]+, [^"'`<—\n]*?(?=\s*(?:—|["'`<\n]))/g;
const htmlAddresses = [...html.matchAll(addressPattern)].map((m) => m[0].trim());
const phpAddresses = [...php.matchAll(addressPattern)].map((m) => m[0].trim());
check(
  `адрес самовывоза найден в index.html (${htmlAddresses.length}) и в send.php (${phpAddresses.length})`,
  htmlAddresses.length > 0 && phpAddresses.length > 0,
);
const uniqueAddresses = [...new Set([...htmlAddresses, ...phpAddresses])];
check("адрес самовывоза одинаков во всех местах", uniqueAddresses.length === 1);
if (uniqueAddresses.length > 1) uniqueAddresses.forEach((a) => console.log(`  вариант: "${a}"`));
process.exitCode = failed ? 1 : 0;
