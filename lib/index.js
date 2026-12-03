/**
 * dsh-api-cost host entry.
 *
 * Counts real API token usage from session events (`assistant/message` events
 * carry `usage` reported by the provider) and turns it into a cost using
 * user-configured prices per 1M tokens (input / output / cache).
 *
 * Model:
 * - Cost is tracked **per session (per chat)**, keyed by session id.
 * - The cost of an event is computed from the prices in effect at that moment
 *   and accumulated into the session's total. Totals are never recomputed from
 *   token counts, so changing prices never rewrites already-spent amounts.
 * - A global `enabled` switch lets the user pause counting entirely (e.g. for
 *   free APIs). While disabled no usage is accumulated.
 * - `language` (ru/en) and `currency` (RUB/USD/EUR/CNY) are user preferences
 *   served to the UI. Live exchange rates are fetched from a free, open API
 *   (cbr-xml-daily.ru) and cached for an hour.
 *
 * Added behaviour (this version):
 * - Migration from the legacy state format (a `days` key holding per-day
 *   aggregate records) into the current `sessions` model, plus defaulting of
 *   `language`/`currency` when absent.
 * - History is bounded: zero/null sessions are pruned and at most
 *   `MAX_SESSIONS` (200) chats are kept (top by cost).
 * - Per-session `lastActive` timestamp enables a "today" vs "all time" range.
 * - A summary (totals across the selected range) is computed for the UI.
 * - Settings + statistics can be exported to / imported from JSON.
 * - A batch "clear all chats" operation..
 *
 * State is persisted to a JSON file under the DSH home directory and served to
 * the settings panel + composer indicator through a fenced /api route.
 */

import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

export const name = 'api-cost'

const HOME_ENV = 'DSH_HOME'
const HOME_DIR_NAME = '.dsh'
const STATE_FILE_NAME = 'token-cost-state.json'
const ROUTE_PATH = '/api/token-cost'
const STATE_VERSION = 3
const MAX_SESSIONS = 200
const MAX_DAYS = 90
const MAX_CHART_DAYS = 20

const LANGUAGES = ['ru', 'en']
const CURRENCIES = ['RUB', 'USD', 'EUR', 'CNY']
const DEFAULT_LANGUAGE = 'ru'
const DEFAULT_CURRENCY = 'RUB'

/**
 * Official Russian Central Bank daily exchange-rate API (no key). Serves the
 * daily `ValCurs` document in XML with the official RUB rates per currency.
 * Base currency for the UI remains USD (derived from the RUB/USD rate).
 */
const RATES_URL = 'https://www.cbr-xml-daily.ru/daily_utf8.xml'
const RATES_TTL_MS = 60 * 60 * 1000 // 1 hour

/** Prices (in the user's chosen currency) per 1M tokens. */
const DEFAULT_PRICES = {
  input: 0,
  output: 0,
  cache: 0,
}

/** Host error messages, translated by the stored UI language (ru/en). */
const HOST_ERRORS = {
  ru: {
    badBody: 'тело запроса должно быть JSON',
    sessionRequired: 'требуется идентификатор сессии',
    unknownAction: 'неизвестное действие',
    importFailed: 'ошибка импорта',
    invalidData: 'недопустимые данные',
  },
  en: {
    badBody: 'request body must be JSON',
    sessionRequired: 'session is required',
    unknownAction: 'unknown action',
    importFailed: 'import failed',
    invalidData: 'invalid data',
  },
}

/** Resolve a host error message for the stored language. */
function hostError(language, key) {
  const dict = HOST_ERRORS[language] || HOST_ERRORS.ru
  return dict[key] || key
}

/** Fresh (empty) per-session record. */
function emptySession() {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costRub: 0,
    lastActive: 0,
    name: '',
  }
}

/** Coerce a token/cost field; NaN / negative / missing → 0. */
function num(v) {
  const n = Number(v)
  return Number.isFinite(n) && n >= 0 ? n : 0
}

