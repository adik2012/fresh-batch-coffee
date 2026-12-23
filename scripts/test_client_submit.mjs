import { readPage } from "./lib/read_page.mjs";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

// Критерий 10 (клиент): пустой заказ не отправляется; пока заказ уходит, кнопка отправки отключена.
// Повторную отправку браузер не запускает, пока кнопка отключена, поэтому проверяем именно кнопку.
// Использование: node scripts/test_client_submit.mjs [index.html] [--break=имя]
const args = process.argv.slice(2);
const path = args.find((arg) => !arg.startsWith("--")) ?? "index.html";
const breakName = args.find((arg) => arg.startsWith("--break="))?.slice("--break=".length);

// Намеренные поломки: [что искать, на что заменить].
const mutations = {
  "guard-empty": ["if (paidSubtotal <= 0) {", "if (false) {"],
  "guard-validity": ["if (!leadForm.reportValidity()) {", "if (false) {"],
  "guard-button": ["submitButton.disabled = true;", ""],
  "button-stuck": ["submitButton.disabled = false;", ""],
  "limit-off": [">= MAX_ITEM_QUANTITY", ">= 99999"],
  "raw-increment": ["function addToCart(product) {", "function addToCart(product) {\n        const rawItem = cart[0]; rawItem.quantity += 1;"],
  "limit-mismatch": ["const MAX_ITEM_QUANTITY = 50;", "const MAX_ITEM_QUANTITY = 60;"],
  "pickup-address": ['address: leadForm.elements.fulfillment.value === "pickup" ? "" : addressInput.value.trim(),', "address: addressInput.value.trim(),"],
  "roast-cutoff": ["return days === 0 && afterCutoff ? 7 : days;", "return days;"],
  "never-enabled": [`leadForm.querySelector("[type='submit']").disabled = false;`, ""],
};

let failed = 0;
function check(name, ok) {
  console.log(ok ? `ОК: ${name}` : `ПРОВАЛ: ${name}`);
  if (!ok) failed += 1;
}

let source = readPage(path).js;
let setupOk = true;
if (breakName && breakName !== "html-enabled") {
  const mutation = mutations[breakName];
  if (!mutation || !source.includes(mutation[0])) {
    check(`есть что ломать для "${breakName}"`, false);
    setupOk = false;
  } else {
    source = source.split(mutation[0]).join(mutation[1]);
  }
}

// Достаём из index.html две вещи: подсчёт платной суммы и обработчик отправки формы.
const lines = source.split("\n");
const sumsStart = lines.findIndex((line) => line.includes("function getSubtotal()"));
const paidAt = lines.findIndex((line) => line.includes("function getPaidSubtotal()"));
let sumsEnd = -1;
for (let i = paidAt + 1; paidAt >= 0 && i < lines.length; i += 1) {
  if (lines[i].trimEnd() === "      }") { sumsEnd = i; break; }
}
const handlerStart = lines.findIndex((line) => line.includes('leadForm.addEventListener("submit"'));
let handlerEnd = -1;
for (let i = handlerStart + 1; handlerStart >= 0 && i < lines.length; i += 1) {
  if (lines[i].trimEnd() === "      });") { handlerEnd = i; break; }
}
const found = sumsStart >= 0 && paidAt > sumsStart && sumsEnd > paidAt && handlerStart >= 0 && handlerEnd > handlerStart;
check("в index.html найдены подсчёт платной суммы и обработчик отправки формы", found);

