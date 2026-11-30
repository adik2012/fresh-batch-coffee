import http from "node:http";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Критерий 4: итог в сообщении считается по каталогу send.php, а не по данным клиента.
// Лимит запросов: один заказ с одного адреса не чаще раза в 30 секунд (ответ 429).
// Использование: node scripts/test_send_total.mjs [send.php] [--break=имя]
const args = process.argv.slice(2);
const path = args.find((arg) => !arg.startsWith("--")) ?? "send.php";
const breakName = args.find((arg) => arg.startsWith("--break="))?.slice("--break=".length);

// Намеренные поломки: сервер начинает доверять клиенту или портит расчёт.
const mutations = {
  "trust-price": ["$lineTotal = $product['price'] * $quantity;", "$lineTotal = ($item['price'] ?? $product['price']) * $quantity;"],
  "trust-total": ["$total = $discountedSubtotal - $promoDiscount;", "$total = (int) ($payload['total'] ?? ($discountedSubtotal - $promoDiscount));"],
  "trust-name": ["'name' => $product['name'],", "'name' => (string) ($item['name'] ?? $product['name']),"],
  "pickup-rate": ["$subtotal * 0.10", "$subtotal * 0.20"],
  "promo-floor": ["(int) round($discountedSubtotal * 0.15)", "(int) floor($discountedSubtotal * 0.15)"],
  "limit-off": ["$now - $lastRequest < 30", "$now - $lastRequest < 0"],
  "limit-window": ["$now - $lastRequest < 30", "$now - $lastRequest < 3"],
  "limit-retry": ["max(1, 30 - ($now - $lastRequest))", "30"],
  "limit-save": ["fwrite($rateLimitFile, (string) $now) !== false", "fwrite($rateLimitFile, '0') !== false"],
  "release-off": ["releaseRateLimit($rateLimitPath, $lastRequest);", ""],
  "escape-name": ["'Клиент: ' . htmlText($name),", "'Клиент: ' . $name,"],
  "escape-address": ["'Адрес доставки: ' . htmlText($addressText),", "'Адрес доставки: ' . $addressText,"],
  "phone-raw": ["'Телефон: ' . htmlText($phone),", "'Телефон: ' . $phoneInput,"],
};

let failed = 0;
function check(name, ok) {
  console.log(ok ? `ОК: ${name}` : `ПРОВАЛ: ${name}`);
  if (!ok) failed += 1;
}