/** True when a session carries no meaningful spend (all zeros). */
function isZeroSession(s) {
  return (
    !s ||
    (!s.costRub &&
      !s.inputTokens &&
      !s.outputTokens &&
      !s.cacheReadTokens &&
      !s.cacheWriteTokens &&
      !s.lastActive)
  )
}

/**
 * Normalise one session record from untrusted input (migration / import).
 * All numeric fields are coerced, `lastActive` falls back to the record's date
 * string when not explicitly present.
 */
function normalizeSession(rec, dateStr) {
  const src = rec && typeof rec === 'object' ? rec : {}
  let lastActive = num(src.lastActive)
  if (!lastActive && dateStr) {
    const parsed = Date.parse(String(dateStr))
    if (Number.isFinite(parsed)) lastActive = parsed
  }
  return {
    inputTokens: num(src.inputTokens),
    outputTokens: num(src.outputTokens),
    cacheReadTokens: num(src.cacheReadTokens),
    cacheWriteTokens: num(src.cacheWriteTokens),
    costRub: num(src.costRub),
    lastActive,
    name: typeof src.name === 'string' ? src.name.slice(0, 200) : '',
  }
}

/**
 * Migrate a legacy state object (`days` → `sessions`).
 *
 * Legacy format (pre-v3) stored per-day aggregate records under a `days` key:
 *
 *   { version: 2, enabled, language, currency, prices,
 *     days: { "2026-11-15": { inputTokens, outputTokens, cacheReadTokens,
 *                              cacheWriteTokens, costRub } } }
 *
 * Each flat day record becomes one session keyed `day/<YYYY-MM-DD>`. A legacy
 * `days` entry that itself maps sessionId → record (nested variant) is also
 * flattened. Returns the migrated sessions map and whether anything changed.
 */
function migrateDays(raw) {
  const sessions = {}
  let changed = false
  if (!raw || typeof raw !== 'object' || !raw.days || typeof raw.days !== 'object') {
    return { sessions, changed }
  }
  for (const [date, rec] of Object.entries(raw.days)) {
    if (!rec || typeof rec !== 'object') continue
    const isFlat = ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'costRub', 'lastActive'].some((k) => k in rec)
    if (isFlat) {
      sessions['day/' + date] = normalizeSession(rec, date)
    } else {
      for (const [sid, sr] of Object.entries(rec)) {
        if (sr && typeof sr === 'object') sessions[sid] = normalizeSession(sr, date)
      }
    }
    changed = true
  }
  return { sessions, changed }
}

/** Drop zero sessions and cap to the top MAX_SESSIONS by cost (then recency). */
function pruneSessions(sessions) {
  const out = {}
  for (const [id, s] of Object.entries(sessions)) {
    if (isZeroSession(s)) continue
    out[id] = s
  }
  const arr = Object.entries(out).sort((a, b) => {
    const byCost = (b[1].costRub || 0) - (a[1].costRub || 0)
    if (byCost !== 0) return byCost
    return (b[1].lastActive || 0) - (a[1].lastActive || 0)
  })
  const capped = {}
  const limit = Math.min(arr.length, MAX_SESSIONS)
  for (let i = 0; i < limit; i++) capped[arr[i][0]] = arr[i][1]
  return capped
}

/** Local calendar-date key (YYYY-MM-DD) for a timestamp. */
function dayKey(ts) {
  const d = ts ? new Date(ts) : new Date()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return d.getFullYear() + '-' + m + '-' + day
}

/**
 * Resolve a session's system title (the DSH-generated header, i.e. the name
 * shown in the left panel) so the UI can show a real chat name instead of a raw
 * session id.
 *
 * The sessionTitle/sessions services are injected into the fetch handler's
 * `host` (not the outer `ctx`), so we consult both surfaces here. Prefers the
 * sessionTitle service, falling back to the live session's title projection.
 * Never throws.
 */