if (found && setupOk) {
  // Заглушки страницы. Заказ «уходит» через sendOrderToServer, который мы подменяем.
  const submitButton = { disabled: false };
  const serverError = { textContent: "", classList: { add() {}, remove() {} } };
  const handlers = [];
  const state = { sends: 0, buttonWhileSending: null, valid: true, result: { ok: false, message: "Не удалось отправить заказ." } };
  const sandbox = {
    cart: [],
    cartErrorMessage: { textContent: "", classList: { remove() {}, add() {} }, scrollIntoView() {} },
    leadForm: {
      reportValidity: () => state.valid,
      querySelector: () => submitButton,
      addEventListener: (type, handler) => handlers.push([type, handler]),
    },
    document: { querySelector: () => serverError },
    sendOrderToServer: () => {
      state.sends += 1;
      state.buttonWhileSending = submitButton.disabled;
      return Promise.resolve(state.result);
    },
  };
  const context = vm.createContext(sandbox);
  vm.runInContext(lines.slice(sumsStart, sumsEnd + 1).join("\n"), context);
  vm.runInContext(lines.slice(handlerStart, handlerEnd + 1).join("\n"), context);
  const submit = handlers.find(([type]) => type === "submit")?.[1];
  check("обработчик отправки зарегистрирован на форме", typeof submit === "function");

  const coffee = { id: "ethiopia-irghacheff", price: 750, quantity: 1 };
  const sample = { id: "drip-sample", price: 0, quantity: 1 };
  async function run(cart, valid = true) {
    sandbox.cart = cart;
    state.sends = 0;
    state.buttonWhileSending = null;
    state.valid = valid;
    sandbox.cartErrorMessage.textContent = "";
    serverError.textContent = "";
    submitButton.disabled = false;
    await submit({ preventDefault() {} });
  }

  if (typeof submit === "function") {
    await run([]);
    check("пустая корзина: заказ не уходит, покупатель видит подсказку", state.sends === 0 && sandbox.cartErrorMessage.textContent.includes("Добавьте хотя бы один товар"));
    await run([sample]);
    check("только бесплатный пробник: заказ не уходит, покупатель видит подсказку", state.sends === 0 && sandbox.cartErrorMessage.textContent.includes("пробник"));
    await run([coffee], false);
    check("форма не прошла проверку: заказ не уходит", state.sends === 0);
    await run([coffee]);
    check("корректный заказ уходит ровно один раз", state.sends === 1);
    check("пока заказ уходит, кнопка отправки отключена", state.buttonWhileSending === true);
    check("после ошибки сервера кнопка снова доступна, а покупатель видит сообщение", submitButton.disabled === false && serverError.textContent === state.result.message);
  }
}
// F-9: в интерфейсе у количества одной позиции есть верхняя граница, такая же, как в send.php.
if (setupOk) {
  const limitLine = lines.findIndex((line) => /const MAX_ITEM_QUANTITY\s*=/.test(line));
  const fnStart = lines.findIndex((line) => line.includes("function increaseQuantity("));
  let fnEnd = -1;
  for (let i = fnStart + 1; fnStart >= 0 && i < lines.length; i += 1) {
    if (lines[i].trimEnd() === "      }") { fnEnd = i; break; }
  }
  let behaviorOk = false;
  if (limitLine >= 0 && fnStart >= 0 && fnEnd > fnStart) {
    const message = { textContent: "", hidden: true, classList: { remove(name) { if (name === "hidden") message.hidden = false; }, add(name) { if (name === "hidden") message.hidden = true; } } };
    const limitSandbox = { cartErrorMessage: message };
    const limitContext = vm.createContext(limitSandbox);
    vm.runInContext(`${lines[limitLine]}\n${lines.slice(fnStart, fnEnd + 1).join("\n")}\nthis.increaseQuantity = increaseQuantity;`, limitContext);
    const below = { quantity: 49 };
    const atLimit = { quantity: 50 };
    const small = { quantity: 3 };
    const okBelow = limitSandbox.increaseQuantity(below) === true && below.quantity === 50 && message.hidden === true;
    const blocked = limitSandbox.increaseQuantity(atLimit) === false && atLimit.quantity === 50 && message.hidden === false && message.textContent.includes("50");
    const clears = limitSandbox.increaseQuantity(small) === true && small.quantity === 4 && message.hidden === true;
    behaviorOk = okBelow && blocked && clears;
  }
  check("количество одной позиции ограничено: есть MAX_ITEM_QUANTITY и increaseQuantity; 49 → 50 проходит, на 50 не растёт и покупатель видит сообщение", behaviorOk);

  const rawIncrements = (source.match(/\.quantity\s*\+=\s*1\b/g) ?? []).length;
  check(`прямое увеличение количества (quantity += 1) только внутри increaseQuantity: найдено ${rawIncrements}, ожидается 1`, rawIncrements === 1);

  const clientLimit = Number(source.match(/const MAX_ITEM_QUANTITY\s*=\s*(\d+)\s*;/)?.[1]);
  const serverLimits = [...new Set([...readFileSync(join(dirname(path), "send.php"), "utf8").matchAll(/\$quantity\s*>\s*(\d+)/g)].map((match) => Number(match[1])))];
  check(`граница в интерфейсе (${clientLimit || "не найдена"}) равна границе в send.php (${serverLimits.join(", ") || "не найдена"})`, clientLimit > 0 && serverLimits.length === 1 && serverLimits[0] === clientLimit);
}

