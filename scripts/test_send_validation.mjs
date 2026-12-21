import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Использование: node scripts/test_send_validation.mjs [send.php] [--break=имя]
const args = process.argv.slice(2);
const path = args.find((arg) => !arg.startsWith("--")) ?? "send.php";
const breakName = args.find((arg) => arg.startsWith("--break="))?.slice("--break=".length);

// Намеренные поломки проверок: [что искать, на что заменить].
const mutations = {
  "qty-int": ["!is_int($quantity)", "false"],
  "qty-min": ["$quantity < 1", "false"],
  "qty-max": ["|| $quantity > 50", "|| false"],
  "dup-sum": ["+ $quantity > 50", "+ $quantity > 5000"],
  "id-unknown": ["!isset($catalog[$productId])", "false"],
  "grind-list": ["!in_array($grind, $allowedGrinds, true)", "false"],
  "items-max": ["count($items) > 20", "false"],
  "sample-max": ["$sampleQty > 1", "false"],
  "paid-min": ["$paidSubtotal <= 0", "false"],
  promo: ["strtoupper(trim($promoCode)) !== 'DRIPO15'", "false"],
  consent: ["$personalDataConsent !== true", "false"],
  phone: ["strlen($phoneDigits) !== 10", "false"],
  address: ["$addressLength < 5", "false"],
  name: ["$name === ''", "false"],
  fulfillment: ["!in_array($fulfillment, ['delivery', 'pickup'], true)", "false"],
  payment: ["!in_array($payment, ['sbp', 'on-receipt'], true)", "false"],
  messenger: ["!is_bool($messengerConfirmation)", "false"],
  "json-array": ["!is_array($payload)", "false"],
  "invisible-text": ["preg_replace('/\\p{Cf}/u', '', $value) ?? ''", "$value"],
};

let failed = 0;
function check(name, ok) {
  console.log(ok ? `ОК: ${name}` : `ПРОВАЛ: ${name}`);
  if (!ok) failed += 1;
}

if (typeof fetch !== "function") {
  console.log("Нужен Node.js 18 или новее (нет встроенного fetch).");
  process.exitCode = 1;
}

// Копия send.php во временной папке. Файла config.php там нет, поэтому
// заказ, прошедший все проверки, остановится на ответе 503 и ничего не уйдёт.
let source = readFileSync(path, "utf8");
let setupOk = true;
if (breakName) {
  const mutation = mutations[breakName];
  if (!mutation || !source.includes(mutation[0])) {
    check(`есть что ломать для "${breakName}"`, false);
    setupOk = false;
  } else {
    source = source.split(mutation[0]).join(mutation[1]);
  }
}

// Заказы. undefined в changes убирает поле из JSON (поле «отсутствует»).
const item = (changes = {}) => ({ id: "ethiopia-irghacheff", quantity: 1, grind: "В зёрнах", ...changes });
const other = (changes = {}) => ({ id: "brazil-serrado", quantity: 1, grind: "В зёрнах", ...changes });
const order = (changes = {}) => ({
  name: "Тест",
  phone: "+7 (900) 000-00-00",
  fulfillment: "pickup",
  address: "",
  payment: "on-receipt",
  messenger_confirmation: true,
  personal_data_consent: true,
  promo_code: "",
  items: [item()],
  ...changes,
});
const withItem = (changes) => order({ items: [item(changes)] });
const sample = (quantity = 1) => item({ id: "drip-sample", grind: "", quantity });
// Плохая позиция проверяется и одна, и рядом с хорошей: одна позиция с
// нулевой суммой отклоняется «случайно» (платная сумма ≤ 0), а не самой проверкой.
const alone = (label, changes) => [[`${label} (одна позиция)`, order({ items: [item(changes)] })], [`${label} (рядом с хорошей)`, order({ items: [item(), other(changes)] })]];