function systemTitle(ctx, sessionId, services) {
  const sources = [services, ctx]
  // First, resolve the live session object from any sessions service.
  let sess = null
  for (const src of sources) {
    try {
      const S = src && src.sessions
      if (S && typeof S.get === 'function') {
        const v = S.get(sessionId)
        if (v && typeof v === 'object') {
          sess = v
          break
        }
      }
    } catch {
      /* ignore */
    }
  }
  // Then ask a sessionTitle service (with the session id, or the object).
  for (const src of sources) {
    try {
      const ST = src && src.sessionTitle
      if (ST && typeof ST.get === 'function') {
        const t = ST.get(sess || sessionId)
        if (t && String(t).trim()) return String(t).trim()
      }
    } catch {
      /* ignore */
    }
  }
  // Fall back to the session's title projection.
  if (sess) {
    try {
      const proj = sess.projections && sess.projections.values
      const vals = typeof proj === 'function' ? proj() : proj
      const t = (vals && (vals.title || vals.sessionTitle || vals['session.title'])) || ''
      if (typeof t === 'string' && t.trim()) return t.trim()
    } catch {
      /* ignore */
    }
  }
  return ''
}

/** True when a timestamp falls on the current calendar day (local time). */
function isToday(ts) {
  if (!ts) return false
  const d = new Date(ts)
  const n = new Date()
  return d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate()
}

/** Totals across a set of sessions (the given map is assumed pre-filtered). */
function summarize(sessions) {
  let inputTokens = 0
  let outputTokens = 0
  let cacheReadTokens = 0
  let cacheWriteTokens = 0
  let costRub = 0
  let count = 0
  for (const s of Object.values(sessions)) {
    inputTokens += s.inputTokens || 0
    outputTokens += s.outputTokens || 0
    cacheReadTokens += s.cacheReadTokens || 0
    cacheWriteTokens += s.cacheWriteTokens || 0
    costRub += s.costRub || 0
    if (!isZeroSession(s)) count++
  }
  return {
    count,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    costRub,
  }
}

/**
 * Resolve the harness home exactly as the built-in instruction loader does:
 * a non-blank $DSH_HOME wins, otherwise ~/.dsh.
 */
function resolveHome() {
  const configured = process.env[HOME_ENV]
  const chosen =
    configured !== undefined && configured.trim().length > 0
      ? configured
      : join(homedir(), HOME_DIR_NAME)
  return resolve(chosen)
}

class TokenCostStore {
  constructor(file) {
    this.file = file
    this.data = this.load()
    this.pending = false
  }

  load() {
    const base = {
      version: STATE_VERSION,
      enabled: true,
      language: DEFAULT_LANGUAGE,
      currency: DEFAULT_CURRENCY,
      prices: { ...DEFAULT_PRICES },
      sessions: {},
      days: {},
      daysBySession: {},
    }
    try {
      if (existsSync(this.file)) {
        const raw = JSON.parse(readFileSync(this.file, 'utf8'))
        if (raw && typeof raw === 'object') {
          let sessions = {}
          let changed = false
          if (raw.sessions && typeof raw.sessions === 'object') {
            for (const [id, rec] of Object.entries(raw.sessions)) {
              sessions[id] = normalizeSession(rec)
            }
          } else {
            const migrated = migrateDays(raw)
            sessions = migrated.sessions
            changed = migrated.changed
          }
          sessions = pruneSessions(sessions)
          changed = changed || Object.keys(sessions).length !== Object.keys(raw.sessions || {}).length
          const days = {}
          if (raw.days && typeof raw.days === 'object') {
            for (const [d, v] of Object.entries(raw.days)) {
              const n = Number(v)
              if (Number.isFinite(n) && n >= 0) days[d] = n
            }
          }
          // Per-session daily spend (for each chat's personal mini-chart).
          const daysBySession = {}
          if (raw.daysBySession && typeof raw.daysBySession === 'object') {
            for (const [id, dm] of Object.entries(raw.daysBySession)) {
              if (!dm || typeof dm !== 'object') continue
              const norm = {}
              for (const [d, v] of Object.entries(dm)) {
                const n = Number(v)
                if (Number.isFinite(n) && n >= 0) norm[d] = n
              }
              if (Object.keys(norm).length) daysBySession[id] = norm
            }
          }
          const state = {
            version: STATE_VERSION,
            enabled: typeof raw.enabled === 'boolean' ? raw.enabled : true,
            language: LANGUAGES.includes(raw.language) ? raw.language : DEFAULT_LANGUAGE,
            currency: CURRENCIES.includes(raw.currency) ? raw.currency : DEFAULT_CURRENCY,
            prices: { ...DEFAULT_PRICES, ...(raw.prices || {}) },
            sessions,
            days,
            daysBySession,
          }
          // Persist the upgraded shape so the file is rewritten in the new format.
          if (changed) {
            const prior = this.data
            this.data = state
            if (prior) this.pending = false
            this.save()
          }
          return state
        }
      }
    } catch {
      /* malformed state → start fresh */
    }
    return base
  }