// F-33: при самовывозе адрес доставки в запрос не попадает (документы обещают адрес «только если вы выбрали доставку»).
if (setupOk) {
  const sendStart = lines.findIndex((line) => line.includes("async function sendOrderToServer()"));
  let sendEnd = -1;
  for (let i = sendStart + 1; sendStart >= 0 && i < lines.length; i += 1) {
    if (lines[i].trimEnd() === "      }") { sendEnd = i; break; }
  }
  const sentBodies = [];
  const formValues = { fulfillment: "delivery" };
  const sendSandbox = {
    ORDER_MODE: "live",
    leadForm: {
      elements: {
        website: { value: "" },
        name: { value: "Тест" },
        get fulfillment() { return { value: formValues.fulfillment }; },
        payment: { value: "on-receipt" },
        "messenger-confirmation": { checked: true },
        "personal-data-consent": { checked: true },
      },
    },
    phoneInput: { value: "+7 (900) 111-22-33" },
    addressInput: { value: "  г. Москва, ул. Тестовая, 1  " },
    promoCodeActive: false,
    cart: [{ id: "ethiopia-irghacheff", quantity: 1, grind: "В зёрнах" }],
    document: { querySelector: () => ({ value: "" }) },
    fetch: async (url, init) => { sentBodies.push(JSON.parse(init.body)); return { ok: true, json: async () => ({ ok: true }) }; },
  };
  let sendFn = null;
  if (sendStart >= 0 && sendEnd > sendStart) {
    const sendContext = vm.createContext(sendSandbox);
    vm.runInContext(`${lines.slice(sendStart, sendEnd + 1).join("\n")}\nthis.sendOrderToServer = sendOrderToServer;`, sendContext);
    sendFn = sendSandbox.sendOrderToServer;
  }
  if (typeof sendFn === "function") {
    formValues.fulfillment = "pickup";
    await sendFn();
    formValues.fulfillment = "delivery";
    await sendFn();
  }
  check("самовывоз: адрес доставки в запрос не попадает", sentBodies[0]?.fulfillment === "pickup" && sentBodies[0]?.address === "");
  check("доставка: адрес уходит в запрос, без лишних пробелов", sentBodies[1]?.fulfillment === "delivery" && sentBodies[1]?.address === "г. Москва, ул. Тестовая, 1");
}

// F-31: «Ближайшая обжарка» (обжарка по вторникам и пятницам, заказы после 10:00 уже не успевают): день и дата верны всю неделю.
if (setupOk) {
  const roastStart = lines.findIndex((line) => line.includes("function updateNextRoastDate()"));
  let roastEnd = -1;
  for (let i = roastStart + 1; roastStart >= 0 && i < lines.length; i += 1) {
    if (lines[i].trimEnd() === "      }") { roastEnd = i; break; }
  }
  const roastCases = [
    ["понедельник 12:00", "2026-12-21T12:00:00", "вторник, 22 декабря"],
    ["вторник 09:59", "2026-12-22T09:59:00", "вторник, 22 декабря"],
    ["вторник 10:00", "2026-12-22T10:00:00", "пятница, 25 декабря"],
    ["вторник 11:00", "2026-12-22T11:00:00", "пятница, 25 декабря"],
    ["среда 12:00", "2026-12-23T12:00:00", "пятница, 25 декабря"],
    ["пятница 09:59", "2026-12-25T09:59:00", "пятница, 25 декабря"],
    ["пятница 11:00", "2026-12-25T11:00:00", "вторник, 29 декабря"],
    ["суббота 12:00", "2026-12-26T12:00:00", "вторник, 29 декабря"],
    ["воскресенье 23:00", "2026-12-27T23:00:00", "вторник, 29 декабря"],
  ];
  const roastProblems = [];
  if (roastStart < 0 || roastEnd <= roastStart) {
    roastProblems.push("функция updateNextRoastDate не найдена");
  } else {
    const roastFunction = lines.slice(roastStart, roastEnd + 1).join("\n");
    for (const [label, iso, expected] of roastCases) {
      const fixedTime = new Date(iso).getTime();
      class FakeDate extends Date {
        constructor(...args) { if (args.length === 0) super(fixedTime); else super(...args); }
      }
      const element = { textContent: "" };
      const roastContext = vm.createContext({ Date: FakeDate, Intl, document: { querySelector: () => element } });
      vm.runInContext(`${roastFunction}\nupdateNextRoastDate();`, roastContext);
      const expectedText = `Ближайшая обжарка: ${expected}`;
      if (element.textContent !== expectedText) roastProblems.push(`${label}: показано «${element.textContent}», ожидали «${expectedText}»`);
    }
  }
  check(`ближайшая обжарка верна в любой день недели и до и после 10:00 (${roastCases.length} случаев)`, roastProblems.length === 0);
  roastProblems.forEach((problem) => console.log("  " + problem));
}

// F-38: без скрипта форма не должна отправляться (иначе имя, телефон и адрес попадут в адресную строку).
if (setupOk) {
  let html = readPage(path).html;
  if (breakName === "html-enabled") {
    const off = 'type="submit" disabled>';
    if (html.split(off).length !== 2) check('есть что ломать для "html-enabled"', false);
    else html = html.replace(off, 'type="submit">');
  }
  const submitTags = [...html.matchAll(/<button\b(?:[^>"]|"[^"]*")*>/g)].map((match) => match[0]).filter((tag) => tag.includes('type="submit"'));
  check("кнопка отправки в разметке выключена: без скрипта форма не уходит", submitTags.length === 1 && /\sdisabled[\s>=]/.test(submitTags[0].replace(/"[^"]*"/g, '""')));
  const codeLines = source.split("\n").map((line) => line.trim()).filter((line) => line !== "" && !line.startsWith("//"));
  check("скрипт включает кнопку отправки своей последней командой", codeLines.at(-1) === `leadForm.querySelector("[type='submit']").disabled = false;`);
}

process.exitCode = failed === 0 ? 0 : 1;