// Цены берём из каталога настоящего send.php (до подмены), а не пишем в тесте руками.
const original = readFileSync(path, "utf8");
const catalogBlock = original.match(/\$catalog\s*=\s*\[([\s\S]*?)\n\];/)?.[1] ?? "";
const catalog = new Map(
  [...catalogBlock.matchAll(/'([a-z0-9-]+)'\s*=>\s*\['name'\s*=>\s*'([^']*)',\s*'price'\s*=>\s*(\d+)\]/g)]
    .map((m) => [m[1], { name: m[2], price: Number(m[3]) }]),
);

const E = "ethiopia-irghacheff";
const B = "brazil-serrado";
const S = "drip-sample";
const line = (id, quantity, extra = {}) => ({ id, quantity, grind: "В зёрнах", ...extra });
const sample = () => line(S, 1, { grind: "" });
const order = (changes = {}) => ({
  name: "Тест",
  phone: "+7 (900) 000-00-00",
  fulfillment: "delivery",
  address: "г. Москва, ул. Тестовая, 1",
  payment: "on-receipt",
  messenger_confirmation: true,
  personal_data_consent: true,
  promo_code: "",
  items: [line(E, 2)],
  ...changes,
});

// [название, заказ, промокод применяется?, что не должно попасть в сообщение, что должно]
const cases = [
  ["честный заказ, доставка", order(), false, [], []],
  ["поддельная цена в позиции (price: 1)", order({ items: [line(E, 2, { price: 1 })] }), false, [], []],
  ["поддельная отрицательная цена (price: -750)", order({ items: [line(E, 2, { price: -750 })] }), false, [], []],
  ["поддельное название и цена 0", order({ items: [line(E, 2, { name: "Бесплатно", price: 0 })] }), false, ["Бесплатно"], []],
  ["поддельные итоги на уровне заказа", order({ subtotal: 1, total: 1, discount: 99999, pickup_discount: 99999, promo_discount: 99999 }), false, [], []],
  ["самовывоз без промокода", order({ fulfillment: "pickup", address: "", items: [line(B, 2)] }), false, [], []],
  ["самовывоз и промокод", order({ fulfillment: "pickup", address: "", promo_code: "DRIPO15", items: [line(E, 3), line(B, 1)] }), true, [], []],
  ["промокод строчными и с пробелами («половинка» 112,5)", order({ promo_code: " dripo15 ", items: [line(E, 1)] }), true, [], []],
  ["пробник вместе с платным товаром", order({ items: [line(E, 1), sample()] }), false, [], []],
  ["одинаковые строки складываются", order({ items: [line(E, 1), line(E, 2)] }), false, [], ["3 шт."]],
];

function expected(body, promo) {
  let subtotal = 0;
  for (const { id, quantity } of body.items) subtotal += catalog.get(id).price * quantity;
  const pickup = body.fulfillment === "pickup" ? Math.floor((subtotal + 5) / 10) : 0; // целые числа, «половинка» вверх
  const discounted = subtotal - pickup;
  const promoDiscount = promo ? Math.floor((discounted * 15 + 50) / 100) : 0;
  return { subtotal, pickup, promo: promoDiscount, total: discounted - promoDiscount };
}

function parseMessage(text) {
  const num = (label) => {
    const match = new RegExp(`${label}: ([^\\n₽]+)₽`).exec(text);
    return match ? Number(match[1].replace(/\D/g, "")) : null;
  };
  return { subtotal: num("Сумма товаров"), pickup: num("Скидка самовывоза"), promo: num("Скидка DRIPO15"), total: num("Итого") };
}

const catalogOk = [E, B, S].every((id) => catalog.has(id));
check(`в send.php найден каталог с нужными товарами (${catalog.size})`, catalogOk);

// Копия send.php: адрес Telegram подменён на локальную ловушку, токен фальшивый.
// Настоящий Telegram недостижим, даже если тест сломается.
const telegramUrl = "https://api.telegram.org/bot";
let source = original;
let setupOk = catalogOk && original.includes(telegramUrl);
check("в send.php есть адрес Telegram, который можно подменить", original.includes(telegramUrl));
if (setupOk && breakName) {
  const mutation = mutations[breakName];
  if (!mutation || !source.includes(mutation[0])) {
    check(`есть что ломать для "${breakName}"`, false);
    setupOk = false;
  } else {
    source = source.split(mutation[0]).join(mutation[1]);
  }
}

if (setupOk) {
  const received = [];
  let trapMode = "ok"; // что отвечает ловушка Telegram: ok, http500 или not-ok
  const trap = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      received.push({ url: req.url, text: new URLSearchParams(Buffer.concat(chunks).toString("utf8")).get("text") ?? "" });
      if (trapMode === "http500") {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end("{}");
      } else {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: trapMode !== "not-ok", result: {} }));
      }
    });
  });
  await new Promise((resolve) => trap.listen(0, "127.0.0.1", resolve));

  const dir = mkdtempSync(join(tmpdir(), "sendtotal-"));
  const phpTmp = join(dir, "tmp"); // своя временная папка PHP: здесь лежит файл лимита запросов
  mkdirSync(phpTmp);
  writeFileSync(join(dir, "send.php"), source.replace(telegramUrl, `http://127.0.0.1:${trap.address().port}/bot`));
  writeFileSync(join(dir, "config.php"), "<?php\nreturn ['TELEGRAM_BOT_TOKEN' => '123456:TESTTOKEN', 'TELEGRAM_CHAT_ID' => '1'];\n");

  const port = 21000 + Math.floor(Math.random() * 1000);
  const server = spawn("php", ["-S", `127.0.0.1:${port}`, "-t", dir], {
    stdio: "ignore",
    env: { ...process.env, TMPDIR: phpTmp, TMP: phpTmp, TEMP: phpTmp, NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost" },
  });
  const url = `http://127.0.0.1:${port}/send.php`;
  let startError = null;
  server.on("error", (error) => {
    startError = error;
  });

  async function waitForServer() {
    for (let i = 0; i < 150 && !startError; i += 1) {
      try {
        await fetch(url);
        return true;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    return false;
  }

  // Лимит «один заказ в 30 секунд с одного адреса» хранится в файле: перед заказом его можно убрать.
  function clearLocks() {
    for (const file of readdirSync(phpTmp)) {
      if (file.startsWith("fresh-batch-order-")) unlinkSync(join(phpTmp, file));
    }
  }

  const ready = await waitForServer();
  check("сервер php запустился и отвечает", ready);
  if (startError) console.log(`  ошибка запуска: ${startError.message}`);

  if (ready) {
    for (const [label, body, promo, absent, present] of cases) {
      clearLocks();
      received.length = 0;
      let status = null;
      try {
        status = (await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).status;
      } catch {
        status = null;
      }
      const want = expected(body, promo);
      const message = received[0]?.text ?? "";
      const got = parseMessage(message);
      const problems = [];
      if (status !== 200) problems.push(`ответ ${status}, ожидали 200`);
      if (received.length !== 1) problems.push(`в Telegram ушло сообщений: ${received.length}, ожидали 1`);
      if (JSON.stringify(got) !== JSON.stringify(want)) problems.push(`в сообщении ${JSON.stringify(got)}, по каталогу ${JSON.stringify(want)}`);
      for (const text of absent) if (message.includes(text)) problems.push(`в сообщении есть «${text}», присланное клиентом`);
      for (const text of present) if (!message.includes(text)) problems.push(`в сообщении нет «${text}»`);
      check(`${label}: итог ${want.total} ₽ по каталогу`, problems.length === 0);
      problems.forEach((problem) => console.log("  " + problem));
    }
  }

  if (ready) {
    // Файл лимита называется по хешу адреса клиента; тест ходит с 127.0.0.1 (блок лимита запросов в send.php).
    const lockPath = join(phpTmp, `fresh-batch-order-${createHash("sha256").update("127.0.0.1").digest("hex")}.lock`);
    const placeOrder = async () => {
      try {
        const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(order()) });
        return { status: response.status, retryAfter: Number(response.headers.get("retry-after")) };
      } catch {
        return { status: null, retryAfter: NaN };
      }
    };
    const between = (value, low, high) => value >= low && value <= high;
    // Записывает в файл лимита время «последнего заказа» за N секунд до сейчас.
    const lastOrderAgo = (seconds) => writeFileSync(lockPath, String(Math.floor(Date.now() / 1000) - seconds));

    clearLocks();
    received.length = 0;
    const first = await placeOrder();
    const second = await placeOrder();
    check("второй заказ сразу после первого отклоняется (429), Retry-After 28–30 с", first.status === 200 && second.status === 429 && between(second.retryAfter, 28, 30));
    check("отклонённый заказ в Telegram не уходит (всего одно сообщение)", received.length === 1);

    received.length = 0;
    lastOrderAgo(25);
    const recent = await placeOrder();
    check("последний заказ 25 с назад: отклоняется (429), Retry-After 3–6 с", recent.status === 429 && between(recent.retryAfter, 3, 6) && received.length === 0);
    received.length = 0;
    lastOrderAgo(35);
    const old = await placeOrder();
    check("последний заказ 35 с назад: проходит (200) и уходит в Telegram", old.status === 200 && received.length === 1);

    // Если Telegram не принял заказ, покупатель должен иметь возможность повторить его сразу (F-17).
    for (const [mode, label] of [["http500", "Telegram ответил ошибкой 500"], ["not-ok", "Telegram ответил ok: false"]]) {
      clearLocks();
      received.length = 0;
      trapMode = mode;
      const failedOrder = await placeOrder();
      trapMode = "ok";
      const retry = await placeOrder();
      check(`${label}: ответ 502, а повтор сразу проходит (200), а не 429`, failedOrder.status === 502 && retry.status === 200);
    }

    // Критерий 6 (сервер): текст покупателя попадает в сообщение Telegram экранированным (parse_mode HTML).
    clearLocks();
    received.length = 0;
    const hostileResponse = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(order({ name: "<u>Имя</u> & Ко", phone: "+7 (900) 000-00-00 <i>x</i>", address: '<a href="http://evil.example">адрес</a>' })),
    });
    const hostileText = received[0]?.text ?? "";
    const delivered = hostileResponse.status === 200;
    check("имя покупателя в сообщении экранировано (тег <u> не попадает в HTML Telegram)", delivered && hostileText.includes("Клиент: &lt;u&gt;Имя&lt;/u&gt; &amp; Ко") && !hostileText.includes("<u>"));
    check("адрес доставки в сообщении экранирован (тег <a> не попадает в HTML Telegram)", delivered && hostileText.includes("Адрес доставки: &lt;a href=&quot;http://evil.example&quot;&gt;адрес&lt;/a&gt;") && !hostileText.includes("<a "));
    check("телефон приводится к цифрам (тег <i> не попадает в сообщение)", delivered && hostileText.includes("Телефон: +7 (900) 000-00-00") && !hostileText.includes("<i>"));
  }

  if (!startError) {
    await new Promise((resolve) => {
      server.once("close", resolve);
      server.kill();
    });
  }
  trap.closeAllConnections?.();
  await new Promise((resolve) => trap.close(resolve));
  rmSync(dir, { recursive: true, force: true });
  if (breakName) console.log(`  (намеренно сломано: ${breakName})`);
}
process.exitCode = failed === 0 ? 0 : 1;