  save() {
    if (this.pending) return
    this.pending = true
    // Fire-and-forget; the volume is small. Guarded to avoid redundant writes.
    try {
      const dir = resolve(this.file, '..')
      mkdirSync(dir, { recursive: true })
      writeFileSync(this.file, JSON.stringify(this.data, null, 2), 'utf8')
    } catch {
      /* non-fatal: next write retries */
    } finally {
      this.pending = false
    }
  }

  session(sessionId) {
    if (!this.data.sessions[sessionId]) {
      this.data.sessions[sessionId] = emptySession()
    }
    return this.data.sessions[sessionId]
  }

  /**
   * Account one provider-reported token usage record for a session.
   * Billing model (DeepSeek): prompt tokens split into cache-hit / cache-miss;
   * billed input = miss, billed cache = hit (+ any writes).
   *
   * Cost is computed from the prices in effect NOW and accumulated into the
   * session's running total. It is never recomputed later, so changing prices
   * only affects future events.
   */
  addUsage(sessionId, usage) {
    if (!this.data.enabled) return
    const s = this.session(sessionId)
    const input = num(usage.inputTokens)
    const output = num(usage.outputTokens)
    const cacheRead = num(usage.cacheReadTokens)
    const cacheWrite = num(usage.cacheWriteTokens)
    const inputMiss = Math.max(0, input - cacheRead)
    const p = this.data.prices
    const cost =
      (inputMiss / 1e6) * (p.input || 0) +
      (output / 1e6) * (p.output || 0) +
      ((cacheRead + cacheWrite) / 1e6) * (p.cache || 0)
    s.inputTokens += input
    s.outputTokens += output
    s.cacheReadTokens += cacheRead
    s.cacheWriteTokens += cacheWrite
    s.costRub += cost
    s.lastActive = Date.now()
    if (cost > 0) {
      const k = dayKey(Date.now())
      this.data.days[k] = (this.data.days[k] || 0) + cost
      if (!this.data.daysBySession) this.data.daysBySession = {}
      if (!this.data.daysBySession[sessionId]) this.data.daysBySession[sessionId] = {}
      const sDays = this.data.daysBySession[sessionId]
      sDays[k] = (sDays[k] || 0) + cost
      // Keep each session's personal series bounded to the longest window (90d).
      const sKeys = Object.keys(sDays).sort()
      if (sKeys.length > MAX_DAYS) {
        const overflow = sKeys.length - MAX_DAYS
        for (let i = 0; i < overflow; i++) delete sDays[sKeys[i]]
      }
    }
    const dayEntries = Object.entries(this.data.days)
    if (dayEntries.length > MAX_DAYS) {
      dayEntries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
      const overflow = dayEntries.length - MAX_DAYS
      for (let i = 0; i < overflow; i++) delete this.data.days[dayEntries[i][0]]
    }
    this.data.sessions = pruneSessions(this.data.sessions)
    this.pruneDaysBySession()
    this.save()
  }

