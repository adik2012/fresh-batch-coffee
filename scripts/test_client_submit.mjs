import { readFileSync } from "node:fs";
import vm from "node:vm";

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
};

let failed = 0;
function check(name, ok) {
  console.log(ok ? `ОК: ${name}` : `ПРОВАЛ: ${name}`);
  if (!ok) failed += 1;
}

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
process.exitCode = failed === 0 ? 0 : 1;
