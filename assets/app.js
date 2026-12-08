      const ORDER_MODE = "demo"; // "demo": данные никуда не уходят; "live": только на боевом PHP-хостинге

      if (ORDER_MODE === "live") {
        document.querySelectorAll("[data-demo-only]").forEach((element) => element.remove());
      } else {
        document.querySelectorAll("[data-telegram-order], [data-telegram-share], [data-whatsapp-order]").forEach((element) => element.remove());
        document.getElementById("messenger-transfer-title").textContent = "Демо: отправка в мессенджеры отключена";
      }

      function updateNextRoastDate() {
        const now = new Date();
        const roastDays = [2, 5];
        let nextRoast = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        let daysUntilRoast = Math.min(...roastDays.map((day) => (day - now.getDay() + 7) % 7));
        if (daysUntilRoast === 0 && now.getHours() >= 10) {
          daysUntilRoast = 7;
        }
        nextRoast.setDate(nextRoast.getDate() + daysUntilRoast);
        const dateText = new Intl.DateTimeFormat("ru-RU", {
          weekday: "long",
          day: "numeric",
          month: "long"
        }).format(nextRoast);
        document.querySelector("[data-next-roast]").textContent = `Ближайшая обжарка: ${dateText}`;
      }

      updateNextRoastDate();

      const whySection = document.querySelector("#why");
      const whyCounters = Array.from(whySection.querySelectorAll("[data-counter-target]"));
      const reducedMotionPreference = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

      function setCounterValue(counter, value) {
        counter.textContent = `${value}${counter.dataset.counterSuffix}`;
      }

      function showFinalCounterValues() {
        whyCounters.forEach((counter) => {
          setCounterValue(counter, counter.dataset.counterTarget);
        });
      }

      function animateCounter(counter) {
        const target = Number(counter.dataset.counterTarget);
        const duration = 900;
        const startTime = performance.now();

        function updateCounter(currentTime) {
          const progress = Math.min((currentTime - startTime) / duration, 1);
          const easedProgress = 1 - Math.pow(1 - progress, 3);
          setCounterValue(counter, Math.round(target * easedProgress));

          if (progress < 1) {
            window.requestAnimationFrame(updateCounter);
          }
        }

        window.requestAnimationFrame(updateCounter);
      }

      if (reducedMotionPreference || !("IntersectionObserver" in window)) {
        showFinalCounterValues();
      } else {
        whyCounters.forEach((counter) => {
          setCounterValue(counter, 0);
        });

        const counterObserver = new IntersectionObserver((entries, observer) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            whyCounters.forEach(animateCounter);
            observer.disconnect();
          }
        }, { threshold: 0.2 });

        counterObserver.observe(whySection);
      }

      const leadForm = document.querySelector("#lead-form");
      const phoneInput = document.querySelector("#phone-input");
      const addressInput = leadForm.elements.address;
      const addressField = document.querySelector("[data-address-field]");
      const thankYouPanel = document.querySelector("#thank-you");
      const cartItemsElement = document.querySelector("[data-cart-items]");
      const cartEmptyMessage = document.querySelector("[data-cart-empty]");
      const cartErrorMessage = document.querySelector("[data-cart-error]");
      const shippingProgress = document.querySelector("[data-shipping-progress]");
      const shippingBar = document.querySelector("[data-shipping-bar]");
      const shippingMessage = document.querySelector("[data-shipping-message]");
      const shippingPanel = document.querySelector("[data-shipping-panel]");
      const upsells = document.querySelector("[data-upsells]");
      const fulfillmentInputs = Array.from(leadForm.querySelectorAll("[data-fulfillment]"));
      const paymentInputs = Array.from(leadForm.querySelectorAll("[data-payment]"));
      const cart = [];
      let phoneDigits = "";
      let promoCodeActive = false;
      let reapplyPromoForNextOrder = false;
      let orderReceiptMessage = "";
      let orderSiteUrl = "";
      let currentOrderNumber = "";
      let selectedTaste = "";
      let selectedBrew = "";
      let recommendedProduct = null;

      function formatPrice(amount) {
        return `${amount.toLocaleString("ru-RU")} ₽`;
      }

      function getSubtotal() {
        return cart.reduce((total, item) => total + item.price * item.quantity, 0);
      }

      function getPaidSubtotal() {
        return cart.reduce((total, item) => total + (item.price > 0 ? item.price * item.quantity : 0), 0);
      }

      function getItemCount() {
        return cart.reduce((count, item) => count + item.quantity, 0);
      }

      function getOrderTotals() {
        const subtotal = getSubtotal();
        const isPickup = leadForm.elements.fulfillment.value === "pickup";
        const pickupDiscount = isPickup ? Math.round(subtotal * 0.1) : 0;
        const discountedSubtotal = subtotal - pickupDiscount;
        const promoDiscount = promoCodeActive ? Math.round(discountedSubtotal * 0.15) : 0;
        return {
          subtotal,
          paidSubtotal: getPaidSubtotal(),
          pickupDiscount,
          promoDiscount,
          total: discountedSubtotal - promoDiscount,
          isPickup
        };
      }

      function updateCartButtonLabels(itemCount, subtotal) {
        document.querySelectorAll("[data-cart-count]").forEach((count) => {
          count.textContent = String(itemCount);
        });
        document.querySelectorAll("[data-cart-total]").forEach((total) => {
          total.textContent = formatPrice(subtotal);
        });
        document.querySelectorAll("[data-cart-trigger]").forEach((button) => {
          button.setAttribute("aria-label", `Корзина: ${itemCount} товаров, ${formatPrice(subtotal)}`);
        });
      }

      function renderCart() {
        const subtotal = getSubtotal();
        const itemCount = getItemCount();
        const totals = getOrderTotals();
        const finalTwoDigits = itemCount % 100;
        const finalDigit = itemCount % 10;
        const itemWord = finalTwoDigits >= 11 && finalTwoDigits <= 14
          ? "товаров"
          : finalDigit === 1
            ? "товар"
            : finalDigit >= 2 && finalDigit <= 4
              ? "товара"
              : "товаров";
        cartItemsElement.replaceChildren();
        cartEmptyMessage.classList.toggle("hidden", cart.length > 0);
        document.querySelector("[data-order-count]").textContent = `${itemCount} ${itemWord}`;
        updateCartButtonLabels(itemCount, subtotal);

        cart.forEach((item) => {
          const row = document.createElement("li");
          row.className = "flex items-center justify-between gap-3 rounded-xl border border-espresso/10 bg-white p-3";

          const detail = document.createElement("div");
          detail.className = "min-w-0 flex-1";
          const title = document.createElement("p");
          title.className = "text-sm font-bold leading-snug";
          title.textContent = item.name;
          detail.append(title);

          if (item.grind) {
            const grind = document.createElement("p");
            grind.className = "mt-1 text-xs text-espresso/55";
            grind.textContent = item.grind;
            detail.append(grind);
          }

          const amount = document.createElement("p");
          amount.className = "mt-1 text-xs font-semibold text-terracotta";
          amount.textContent = formatPrice(item.price * item.quantity);
          detail.append(amount);

          const controls = document.createElement("div");
          controls.className = "flex shrink-0 items-center gap-2";
          const quantityControls = document.createElement("div");
          quantityControls.className = "flex items-center gap-1";

          const itemControls = item.id === "drip-sample"
            ? [[String(item.quantity), "quantity", `Количество: ${item.quantity}`]]
            : [["−", "decrease", "Уменьшить количество"], [String(item.quantity), "quantity", `Количество: ${item.quantity}`], ["+", "increase", "Увеличить количество"]];
          itemControls.forEach(([label, action, accessibleName]) => {
            const control = document.createElement("button");
            control.className = action === "quantity"
              ? "min-w-7 text-center text-xs font-bold"
              : "inline-flex h-8 w-8 items-center justify-center rounded-lg border border-espresso/10 text-base font-bold transition-all duration-300 ease-out hover:border-terracotta hover:text-terracotta";
            control.type = "button";
            control.textContent = label;
            control.setAttribute("aria-label", accessibleName);
            if (action !== "quantity") {
              control.dataset.cartAction = action;
              control.dataset.cartKey = item.key;
            } else {
              control.disabled = true;
              control.setAttribute("aria-live", "polite");
            }
            quantityControls.append(control);
          });

          const remove = document.createElement("button");
          remove.className = "inline-flex h-8 w-8 items-center justify-center rounded-lg border border-espresso/10 text-lg font-semibold text-espresso/50 transition-all duration-300 ease-out hover:border-terracotta hover:text-terracotta";
          remove.type = "button";
          remove.textContent = "×";
          remove.dataset.cartAction = "remove";
          remove.dataset.cartKey = item.key;
          remove.setAttribute("aria-label", `Удалить ${item.name} из заказа`);
          controls.append(quantityControls, remove);
          row.append(detail, controls);
          cartItemsElement.append(row);
        });

        document.querySelector("[data-subtotal]").textContent = formatPrice(totals.subtotal);
        document.querySelector("[data-order-total]").textContent = formatPrice(totals.total);
        document.querySelector("[data-pickup-row]").classList.toggle("hidden", !totals.isPickup);
        document.querySelector("[data-pickup-row]").classList.toggle("flex", totals.isPickup);
        document.querySelector("[data-pickup-amount]").textContent = `−${formatPrice(totals.pickupDiscount)}`;
        document.querySelector("[data-promo-discount-row]").classList.toggle("hidden", !promoCodeActive);
        document.querySelector("[data-promo-discount-row]").classList.toggle("flex", promoCodeActive);
        document.querySelector("[data-promo-discount-amount]").textContent = `−${formatPrice(totals.promoDiscount)}`;
        document.querySelector("[data-submit-label]").textContent = leadForm.elements.payment.value === "sbp"
          ? `Перейти к оплате по СБП (${formatPrice(totals.total)})`
          : `Оформить заказ (${formatPrice(totals.total)})`;

        const shippingReady = subtotal >= 2000;
        const remaining = Math.max(2000 - subtotal, 0);
        shippingProgress.setAttribute("aria-valuenow", String(Math.min(subtotal, 2000)));
        shippingBar.style.width = `${Math.min(subtotal / 2000 * 100, 100)}%`;
        shippingBar.classList.toggle("bg-green", shippingReady);
        shippingBar.classList.toggle("bg-terracotta", !shippingReady);
        shippingMessage.textContent = shippingReady
          ? "🎉 Бесплатная доставка за 2 часа и помол в подарок активированы!"
          : `До бесплатной доставки за 2 часа осталось ${formatPrice(remaining)}`;
        shippingMessage.classList.toggle("text-green", shippingReady);
        shippingMessage.classList.toggle("text-espresso", !shippingReady);
        shippingPanel.classList.toggle("border-green/30", shippingReady);
        shippingPanel.classList.toggle("border-espresso/10", !shippingReady);
        upsells.classList.toggle("hidden", shippingReady);
      }

      function addToCart(product) {
        const key = `${product.id}|${product.grind || ""}`;
        const existingItem = cart.find((item) => item.key === key);
        if (existingItem) {
          if (product.id === "drip-sample") {
            return;
          }
          existingItem.quantity += 1;
        } else {
          cart.push({ ...product, key, quantity: 1 });
        }
        cartErrorMessage.classList.add("hidden");
        renderCart();
      }

      function applyPromoCode() {
        const promoInput = document.querySelector("#checkout-promo");
        const promoStatus = document.querySelector("[data-promo-status]");
        if (promoInput.value.trim().toUpperCase() !== "DRIPO15") {
          promoCodeActive = false;
          promoStatus.className = "mt-2 min-h-5 text-xs font-semibold text-terracotta";
          promoStatus.textContent = "Промокод не найден. Проверьте написание.";
          renderCart();
          return false;
        }

        promoInput.value = "DRIPO15";
        promoCodeActive = true;
        promoStatus.className = "mt-2 min-h-5 text-xs font-semibold text-green";
        promoStatus.textContent = "Промокод DRIPO15 применён: скидка 15%.";
        renderCart();
        return true;
      }

      function scrollToOrder() {
        document.querySelector("#form").scrollIntoView({ behavior: "smooth", block: "start" });
      }

      function productFromButton(button) {
        const grindSelector = button.closest("article").querySelector("[data-grind]");
        return {
          id: button.dataset.productId,
          name: button.dataset.name,
          price: Number(button.dataset.price),
          grind: grindSelector ? grindSelector.value : ""
        };
      }

      document.querySelectorAll("[data-order-product]").forEach((button) => {
        button.addEventListener("click", () => {
          addToCart(productFromButton(button));
          scrollToOrder();
        });
      });

      document.querySelectorAll("[data-upsell]").forEach((button) => {
        button.addEventListener("click", () => {
          addToCart({
            id: button.dataset.productId,
            name: button.dataset.name,
            price: Number(button.dataset.price),
            grind: ""
          });
        });
      });

      document.querySelectorAll("[data-cart-trigger]").forEach((button) => {
        button.addEventListener("click", scrollToOrder);
      });

      document.querySelector("[data-apply-promo-on-click]").addEventListener("click", () => {
        document.querySelector("#checkout-promo").value = "DRIPO15";
        applyPromoCode();
      });

      cartItemsElement.addEventListener("click", (event) => {
        const actionButton = event.target.closest("[data-cart-action]");
        if (!actionButton) {
          return;
        }
        const index = cart.findIndex((item) => item.key === actionButton.dataset.cartKey);
        if (index < 0) {
          return;
        }
        if (actionButton.dataset.cartAction === "increase") {
          if (cart[index].id !== "drip-sample") {
            cart[index].quantity += 1;
          }
        } else if (actionButton.dataset.cartAction === "decrease") {
          cart[index].quantity -= 1;
          if (cart[index].quantity === 0) {
            cart.splice(index, 1);
          }
        } else {
          cart.splice(index, 1);
        }
        renderCart();
      });

      const quizProgress = document.querySelector("[data-quiz-progress]");
      const quizStepTitle = document.querySelector("[data-quiz-step-title]");
      const brewStep = document.querySelector("[data-brew-step]");
      const recommendationPanel = document.querySelector("[data-recommendation]");
      const recommendationCopy = document.querySelector("[data-recommendation-copy]");
      const recommendationButton = document.querySelector("[data-add-recommendation]");
      const quizMethodInput = document.querySelector("[data-quiz-method]");
      const coffees = {
        chocolate: { id: "brazil-serrado", name: "Бразилия Серрадо", price: 590 },
        berries: { id: "ethiopia-irghacheff", name: "Эфиопия Иргачефф", price: 750 },
        variety: { id: "starter-set", name: "Стартовый набор «Три страны»", price: 1190 }
      };
      const grindByBrew = {
        espresso: "Под эспрессо",
        filter: "Под фильтр",
        turka: "Под турку",
        cup: ""
      };
      const brewLabels = {
        espresso: "кофемашине",
        filter: "фильтру",
        turka: "турке",
        cup: "чашке"
      };

      document.querySelectorAll("[data-taste]").forEach((button) => {
        button.addEventListener("click", () => {
          selectedTaste = button.dataset.taste;
          selectedBrew = "";
          recommendedProduct = null;
          quizMethodInput.value = "";
          document.querySelectorAll("[data-taste]").forEach((answer) => {
            answer.classList.toggle("border-gold", answer === button);
            answer.classList.toggle("bg-cream/10", answer === button);
            answer.setAttribute("aria-pressed", String(answer === button));
          });
          document.querySelectorAll("[data-brew]").forEach((answer) => {
            answer.classList.remove("border-gold", "bg-cream/10");
            answer.setAttribute("aria-pressed", "false");
          });
          recommendationPanel.classList.add("hidden");
          brewStep.classList.remove("hidden");
          quizStepTitle.textContent = "Вопрос 2 из 2 · способ приготовления";
          quizProgress.style.width = "50%";
        });
      });

      document.querySelectorAll("[data-brew]").forEach((button) => {
        button.addEventListener("click", () => {
          selectedBrew = button.dataset.brew;
          document.querySelectorAll("[data-brew]").forEach((answer) => {
            answer.classList.toggle("border-gold", answer === button);
            answer.classList.toggle("bg-cream/10", answer === button);
            answer.setAttribute("aria-pressed", String(answer === button));
          });
          const product = selectedBrew === "cup"
            ? { id: "drip-set", name: "Дрип-сет «Неделя без кофейни»", price: 850, grind: "" }
            : { ...coffees[selectedTaste], grind: grindByBrew[selectedBrew] };
          recommendedProduct = product;
          quizMethodInput.value = button.textContent.trim();
          const grindText = product.grind ? ` (помол ${product.grind.toLowerCase()})` : "";
          recommendationCopy.textContent = `Ваш идеальный матч: ${product.name}${grindText} + пробник дрипа 0 ₽. Подойдёт для приготовления в ${brewLabels[selectedBrew]}.`;
          recommendationPanel.classList.remove("hidden");
          quizStepTitle.textContent = "Ваша рекомендация";
          quizProgress.style.width = "100%";
        });
      });

      recommendationButton.addEventListener("click", () => {
        if (!recommendedProduct) {
          return;
        }
        addToCart(recommendedProduct);
        addToCart({ id: "drip-sample", name: "Пробник дрипа", price: 0, grind: "" });
        document.querySelector("#checkout-promo").value = "DRIPO15";
        applyPromoCode();
        scrollToOrder();
      });

      function updateAddressField() {
        const isPickup = leadForm.elements.fulfillment.value === "pickup";
        addressInput.required = !isPickup;
        addressInput.disabled = isPickup;
        addressField.setAttribute("aria-hidden", String(isPickup));
        addressField.classList.toggle("max-h-0", isPickup);
        addressField.classList.toggle("max-h-24", !isPickup);
        addressField.classList.toggle("opacity-0", isPickup);
        addressField.classList.toggle("opacity-100", !isPickup);
        addressField.classList.toggle("pointer-events-none", isPickup);
      }

      fulfillmentInputs.forEach((input) => {
        input.addEventListener("change", () => {
          fulfillmentInputs.forEach((radio) => {
            const label = radio.closest("label");
            label.classList.toggle("border-terracotta", radio.checked);
            label.classList.toggle("bg-terracotta/5", radio.checked);
            label.classList.toggle("border-espresso/15", !radio.checked);
            label.classList.toggle("bg-white", !radio.checked);
          });
          updateAddressField();
          renderCart();
        });
      });

      paymentInputs.forEach((input) => {
        input.addEventListener("change", () => {
          paymentInputs.forEach((radio) => {
            const label = radio.closest("label");
            label.classList.toggle("border-terracotta", radio.checked);
            label.classList.toggle("bg-terracotta/5", radio.checked);
            label.classList.toggle("border-espresso/15", !radio.checked);
            label.classList.toggle("bg-white", !radio.checked);
          });
          renderCart();
        });
      });

      document.querySelector("[data-apply-promo]").addEventListener("click", applyPromoCode);
      document.querySelector("[data-promo-chip]").addEventListener("click", () => {
        document.querySelector("#checkout-promo").value = "DRIPO15";
        applyPromoCode();
      });
      document.querySelector("#checkout-promo").addEventListener("input", () => {
        if (promoCodeActive) {
          promoCodeActive = false;
          document.querySelector("[data-promo-status]").textContent = "";
          renderCart();
        }
      });

      renderCart();

      function normalizePhoneDigits(value, includesCountryCode = false) {
        let digits = value.replace(/\D/g, "");

        if (includesCountryCode && digits.startsWith("7")) {
          digits = digits.slice(1);
        }

        if (digits.length > 10 && (digits.startsWith("7") || digits.startsWith("8"))) {
          digits = digits.slice(1);
        }

        return digits.slice(0, 10);
      }

      function formatPhoneNumber(digits) {
        if (!digits) {
          return "";
        }

        let formatted = `+7 (${digits.slice(0, 3)}`;
        if (digits.length >= 3) {
          formatted += ")";
        }
        if (digits.length > 3) {
          formatted += ` ${digits.slice(3, 6)}`;
        }
        if (digits.length >= 6) {
          formatted += `-${digits.slice(6, 8)}`;
        }
        if (digits.length >= 8) {
          formatted += `-${digits.slice(8, 10)}`;
        }

        return formatted;
      }

      function getPhoneDigitOffset(position) {
        const digitsBeforeCursor = phoneInput.value.slice(0, position).replace(/\D/g, "").length;
        const hasCountryPrefix = phoneInput.value.startsWith("+7");
        return Math.max(0, digitsBeforeCursor - (hasCountryPrefix ? 1 : 0));
      }

      function getFormattedCaretPosition(digitOffset) {
        if (digitOffset <= 0) {
          return phoneDigits.length > 0 ? 4 : 0;
        }

        let digitsSeen = 0;
        for (let index = 0; index < phoneInput.value.length; index += 1) {
          if (/\d/.test(phoneInput.value[index]) && ++digitsSeen === digitOffset + 1) {
            return index + 1;
          }
        }

        return phoneInput.value.length;
      }

      function updatePhoneInput(caretPosition = phoneDigits.length) {
        phoneInput.value = formatPhoneNumber(phoneDigits);
        phoneInput.setCustomValidity(
          phoneDigits.length === 10 || phoneDigits.length === 0
            ? ""
            : "Введите телефон полностью: +7 (XXX) XXX-XX-XX."
        );
        const formattedCaretPosition = getFormattedCaretPosition(caretPosition);
        phoneInput.setSelectionRange(formattedCaretPosition, formattedCaretPosition);
      }

      phoneInput.addEventListener("input", () => {
        const rawValue = phoneInput.value;
        const caretPosition = getPhoneDigitOffset(phoneInput.selectionStart);
        const hasCountryPrefix = /^\s*\+7/.test(rawValue);
        phoneDigits = normalizePhoneDigits(rawValue, hasCountryPrefix);
        updatePhoneInput(caretPosition);
      });

      function refreshReceiptMessage(isSbpPaid = false) {
        const totals = getOrderTotals();
        const fulfillment = totals.isPickup ? "Самовывоз" : "Доставка";
        const pickupAddress = "г. Москва, ул. Покровка, 24, стр. 2";
        const fulfillmentAddress = totals.isPickup ? pickupAddress : addressInput.value.trim();
        const payment = isSbpPaid
          ? "Оплачено по СБП"
          : leadForm.elements.payment.value === "sbp"
            ? "СБП онлайн"
            : "При получении";
        const wish = leadForm.elements["messenger-confirmation"].checked
          ? "Не звонить, написать в мессенджер"
          : "Позвонить";
        const messageItems = cart.map((item) => {
          const grind = item.grind ? `, помол ${item.grind}` : "";
          return `— ${item.name}${grind}, ${item.quantity} шт., ${formatPrice(item.price * item.quantity)}`;
        });
        orderReceiptMessage = [
          `☕ Заказ #${currentOrderNumber} в кофейне Свежая Партия`,
          `👤 Клиент: ${leadForm.elements.name.value}, ${phoneInput.value}`,
          "🛒 Состав заказа:",
          ...messageItems,
          `🚚 ${totals.isPickup ? "Адрес кофейни" : "Адрес доставки"}: ${fulfillmentAddress}`,
          `💳 Оплата: ${payment}`,
          `💰 Итого к оплате: ${formatPrice(totals.total)}`,
          `💬 Пожелание: ${wish}`
        ].join("\n");
        const encodedMessage = encodeURIComponent(orderReceiptMessage);
        orderSiteUrl = window.location.protocol === "file:"
          ? "https://freshbatch.coffee"
          : `${window.location.origin}${window.location.pathname}`;
        document.querySelector("[data-message-preview]").textContent = orderReceiptMessage;
        if (ORDER_MODE === "live") {
          document.querySelector("[data-telegram-order]").href = `https://t.me/freshbatch_coffee?text=${encodedMessage}`;
          document.querySelector("[data-telegram-share]").href = `https://t.me/share/url?url=${encodeURIComponent(orderSiteUrl)}&text=${encodedMessage}`;
          document.querySelector("[data-whatsapp-order]").href = `https://wa.me/74950000000?text=${encodedMessage}`;
        }
      }

      async function sendOrderToServer() {
        if (ORDER_MODE !== "live") {
          return { ok: true, demo: true };
        }

        const order = {
          website: leadForm.elements.website.value,
          name: leadForm.elements.name.value,
          phone: phoneInput.value,
          fulfillment: leadForm.elements.fulfillment.value,
          address: addressInput.value.trim(),
          payment: leadForm.elements.payment.value,
          messenger_confirmation: leadForm.elements["messenger-confirmation"].checked,
          personal_data_consent: leadForm.elements["personal-data-consent"].checked,
          promo_code: promoCodeActive ? document.querySelector("#checkout-promo").value : "",
          items: cart.map((item) => ({
            id: item.id,
            quantity: item.quantity,
            grind: item.grind || ""
          }))
        };

        let response;
        try {
          response = await fetch("./send.php", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(order)
          });
        } catch (error) {
          return { ok: false, message: "Не удалось связаться с сервером. Проверьте подключение и попробуйте ещё раз." };
        }

        if (!response.ok) {
          return { ok: false, message: "Не удалось отправить заказ. Попробуйте ещё раз или свяжитесь с нами." };
        }

        try {
          const result = await response.json();
          return result.ok === true
            ? { ok: true, demo: false }
            : { ok: false, message: "Сервер не подтвердил отправку заказа. Попробуйте ещё раз." };
        } catch (error) {
          return { ok: false, message: "Сервер вернул некорректный ответ. Попробуйте ещё раз." };
        }
      }

      leadForm.addEventListener("submit", async (event) => {
        event.preventDefault();

        const paidSubtotal = getPaidSubtotal();
        if (paidSubtotal <= 0) {
          cartErrorMessage.textContent = cart.length > 0
            ? "Добавьте хотя бы один основной товар к бесплатному пробнику"
            : "Добавьте хотя бы один товар, чтобы оформить заказ.";
          cartErrorMessage.classList.remove("hidden");
          cartErrorMessage.scrollIntoView({ behavior: "smooth", block: "center" });
          return;
        }

        if (!leadForm.reportValidity()) {
          return;
        }

        const serverError = document.querySelector("[data-server-error]");
        const submitButton = leadForm.querySelector("[type='submit']");
        serverError.classList.add("hidden");
        submitButton.disabled = true;
        const submission = await sendOrderToServer();
        submitButton.disabled = false;
        if (!submission.ok) {
          serverError.textContent = submission.message;
          serverError.classList.remove("hidden");
          return;
        }

        const totals = getOrderTotals();
        currentOrderNumber = String(Date.now()).slice(-6);
        refreshReceiptMessage();
        document.querySelector("[data-receipt-copy-status]").textContent = "";

        const receipt = document.querySelector("[data-receipt]");
        const receiptTitle = document.createElement("p");
        receiptTitle.className = "font-heading text-base font-bold";
        receiptTitle.textContent = `${submission.demo ? "Демо-заказ" : "Заказ"} #${currentOrderNumber} для ${leadForm.elements.name.value}`;
        const receiptItems = document.createElement("ul");
        receiptItems.className = "mt-3 space-y-2 border-b border-espresso/10 pb-3 text-sm";
        cart.forEach((item) => {
          const line = document.createElement("li");
          line.className = "flex justify-between gap-3";
          const description = document.createElement("span");
          description.textContent = `${item.quantity} × ${item.name}${item.grind ? ` · ${item.grind}` : ""}`;
          const amount = document.createElement("span");
          amount.className = "shrink-0 font-semibold";
          amount.textContent = formatPrice(item.price * item.quantity);
          line.append(description, amount);
          receiptItems.append(line);
        });

        const receiptTotals = document.createElement("div");
        receiptTotals.className = "mt-3 space-y-2 text-sm";
        const fulfillmentAddressLine = document.createElement("p");
        fulfillmentAddressLine.className = "leading-relaxed text-espresso/70";
        fulfillmentAddressLine.textContent = totals.isPickup
          ? "Самовывоз: г. Москва, ул. Покровка, 24, стр. 2"
          : `Адрес доставки: ${addressInput.value.trim()}`;
        receiptTotals.append(fulfillmentAddressLine);
        const subtotalLine = document.createElement("p");
        subtotalLine.className = "flex justify-between gap-3 text-espresso/65";
        subtotalLine.textContent = `Товары: ${formatPrice(totals.subtotal)}`;
        receiptTotals.append(subtotalLine);

        if (totals.pickupDiscount > 0) {
          const pickupLine = document.createElement("p");
          pickupLine.className = "flex justify-between gap-3 text-green";
          pickupLine.textContent = `Самовывоз (−10%): −${formatPrice(totals.pickupDiscount)}`;
          receiptTotals.append(pickupLine);
        }
        if (totals.promoDiscount > 0) {
          const promoLine = document.createElement("p");
          promoLine.className = "flex justify-between gap-3 text-green";
          promoLine.textContent = `Скидка по промокоду DRIPO15 (−15%): −${formatPrice(totals.promoDiscount)}`;
          receiptTotals.append(promoLine);
        }

        const totalLine = document.createElement("p");
        totalLine.className = "flex justify-between gap-3 border-t border-espresso/10 pt-3 font-bold";
        totalLine.textContent = `Итого: ${formatPrice(totals.total)}`;
        receiptTotals.append(totalLine);
        receipt.replaceChildren(receiptTitle, receiptItems, receiptTotals);

        const confirmationMessage = document.querySelector("[data-confirmation-message]");
        confirmationMessage.textContent = leadForm.elements.payment.value === "sbp"
          ? "Заказ собран. Сначала подтвердите демо-оплату по СБП, затем отправьте чек бариста через Telegram или WhatsApp."
          : "Заказ собран. Отправьте чек бариста через Telegram или WhatsApp.";
        if (submission.demo) {
          confirmationMessage.textContent = "Это демонстрация: заказ никуда не отправлен.";
        }
        const sbpDemo = document.querySelector("[data-sbp-demo]");
        const simulatePaymentButton = document.querySelector("[data-simulate-sbp-payment]");
        const paymentStatus = document.querySelector("[data-payment-status]");
        const isSbpPayment = leadForm.elements.payment.value === "sbp";
        sbpDemo.hidden = !isSbpPayment;
        paymentStatus.textContent = isSbpPayment
          ? `⏳ Ожидает оплаты по СБП (${formatPrice(totals.total)})`
          : "Статус: оплата при получении";
        paymentStatus.className = isSbpPayment
          ? "mt-3 rounded-lg bg-gold/20 px-3 py-2 text-sm font-bold text-espresso"
          : "mt-3 rounded-lg bg-espresso/5 px-3 py-2 text-sm font-bold text-espresso";
        simulatePaymentButton.disabled = !isSbpPayment;
        simulatePaymentButton.classList.toggle("opacity-50", !isSbpPayment);
        simulatePaymentButton.textContent = "Подтвердить оплату по СБП (Демо)";

        leadForm.classList.add("pointer-events-none", "opacity-0");
        window.setTimeout(() => {
          leadForm.classList.add("hidden");
          leadForm.classList.remove("pointer-events-none", "opacity-0");
          thankYouPanel.classList.add("opacity-0");
          thankYouPanel.classList.remove("hidden");
          window.requestAnimationFrame(() => {
            thankYouPanel.classList.remove("opacity-0");
            thankYouPanel.focus();
          });
        }, 300);
      });

      document.querySelector("[data-simulate-sbp-payment]").addEventListener("click", (event) => {
        const button = event.currentTarget;
        if (leadForm.elements.payment.value !== "sbp") {
          return;
        }
        const paymentStatus = document.querySelector("[data-payment-status]");
        paymentStatus.textContent = "✅ Оплачено (Демо-режим)! Заказ передан обжарщику";
        paymentStatus.className = "mt-3 rounded-lg bg-green/15 px-3 py-2 text-sm font-bold text-green";
        refreshReceiptMessage(true);
        button.textContent = "Оплата подтверждена (демо)";
        button.disabled = true;
        button.classList.add("opacity-60", "cursor-not-allowed");
      });

      document.querySelector("[data-copy-receipt]").addEventListener("click", async () => {
        const copyStatus = document.querySelector("[data-receipt-copy-status]");
        const receiptText = document.querySelector("[data-message-preview]").textContent;

        try {
          await navigator.clipboard.writeText(receiptText);
          copyStatus.textContent = "Текст чека скопирован.";
        } catch (error) {
          const temporaryInput = document.createElement("textarea");
          temporaryInput.value = receiptText;
          temporaryInput.setAttribute("readonly", "");
          temporaryInput.style.position = "fixed";
          temporaryInput.style.opacity = "0";
          document.body.append(temporaryInput);
          temporaryInput.select();

          try {
            if (!document.execCommand("copy")) {
              throw new Error("Команда копирования недоступна.");
            }
            copyStatus.textContent = "Текст чека скопирован.";
          } catch (fallbackError) {
            copyStatus.textContent = "Не удалось скопировать. Выделите и скопируйте текст из предпросмотра.";
          } finally {
            temporaryInput.remove();
          }
        }
      });

      document.querySelector("#copy-promo").addEventListener("click", async () => {
        const copyStatus = document.querySelector("#copy-status");
        const promoCode = document.querySelector("#promo-code").textContent;

        try {
          await navigator.clipboard.writeText(promoCode);
          copyStatus.textContent = "Промокод скопирован.";
        } catch (error) {
          const temporaryInput = document.createElement("textarea");
          temporaryInput.value = promoCode;
          temporaryInput.setAttribute("readonly", "");
          temporaryInput.style.position = "fixed";
          temporaryInput.style.opacity = "0";
          document.body.append(temporaryInput);
          temporaryInput.select();

          try {
            if (!document.execCommand("copy")) {
              throw new Error("Команда копирования недоступна.");
            }
            copyStatus.textContent = "Промокод скопирован.";
          } catch (fallbackError) {
            copyStatus.textContent = "Не удалось скопировать. Выделите промокод DRIPO15 и скопируйте его вручную.";
          } finally {
            temporaryInput.remove();
          }
        }
      });

      document.querySelector("[data-reapply-promo]").addEventListener("click", () => {
        reapplyPromoForNextOrder = true;
        document.querySelector("#new-request").click();
      });

      document.querySelector("#new-request").addEventListener("click", () => {
        const shouldReapplyPromo = reapplyPromoForNextOrder;
        reapplyPromoForNextOrder = false;
        leadForm.reset();
        phoneDigits = "";
        phoneInput.setCustomValidity("");
        updatePhoneInput();
        cart.splice(0, cart.length);
        promoCodeActive = false;
        selectedTaste = "";
        selectedBrew = "";
        recommendedProduct = null;
        quizMethodInput.value = "";
        document.querySelectorAll("[data-taste], [data-brew]").forEach((button) => {
          button.classList.remove("border-gold", "bg-cream/10");
        });
        brewStep.classList.add("hidden");
        recommendationPanel.classList.add("hidden");
        quizStepTitle.textContent = "Вопрос 1 из 2 · вкус";
        quizProgress.style.width = "50%";
        fulfillmentInputs.forEach((radio) => {
          const label = radio.closest("label");
          label.classList.toggle("border-terracotta", radio.checked);
          label.classList.toggle("bg-terracotta/5", radio.checked);
          label.classList.toggle("border-espresso/15", !radio.checked);
          label.classList.toggle("bg-white", !radio.checked);
        });
        updateAddressField();
        paymentInputs.forEach((radio) => {
          const label = radio.closest("label");
          label.classList.toggle("border-terracotta", radio.checked);
          label.classList.toggle("bg-terracotta/5", radio.checked);
          label.classList.toggle("border-espresso/15", !radio.checked);
          label.classList.toggle("bg-white", !radio.checked);
        });
        document.querySelector("[data-receipt-copy-status]").textContent = "";
        document.querySelector("[data-payment-status]").textContent = "";
        document.querySelector("[data-promo-status]").textContent = "";
        document.querySelector("#checkout-promo").value = shouldReapplyPromo ? "DRIPO15" : "";
        if (shouldReapplyPromo) {
          applyPromoCode();
        }
        document.querySelector("[data-simulate-sbp-payment]").textContent = "Подтвердить оплату по СБП (Демо)";
        document.querySelector("[data-simulate-sbp-payment]").disabled = false;
        document.querySelector("[data-simulate-sbp-payment]").classList.remove("opacity-50", "opacity-60", "cursor-not-allowed");
        document.querySelector("[data-sbp-demo]").hidden = false;
        renderCart();
        document.querySelector("#copy-status").textContent = "";
        thankYouPanel.classList.add("opacity-0", "pointer-events-none");
        window.setTimeout(() => {
          thankYouPanel.classList.add("hidden");
          thankYouPanel.classList.remove("opacity-0", "pointer-events-none");
          leadForm.classList.add("opacity-0");
          leadForm.classList.remove("hidden");
          window.requestAnimationFrame(() => {
            leadForm.classList.remove("opacity-0");
            leadForm.querySelector("[name='name']").focus();
          });
        }, 300);
      });

      const menuToggle = document.querySelector("[data-menu-toggle]");
      const mobileNavigation = document.querySelector("#mobile-navigation");
      const menuOpenIcon = document.querySelector("[data-menu-open-icon]");
      const menuCloseIcon = document.querySelector("[data-menu-close-icon]");

      function setMobileMenuOpen(isOpen) {
        menuToggle.setAttribute("aria-expanded", String(isOpen));
        menuToggle.setAttribute("aria-label", isOpen ? "Закрыть меню" : "Открыть меню");
        mobileNavigation.classList.toggle("hidden", !isOpen);
        menuOpenIcon.classList.toggle("hidden", isOpen);
        menuCloseIcon.classList.toggle("hidden", !isOpen);
      }

      menuToggle.addEventListener("click", () => {
        setMobileMenuOpen(menuToggle.getAttribute("aria-expanded") !== "true");
      });

      mobileNavigation.addEventListener("click", (event) => {
        if (event.target.closest("a")) {
          setMobileMenuOpen(false);
        }
      });

      document.addEventListener("keydown", (event) => {
        if (event.key === "Escape" && menuToggle.getAttribute("aria-expanded") === "true") {
          setMobileMenuOpen(false);
          menuToggle.focus();
        }
      });