  /**
   * Drop per-session series for chats that no longer exist and cap the total
   * number of stored day entries so the record never grows without bound.
   */
  pruneDaysBySession() {
    const dbs = this.data.daysBySession
    if (!dbs || typeof dbs !== 'object') return
    for (const id of Object.keys(dbs)) {
      if (!this.data.sessions[id]) {
        delete dbs[id]
        continue
      }
      const keys = Object.keys(dbs[id]).sort()
      if (keys.length > MAX_DAYS) {
        const overflow = keys.length - MAX_DAYS
        for (let i = 0; i < overflow; i++) delete dbs[id][keys[i]]
      }
    }
  }

  clearSession(sessionId) {
    if (this.data.sessions[sessionId]) {
      delete this.data.sessions[sessionId]
    }
    if (this.data.daysBySession) {
      delete this.data.daysBySession[sessionId]
    }
    this.save()
  }

  clearAll() {
    this.data.sessions = {}
    this.data.days = {}
    this.data.daysBySession = {}
    this.save()
    return true
  }

  setPrices(prices) {
    const next = { ...this.data.prices }
    for (const key of ['input', 'output', 'cache']) {
      const v = Number(prices?.[key])
      if (Number.isFinite(v) && v >= 0) next[key] = v
    }
    this.data.prices = next
    this.save()
    return next
  }

  setEnabled(value) {
    this.data.enabled = Boolean(value)
    this.save()
    return this.data.enabled
  }

  setLanguage(value) {
    const language = LANGUAGES.includes(value) ? value : DEFAULT_LANGUAGE
    this.data.language = language
    this.save()
    return language
  }

  setCurrency(value) {
    const currency = CURRENCIES.includes(value) ? value : DEFAULT_CURRENCY
    this.data.currency = currency
    this.save()
    return currency
  }

  /** Set a user-facing display name for a session (inline rename). */
  setSessionName(sessionId, name) {
    const s = this.session(sessionId)
    s.name = String(name == null ? '' : name).trim().slice(0, 200)
    this.save()
    return s
  }

  /**
   * Build a daily spend series ascending by date. Always returns the last
   * `period` calendar days (default MAX_CHART_DAYS), filling days without spend
   * with 0 so the columns gradually populate instead of jumping from a single
   * bar. `period` is clamped to [1, MAX_DAYS].
   */
  buildSeries(map, period) {
    const n = Math.max(1, Math.min(period || MAX_CHART_DAYS, MAX_DAYS))
    const out = []
    const now = new Date(Date.now())
    for (let i = n - 1; i >= 0; i--) {
      const t = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i).getTime()
      const key = dayKey(t)
      out.push({ date: key, costRub: Number(map && map[key]) || 0 })
    }
    return out
  }

  /** Overall daily spend series across all chats. */
  getDays(period) {
    return this.buildSeries(this.data.days || {}, period)
  }

  /** Per-chat daily spend series for a single session (a personal mini-chart). */
  getDaysForSession(sessionId, period) {
    const dbs = this.data.daysBySession || {}
    return this.buildSeries(dbs[sessionId] || {}, period)
  }

  /** Sessions for a range ('today' | 'all'), sorted by cost (then recency). */
  listSessions(range) {
    const all = this.data.sessions
    const entries = Object.entries(all).filter(([, s]) =>
      range === 'today' ? isToday(s.lastActive) : true,
    )
    return entries
      .sort((a, b) => {
        const byCost = (b[1].costRub || 0) - (a[1].costRub || 0)
        if (byCost !== 0) return byCost
        return (b[1].lastActive || 0) - (a[1].lastActive || 0)
      })
      .map(([sessionId, s]) => ({ sessionId, ...s }))
  }

  /** Summary totals across the range. */
  summary(range) {
    const filtered = {}
    for (const [id, s] of Object.entries(this.data.sessions)) {
      if (range === 'today' && !isToday(s.lastActive)) continue
      filtered[id] = s
    }
    return summarize(filtered)
  }

  /** Deep-clone the serializable state for export. */
  exportData() {
    return JSON.parse(JSON.stringify(this.data))
  }

  /**
   * Import an exported state blob. Settings are re-validated, sessions are
   * normalised + pruned + capped. Returns {ok:true} or {ok:false, error}.
   */
  importData(data) {
    if (!data || typeof data !== 'object') return { ok: false, error: hostError(this.data.language, 'invalidData') }
    try {
      const language = LANGUAGES.includes(data.language) ? data.language : this.data.language
      const currency = CURRENCIES.includes(data.currency) ? data.currency : this.data.currency
      const enabled = typeof data.enabled === 'boolean' ? data.enabled : this.data.enabled
      const prices = { ...this.data.prices }
      for (const key of ['input', 'output', 'cache']) {
        const v = Number(data.prices?.[key])
        if (Number.isFinite(v) && v >= 0) prices[key] = v
      }
      const sessions = {}
      if (data.sessions && typeof data.sessions === 'object') {
        for (const [id, rec] of Object.entries(data.sessions)) {
          if (rec && typeof rec === 'object') sessions[id] = normalizeSession(rec)
        }
      }
      const days = {}
      if (data.days && typeof data.days === 'object') {
        for (const [d, v] of Object.entries(data.days)) {
          const n = Number(v)
          if (Number.isFinite(n) && n >= 0) days[d] = n
        }
      }
      const daysBySession = {}
      if (data.daysBySession && typeof data.daysBySession === 'object') {
        for (const [id, dm] of Object.entries(data.daysBySession)) {
          if (!dm || typeof dm !== 'object') continue
          const norm = {}
          for (const [d, v] of Object.entries(dm)) {
            const n = Number(v)
            if (Number.isFinite(n) && n >= 0) norm[d] = n
          }
          if (Object.keys(norm).length) daysBySession[id] = norm
        }
      }
      this.data.language = language
      this.data.currency = currency
      this.data.enabled = enabled
      this.data.prices = prices
      this.data.sessions = pruneSessions(sessions)
      this.data.days = days
      this.data.daysBySession = daysBySession
      this.data.version = STATE_VERSION
      this.save()
      return { ok: true }
    } catch {
      return { ok: false, error: hostError(this.data.language, 'invalidData') }
    }
  }
}