const groups = [
  ["корректные заказы проходят проверки и доходят до 503", 503, [
    ["базовый заказ", order()],
    ["доставка с адресом", order({ fulfillment: "delivery", address: "г. Москва, ул. Тестовая, 1" })],
    ["количество 50", withItem({ quantity: 50 })],
    ["20 позиций", order({ items: Array.from({ length: 20 }, () => item()) })],
    ["промокод строчными и с пробелами", order({ promo_code: " dripo15 " })],
    ["пробник вместе с платным товаром", order({ items: [item(), sample()] })],
    ["телефон из 11 цифр с 8", order({ phone: "89001234567" })],
    // Критерий 4: лишние поля цены принимаются и игнорируются. Что итог считается
    // по каталогу, а не по этим полям, этим тестом не доказать: см. test_parity_totals.
    ["лишние поля price и total", { ...order({ items: [item({ price: 1 })] }), total: 1 }],
    ["имя с невидимым символом внутри слова", order({ name: "Ан\u200bна" })],
    ["адрес доставки с невидимым символом, после очистки видимых больше 5", order({ fulfillment: "delivery", address: "г.\u200b Москва, 1" })],
  ]],
  ["неверное количество отклоняется", 422, [
    ...alone("-5", { quantity: -5 }),
    ...alone("0", { quantity: 0 }),
    ...alone("51", { quantity: 51 }),
    ...alone("1.5", { quantity: 1.5 }),
    ...alone('строка "2"', { quantity: "2" }),
    ...alone("true", { quantity: true }),
    ...alone("массив [2]", { quantity: [2] }),
    ...alone("поле отсутствует", { quantity: undefined }),
    ["30 + 30 одинаковых строк (сумма 60)", order({ items: [item({ quantity: 30 }), item({ quantity: 30 })] })],
  ]],
  ["неверный id товара отклоняется", 422, [
    ...alone("несуществующий id", { id: "no-such-product" }),
    ...alone("пустой id", { id: "" }),
    ...alone("число вместо строки", { id: 5 }),
    ...alone("массив вместо строки", { id: ["ethiopia-irghacheff"] }),
    ...alone("поле отсутствует", { id: undefined }),
  ]],
  ["помол не из списка отклоняется", 422, [
    ["неизвестный помол", withItem({ grind: "Под ступку" })],
    ["число вместо строки", withItem({ grind: 5 })],
    ["массив вместо строки", withItem({ grind: ["В зёрнах"] })],
  ]],
  ["неверный состав заказа отклоняется", 422, [
    ["пустой список позиций", order({ items: [] })],
    ["21 позиция", order({ items: Array.from({ length: 21 }, () => item()) })],
    ["items строкой", order({ items: "abc" })],
    ["items = null", order({ items: null })],
    ["позиция строкой", order({ items: ["abc"] })],
    ["позиция null", order({ items: [null] })],
  ]],
  ["пробник: только пробник или больше одного отклоняется", 422, [
    ["только пробник", order({ items: [sample()] })],
    ["пробник 2 шт. и платный товар", order({ items: [item(), sample(2)] })],
    ["два пробника по 1 и платный товар", order({ items: [item(), sample(), sample()] })],
  ]],
  ["неверные поля заказа отклоняются", 422, [
    ["согласие false", order({ personal_data_consent: false })],
    ['согласие строкой "true"', order({ personal_data_consent: "true" })],
    ["согласие отсутствует", order({ personal_data_consent: undefined })],
    ["имя пустое", order({ name: "" })],
    ["имя из пробелов", order({ name: "   " })],
    ["имя числом", order({ name: 5 })],
    ["телефон из 3 цифр", order({ phone: "123" })],
    ["телефон из 12 цифр", order({ phone: "+7 900 123 45 678" })],
    ["телефон числом", order({ phone: 9001234567 })],
    ["способ получения не из списка", order({ fulfillment: "courier" })],
    ["способ оплаты не из списка", order({ payment: "card" })],
    ['messenger_confirmation строкой "yes"', order({ messenger_confirmation: "yes" })],
    ["доставка без адреса", order({ fulfillment: "delivery", address: "" })],
    ["доставка с адресом из 2 символов", order({ fulfillment: "delivery", address: "ab" })],
    ["доставка с адресом из 201 символа", order({ fulfillment: "delivery", address: "а".repeat(201) })],
    ["адрес числом", order({ fulfillment: "delivery", address: 5 })],
    ["имя из одного невидимого символа U+200B", order({ name: "\u200b" })],
    ["имя из невидимых символов разных видов", order({ name: "\u200b\u200c\u200d\u2060\ufeff" })],
    ["доставка с адресом из 5 невидимых символов", order({ fulfillment: "delivery", address: "\u200b".repeat(5) })],
    ["доставка: 2 видимых и 10 невидимых символов в адресе", order({ fulfillment: "delivery", address: "ab" + "\u200b".repeat(10) })],
    ["пустой массив в теле", { raw: "[]" }],
  ]],
  ["неверный промокод отклоняется", 422, [
    ["чужой код", order({ promo_code: "WRONG" })],
    ["код с лишней цифрой", order({ promo_code: "DRIPO150" })],
    ["число вместо строки", order({ promo_code: 5 })],
  ]],
  ["тело запроса не JSON-объект отклоняется (400)", 400, [
    ["битый JSON", { raw: "{" }],
    ["JSON-строка", { raw: '"text"' }],
    ["JSON-число", { raw: "5" }],
    ["JSON null", { raw: "null" }],
  ]],
];

if (setupOk) {
  const dir = mkdtempSync(join(tmpdir(), "sendvalid-"));
  writeFileSync(join(dir, "send.php"), source);
  const port = 20000 + Math.floor(Math.random() * 1000);
  const server = spawn("php", ["-S", `127.0.0.1:${port}`, "-t", dir], { stdio: "ignore" });
  const url = `http://127.0.0.1:${port}/send.php`;
  let startError = null;
  server.on("error", (error) => {
    startError = error;
  });

  // Ждёт, пока сервер начнёт отвечать: до 15 секунд (на Windows php -S иногда стартует медленно).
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

  async function post(body) {
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: body.raw ?? JSON.stringify(body),
      });
      return response.status;
    } catch {
      return null;
    }
  }

  const ready = await waitForServer();
  check("сервер php запустился и отвечает", ready);
  if (startError) console.log(`  ошибка запуска: ${startError.message}`);

  let total = 0;
  if (ready) {
    for (const [title, want, cases] of groups) {
      const wrong = [];
      for (const [label, body] of cases) {
        total += 1;
        const status = await post(body);
        if (status !== want) wrong.push(`${label}: ответ ${status}, ожидали ${want}`);
      }
      check(`${title} (${cases.length})`, wrong.length === 0);
      wrong.slice(0, 5).forEach((line) => console.log("  " + line));
    }
  }

  if (!startError) {
    await new Promise((resolve) => {
      server.once("close", resolve);
      server.kill();
    });
  }
  rmSync(dir, { recursive: true, force: true });
  console.log(`  всего запросов: ${total}` + (breakName ? ` (намеренно сломана проверка: ${breakName})` : ""));
}
process.exitCode = failed === 0 ? 0 : 1;
