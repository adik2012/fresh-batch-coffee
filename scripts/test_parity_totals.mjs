import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import vm from "node:vm";
import { readPage } from "./lib/read_page.mjs";

// Использование: node scripts/test_parity_totals.mjs [index.html] [send.php] [--break=имя]
const args = process.argv.slice(2);
const files = args.filter((a) => !a.startsWith("--"));
const path = files[0] ?? "index.html";
const phpPath = files[1] ?? "send.php";
const breakName = args.find((a) => a.startsWith("--break="))?.slice(8);

// Намеренные поломки: [что искать, на что заменить]
const mutations = {
  "promo-floor": ["Math.round(discountedSubtotal * 0.15)", "Math.floor(discountedSubtotal * 0.15)"],
  "pickup-rate": ["Math.round(subtotal * 0.1)", "Math.round(subtotal * 0.2)"],
  "promo-base": ["Math.round(discountedSubtotal * 0.15)", "Math.round(subtotal * 0.15)"],
};

// То же для send.php.
const phpMutations = {
  "php-floor": ["(int) round($discountedSubtotal * 0.15)", "(int) floor($discountedSubtotal * 0.15)"],
  "php-pickup-rate": ["(int) round($subtotal * 0.10)", "(int) round($subtotal * 0.20)"],
};

let failed = 0;
let setupError = false;
function check(name, ok) {
  console.log(ok ? `ОК: ${name}` : `ПРОВАЛ: ${name}`);
  if (!ok) failed += 1;
}

// Входы: суммы из двух позиций каталога, самовывоз да/нет, промокод да/нет.
const prices = [750, 590, 850, 1190, 380, 2490];
const subs = new Set();
for (const a of prices) for (const b of [0, ...prices])
  for (let i = 1; i <= 3; i += 1) for (let j = 1; j <= 3; j += 1) subs.add(a * i + b * j);
const cases = [];
for (const s of subs) for (const pickup of [0, 1]) for (const promo of [0, 1]) cases.push({ s, pickup, promo });

// Третий судья: целые числа, без плавающей точки. Округление «половинки» вверх.
function oracle({ s, pickup, promo }) {
  const pd = pickup ? Math.floor((s + 5) / 10) : 0;
  const d = s - pd;
  return d - (promo ? Math.floor((d * 15 + 50) / 100) : 0);
}

// Достаём из index.html блок от getSubtotal до конца getOrderTotals.
let source = readPage(path).js;
let phpSource = readFileSync(phpPath, "utf8");
if (breakName) {
  const jsM = mutations[breakName];
  const m = jsM ?? phpMutations[breakName];
  const target = jsM ? source : phpSource;
  if (!m || !target.includes(m[0])) {
    console.log(`ПРОВАЛ: нечего ломать для "${breakName}"`);
    failed += 1;
    setupError = true;
  } else if (jsM) {
    source = source.split(m[0]).join(m[1]);
  } else {
    phpSource = phpSource.split(m[0]).join(m[1]);
  }
}
const rawLines = source.split("\n");
const start = rawLines.findIndex((l) => l.includes("function getSubtotal()"));
const totalsAt = rawLines.findIndex((l) => l.includes("function getOrderTotals()"));
let end = -1;
for (let i = totalsAt + 1; totalsAt >= 0 && i < rawLines.length; i += 1) {
  if (rawLines[i].trimEnd() === "      }") { end = i; break; }
}
const found = start >= 0 && totalsAt > start && end > totalsAt;
check("в index.html найден блок getSubtotal … getOrderTotals", found);

if (found && !failed) {
  const sandbox = { cart: [], promoCodeActive: false, leadForm: { elements: { fulfillment: { value: "delivery" } } } };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(rawLines.slice(start, end + 1).join("\n"), ctx);

  const bad = [];
  for (const c of cases) {
    sandbox.cart = [{ price: c.s, quantity: 1 }];
    sandbox.promoCodeActive = Boolean(c.promo);
    sandbox.leadForm.elements.fulfillment.value = c.pickup ? "pickup" : "delivery";
    const got = vm.runInContext("getOrderTotals().total", ctx);
    if (got !== oracle(c)) bad.push({ ...c, js: got, expected: oracle(c) });
  }
  check(`JS-итог совпадает с целочисленным эталоном (${cases.length} входов)`, bad.length === 0);
  if (bad.length) console.log("Первые расхождения:", bad.slice(0, 3));
}
// PHP: берём из send.php строки с формулой скидок и запускаем их через php.
const phpLines = phpSource.split("\n");
const phpStart = phpLines.findIndex((l) => l.includes("$pickupDiscount = $fulfillment"));
const phpEnd = phpLines.findIndex((l) => l.includes("$total = $discountedSubtotal - $promoDiscount;"));
const phpFound = phpStart >= 0 && phpEnd > phpStart;
check("в send.php найден блок $pickupDiscount … $total", phpFound);

if (phpFound && !setupError) {
  const formula = phpLines.slice(phpStart, phpEnd + 1).join("\n");
  const input = JSON.stringify(cases.map((c) => [c.s, c.pickup, c.promo]));
  const code = `$cases = json_decode('${input}', true); $out = [];
foreach ($cases as [$subtotal, $isPickup, $isPromo]) {
  $fulfillment = $isPickup ? 'pickup' : 'delivery';
  $promoCode = $isPromo ? 'DRIPO15' : '';
${formula}
  $out[] = $total;
}
echo json_encode($out);`;
  const run = spawnSync("php", ["-r", code], { encoding: "utf8" });
  let phpTotals = null;
  if (!run.error && run.status === 0) {
    try { phpTotals = JSON.parse(run.stdout); } catch { phpTotals = null; }
  }
  if (!Array.isArray(phpTotals) || phpTotals.length !== cases.length) {
    check("php запустился и вернул итоги", false);
    console.log(run.error ? `Ошибка запуска: ${run.error.message}` : `Код выхода ${run.status}: ${(run.stderr || run.stdout).slice(0, 300)}`);
  } else {
    const version = /PHP (\d+\.\d+\.\d+)/.exec(spawnSync("php", ["-v"], { encoding: "utf8" }).stdout ?? "")?.[1] ?? "неизвестна";
    console.log(`Версия PHP: ${version}`);
    const phpBad = [];
    cases.forEach((c, i) => {
      if (phpTotals[i] !== oracle(c)) phpBad.push({ ...c, php: phpTotals[i], expected: oracle(c) });
    });
    check(`PHP-итог совпадает с целочисленным эталоном (${cases.length} входов)`, phpBad.length === 0);
    if (phpBad.length) console.log("Первые расхождения PHP:", phpBad.slice(0, 3));
  }
}
process.exitCode = failed ? 1 : 0;
