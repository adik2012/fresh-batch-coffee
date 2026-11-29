import http from "node:http";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Критерий 4: итог в сообщении считается по каталогу send.php, а не по данным клиента.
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
  const trap = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      received.push({ url: req.url, text: new URLSearchParams(Buffer.concat(chunks).toString("utf8")).get("text") ?? "" });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, result: {} }));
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

  const ready = await waitForServer();
  check("сервер php запустился и отвечает", ready);
  if (startError) console.log(`  ошибка запуска: ${startError.message}`);

  if (ready) {
    for (const [label, body, promo, absent, present] of cases) {
      // Лимит «один заказ в 30 секунд с одного адреса» хранится в файле: убираем его перед каждым заказом.
      for (const file of readdirSync(phpTmp)) {
        if (file.startsWith("fresh-batch-order-")) unlinkSync(join(phpTmp, file));
      }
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
