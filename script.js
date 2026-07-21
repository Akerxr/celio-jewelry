(() => {
  "use strict";

  const GOLD_API_URL = "https://www.goldapi.io/api/XAU/EGP";
  const GOLD_API_KEYS = [
    "goldapi-49678f75ef2a7c43a103f345046251dc-io"
  ];
  const GOLD_REFRESH_INTERVAL = 20000;
  const VISITOR_ID_KEY = "celioVisitorId";
  const PRICES_CACHE_KEY = "celioGoldApiPricesCache";
  const KARATS = [24, 21, 18, 14];
  const OUNCE_GRAMS = 31.1035;
  const POUND_GRAMS = 8;
  const SELL_SPREAD = 0.0034;
  const CORS_PROXIES = [
    "https://api.allorigins.win/raw?url=",
    "https://corsproxy.io/?url="
  ];
  const SCRAPE_URL = "https://gold-price-live.com";
  const PRICE_REFRESH_INTERVAL = 60000;

  let prices = {};
  let isFetchingPrices = false;

  const selectors = {
    header: document.querySelector("#siteHeader"),
    navToggle: document.querySelector(".nav__toggle"),
    navMenu: document.querySelector("#navMenu"),
    navLinks: document.querySelectorAll(".nav__menu a"),
    sections: document.querySelectorAll("main section[id]"),
    calculator: document.querySelector("#goldCalculator"),
    calculatorResult: document.querySelector("#calculatorResult"),
    accordion: document.querySelector("#faqAccordion"),
    revealItems: document.querySelectorAll(".reveal"),
    backToTop: document.querySelector(".back-to-top"),
    loader: document.querySelector(".loader")
  };

  const formatCurrency = (value) =>
    new Intl.NumberFormat("ar-EG", {
      style: "currency",
      currency: "EGP",
      maximumFractionDigits: 0
    }).format(value);

  const storage = {
    get(key) {
      try {
        return window.localStorage.getItem(key);
      } catch {
        return null;
      }
    },
    set(key, value) {
      try {
        window.localStorage.setItem(key, value);
      } catch (error) {
        console.warn("Could not save local cache:", error);
      }
    }
  };

  const createVisitorId = () => {
    if (window.crypto?.randomUUID) {
      return window.crypto.randomUUID();
    }

    return `celio-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  };

  const getVisitorId = () => {
    const existingVisitorId = storage.get(VISITOR_ID_KEY);
    if (existingVisitorId) {
      return existingVisitorId;
    }

    const visitorId = createVisitorId();
    storage.set(VISITOR_ID_KEY, visitorId);
    return visitorId;
  };

  const normalizePrices = (sourcePrices) => {
    const nextPrices = {};
    const source24 = Number(sourcePrices?.[24]);

    if (!Number.isFinite(source24) || source24 <= 0) {
      return null;
    }

    nextPrices[24] = Math.round(source24);

    for (const karat of KARATS) {
      if (karat === 24) continue;
      const value = Number(sourcePrices?.[karat]);
      if (Number.isFinite(value) && value > 0) {
        nextPrices[karat] = Math.round(value);
      } else {
        nextPrices[karat] = Math.round(source24 * (karat / 24));
      }
    }

    return nextPrices;
  };

  const toWesternNumerals = (str) =>
    str.replace(/[٠-٩]/g, (d) => "٠١٢٣٤٥٦٧٨٩".indexOf(d));

  const fetchViaProxy = async (url) => {
    for (const proxy of CORS_PROXIES) {
      try {
        const response = await fetch(proxy + encodeURIComponent(url), {
          cache: "no-store"
        });
        if (response.ok) {
          return await response.text();
        }
      } catch (error) {
        console.warn("Proxy failed:", proxy, error);
      }
    }
    return null;
  };

  const parseGoldPriceLive = (html) => {
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, "text/html");
    const prices = {};
    const sellPrices = {};

    const links = doc.querySelectorAll('a[href*="/view/kerat-"]');

    for (const link of links) {
      const href = link.getAttribute("href") || "";
      const karatMatch = href.match(/kerat-(\d+)/);
      if (!karatMatch) continue;

      const karat = Number(karatMatch[1]);
      if (![24, 21, 18].includes(karat)) continue;

      const priceEl = link.querySelector(".kerat-skel-price");
      if (!priceEl) continue;

      let priceText = toWesternNumerals(priceEl.textContent.trim());
      priceText = priceText.replace(/[,،\s]/g, "");
      const price = Number(priceText);
      if (!Number.isFinite(price) || price <= 0) continue;
      prices[karat] = Math.round(price);

      const sellTextEl = link.querySelectorAll(".kerat-skel-sell-text");
      if (sellTextEl.length >= 2) {
        let sellText = toWesternNumerals(sellTextEl[1].textContent.trim());
        sellText = sellText.replace(/[,،\s]/g, "");
        const sellPrice = Number(sellText);
        if (Number.isFinite(sellPrice) && sellPrice > 0) {
          sellPrices[karat] = Math.round(sellPrice);
        }
      }
    }

    for (const karat of KARATS) {
      if (karat === 24 || karat === 14) continue;
      if (!sellPrices[karat] && prices[karat]) {
        sellPrices[karat] = Math.round(prices[karat] * (1 - SELL_SPREAD));
      }
    }

    if (prices[24] && !sellPrices[24]) {
      sellPrices[24] = Math.round(prices[24] * (1 - SELL_SPREAD));
    }

    if (prices[21] && !prices[14]) {
      prices[14] = Math.round(prices[24] * (14 / 24));
      sellPrices[14] = Math.round(prices[14] * (1 - SELL_SPREAD));
    }

    if (prices[21]) {
      prices.pound = Math.round(prices[21] * POUND_GRAMS);
      sellPrices.pound = Math.round(prices[21] * (1 - SELL_SPREAD) * POUND_GRAMS);
    }

    if (prices[24]) {
      prices.ounce = Math.round(prices[24] * OUNCE_GRAMS);
      sellPrices.ounce = Math.round(prices[24] * (1 - SELL_SPREAD) * OUNCE_GRAMS);
    }

    const normalized = normalizePrices(prices);
    if (!normalized) return null;

    normalized._sell = sellPrices;
    normalized._pound = prices.pound;
    normalized._ounce = prices.ounce;

    return normalized;
  };

  const fetchScrapedPrices = async () => {
    try {
      const html = await fetchViaProxy(SCRAPE_URL);
      if (html) {
        return parseGoldPriceLive(html);
      }
    } catch (error) {
      console.warn("Scraping failed:", error);
    }
    return null;
  };

  const updatePriceCards = () => {
    KARATS.forEach((karat) => {
      const card = document.querySelector(`.price-card[data-price="${karat}"]`);
      if (!card) return;

      const buyEl = card.querySelector(".price-buy");
      const sellEl = card.querySelector(".price-sell");

      if (buyEl) {
        buyEl.textContent = prices[karat] ? formatCurrency(prices[karat]) : "جاري التحديث...";
      }

      if (sellEl) {
        const sellVal = prices._sell?.[karat];
        sellEl.textContent = sellVal ? formatCurrency(sellVal) : "—";
      }
    });

    const poundCard = document.querySelector('.price-card[data-price="pound"]');
    if (poundCard) {
      const buyEl = poundCard.querySelector(".price-buy");
      if (buyEl) {
        buyEl.textContent = prices.pound ? formatCurrency(prices.pound) : "جاري التحديث...";
      }
    }

    const ounceCard = document.querySelector('.price-card[data-price="ounce"]');
    if (ounceCard) {
      const buyEl = ounceCard.querySelector(".price-buy");
      if (buyEl) {
        buyEl.textContent = prices.ounce ? formatCurrency(prices.ounce) : "جاري التحديث...";
      }
    }
  };

  const updatePriceCardsMessage = (message) => {
    document.querySelectorAll(".price-card .price-buy").forEach((el) => {
      el.textContent = message;
    });
    document.querySelectorAll(".price-card .price-sell").forEach((el) => {
      el.textContent = "—";
    });
  };

  const loadCachedPrices = () => {
    try {
      const cached = JSON.parse(storage.get(PRICES_CACHE_KEY) || "null");
      const cachedPrices = normalizePrices(cached?.prices);

      if (!cachedPrices) {
        return;
      }

      prices = cachedPrices;
      prices._sell = cached?.sell || {};
      prices._pound = cached?.pound;
      prices._ounce = cached?.ounce;
      updatePriceCards();
    } catch (error) {
      console.warn("Could not read cached gold prices:", error);
    }
  };

  const saveCachedPrices = () => {
    storage.set(
      PRICES_CACHE_KEY,
      JSON.stringify({
        visitorId: getVisitorId(),
        updatedAt: new Date().toISOString(),
        prices,
        sell: prices._sell || {},
        pound: prices._pound,
        ounce: prices._ounce
      })
    );
  };

  const buildPricesFromApi = (data) => {
    const gram24 = Number(data.price_gram_24k || data.price / 31.1034768);

    if (!Number.isFinite(gram24) || gram24 <= 0) {
      return null;
    }

    return normalizePrices({
      24: Number(data.price_gram_24k) || gram24,
      21: Number(data.price_gram_21k) || gram24 * (21 / 24),
      18: Number(data.price_gram_18k) || gram24 * (18 / 24),
      14: gram24 * (14 / 24)
    });
  };

  const fetchGoldApiPrices = async () => {
    for (const apiKey of GOLD_API_KEYS) {
      try {
        const response = await fetch(`${GOLD_API_URL}?t=${Date.now()}`, {
          cache: "no-store",
          headers: {
            "x-access-token": apiKey,
            "Content-Type": "application/json"
          }
        });

        if (!response.ok) {
          continue;
        }

        const sourcePrices = buildPricesFromApi(await response.json());
        if (sourcePrices) {
          return sourcePrices;
        }
      } catch (error) {
        console.warn("Could not load gold prices from API:", error);
      }
    }

    return null;
  };

  const enrichPrices = (data) => {
    if (!data) return data;

    if (!data._sell) {
      data._sell = {};
      for (const karat of KARATS) {
        if (data[karat]) {
          data._sell[karat] = Math.round(data[karat] * (1 - SELL_SPREAD));
        }
      }
    }

    if (!data.pound && data[21]) {
      data.pound = Math.round(data[21] * POUND_GRAMS);
      data._sell.pound = Math.round(data[21] * (1 - SELL_SPREAD) * POUND_GRAMS);
    }

    if (!data.ounce && data[24]) {
      data.ounce = Math.round(data[24] * OUNCE_GRAMS);
      data._sell.ounce = Math.round(data[24] * (1 - SELL_SPREAD) * OUNCE_GRAMS);
    }

    return data;
  };

  const fetchLiveGoldPrices = async () => {
    if (isFetchingPrices) {
      return;
    }

    isFetchingPrices = true;

    try {
      if (!Object.keys(prices).length) {
        updatePriceCardsMessage("جاري التحديث...");
      }

      let sourcePrices = await fetchScrapedPrices();

      if (!sourcePrices) {
        sourcePrices = await fetchGoldApiPrices();
      }

      if (!sourcePrices) {
        throw new Error("Could not fetch prices from any source");
      }

      prices = enrichPrices(sourcePrices);
      updatePriceCards();
      saveCachedPrices();
    } catch (error) {
      if (!Object.keys(prices).length) {
        updatePriceCardsMessage("تعذر التحديث");
      }
      console.warn("Could not update live gold prices:", error);
    } finally {
      isFetchingPrices = false;
    }
  };

  const closeMenu = () => {
    selectors.navToggle?.classList.remove("is-active");
    selectors.navMenu?.classList.remove("is-open");
    selectors.navToggle?.setAttribute("aria-expanded", "false");
    document.body.classList.remove("menu-open");
  };

  const toggleMenu = () => {
    const isOpen = selectors.navMenu?.classList.toggle("is-open");
    selectors.navToggle?.classList.toggle("is-active", isOpen);
    selectors.navToggle?.setAttribute("aria-expanded", String(Boolean(isOpen)));
    document.body.classList.toggle("menu-open", Boolean(isOpen));
  };

  const handleHeaderState = () => {
    selectors.header?.classList.toggle("is-scrolled", window.scrollY > 12);
    selectors.backToTop?.classList.toggle("is-visible", window.scrollY > 520);
  };

  const setActiveLink = () => {
    const offset = window.innerHeight * 0.35;
    let activeId = "";

    selectors.sections.forEach((section) => {
      if (section.getBoundingClientRect().top <= offset) {
        activeId = section.id;
      }
    });

    selectors.navLinks.forEach((link) => {
      link.classList.toggle("is-active", link.getAttribute("href") === `#${activeId}`);
    });
  };

  const setupSmoothLinks = () => {
    document.querySelectorAll('a[href^="#"]').forEach((link) => {
      link.addEventListener("click", (event) => {
        const target = document.querySelector(link.getAttribute("href"));
        if (!target) return;

        event.preventDefault();
        closeMenu();
        target.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    });
  };

  const setupCalculator = () => {
    selectors.calculator?.addEventListener("submit", (event) => {
      event.preventDefault();

      const formData = new FormData(selectors.calculator);
      const weight = Number(formData.get("weight"));
      const karat = formData.get("karat");

      if (!weight || weight <= 0) {
        selectors.calculatorResult.textContent = "من فضلك أدخل وزنا صحيحا لحساب القيمة التقديرية.";
        return;
      }

      if (!prices[karat]) {
        selectors.calculatorResult.textContent = "أسعار الذهب لم تصل بعد. انتظر لحظات ثم أعد المحاولة.";
        return;
      }

      const subtotal = weight * prices[karat];
      selectors.calculatorResult.innerHTML = `
        <span>${weight.toFixed(2)} جرام من ذهب عيار ${karat}</span><br>
        <strong>${formatCurrency(subtotal)}</strong><br>
        <small>قيمة تقديرية حسب آخر سعر متاح قبل إضافة المصنعية والرسوم.</small>
      `;
    });
  };

  const setupAccordion = () => {
    selectors.accordion?.addEventListener("click", (event) => {
      const button = event.target.closest("button");
      if (!button) return;

      const item = button.closest(".accordion__item");
      const isOpen = item.classList.contains("is-open");

      selectors.accordion.querySelectorAll(".accordion__item").forEach((accordionItem) => {
        accordionItem.classList.remove("is-open");
        accordionItem.querySelector("button")?.setAttribute("aria-expanded", "false");
      });

      if (!isOpen) {
        item.classList.add("is-open");
        button.setAttribute("aria-expanded", "true");
      }
    });
  };

  const setupRevealAnimations = () => {
    if (!("IntersectionObserver" in window)) {
      selectors.revealItems.forEach((item) => item.classList.add("is-visible"));
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add("is-visible");
            observer.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.14 }
    );

    selectors.revealItems.forEach((item) => observer.observe(item));
  };

  const init = () => {
    getVisitorId();
    loadCachedPrices();
    updatePriceCards();
    fetchLiveGoldPrices();
    window.setInterval(fetchLiveGoldPrices, PRICE_REFRESH_INTERVAL);
    selectors.navToggle?.addEventListener("click", toggleMenu);
    selectors.backToTop?.addEventListener("click", () => window.scrollTo({ top: 0, behavior: "smooth" }));
    window.addEventListener("scroll", () => {
      handleHeaderState();
      setActiveLink();
    }, { passive: true });
    window.addEventListener("load", () => selectors.loader?.classList.add("is-hidden"));

    setupSmoothLinks();
    setupCalculator();
    setupAccordion();
    setupRevealAnimations();
    handleHeaderState();
    setActiveLink();
  };

  init();
})();