// ---------------------------------------------------------------- live rates
let ratesCache = { data: null, at: 0 }

/** Coerce a CBR XML value ("73,4567" or "73.4567") to a finite number. */
function cbrNum(v) {
  if (v == null) return NaN
  const n = Number(String(v).trim().replace(',', '.'))
  return Number.isFinite(n) ? n : NaN
}

/**
 * Parse the Central Bank `ValCurs` XML into a map of CharCode → { value, nominal }.
 * Uses a tiny regex scanner (the document is small and well-formed); never throws.
 */
function parseCbrXml(xml) {
  const out = {}
  if (typeof xml !== 'string') return out
  const valuteRe = /<Valute\b[^>]*>([\s\S]*?)<\/Valute>/g
  const tagRe = (name) => new RegExp('<' + name + '>([^<]*)</' + name + '>')
  let m
  while ((m = valuteRe.exec(xml))) {
    const block = m[1]
    const codeM = tagRe('CharCode').exec(block)
    if (!codeM) continue
    const nominal = cbrNum((tagRe('Nominal').exec(block) || [])[1])
    const value = cbrNum((tagRe('Value').exec(block) || [])[1])
    if (Number.isFinite(value) && Number.isFinite(nominal) && nominal > 0) {
      out[codeM[1].trim()] = { value, nominal }
    }
  }
  return out
}

/**
 * Build the USD-base rate table the UI expects from CBR valutes:
 *   rates.RUB = RUB per 1 USD; rates[c] = units of c per 1 USD.
 *
 * The CBR `ValCurs` document has no RUB entry (RUB is the local currency), so
 * the RUB rate is derived from the USD valute only: RUB per 1 USD = USD value /
 * USD nominal. Other currencies are then expressed relative to USD. Requiring a
 * RUB valute would always fail and wrongly trigger the fallback.
 */
