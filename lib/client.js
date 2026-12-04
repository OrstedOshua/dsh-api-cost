// dsh-api-cost client bundle.
//  - A session-header indicator (right-aligned utility) shows the current
//    chat's accumulated cost. Clicking it opens a small menu (prices, clear
//    this chat, toggle counting) rendered through a portal onto document.body.
//  - A settings section shows prices, the global counting switch, language and
//    currency selectors, live exchange rates, a summary across chats, a date
//    range toggle ("today" / "all time"), and a list of tracked chats with
//    per-chat clear buttons, plus export/import and a batch "clear all".
//  - UI language (ru/en) and currency (RUB/USD/EUR/CNY) are stored on the host
//    and applied here; rates are fetched on the host and shown for reference.
// Hand-written __ModuleLoader__ factory (no build step). External requires are
// react + react-dom, which the loader module table provides.
window.__ModuleLoader__.load({ id: "dsh-api-cost", factory: (require) => {

	var module = { exports: {} };
	var exports = module.exports;
	Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
	let react = require("react");
	let reactDom = require("react-dom");
	const h = react.createElement;
	const { useState, useEffect, useCallback, useRef } = react;
	const { createPortal } = reactDom;

	const NS = "api-cost";
	const inject = ["slots", "locale"];

	const API_PATH = "/api/token-cost";

	const LANGUAGES = [
		{ id: "ru", label: "Русский" },
		{ id: "en", label: "English" },
	];
	const CURRENCIES = [
		{ id: "RUB", symbol: "₽" },
		{ id: "USD", symbol: "$" },
		{ id: "EUR", symbol: "€" },
		{ id: "CNY", symbol: "¥" },
	];
	const RANGES = [
		{ id: "all", labelKey: "rangeAll" },
		{ id: "today", labelKey: "rangeToday" },
	];

	// Currency-aware, never-throwing money formatter.
	function fmtMoney(n, currency, language, decimals) {
		const code = currency || "RUB";
		const locale = language === "ru" ? "ru-RU" : "en-US";
		try {
			const nf = new Intl.NumberFormat(locale, {
				style: "currency",
				currency: code,
				maximumFractionDigits: decimals ? 2 : 0,
			});
			return nf.format(Number.isFinite(n) ? n : 0);
		} catch {
			try {
				const sym = (CURRENCIES.find((c) => c.id === code) || {}).symbol || code;
				const m = Number.isFinite(n) ? n : 0;
				return (decimals ? m.toFixed(2) : m.toFixed(0)) + " " + sym;
			} catch {
				return "?";
			}
		}
	}

	// Convert a stored RUB amount into the selected display currency using the
	// host-provided USD-base rates (rates.X = units of X per 1 USD). Without
	// valid rates we fall back to the raw amount rather than crash.
	function convertRub(amountRub, currency, rates) {
		const n = Number.isFinite(amountRub) && amountRub >= 0 ? amountRub : 0;
		const base = rates && Number(rates.RUB);
		const to = rates && Number(rates[currency]);
		if (base > 0 && to > 0) return (n / base) * to;
		return n;
	}

	// Chart period options (days) shared by the settings chart and the per-chat
	// mini-chart in the chat menu.
	const CHART_PERIODS = [20, 60, 90];

	// Local summary, computed from the session list (no round-trip to the host).
	// Mirrors the host's `summarize` shape so the settings panel can show totals
	// instantly after filtering/clearing without a refetch.
	function computeSummary(list) {
		const arr = Array.isArray(list) ? list : [];
		let inputTokens = 0;
		let outputTokens = 0;
		let cacheReadTokens = 0;
		let cacheWriteTokens = 0;
		let costRub = 0;
		for (const s of arr) {
			inputTokens += s.inputTokens || 0;
			outputTokens += s.outputTokens || 0;
			cacheReadTokens += s.cacheReadTokens || 0;
			cacheWriteTokens += s.cacheWriteTokens || 0;
			costRub += s.costRub || 0;
		}
		return {
			count: arr.length,
			inputTokens,
			outputTokens,
			cacheReadTokens,
			cacheWriteTokens,
			costRub,
		};
	}

	function fmtTokens(n, language) {
		const locale = language === "ru" ? "ru-RU" : "en-US";
		return (Number.isFinite(n) ? n : 0).toLocaleString(locale);
	}

	function safeT(t, key, params) {
		try {
			const r = t(key, params);
			return typeof r === "string" ? r : String(r === undefined || r === null ? key : r);
		} catch {
			return String(key);
		}
	}

	const DICTS = {
		ru: {
			label: "Стоимость токенов",
			desc: "Стоимость токенов: цены, валюта, язык, подсчёт, сводка и список чатов.",
			loading: "Загрузка…",
			todayTitle: "Стоимость этого чата",
			languageTitle: "Язык",
			langRestartHint: "Для полной смены языка перезапустите DSH (Ctrl+Shift+R).",
			currencyTitle: "Валюта",
			pricesTitle: "Цены за 1 млн токенов",
			priceInput: "Входные",
			priceOutput: "Выходные",
			priceCache: "Кэш",
			enabledLabel: "Подсчёт включён",
			enabledOn: "Включён",
			enabledOff: "Выключён",
			save: "Сохранить",
			saving: "Сохранение…",
			saved: "Сохранено",
			saveError: "Ошибка сохранения: {error}",
			readError: "Не удалось загрузить данные: {error}",
			unknownError: "Неизвестная ошибка",
			authFailed: "Сессия не прошла авторизацию. Обновите страницу.",
			sessionsTitle: "Чаты",
			sessionsEmpty: "За выбранный период чатов с расходом нет.",
			clearChat: "Очистить",
			cleared: "Очищено",
			actionError: "Ошибка: {error}",
			ratesTitle: "Курсы валют (1 USD)",
			ratesAuto: "Официальные курсы ЦБ РФ, обновляются автоматически раз в день.",
			ratesUnavailable: "Курсы временно недоступны.",
			rangeAll: "За всё время",
			rangeToday: "Сегодня",
			summaryTitle: "Сводная статистика",
			summaryChats: "Чатов",
			summaryCost: "Итого стоимость",
			summaryInput: "Входные токены",
			summaryOutput: "Выходные токены",
			summaryCache: "Кэш-токены",
			exportBtn: "Экспорт",
			importBtn: "Импорт",
			imported: "Импортировано",
			importError: "Ошибка импорта: {error}",
			readFileError: "Не удалось прочитать файл: {error}",
			clearAllBtn: "Очистить все чаты",
			clearedAll: "Все чаты очищены",
			confirmClearAll: "Точно очистить все чаты? Это действие необратимо.",
			rename: "Переименовать",
			renamed: "Имя обновлено",
			chartTitle: "Расход по дням",
			chartEmpty: "Нет данных по дням.",
			// Menu
			menuPrices: "Цены",
			menuClear: "Очистить стоимость чата",
			menuCounting: "Подсчёт",
			offBadge: "выкл",
			tokUnit: "токен.",
			rateOneUsd: "1 USD → ",
			periodDays: "{n} дней",
			chartPeriod: "Период",
			filterPlaceholder: "Поиск по имени…",
			sortBy: "Сортировка",
			sortName: "По имени",
			sortCost: "По стоимости",
			sortDate: "По дате",
			confirmClearShort: "Точно?",
			loadError: "Не удалось загрузить данные",
			retry: "Повторить",
			menuChart: "Расход по дням",
			menuChartEmpty: "Нет данных за период.",
		},
		en: {
			label: "Token Cost",
			desc: "Token cost: prices, currency, language, counting, summary and a chat list.",
			loading: "Loading…",
			todayTitle: "This chat's cost",
			languageTitle: "Language",
			langRestartHint: "For the full language switch, restart DSH (Ctrl+Shift+R).",
			currencyTitle: "Currency",
			pricesTitle: "Prices per 1M tokens",
			priceInput: "Input",
			priceOutput: "Output",
			priceCache: "Cache",
			enabledLabel: "Counting enabled",
			enabledOn: "Enabled",
			enabledOff: "Disabled",
			save: "Save",
			saving: "Saving…",
			saved: "Saved",
			saveError: "Save failed: {error}",
			readError: "Failed to load data: {error}",
			unknownError: "Unknown error",
			authFailed: "Session authentication failed, please refresh.",
			sessionsTitle: "Chats",
			sessionsEmpty: "No chats with spend in the selected period.",
			clearChat: "Clear",
			cleared: "Cleared",
			actionError: "Error: {error}",
			ratesTitle: "Exchange rates (1 USD)",
			ratesAuto: "Official Central Bank of Russia rates, auto-refreshed daily.",
			ratesUnavailable: "Rates temporarily unavailable.",
			rangeAll: "All time",
			rangeToday: "Today",
			summaryTitle: "Summary",
			summaryChats: "Chats",
			summaryCost: "Total cost",
			summaryInput: "Input tokens",
			summaryOutput: "Output tokens",
			summaryCache: "Cache tokens",
			exportBtn: "Export",
			importBtn: "Import",
			imported: "Imported",
			importError: "Import failed: {error}",
			readFileError: "Could not read file: {error}",
			clearAllBtn: "Clear all chats",
			clearedAll: "All chats cleared",
			confirmClearAll: "Clear all chats? This cannot be undone.",
			rename: "Rename",
			renamed: "Renamed",
			chartTitle: "Daily spend",
			chartEmpty: "No daily data yet.",
			menuPrices: "Prices",
			menuClear: "Clear this chat's cost",
			menuCounting: "Counting",
			offBadge: "off",
			tokUnit: "tok",
			rateOneUsd: "1 USD → ",
			periodDays: "{n} days",
			chartPeriod: "Period",
			filterPlaceholder: "Search by name…",
			sortBy: "Sort by",
			sortName: "By name",
			sortCost: "By cost",
			sortDate: "By date",
			confirmClearShort: "Sure?",
			loadError: "Failed to load data",
			retry: "Retry",
			menuChart: "Daily spend",
			menuChartEmpty: "No data for the period.",
		},
	};

	// Translator for a chosen language (ru/en), independent of the host locale.
	function makeT(language) {
		const dict = DICTS[language] || DICTS.ru;
		return (key, params) => {
			try {
				const template = dict[key] !== undefined ? dict[key] : String(key);
				if (params && typeof template === "string") {
					let out = template;
					for (const k of Object.keys(params)) {
						out = out.split("{" + k + "}").join(String(params[k]));
					}
					return out;
				}
				return template;
			} catch {
				return String(key);
			}
		};
	}

	// Shared module-level UI-language store so the header chip and the settings
	// section always agree and both react instantly when the language changes.
	// Previously each component kept its own `useState("ru")` that was only
	// updated after an async fetch, so switching language in settings never
	// reached the chat indicator. Now both components read the same store.
	const uiLanguage = {
		current: "ru",
		listeners: new Set(),
	};
	function getUILanguage() {
		return uiLanguage.current;
	}
	function setUILanguage(lang) {
		const next = lang === "en" ? "en" : "ru";
		if (next !== uiLanguage.current) {
			uiLanguage.current = next;
			for (const l of Array.from(uiLanguage.listeners)) {
				try { l(); } catch { /* ignore */ }
			}
		}
	}
	function subscribeUILanguage(listener) {
		uiLanguage.listeners.add(listener);
		return () => uiLanguage.listeners.delete(listener);
	}
	function useUILanguage() {
		const [, setTick] = useState(0);
		useEffect(() => subscribeUILanguage(() => setTick((x) => x + 1)), []);
		return getUILanguage();
	}

	function failureCode(res) {
		return res.status === 401 || res.status === 403 ? "authFailed" : "HTTP " + res.status;
	}

	const MENU_CSS = [
		".dtc-menu {",
		"  position: fixed;",
		"  z-index: 10000;",
		"  min-width: 240px;",
		"  background-color: var(--dsw-alias-bg-overlay);",
		"  background-image: none;",
		"  opacity: 1;",
		"  border: 1px solid var(--dsw-alias-border-l2);",
		"  border-radius: var(--dsw-radius-md);",
		"  box-shadow: 0 8px 24px rgba(0,0,0,0.25);",
		"  padding: 6px;",
		"  font-size: 13px;",
		"  line-height: 20px;",
		"  color: var(--dsw-alias-label-primary);",
		"}",
		".dtc-menu-item {",
		"  display: flex;",
		"  align-items: center;",
		"  gap: 8px;",
		"  padding: 6px 10px;",
		"  border-radius: var(--dsw-radius-sm);",
		"  cursor: pointer;",
		"  user-select: none;",
		"  white-space: nowrap;",
		"}",
		".dtc-menu-item:hover {",
		"  background: var(--dsw-alias-fill-hover);",
		"}",
		".dtc-menu-label {",
		"  opacity: 0.7;",
		"  padding: 4px 10px 2px;",
		"  font-size: 12px;",
		"  text-transform: uppercase;",
		"  letter-spacing: 0.04em;",
		"}",
		".dtc-menu-divider {",
		"  height: 1px;",
		"  margin: 4px 6px;",
		"  background: var(--dsw-alias-border-l2);",
		"}",
		".dtc-menu-note {",
		"  padding: 4px 10px;",
		"  opacity: 0.75;",
		"  font-size: 12px;",
		"}",
		".dtc-menu-row {",
		"  display: flex;",
		"  align-items: center;",
		"  justify-content: space-between;",
		"  gap: 12px;",
		"  padding: 6px 10px;",
		"}",
		".dtc-toggle {",
		"  position: relative;",
		"  width: 42px;",
		"  height: 24px;",
		"  border-radius: 999px;",
		"  border: 0.5px solid var(--dsw-alias-border-l4);",
		"  background: var(--dsw-alias-fill-hover);",
		"  cursor: pointer;",
		"  padding: 0;",
		"  transition: background 0.15s ease;",
		"  flex-shrink: 0;",
		"}",
		".dtc-toggle::after {",
		"  content: \"\";",
		"  position: absolute;",
		"  top: 2px;",
		"  left: 2px;",
		"  width: 18px;",
		"  height: 18px;",
		"  border-radius: 999px;",
		"  background: var(--dsw-alias-label-primary-foreground);",
		"  transition: transform 0.15s ease;",
		"}",
		".dtc-toggle[aria-checked=\"true\"] {",
		"  background: var(--dsw-alias-state-success-primary);",
		"}",
		".dtc-toggle[aria-checked=\"true\"]::after { transform: translateX(18px); }",
		".dtc-toggle:focus-visible { outline: 2px solid var(--dsw-alias-border-accent); outline-offset: 2px; }",
		".dtc-chip {",
		"  background: transparent;",
		"  border: none;",
		"  cursor: pointer;",
		"  color: inherit;",
		"  opacity: 0.75;",
		"  font-size: 12px;",
		"  line-height: 20px;",
		"  padding: 0 2px;",
		"  white-space: nowrap;",
		"  user-select: none;",
		"  display: inline-flex;",
		"  align-items: center;",
		"  gap: 4px;",
		"}",
		".dtc-chip:hover {",
		"  opacity: 1;",
		"}",
		".dtc-chip-off {",
		"  opacity: 0.45;",
		"  text-decoration: line-through;",
		"}",
		".dtc-seg {",
		"  display: inline-flex;",
		"  align-items: center;",
		"  justify-content: center;",
		"  min-width: 44px;",
		"  height: 26px;",
		"  padding: 0 8px;",
		"  border: 0.5px solid var(--dsw-alias-border-l4);",
		"  background: transparent;",
		"  color: inherit;",
		"  opacity: 0.7;",
		"  font-size: 12px;",
		"  line-height: 18px;",
		"  cursor: pointer;",
		"  user-select: none;",
		"}",
		".dtc-seg:first-child { border-radius: var(--dsw-radius-sm) 0 0 var(--dsw-radius-sm); }",
		".dtc-seg:last-child { border-radius: 0 var(--dsw-radius-sm) var(--dsw-radius-sm) 0; }",
		".dtc-seg + .dtc-seg { margin-left: -0.5px; }",
		".dtc-seg:hover { background: var(--dsw-alias-fill-hover); opacity: 1; }",
		".dtc-seg-active {",
		"  background: var(--dsw-alias-button-primary-fill);",
		"  color: var(--dsw-alias-label-primary-foreground);",
		"  opacity: 1;",
		"}",
		".dtc-mini-chart {",
		"  display: block;",
		"  width: 100%;",
		"  min-width: 220px;",
		"  margin: 2px 0 4px;",
		"  box-sizing: border-box;",
		"}",
	].join("\n");

	// ---------------------------------------------------- session header indicator
	function TokenCostChip(props) {
		const language = useUILanguage();
		const [currency, setCurrency] = useState("RUB");
		const t = makeT(language);
		const [cost, setCost] = useState(null);
		const [rates, setRates] = useState(null);
		const [enabled, setEnabled] = useState(true);
		const [prices, setPrices] = useState(null);
		const [days, setDays] = useState([]);
		const [period, setPeriod] = useState(20);
		const [open, setOpen] = useState(false);
		const [pos, setPos] = useState(null);
		const [notice, setNotice] = useState(null);
		const rootRef = useRef(null);
		const panelRef = useRef(null);

		// Live refresh: re-poll the host so the chip's cost updates right after
		// each assistant/message event, without a page reload.
		const aliveRef = useRef(true);
		useEffect(() => {
			aliveRef.current = true;
			return () => { aliveRef.current = false; };
		}, []);

		const refresh = useCallback(() => {
			const sessionId = props.sessionId;
			if (!sessionId || !aliveRef.current) return;
			fetch(API_PATH + "?session=" + encodeURIComponent(sessionId) + "&period=" + period, { cache: "no-store" })
				.then((res) => (res.ok ? res.json() : null))
				.then((json) => {
					if (!aliveRef.current || !json) return;
					try {
						setUILanguage(json.language);
						setCurrency(CURRENCIES.some((c) => c.id === json.currency) ? json.currency : "RUB");
						setCost(Number(json.session?.costRub) || 0);
						setRates(json.rates && typeof json.rates === "object" ? json.rates : null);
						setEnabled(Boolean(json.enabled));
						setPrices({
							input: Number(json.prices?.input) || 0,
							output: Number(json.prices?.output) || 0,
							cache: Number(json.prices?.cache) || 0,
						});
						setDays(Array.isArray(json.days) ? json.days : []);
					} catch { /* keep last known */ }
				})
				.catch(() => {});
		}, [props.sessionId, period]);

		useEffect(() => {
			refresh();
			const id = setInterval(refresh, 4000);
			return () => clearInterval(id);
		}, [refresh]);

		// Auto-dismiss notices (toggle feedback) after a short delay.
		useEffect(() => {
			if (!notice) return;
			const id = setTimeout(() => setNotice(null), 3000);
			return () => clearTimeout(id);
		}, [notice]);

		const post = useCallback((body) => {
			return fetch(API_PATH, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body),
			}).then(async (res) => {
				const json = await res.json().catch(() => ({}));
				if (!res.ok) throw new Error(json.error || failureCode(res));
				return json;
			});
		}, []);

		const toggle = useCallback(() => {
			if (!open && rootRef.current) {
				try {
					const r = rootRef.current.getBoundingClientRect();
					const menuWidth = 280;
					const left = Math.max(8, r.left - menuWidth);
					const top = r.bottom + 4;
					setPos({ left, top });
				} catch {
					setPos({ left: 8, top: 0 });
				}
			}
			setOpen((prev) => !prev);
		}, [open]);

		useEffect(() => {
			if (!open) return;
			const onDown = (e) => {
				try {
					if (panelRef.current && panelRef.current.contains(e.target)) return;
					if (rootRef.current && rootRef.current.contains(e.target)) return;
					setOpen(false);
				} catch {
					setOpen(false);
				}
			};
			const onKey = (e) => {
				if (e.key === "Escape") setOpen(false);
			};
			document.addEventListener("mousedown", onDown);
			document.addEventListener("keydown", onKey);
			return () => {
				document.removeEventListener("mousedown", onDown);
				document.removeEventListener("keydown", onKey);
			};
		}, [open]);

		const doClear = useCallback(() => {
			post({ action: "clearSession", session: props.sessionId })
				.then(() => {
					setCost(0);
					setNotice({ kind: "ok", text: safeT(t, "cleared") });
				})
				.catch((e) => setNotice({ kind: "error", text: safeT(t, "actionError", { error: e.message }) }));
		}, [post, props.sessionId, t]);

		const doToggle = useCallback(() => {
			post({ action: "setEnabled", enabled: !enabled })
				.then((json) => {
					setEnabled(Boolean(json.enabled));
					setNotice({ kind: "ok", text: json.enabled ? safeT(t, "enabledOn") : safeT(t, "enabledOff") });
				})
				.catch((e) => setNotice({ kind: "error", text: safeT(t, "actionError", { error: e.message }) }));
		}, [post, enabled, t]);

		const display = cost === null ? "–" : fmtMoney(convertRub(cost, currency, rates), currency, language, true);
		const priceLine = prices
			? safeT(t, "priceInput") + ": " + fmtMoney(prices.input, currency, language)
				+ " · " + safeT(t, "priceOutput") + ": " + fmtMoney(prices.output, currency, language)
				+ " · " + safeT(t, "priceCache") + ": " + fmtMoney(prices.cache, currency, language)
			: "";

		// Personal mini-chart for THIS chat (per-session days from the host).
		// Readable: Y-axis prices (in selected currency), grid, date labels.
		const chartMax = days.reduce((m, d) => Math.max(m, d.costRub), 0);
		const miniSvg = (() => {
			if (!days.length) return null;
			const W = 260, H = 120, PL = 46, PR = 6, PT = 10, PB = 18;
			const plotW = W - PL - PR;
			const plotH = H - PT - PB;
			const stepX = days.length > 1 ? plotW / (days.length - 1) : 0;
			const maxVal = chartMax > 0 ? chartMax : 1;
			const yTicks = [0, 0.5, 1].map((r) => ({
				v: r * maxVal,
				y: PT + plotH - r * plotH,
			}));
			const pt = (d, i) => ({
				x: PL + (days.length > 1 ? i * stepX : plotW / 2),
				y: PT + plotH - (d.costRub / maxVal) * plotH,
			});
			const pts = days.map(pt);
			const line = pts.map((p, i) => (i === 0 ? "M" : "L") + p.x.toFixed(1) + "," + p.y.toFixed(1)).join(" ");
			const area = line + " L" + pts[pts.length - 1].x.toFixed(1) + "," + (PT + plotH) + " L" + pts[0].x.toFixed(1) + "," + (PT + plotH) + " Z";
			const labelStep = Math.max(1, Math.ceil(days.length / 5));
			return h("svg", { className: "dtc-mini-chart", viewBox: "0 0 " + W + " " + H, style: { width: "100%", height: "auto", display: "block" } },
				h("defs", null,
					h("linearGradient", { id: "dtc-mini-fill", x1: "0", y1: "0", x2: "0", y2: "1" },
						h("stop", { offset: "0%", stopColor: "var(--dsw-alias-button-primary-fill)", stopOpacity: "0.30" }),
						h("stop", { offset: "100%", stopColor: "var(--dsw-alias-button-primary-fill)", stopOpacity: "0.02" }),
					),
				),
				yTicks.map((tk) =>
					h("g", { key: "yt" + tk.y },
						h("line", { x1: PL, y1: tk.y, x2: W - PR, y2: tk.y, stroke: "var(--dsw-alias-border-l2)", strokeWidth: "0.5", strokeDasharray: "3 3", opacity: 0.5 }),
						h("text", { x: PL - 5, y: tk.y + 3, textAnchor: "end", style: { fontSize: "9px", opacity: 0.65, fill: "currentColor" } },
							fmtMoney(convertRub(tk.v, currency, rates), currency, language)),
					),
				),
				h("path", { d: area, fill: "url(#dtc-mini-fill)" }),
				h("path", { d: line, fill: "none", stroke: "var(--dsw-alias-button-primary-fill)", strokeWidth: "2", strokeLinejoin: "round", strokeLinecap: "round" }),
				pts.map((p, i) =>
					h("circle", { key: "m" + i, cx: p.x, cy: p.y, r: "2.5", fill: "var(--dsw-alias-button-primary-fill)", opacity: 0.95 },
						h("title", null, days[i].date + ": " + fmtMoney(convertRub(days[i].costRub, currency, rates), currency, language, true)),
					),
				),
				days.map((d, i) =>
					(i % labelStep === 0 || i === days.length - 1)
						? h("text", { key: "l" + i, x: pt(d, i).x, y: H - 5, textAnchor: "middle", style: { fontSize: "8px", opacity: 0.55, fill: "currentColor" } }, String(d.date).slice(5))
						: null,
				),
			);
		})();

		return h("span", { ref: rootRef, style: { position: "relative", display: "inline-flex", alignItems: "center" } },
			h("style", null, MENU_CSS),
			h("button", {
				type: "button",
				className: "dtc-chip" + (enabled ? "" : " dtc-chip-off"),
				title: safeT(t, "todayTitle"),
				"aria-haspopup": "dialog",
				"aria-expanded": open,
				disabled: !props.sessionId,
				onClick: toggle,
			}, display),
			open && pos
				? createPortal(
					h("div", {
						ref: panelRef,
						className: "dtc-menu",
						role: "dialog",
						"data-api-cost-menu": "",
						style: { left: pos.left, top: pos.top },
					},
						h("div", { className: "dtc-menu-label" }, safeT(t, "menuPrices")),
						h("div", { className: "dtc-menu-note" }, priceLine),
						h("div", { className: "dtc-menu-divider" }),
						h("div", { className: "dtc-menu-label" }, safeT(t, "menuChart")),
						h("div", { style: { display: "inline-flex", padding: "2px 10px 6px" } },
							CHART_PERIODS.map((p) =>
								h("button", {
									key: p,
									type: "button",
									className: "dtc-seg" + (period === p ? " dtc-seg-active" : ""),
									"aria-pressed": period === p ? "true" : "false",
									onClick: () => setPeriod(p),
								}, safeT(t, "periodDays", { n: p })),
							),
						),
						miniSvg || h("div", { className: "dtc-menu-note" }, safeT(t, "menuChartEmpty")),
						h("div", { className: "dtc-menu-divider" }),
						h("div", {
							className: "dtc-menu-item",
							onClick: () => { doClear(); setOpen(false); },
						}, safeT(t, "menuClear")),
						h("div", { className: "dtc-menu-row" },
							h("span", null, safeT(t, "menuCounting")),
							h("button", {
								type: "button",
								role: "switch",
								className: "dtc-toggle",
								"aria-checked": enabled ? "true" : "false",
								"aria-label": safeT(t, "menuCounting"),
								onClick: doToggle,
							}),
						),
						notice
							? h("div", {
								className: "dtc-menu-note",
								"aria-live": "polite",
								style: notice.kind === "error" ? { color: "var(--dsw-alias-state-error-primary)" } : undefined,
							}, notice.text)
							: null,
					),
					document.body,
				)
				: null,
		);
	}

	// ------------------------------------------------------------ settings section
	function TokenCostSection(props) {
		const language = useUILanguage();
		const [currency, setCurrency] = useState("RUB");
		const t = makeT(language);
		const [loaded, setLoaded] = useState(false);
		const [enabled, setEnabled] = useState(true);
		const [prices, setPrices] = useState({ input: 0, output: 0, cache: 0 });
		const [range, setRange] = useState("all");
		const [sessions, setSessions] = useState([]);
		const [summary, setSummary] = useState(null);
		const [rates, setRates] = useState(null);
		const [saving, setSaving] = useState(false);
		const [notice, setNotice] = useState({ kind: "idle" });
		const [clearedId, setClearedId] = useState(null);
		const [days, setDays] = useState([]);
		const [activeChart, setActiveChart] = useState(null);
		const chartTipRef = useRef(null);
		const [editingId, setEditingId] = useState(null);
		const [draftName, setDraftName] = useState("");
		const renameBusy = useRef(false);
		const fileRef = useRef(null);
		const [period, setPeriod] = useState(20);
		const [filterText, setFilterText] = useState("");
		const [sortBy, setSortBy] = useState("cost"); // 'name' | 'cost' | 'date'
		const [loadError, setLoadError] = useState(null);
		const [confirmClear, setConfirmClear] = useState(false);

		useEffect(() => {
			if (!notice || notice.kind === "idle") return;
			const id = setTimeout(() => setNotice({ kind: "idle" }), 4000);
			return () => clearTimeout(id);
		}, [notice]);

		// Point loading: the summary is derived locally from the session list, so
		// the UI reacts instantly to filtering/clearing without a refetch.
		useEffect(() => {
			setSummary(computeSummary(sessions));
		}, [sessions]);

		const load = useCallback((opts) => {
			const silent = Boolean(opts && opts.silent);
			let cancelled = false;
			fetch(API_PATH + "?range=" + encodeURIComponent(range) + "&period=" + period, { cache: "no-store" })
				.then((res) => {
					if (!res.ok) throw new Error(failureCode(res));
					return res.json();
				})
				.then((json) => {
					if (cancelled) return;
					setUILanguage(json.language);
					setCurrency(CURRENCIES.some((c) => c.id === json.currency) ? json.currency : "RUB");
					setEnabled(Boolean(json.enabled));
					setPrices({
						input: Number(json.prices?.input) || 0,
						output: Number(json.prices?.output) || 0,
						cache: Number(json.prices?.cache) || 0,
					});
					setSessions(Array.isArray(json.sessions) ? json.sessions : []);
					setDays(Array.isArray(json.days) ? json.days : []);
					setRates(json.rates && typeof json.rates === "object" ? json.rates : null);
					setLoadError(null);
					setLoaded(true);
				})
				.catch((error) => {
					if (cancelled) return;
					if (!silent) {
						setLoadError(error ? error.message : "error");
					}
					setLoaded(true);
				});
			return () => { cancelled = true; };
		}, [range, period]);

		useEffect(() => {
			load();
			const id = setInterval(() => load({ silent: true }), 5000);
			return () => clearInterval(id);
		}, [load]);

		const post = useCallback((body) => {
			return fetch(API_PATH, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body),
			}).then(async (res) => {
				const json = await res.json().catch(() => ({}));
				if (!res.ok) throw new Error(json.error || failureCode(res));
				return json;
			});
		}, []);

		const savePrices = useCallback(() => {
			setSaving(true);
			setNotice({ kind: "idle" });
			post({ action: "setPrices", prices })
				.then((json) => {
					setPrices({
						input: Number(json.prices?.input) || 0,
						output: Number(json.prices?.output) || 0,
						cache: Number(json.prices?.cache) || 0,
					});
					setNotice({ kind: "ok", key: "saved" });
				})
				.catch((error) => setNotice({ kind: "error", key: "saveError", errorParam: error.message }))
				.finally(() => setSaving(false));
		}, [prices, post]);

		const toggleEnabled = useCallback(() => {
			post({ action: "setEnabled", enabled: !enabled })
				.then((json) => {
					setEnabled(Boolean(json.enabled));
					setNotice({ kind: "ok", key: json.enabled ? "enabledOn" : "enabledOff" });
				})
				.catch((error) => setNotice({ kind: "error", key: "saveError", errorParam: error.message }));
		}, [post, enabled]);

		const applyLanguage = useCallback((lang) => {
			post({ action: "setLanguage", language: lang })
				.then((json) => setUILanguage(json.language))
				.catch((error) => setNotice({ kind: "error", key: "saveError", errorParam: error.message }));
		}, [post]);

		const applyCurrency = useCallback((cur) => {
			post({ action: "setCurrency", currency: cur })
				.then((json) => setCurrency(CURRENCIES.some((c) => c.id === json.currency) ? json.currency : "RUB"))
				.catch((error) => setNotice({ kind: "error", key: "saveError", errorParam: error.message }));
		}, [post]);

		const clearChat = useCallback((sessionId) => {
			post({ action: "clearSession", session: sessionId })
				.then(() => {
					// The summary recomputes automatically via the sessions effect.
					setSessions((prev) => prev.filter((s) => s.sessionId !== sessionId));
					setClearedId(sessionId);
				})
				.catch((error) => setNotice({ kind: "error", key: "actionError", errorParam: error.message }));
		}, [post]);

		const exportJson = useCallback(() => {
			setNotice({ kind: "idle" });
			post({ action: "export" })
				.then((json) => {
					if (!json.data) throw new Error("no data");
					const blob = new Blob([JSON.stringify(json.data, null, 2)], { type: "application/json" });
					const url = URL.createObjectURL(blob);
					const a = document.createElement("a");
					a.href = url;
					a.download = "api-cost-state.json";
					document.body.appendChild(a);
					a.click();
					a.remove();
					URL.revokeObjectURL(url);
				})
				.catch((error) => setNotice({ kind: "error", key: "actionError", errorParam: error.message }));
		}, [post]);

		const importFiles = useCallback((e) => {
			const file = e.target.files && e.target.files[0];
			e.target.value = "";
			if (!file) return;
			setNotice({ kind: "idle" });
			file.text()
				.then((text) => {
					let data;
					try {
						data = JSON.parse(text);
					} catch {
						throw new Error("invalid JSON");
					}
					return post({ action: "import", data });
				})
				.then(() => {
					setNotice({ kind: "ok", key: "imported" });
					load();
				})
				.catch((error) => setNotice({ kind: "error", key: "importError", errorParam: error.message }));
		}, [post, load]);

		// Two-step confirmation for "clear all": the first click arms the button
		// (shows a destructive confirm state), the second click performs the clear.
		// The armed state auto-resets shortly after so a stale click can't wipe data.
		const requestClearAll = useCallback(() => {
			setConfirmClear((prev) => {
				const next = !prev;
				if (next) {
					setTimeout(() => setConfirmClear(false), 3500);
				}
				return next;
			});
		}, []);

		const clearAll = useCallback(() => {
			setConfirmClear(false);
			setNotice({ kind: "idle" });
			post({ action: "clearAll" })
				.then(() => {
					setSessions([]);
					setNotice({ kind: "ok", key: "clearedAll" });
				})
				.catch((error) => setNotice({ kind: "error", key: "actionError", errorParam: error.message }));
		}, [post]);

		const onClearAllClick = useCallback(() => {
			if (confirmClear) clearAll();
			else requestClearAll();
		}, [confirmClear, clearAll, requestClearAll]);

		const startRename = useCallback((s) => {
			setEditingId(s.sessionId);
			setDraftName(s.name || s.title || s.sessionId);
		}, []);

		const commitRename = useCallback((s) => {
			if (renameBusy.current) return;
			renameBusy.current = true;
			setEditingId(null);
			const name = (draftName || "").trim();
			post({ action: "setSessionName", session: s.sessionId, name })
				.then(() => {
					setSessions((prev) => prev.map((x) => (x.sessionId === s.sessionId ? { ...x, name } : x)));
					setNotice({ kind: "ok", key: "renamed" });
				})
				.catch((error) => setNotice({ kind: "error", key: "actionError", errorParam: error.message }))
				.finally(() => { renameBusy.current = false; });
		}, [post, draftName]);

		const setP = (key) => (e) => {
			const v = e.target.value.replace(",", ".");
			const n = Number(v);
			setPrices((prev) => ({ ...prev, [key]: Number.isFinite(n) && n >= 0 ? n : 0 }));
		};

		const errorText = (param) =>
			!param ? t("unknownError") : param === "authFailed" ? t("authFailed") : param;

		const CARD_STYLE = {
			border: "0.5px solid var(--dsw-alias-border-l4)",
			borderRadius: "var(--dsw-radius-md)",
			padding: "14px 16px",
			marginBottom: "16px",
		};
		const ROW_STYLE = {
			display: "flex",
			alignItems: "center",
			justifyContent: "space-between",
			gap: "12px",
			padding: "6px 0",
			borderBottom: "0.5px solid var(--dsw-alias-border-l2)",
		};
		const LABEL_STYLE = { color: "inherit", opacity: 0.75, fontSize: "13px" };
		const INPUT_STYLE = {
			width: "110px",
			boxSizing: "border-box",
			padding: "4px 8px",
			fontSize: "13px",
			background: "transparent",
			color: "inherit",
			border: "0.5px solid var(--dsw-alias-border-l4)",
			borderRadius: "var(--dsw-radius-sm)",
		};
		const BUTTON_CSS = [
			".dtc-btn {",
			"  box-sizing: border-box;",
			"  display: inline-flex;",
			"  align-items: center;",
			"  justify-content: center;",
			"  gap: 4px;",
			"  height: 32px;",
			"  padding: 0 12px;",
			"  border: none;",
			"  border-radius: var(--dsw-radius-md);",
			"  cursor: pointer;",
			"  font-size: 13px;",
			"  line-height: 20px;",
			"  background: var(--dsw-alias-button-primary-fill);",
			"  color: var(--dsw-alias-label-primary-foreground);",
			"}",
			".dtc-btn:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover); }",
			".dtc-btn:disabled { cursor: not-allowed; opacity: 0.4; }",
			".dtc-btn-ghost {",
			"  background: transparent;",
			"  color: inherit;",
			"  opacity: 0.75;",
			"  border: 0.5px solid var(--dsw-alias-border-l4);",
			"}",
			".dtc-btn-ghost:hover:not(:disabled) { background: var(--dsw-alias-fill-hover); opacity: 1; }",
			".dtc-btn-danger:hover:not(:disabled) { border-color: var(--dsw-alias-state-error-primary); color: var(--dsw-alias-state-error-primary); }",
			".dtc-rename {",
			"  background: transparent;",
			"  border: none;",
			"  cursor: pointer;",
			"  color: inherit;",
			"  opacity: 0.55;",
			"  font-size: 13px;",
			"  line-height: 1;",
			"  padding: 2px 4px;",
			"  border-radius: var(--dsw-radius-sm);",
			"  flex-shrink: 0;",
			"}",
			".dtc-rename:hover { opacity: 1; background: var(--dsw-alias-fill-hover); }",
			".dtc-seg {",
			"  display: inline-flex;",
			"  align-items: center;",
			"  justify-content: center;",
			"  min-width: 52px;",
			"  height: 32px;",
			"  padding: 0 12px;",
			"  border: 0.5px solid var(--dsw-alias-border-l4);",
			"  background: transparent;",
			"  color: inherit;",
			"  opacity: 0.7;",
			"  font-size: 13px;",
			"  line-height: 20px;",
			"  cursor: pointer;",
			"  user-select: none;",
			"}",
			".dtc-seg:first-child { border-radius: var(--dsw-radius-md) 0 0 var(--dsw-radius-md); }",
			".dtc-seg:last-child { border-radius: 0 var(--dsw-radius-md) var(--dsw-radius-md) 0; }",
			".dtc-seg + .dtc-seg { margin-left: -0.5px; }",
			".dtc-seg:hover:not(:disabled) { background: var(--dsw-alias-fill-hover); opacity: 1; }",
			".dtc-seg-active {",
			"  background: var(--dsw-alias-button-primary-fill);",
			"  color: var(--dsw-alias-label-primary-foreground);",
			"  opacity: 1;",
			"}",
			".dtc-toggle {",
			"  position: relative;",
			"  width: 42px;",
			"  height: 24px;",
			"  border-radius: 999px;",
			"  border: 0.5px solid var(--dsw-alias-border-l4);",
			"  background: var(--dsw-alias-fill-hover);",
			"  cursor: pointer;",
			"  padding: 0;",
			"  transition: background 0.15s ease;",
			"  flex-shrink: 0;",
			"}",
			".dtc-toggle::after {",
			"  content: \"\";",
			"  position: absolute;",
			"  top: 2px;",
			"  left: 2px;",
			"  width: 18px;",
			"  height: 18px;",
			"  border-radius: 999px;",
			"  background: var(--dsw-alias-label-primary-foreground);",
			"  transition: transform 0.15s ease;",
			"}",
			".dtc-toggle[aria-checked=\"true\"] {",
			"  background: var(--dsw-alias-state-success-primary);",
			"}",
			".dtc-toggle[aria-checked=\"true\"]::after { transform: translateX(18px); }",
			".dtc-toggle:focus-visible { outline: 2px solid var(--dsw-alias-border-accent); outline-offset: 2px; }",
			".dtc-skeleton {",
			"  display: block;",
			"  border-radius: var(--dsw-radius-sm);",
			"  background: linear-gradient(90deg, var(--dsw-alias-fill-hover) 25%, rgba(128,128,128,0.18) 50%, var(--dsw-alias-fill-hover) 75%);",
			"  background-size: 200% 100%;",
			"  animation: dtc-shimmer 1.2s infinite linear;",
			"}",
			"@keyframes dtc-shimmer {",
			"  0% { background-position: 200% 0; }",
			"  100% { background-position: -200% 0; }",
			"}",
			".dtc-btn-danger-armed {",
			"  border-color: var(--dsw-alias-state-error-primary) !important;",
			"  color: var(--dsw-alias-state-error-primary) !important;",
			"  background: var(--dsw-alias-fill-hover) !important;",
			"}",
			".dtc-filter-input {",
			"  min-width: 160px;",
			"  flex: 1 1 160px;",
			"  box-sizing: border-box;",
			"  padding: 6px 10px;",
			"  font-size: 13px;",
			"  background: transparent;",
			"  color: inherit;",
			"  border: 0.5px solid var(--dsw-alias-border-l4);",
			"  border-radius: var(--dsw-radius-md);",
			"}",
			".dtc-filter-input:focus-visible { outline: 2px solid var(--dsw-alias-border-accent); outline-offset: 1px; }",
			".dtc-select {",
			"  box-sizing: border-box;",
			"  height: 32px;",
			"  padding: 0 26px 0 10px;",
			"  font-size: 13px;",
			"  background: transparent;",
			"  color: inherit;",
			"  border: 0.5px solid var(--dsw-alias-border-l4);",
			"  border-radius: var(--dsw-radius-md);",
			"  cursor: pointer;",
			"}",
			".dtc-select option { color: #111; }",
		].join("\n");

		const numField = (key, label) =>
			h("div", { style: ROW_STYLE, key: key },
				h("span", { style: LABEL_STYLE }, label + " (" + fmtMoney(1, currency, language) + ")"),
				h("input", { style: INPUT_STYLE, type: "number", min: 0, step: "0.01", value: prices[key], onChange: setP(key) }),
			);

		const seg = (items, active, onPick) =>
			h("div", { style: { display: "inline-flex" } },
				items.map((it) =>
					h("button", {
						key: it.id,
						type: "button",
						className: "dtc-seg" + (active === it.id ? " dtc-seg-active" : ""),
						"aria-pressed": active === it.id ? "true" : "false",
						onClick: () => onPick(it.id),
					}, it.label || it.symbol || t(it.labelKey)),
				),
			);

		const ratesRows = rates
			? CURRENCIES.filter((c) => c.id !== "USD").map((c) =>
				h("div", { style: { ...ROW_STYLE, borderBottom: "none" }, key: c.id },
					h("span", { style: LABEL_STYLE }, t("rateOneUsd") + c.symbol),
					h("span", { style: { fontSize: "13px" } }, Number(rates[c.id] || 0).toFixed(4)),
				),
			)
			: null;

		const summaryRows = summary
			? [
				h("div", { style: { ...ROW_STYLE, borderBottom: "none" }, key: "count" },
					h("span", { style: LABEL_STYLE }, t("summaryChats")),
					h("span", { style: { fontSize: "13px", fontWeight: 600 } }, String(summary.count)),
				),
				h("div", { style: { ...ROW_STYLE, borderBottom: "none" }, key: "cost" },
					h("span", { style: LABEL_STYLE }, t("summaryCost")),
					h("span", { style: { fontSize: "13px", fontWeight: 600 } }, fmtMoney(convertRub(summary.costRub, currency, rates), currency, language, true)),
				),
				h("div", { style: { ...ROW_STYLE, borderBottom: "none" }, key: "in" },
					h("span", { style: LABEL_STYLE }, t("summaryInput")),
					h("span", { style: { fontSize: "13px" } }, fmtTokens(summary.inputTokens, language)),
				),
				h("div", { style: { ...ROW_STYLE, borderBottom: "none" }, key: "out" },
					h("span", { style: LABEL_STYLE }, t("summaryOutput")),
					h("span", { style: { fontSize: "13px" } }, fmtTokens(summary.outputTokens, language)),
				),
				h("div", { style: { ...ROW_STYLE, borderBottom: "none" }, key: "cache" },
					h("span", { style: LABEL_STYLE }, t("summaryCache")),
					h("span", { style: { fontSize: "13px" } }, fmtTokens(summary.cacheReadTokens + summary.cacheWriteTokens, language)),
				),
			]
			: null;

		const noticeBlock = notice.kind === "ok"
			? h("span", { "aria-live": "polite", style: { fontSize: "13px", opacity: 0.85 } }, t(notice.key))
			: notice.kind === "error"
				? h("span", { "aria-live": "polite", style: { fontSize: "13px", color: "var(--dsw-alias-state-error-primary)" } }, t(notice.key, { error: errorText(notice.errorParam) }))
				: null;

		const chartMax = days.length ? days.reduce((m, d) => Math.max(m, d.costRub), 0) : 0;
		// Show ~6 evenly spaced date labels so tight 20-column bars never overlap.
		const dayLabelStep = Math.max(1, Math.ceil(days.length / 6));

		// Skeleton placeholders shown while data is loading (instead of a plain
		// "loading" text), plus an error banner with a retry action.
		const skeletonBar = (w, height, style) =>
			h("div", { className: "dtc-skeleton", style: { width: w, height, ...(style || {}) } });
		const skeletonRows = () =>
			[0, 1, 2].map((i) =>
				h("div", { key: i, style: { display: "flex", alignItems: "center", gap: "10px", padding: "6px 0" } },
					skeletonBar("100%", "14px"),
					skeletonBar("72px", "20px"),
				),
			);
		const errorBanner = loadError
			? h("div", {
				style: {
					border: "0.5px solid var(--dsw-alias-state-error-primary)",
					color: "var(--dsw-alias-state-error-primary)",
					borderRadius: "var(--dsw-radius-md)",
					padding: "10px 12px",
					marginBottom: "16px",
					display: "flex",
					alignItems: "center",
					justifyContent: "space-between",
					gap: "12px",
				},
			},
				h("span", null, t("loadError") + (typeof loadError === "string" && loadError !== "error" ? ": " + loadError : "")),
				h("button", { type: "button", className: "dtc-btn dtc-btn-ghost", onClick: () => { setLoaded(false); load(); } }, t("retry")),
			)
			: null;

		// Filter + sort applied to the chat list (client-side, reacts instantly).
		const visibleSessions = (() => {
			const q = filterText.trim().toLowerCase();
			let list = sessions;
			if (q) {
				list = sessions.filter((s) =>
					((s.name || "").toLowerCase().includes(q)) ||
					((s.title || "").toLowerCase().includes(q)) ||
					((s.sessionId || "").toLowerCase().includes(q)),
				);
			}
			const arr = list.slice();
			arr.sort((a, b) => {
				if (sortBy === "name") {
					const na = (a.name || a.title || a.sessionId || "").toLowerCase();
					const nb = (b.name || b.title || b.sessionId || "").toLowerCase();
					return na.localeCompare(nb);
				}
				if (sortBy === "date") return (b.lastActive || 0) - (a.lastActive || 0);
				return (b.costRub || 0) - (a.costRub || 0);
			});
			return arr;
		})();

		return h("div", { style: { maxWidth: "720px" } },
			h("style", null, BUTTON_CSS),
			h("p", { style: { marginTop: 0, opacity: 0.75, fontSize: "13px" } }, t("desc")),
			errorBanner,

			// Language
			h("div", { style: CARD_STYLE },
				h("div", { style: { fontWeight: 600, marginBottom: "8px" } }, t("languageTitle")),
				!loaded
					? skeletonBar("150px", "32px")
					: seg(LANGUAGES, language, applyLanguage),
				!loaded ? null : h("p", { style: { marginTop: "8px", marginBottom: 0, opacity: 0.6, fontSize: "12px" } }, t("langRestartHint")),
			),

			// Currency
			h("div", { style: CARD_STYLE },
				h("div", { style: { fontWeight: 600, marginBottom: "8px" } }, t("currencyTitle")),
				!loaded
					? skeletonBar("150px", "32px")
					: seg(CURRENCIES, currency, applyCurrency),
			),

			// Rates
			h("div", { style: CARD_STYLE },
				h("div", { style: { fontWeight: 600, marginBottom: "4px" } }, t("ratesTitle")),
				h("p", { style: { marginTop: 0, opacity: 0.6, fontSize: "12px" } }, t("ratesAuto")),
				!loaded
					? skeletonBar("100%", "36px")
					: rates === null
						? h("p", { style: { opacity: 0.6 } }, t("ratesUnavailable"))
						: h("div", null, ratesRows),
			),

			// Summary
			h("div", { style: CARD_STYLE },
				h("div", { style: { fontWeight: 600, marginBottom: "4px" } }, t("summaryTitle")),
				!loaded
					? skeletonRows()
					: h("div", null, summaryRows),
			),

			// Enabled switch
			h("div", { style: CARD_STYLE },
				h("div", { style: { fontWeight: 600, marginBottom: "4px" } }, t("enabledLabel")),
				!loaded
					? skeletonBar("120px", "24px")
					: h("div", { style: { ...ROW_STYLE, borderBottom: "none", alignItems: "center" } },
						h("span", { style: LABEL_STYLE }, enabled ? t("enabledOn") : t("enabledOff")),
						h("button", {
							type: "button",
							role: "switch",
							className: "dtc-toggle",
							"aria-checked": enabled ? "true" : "false",
							"aria-label": t("enabledLabel"),
							onClick: toggleEnabled,
						}),
					),
			),

			// Prices
			h("div", { style: CARD_STYLE },
				h("div", { style: { fontWeight: 600, marginBottom: "4px" } }, t("pricesTitle")),
				numField("input", t("priceInput")),
				numField("output", t("priceOutput")),
				numField("cache", t("priceCache")),
				h("div", { style: { display: "flex", alignItems: "center", gap: "12px", marginTop: "12px" } },
					h("button", { className: "dtc-btn", disabled: saving, onClick: savePrices },
						saving ? t("saving") : t("save")),
					noticeBlock,
				),
			),

			// Daily chart — line chart (SVG) with a period toggle (20/60/90 days)
			h("div", { style: CARD_STYLE },
				h("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px", flexWrap: "wrap", marginBottom: "8px" } },
					h("div", { style: { fontWeight: 600 } }, t("chartTitle")),
					!loaded
						? null
						: h("div", { style: { display: "inline-flex" } },
							CHART_PERIODS.map((p) =>
								h("button", {
									key: p,
									type: "button",
									className: "dtc-seg" + (period === p ? " dtc-seg-active" : ""),
									"aria-pressed": period === p ? "true" : "false",
									title: t("chartPeriod") + ": " + t("periodDays", { n: p }),
									onClick: () => setPeriod(p),
								}, t("periodDays", { n: p })),
							),
						),
				),
				!loaded
					? skeletonBar("100%", "180px")
					: days.length === 0
						? h("p", { style: { opacity: 0.6 } }, t("chartEmpty"))
						: (() => {
							const W = 600, H = 180, PL = 48, PR = 12, PT = 14, PB = 26;
							const plotW = W - PL - PR;
							const plotH = H - PT - PB;
							const stepX = days.length > 1 ? plotW / (days.length - 1) : 0;
							const maxVal = chartMax > 0 ? chartMax : 1;
							// Y-axis ticks (0, 1/3, 2/3, max) in the selected currency.
							const yTicks = [0, 1 / 3, 2 / 3, 1].map((r) => ({
								v: r * maxVal,
								y: PT + plotH - r * plotH,
							}));
							const pt = (d, i) => ({
								x: PL + (days.length > 1 ? i * stepX : plotW / 2),
								y: PT + plotH - (d.costRub / maxVal) * plotH,
							});
							const pts = days.map(pt);
							const line = pts.map((p, i) => (i === 0 ? "M" : "L") + p.x.toFixed(1) + "," + p.y.toFixed(1)).join(" ");
							const area = line + " L" + pts[pts.length - 1].x.toFixed(1) + "," + (PT + plotH) + " L" + pts[0].x.toFixed(1) + "," + (PT + plotH) + " Z";
							return h("div", { style: { position: "relative" } },
								h("svg", { viewBox: "0 0 " + W + " " + H, style: { width: "100%", height: "auto", display: "block", overflow: "visible" } },
									h("defs", null,
										h("linearGradient", { id: "dtc-chart-fill", x1: "0", y1: "0", x2: "0", y2: "1" },
											h("stop", { offset: "0%", stopColor: "var(--dsw-alias-button-primary-fill)", stopOpacity: "0.35" }),
											h("stop", { offset: "100%", stopColor: "var(--dsw-alias-button-primary-fill)", stopOpacity: "0.02" }),
										),
									),
									// Y-axis grid + labels (left, in selected currency)
									yTicks.map((tk) =>
										h("g", { key: "yt" + tk.y },
											h("line", { x1: PL, y1: tk.y, x2: W - PR, y2: tk.y, stroke: "var(--dsw-alias-border-l2)", strokeWidth: "0.5", strokeDasharray: "3 3", opacity: 0.5 }),
											h("text", { x: PL - 6, y: tk.y + 3, textAnchor: "end", style: { fontSize: "10px", opacity: 0.6, fill: "currentColor" } },
												fmtMoney(convertRub(tk.v, currency, rates), currency, language)),
										),
									),
									h("path", { d: area, fill: "url(#dtc-chart-fill)" }),
									h("path", { d: line, fill: "none", stroke: "var(--dsw-alias-button-primary-fill)", strokeWidth: "2.5", strokeLinejoin: "round", strokeLinecap: "round" }),
									pts.map((p, i) =>
										h("circle", { key: "c" + i, cx: p.x, cy: p.y, r: "3.5", fill: "var(--dsw-alias-button-primary-fill)", opacity: 0.9 }),
									),
									// Invisible hotspot (large) around each point for easy hover
									pts.map((p, i) =>
										h("circle", {
											key: "h" + i,
											cx: p.x,
											cy: p.y,
											r: "14",
											fill: "transparent",
											style: { cursor: "pointer" },
											onMouseEnter: () => {
												clearTimeout(chartTipRef.current);
												chartTipRef.current = setTimeout(() => setActiveChart(i), 250);
											},
											onMouseLeave: () => {
												clearTimeout(chartTipRef.current);
												setActiveChart(null);
											},
										}),
									),
									days.map((d, i) =>
										(i % dayLabelStep === 0 || i === days.length - 1)
											? h("text", { key: "l" + i, x: pt(d, i).x, y: H - 8, textAnchor: "middle", style: { fontSize: "10px", opacity: 0.6, fill: "currentColor" } }, String(d.date).slice(5))
											: null,
									),
								),
								activeChart !== null && days[activeChart]
									? h("div", {
										ref: chartTipRef,
										style: {
											position: "absolute",
											left: pt(days[activeChart], activeChart).x + "px",
											top: pt(days[activeChart], activeChart).y + "px",
											transform: "translate(-50%, -130%)",
											pointerEvents: "none",
											background: "var(--dsw-alias-bg-overlay)",
											border: "1px solid var(--dsw-alias-border-l2)",
											borderRadius: "var(--dsw-radius-md)",
											padding: "4px 8px",
											fontSize: "12px",
											whiteSpace: "nowrap",
											boxShadow: "0 4px 12px rgba(0,0,0,0.2)",
											zIndex: 20,
										},
									}, days[activeChart].date + ": " + fmtMoney(convertRub(days[activeChart].costRub, currency, rates), currency, language, true))
									: null,
							);
						})(),
			),

			// Chats
			h("div", { style: CARD_STYLE },
				h("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px", flexWrap: "wrap", marginBottom: "8px" } },
					h("div", { style: { fontWeight: 600 } }, t("sessionsTitle")),
					loaded
						? h("div", { style: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" } },
							h("input", {
								className: "dtc-filter-input",
								type: "search",
								placeholder: t("filterPlaceholder"),
								value: filterText,
								onChange: (e) => { setFilterText(e.target.value); setConfirmClear(false); },
								"aria-label": t("filterPlaceholder"),
							}),
							h("select", {
								className: "dtc-select",
								value: sortBy,
								onChange: (e) => { setSortBy(e.target.value); setConfirmClear(false); },
								"aria-label": t("sortBy"),
							},
								h("option", { value: "cost" }, t("sortCost")),
								h("option", { value: "name" }, t("sortName")),
								h("option", { value: "date" }, t("sortDate")),
							),
							seg(RANGES, range, (r) => { setRange(r); setConfirmClear(false); setNotice({ kind: "idle" }); }),
							h("button", { className: "dtc-btn dtc-btn-ghost", onClick: exportJson, title: t("exportBtn") }, t("exportBtn")),
							h("button", { className: "dtc-btn dtc-btn-ghost", onClick: () => fileRef.current && fileRef.current.click() }, t("importBtn")),
							h("button", {
								className: "dtc-btn dtc-btn-ghost dtc-btn-danger" + (confirmClear ? " dtc-btn-danger-armed" : ""),
								onClick: onClearAllClick,
								title: confirmClear ? t("confirmClearAll") : t("clearAllBtn"),
								"aria-label": confirmClear ? t("confirmClearAll") : t("clearAllBtn"),
							}, confirmClear ? t("confirmClearShort") : t("clearAllBtn")),
							h("input", { ref: fileRef, type: "file", accept: "application/json,.json", style: { display: "none" }, onChange: importFiles }),
						)
						: null,
				),
				!loaded
					? skeletonRows()
					: visibleSessions.length === 0
						? h("p", { style: { opacity: 0.6 } }, t("sessionsEmpty"))
						: visibleSessions.map((s) =>
							h("div", { style: ROW_STYLE, key: s.sessionId },
								h("div", { style: { display: "flex", flexDirection: "column", minWidth: 0, flex: 1 } },
									editingId === s.sessionId
										? h("input", {
											type: "text",
											autoFocus: true,
											value: draftName,
											onChange: (e) => setDraftName(e.target.value),
											onKeyDown: (e) => {
												if (e.key === "Enter") commitRename(s);
												else if (e.key === "Escape") { renameBusy.current = true; setEditingId(null); setTimeout(() => { renameBusy.current = false; }, 0); }
											},
											onBlur: () => commitRename(s),
											style: { ...INPUT_STYLE, width: "100%", boxSizing: "border-box" },
										})
										: h("div", { style: { display: "flex", alignItems: "center", gap: "6px", minWidth: 0 } },
											h("span", {
												style: { fontSize: "13px", fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", cursor: "pointer" },
												title: s.sessionId,
												onClick: () => startRename(s),
											}, s.name || s.title || s.sessionId),
											h("button", {
												type: "button",
												className: "dtc-rename",
												title: t("rename"),
												"aria-label": t("rename"),
												onClick: () => startRename(s),
											}, "✎"),
										),
									h("span", { style: { fontSize: "12px", opacity: 0.6, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } },
										s.sessionId + " · " + fmtMoney(convertRub(s.costRub, currency, rates), currency, language, true) + " · " + fmtTokens(s.inputTokens + s.outputTokens, language) + " " + t("tokUnit")),
								),
								h("button", {
									className: "dtc-btn dtc-btn-ghost",
									onClick: () => clearChat(s.sessionId),
								}, clearedId === s.sessionId ? t("cleared") : t("clearChat")),
							),
						),
			),
		);
	}

	// The plugin's display name is a fixed English brand so international users
	// recognize it regardless of the selected UI language. The Language selector
	// only translates the content inside the section, not the product name.
	const BRAND = "API Cost";

	function apply(ctx) {
		ctx.effect(() => ctx.locale.register(NS, DICTS), "api-cost: dictionaries");
		ctx.slots.inject("settings.section", () => ctx.slots.register({
			name: "settings.section",
			id: "api-cost",
			order: 40,
			locale: NS,
			label: () => BRAND,
		}, TokenCostSection));
		ctx.slots.inject("conversation.session.header.utilities", () => ctx.slots.register({
			name: "conversation.session.header.utilities",
			id: "api-cost",
			order: 40,
			locale: NS,
			label: () => BRAND,
		}, TokenCostChip));
	}

	exports.name = NS;
	exports.inject = inject;
	exports.apply = apply;
	exports.DICTS = DICTS;
	return module.exports;
}
});