function ratesFromCbr(xml) {
  const vals = parseCbrXml(xml)
  const usd = vals.USD
  if (!usd || !(usd.nominal > 0) || !(usd.value > 0)) return null
  // RUB per 1 USD, derived purely from the USD valute (no RUB entry needed).
  const rubPerUsd = usd.value / usd.nominal
  const rates = { base: 'USD', date: null, RUB: rubPerUsd, USD: 1, EUR: 0, CNY: 0 }
  const dateM = /<ValCurs\b[^>]*\bDate="([^"]+)"/.exec(String(xml))
  if (dateM) rates.date = dateM[1] || null
  for (const c of CURRENCIES) {
    if (c === 'USD') continue
    const v = vals[c]
    if (v && v.nominal > 0 && v.value > 0) {
      rates[c] = rubPerUsd / (v.value / v.nominal)
    }
  }
  return rates
}

/**
 * Legacy-JSON fallback (kept for determinism in tests / non-XML mocks):
 * maps `{ rates: { USD, EUR, RUB, CNY } }` into the same USD-base table.
 */
function ratesFromLegacyJson(json) {
  const src = json && json.rates
  if (!src || typeof src !== 'object') return null
  const rates = { base: 'USD', date: json.date || null, RUB: 0, USD: 1, EUR: 0, CNY: 0 }
  for (const c of CURRENCIES) {
    if (c === 'USD') continue
    const n = Number(src[c])
    rates[c] = Number.isFinite(n) && n >= 0 ? n : 0
  }
  const rub = Number(src.RUB)
  rates.RUB = Number.isFinite(rub) && rub >= 0 ? rub : 0
  return rates
}

const RATES_FALLBACK = { base: 'USD', date: null, RUB: 0, USD: 1, EUR: 0, CNY: 0 }

/**
 * Fetch exchange rates from the official Russian Central Bank API, cached for
 * an hour. On failure we return the stale cache (or a zeroed fallback) so the
 * UI never crashes over an offline moment.
 */
async function fetchRates() {
  const now = Date.now()
  if (ratesCache.data && now - ratesCache.at < RATES_TTL_MS) {
    return ratesCache.data
  }
  try {
    const res = await fetch(RATES_URL, { signal: AbortSignal.timeout(8000) })
    if (!res.ok) throw new Error('rates http ' + res.status)
    let rates
    if (typeof res.text === 'function') {
      const xml = await res.text()
      rates = ratesFromCbr(xml)
      if (!rates) throw new Error('rates parse failed')
    } else {
      rates = ratesFromLegacyJson(await res.json())
      if (!rates) throw new Error('rates json failed')
    }
    ratesCache = { data: rates, at: now }
    return rates
  } catch {
    // Offline / failed: keep whatever we last had.
    return ratesCache.data || RATES_FALLBACK
  }
}

function jsonResponse(status, payload) {
  return Response.json(payload, {
    status,
    headers: { 'cache-control': 'no-store' },
  })
}

function basePayload(state, range) {
  return {
    enabled: state.data.enabled,
    language: state.data.language,
    currency: state.data.currency,
    prices: state.data.prices,
    range,
  }
}

export function apply(ctx) {
  const state = new TokenCostStore(join(resolveHome(), STATE_FILE_NAME))

  ctx.on('session/event', (session, event) => {
    if (event?.type === 'assistant/message' && event.data?.usage) {
      state.addUsage(String(session?.id ?? ''), event.data.usage)
    }
  })

  ctx.inject(['connection', 'sessionTitle', 'sessions'], (host) => {
    host.connection.fetch.register({
      path: ROUTE_PATH,
      methods: ['GET', 'POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        if (request.method === 'GET') {
          const url = new URL(request.url)
          const sessionId = url.searchParams.get('session') || ''
          const range = url.searchParams.get('range') === 'today' ? 'today' : 'all'
          const periodRaw = parseInt(url.searchParams.get('period') || '', 10)
          const period = Number.isFinite(periodRaw) ? Math.max(1, Math.min(periodRaw, MAX_DAYS)) : undefined
          const payload = { ...basePayload(state, range), rates: await fetchRates() }
          if (sessionId) {
            // Read-only access: never create/persist a session just because it
            // was queried. Missing sessions fall back to the empty record shape
            // (so `name` is '' and fields are zeroed) without mutating state.
            const raw = state.data.sessions[sessionId]
            const s = raw || emptySession()
            const sessPayload = { sessionId, ...s }
            // The chart inside a chat's own menu is that chat's personal daily
            // series, so the host returns per-session days for this sessionId.
            payload.days = state.getDaysForSession(sessionId, period)
            // Default chat name comes from the DSH system title when the user
            // has not renamed the session yet.
            if (!sessPayload.name) {
              const title = systemTitle(ctx, sessionId, host)
              if (title) sessPayload.title = title
            }
            payload.session = sessPayload
          } else {
            payload.days = state.getDays(period)
            // Summarise every tracked chat so the settings panel can list and
            // clear them individually without needing a live session id. Each
            // chat's default display name is resolved from the DSH system
            // title so the list shows real chat names rather than raw ids.
            payload.sessions = state.listSessions(range).map((s) => {
              if (!s.name) {
                const title = systemTitle(ctx, s.sessionId, host)
                if (title) s.title = title
              }
              return s
            })
            payload.summary = state.summary(range)
          }
          return jsonResponse(200, payload)
        }
        let body
        try {
          body = await request.json()
        } catch {
          return jsonResponse(400, { error: hostError(state.data.language, 'badBody') })
        }
        const action = body?.action
        if (action === 'setEnabled') {
          const enabled = state.setEnabled(body.enabled)
          return jsonResponse(200, { ok: true, enabled, language: state.data.language, currency: state.data.currency, prices: state.data.prices })
        }
        if (action === 'setLanguage') {
          const language = state.setLanguage(body.language)
          return jsonResponse(200, { ok: true, enabled: state.data.enabled, language, currency: state.data.currency, prices: state.data.prices })
        }
        if (action === 'setCurrency') {
          const currency = state.setCurrency(body.currency)
          return jsonResponse(200, { ok: true, enabled: state.data.enabled, language: state.data.language, currency, prices: state.data.prices })
        }
        if (action === 'setPrices') {
          const prices = state.setPrices(body?.prices)
          return jsonResponse(200, { ok: true, enabled: state.data.enabled, language: state.data.language, currency: state.data.currency, prices })
        }
        if (action === 'setSessionName') {
          const sessionId = String(body?.session ?? '')
          if (!sessionId) return jsonResponse(400, { error: hostError(state.data.language, 'sessionRequired') })
          const s = state.setSessionName(sessionId, body?.name)
          return jsonResponse(200, {
            ok: true,
            enabled: state.data.enabled,
            language: state.data.language,
            currency: state.data.currency,
            prices: state.data.prices,
            session: { sessionId, ...s },
          })
        }
        if (action === 'clearSession') {
          const sessionId = String(body?.session ?? '')
          if (!sessionId) return jsonResponse(400, { error: hostError(state.data.language, 'sessionRequired') })
          state.clearSession(sessionId)
          return jsonResponse(200, {
            ok: true,
            enabled: state.data.enabled,
            language: state.data.language,
            currency: state.data.currency,
            prices: state.data.prices,
            session: { sessionId, ...emptySession() },
          })
        }
        if (action === 'clearAll') {
          state.clearAll()
          return jsonResponse(200, {
            ok: true,
            ...basePayload(state, 'all'),
            sessions: [],
            summary: state.summary('all'),
          })
        }
        if (action === 'export') {
          const data = state.exportData()
          return jsonResponse(200, { ok: true, data })
        }
        if (action === 'import') {
          const result = state.importData(body?.data)
          if (!result.ok) return jsonResponse(400, { error: result.error || hostError(state.data.language, 'importFailed') })
          return jsonResponse(200, {
            ok: true,
            ...basePayload(state, 'all'),
            sessions: state.listSessions('all'),
            summary: state.summary('all'),
          })
        }
        return jsonResponse(400, { error: hostError(state.data.language, 'unknownAction') })
      },
    })
  })
}

export { TokenCostStore, MAX_SESSIONS, emptySession }
