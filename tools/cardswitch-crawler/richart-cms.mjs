/**
 * Discover and parse Taishin Richart benefit pages published from the card hub.
 * Hub: /TSB/personal/credit/intro/overview/cg047/card001/
 */
import {
  normalizeText,
  parseRichartClassicMerchantLine,
  parseRichartHtml,
} from './parsers.mjs';

const TAISHIN_ORIGIN = 'https://www.taishinbank.com.tw';

const SCHEME_SCORE = [
  [/Chill\s*刷/i, 8],
  [/7\s*\+\s*1/, 6],
  [/回饋方案|大刷/, 4],
  [/最高\s*10\s*%/, 3],
];

const SCHEME_PENALTY = [/領券|抽|分期|保費神卡|iPhone|接送|貴賓室/i];

const CMS_CATEGORY_RE =
  /^(日常採買|超商量販|通勤交通|加油充電|藥妝藥局|指定百貨|指定Outlet|居家裝修|時尚品味|全臺餐飲|外送平台|購票娛樂|指定KTV|指定飯店|網購平台|線上課程|遊戲影音|AI服務|航空公司|海外交通\/網路|訂房平台|旅行社)$/;

const CHILL_SKIP_RE =
  /^(#|[*＊]|最高|活動期間|新增通路|Chill刷|精神世界|買單|瘋聚會|沉浸娛樂|獨自升級|歡樂微醺|日常續命|放肆開吃|應援追星|熬夜追更|毛孩當家|數位外掛|營養補給|體態養成|時尚品味)/;

function decodeHref(href) {
  return String(href || '')
    .replace(/&amp;/g, '&')
    .trim();
}

function absolutize(href, baseUrl) {
  const raw = decodeHref(href);
  if (!raw || raw.startsWith('javascript:') || raw.startsWith('#')) return '';
  try {
    return new URL(raw, baseUrl || TAISHIN_ORIGIN).href;
  } catch {
    return '';
  }
}

function featureBlock(html) {
  const src = String(html || '');
  const start = src.search(/台新Richart卡特色/);
  if (start < 0) return '';
  const rest = src.slice(start);
  const end = rest.search(/推薦好友|信用卡優惠|申請資格/);
  return end > 0 ? rest.slice(0, end) : rest.slice(0, 20000);
}

export function discoverRichartFeatureLinks(html, baseUrl) {
  const block = featureBlock(html);
  const links = [];
  const seen = new Set();
  const re =
    /<a\s+href="([^"]+)"[\s\S]*?<p class="linkkk">([\s\S]*?)<\/p>[\s\S]*?<div class="txt">\s*<p>([\s\S]*?)<\/p>/gi;
  let match;
  while ((match = re.exec(block)) !== null) {
    const url = absolutize(match[1], baseUrl);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    links.push({
      url,
      title: normalizeText(match[2]).replace(/\s+/g, ' '),
      text: normalizeText(match[3]).replace(/\s+/g, ' '),
    });
  }
  return links;
}

function scoreSchemeLink(link) {
  const blob = `${link.title} ${link.text}`;
  if (SCHEME_PENALTY.some((re) => re.test(blob)) && !/Chill\s*刷|7\s*\+\s*1/.test(blob)) return -1;
  let score = 0;
  for (const [re, weight] of SCHEME_SCORE) {
    if (re.test(blob)) score += weight;
  }
  return score;
}

export function pickRichartSchemeLink(links) {
  let best = null;
  let bestScore = 0;
  for (const link of links || []) {
    const score = scoreSchemeLink(link);
    if (score > bestScore) {
      best = link;
      bestScore = score;
    }
  }
  return best;
}

export function pickRichartCouponLink(links) {
  return (links || []).find((link) => /領券/.test(`${link.title} ${link.text}`)) || null;
}

export function looksLikeLegacyRichartHtml(html) {
  const src = String(html || '');
  return /id=["']tab-b["']/i.test(src) || /seven-plan[^"]*chill-plan|chill-plan/i.test(src);
}

export function looksLikeRichartCmsHtml(html) {
  const src = String(html || '');
  return /加碼通路說明/.test(src) && /Chill\s*刷/.test(src) && /<table/i.test(src);
}

function parseDateRange(text) {
  const match = String(text || '').match(
    /(\d{4})\/(\d{1,2})\/(\d{1,2})\s*[－\-–~～]\s*(\d{4})\/(\d{1,2})\/(\d{1,2})/,
  );
  if (!match) return null;
  return {
    start: new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])),
    end: new Date(Number(match[4]), Number(match[5]) - 1, Number(match[6])),
    label: `${match[1]}/${match[2]}/${match[3]}~${match[4]}/${match[5]}/${match[6]}`,
  };
}

function findSchemeTable(html) {
  const tables = String(html || '').match(/<table[\s\S]*?<\/table>/gi) || [];
  return tables.find((table) => /加碼通路說明/.test(table) && /Chill\s*刷/.test(table)) || '';
}

function cellList(rowHtml) {
  return [...String(rowHtml || '').matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((m) => m[1]);
}

function cleanMerchantName(name) {
  let value = normalizeText(name).replace(/\s+/g, ' ').trim();
  if (!value || value.length < 2 || value.length > 60) return '';
  if (/^\d+(?:\.\d+)?%?$/.test(value)) return '';
  if (CMS_CATEGORY_RE.test(value) || CHILL_SKIP_RE.test(value)) return '';
  if (/詳見|詳參|注意事項|不回饋|綁定支付|切換刷|Richart Life/.test(value)) return '';
  return value;
}

function parseChillMerchants(cellHtml) {
  const items = [];
  const seen = new Set();
  let rate = '';
  const tokenRe =
    /最高[\s\S]{0,80}?(\d+(?:\.\d+)?)\s*(?:<\/span>\s*)?%|<span[^>]*border-radius:\s*6px[^>]*>([^<]+)<\/span>/gi;
  let match;
  while ((match = tokenRe.exec(cellHtml)) !== null) {
    if (match[1]) {
      rate = `${match[1]}%`;
      continue;
    }
    const name = cleanMerchantName(match[2]);
    if (!name || !rate || seen.has(name)) continue;
    seen.add(name);
    items.push([name, rate]);
  }
  return items;
}

function stripCmsCategories(text) {
  return String(text || '')
    .replace(/指定飯店不含[\s\S]*?(?=指定KTV|$)/g, ' ')
    .replace(
      /(日常採買|通勤交通|加油充電|藥妝藥局|指定百貨|指定Outlet|居家裝修|時尚品味|全臺餐飲|外送平台|購票娛樂|指定KTV|指定飯店|網購平台|線上課程|遊戲影音|AI服務|航空公司|海外交通\/網路|訂房平台|旅行社)\s*[｜|]/g,
      '｜',
    )
    .replace(/全家及7-11\s*[（(]兩大超商限台新Pay[)）]/g, '全家、7-11');
}

function parseClassicCell(cellHtml, planKey) {
  const items = [];
  const seen = new Set();
  const push = (name) => {
    const value = cleanMerchantName(name);
    if (!value || seen.has(value)) return;
    seen.add(value);
    items.push([value]);
  };

  if (planKey === 'holiday') return items;

  const text = stripCmsCategories(normalizeText(cellHtml));
  if (planKey === 'travel' && /海外消費/.test(text)) {
    const overseas = text.match(/海外消費\([^)]*\)|海外消費（[^）]*）/);
    if (overseas) push(overseas[0]);
  }

  const chunks = text
    .split(/\*+/)
    .flatMap((part) => part.split(/[；;]/))
    .map((part) => part.trim())
    .filter(Boolean);

  for (const chunk of chunks) {
    const line = chunk.replace(/^台新Pay\+?\s*[｜|]/i, '').replace(/^LINE Pay[\s\S]*$/, '');
    if (planKey === 'pay' && /LINE Pay|全盈\+?Pay/.test(chunk) && !/[｜|]/.test(chunk)) {
      if (/LINE\s*Pay/.test(chunk)) push('LINE Pay');
      if (/全盈\+?Pay/.test(chunk)) push('全盈+Pay');
      continue;
    }
    for (const merchant of parseRichartClassicMerchantLine(line || chunk)) push(merchant);
  }
  return items;
}

const PLAN_MAP = {
  Chill刷: 'chill',
  Pay著刷: 'pay',
  天天刷: 'day',
  大筆刷: 'big',
  好饗刷: 'eat',
  數趣刷: 'digital',
  玩旅刷: 'travel',
  假日刷: 'holiday',
};

export function parseRichartCmsHtml(html) {
  const table = findSchemeTable(html);
  if (!table) throw new Error('richart cms parse failed: scheme table not found');

  const out = {
    chill: [],
    pay: [],
    day: [],
    big: [],
    eat: [],
    digital: [],
    travel: [],
    holiday: [],
    schemeNames: {
      chill: 'Chill刷',
      pay: 'Pay著刷',
      day: '天天刷',
      big: '大筆刷',
      eat: '好饗刷',
      digital: '數趣刷',
      travel: '玩旅刷',
      holiday: '假日刷',
      linepay: 'LINE Pay',
    },
  };

  let currentPlan = '';
  const rows = table.match(/<tr[\s\S]*?<\/tr>/gi) || [];
  for (const row of rows) {
    const cells = cellList(row);
    if (cells.length < 2) continue;
    const planName = normalizeText(cells[0]).replace(/\s+/g, '');
    const detailHtml = cells[cells.length - 1] || '';
    if (/^方案$/.test(planName)) continue;
    if (planName) currentPlan = planName;
    const key = PLAN_MAP[currentPlan];
    if (!key) continue;
    if (key === 'chill') {
      out.chill = parseChillMerchants(detailHtml);
      const period = parseDateRange(normalizeText(detailHtml));
      if (period) out.chillPeriod = period;
      continue;
    }
    const parsed = parseClassicCell(detailHtml, key);
    const seen = new Set(out[key].map((entry) => entry[0]));
    for (const entry of parsed) {
      if (seen.has(entry[0])) continue;
      seen.add(entry[0]);
      out[key].push(entry);
    }
  }

  if (/LINE\s*Pay/.test(normalizeText(html)) && !out.pay.some((row) => row[0] === 'LINE Pay')) {
    out.pay.push(['LINE Pay']);
  }
  if (/全盈\+?Pay/.test(normalizeText(html)) && !out.pay.some((row) => row[0] === '全盈+Pay')) {
    out.pay.push(['全盈+Pay']);
  }

  const total = ['chill', 'pay', 'day', 'big', 'eat', 'digital', 'travel'].reduce(
    (sum, key) => sum + out[key].length,
    0,
  );
  if (out.chill.length < 15 || out.day.length < 8 || total < 40) {
    throw new Error(
      `richart cms parse failed: too few merchants chill=${out.chill.length} day=${out.day.length} total=${total}`,
    );
  }
  return out;
}

export function parseRichartBenefitHtml(html) {
  if (looksLikeLegacyRichartHtml(html)) return parseRichartHtml(html);
  if (looksLikeRichartCmsHtml(html)) return parseRichartCmsHtml(html);
  throw new Error('richart parse failed: unrecognized benefit page layout');
}

export function parseRichartLinepayCouponHtml(html) {
  const text = normalizeText(html).replace(/\s+/g, ' ');
  const rateMatch = text.match(/LINE Pay綁定[\s\S]{0,80}?享\s*(\d+(?:\.\d+)?)\s*%/);
  const capMatch = text.match(/每戶每月上限\s*(\d+)\s*點/);
  const periodMatch = text.match(
    /活動期間[：:]\s*(\d{4}\/\d{1,2}\/\d{1,2})\s*[~～\-－]\s*(\d{4}\/\d{1,2}\/\d{1,2}|\d{1,2}\/\d{1,2})/,
  );
  if (!rateMatch) return null;
  const coupon = {
    rate: `${rateMatch[1]}%`,
    cap: capMatch ? Number(capMatch[1]) : null,
    period: periodMatch ? periodMatch[0].replace(/^活動期間[：:]\s*/, '') : '',
  };
  return coupon;
}

export function applyRichartChillEffectivePeriod(parsed, legacy, today) {
  const out = { ...parsed };
  const start = parsed?.chillPeriod?.start;
  const legacyChill = Array.isArray(legacy?.chill) ? legacy.chill : [];
  if (start instanceof Date && today instanceof Date && today.getTime() < start.getTime() && legacyChill.length) {
    out.chill = legacyChill;
    out.chillPending = parsed.chill;
  }
  return out;
}

export function serializeRichartCrawl(parsed, sourceUrl) {
  const out = { ...parsed };
  if (out.chillPeriod) {
    out.chillPeriod = {
      start: formatLocalDate(out.chillPeriod.start),
      end: formatLocalDate(out.chillPeriod.end),
      label: out.chillPeriod.label,
    };
  }
  if (sourceUrl) out.sourceUrl = sourceUrl;
  delete out.chillPending;
  return out;
}

function formatLocalDate(value) {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) return '';
  const y = value.getFullYear();
  const m = String(value.getMonth() + 1).padStart(2, '0');
  const d = String(value.getDate()).padStart(2, '0');
  return `${y}/${m}/${d}`;
}

function compactRichartText(html) {
  return normalizeText(html).replace(/\s+/g, '');
}

function pickLatestLongRange(text) {
  const ranges = [...String(text || '').matchAll(/(20\d{2}\/\d{1,2}\/\d{1,2})[－\-–—~～](20\d{2}\/\d{1,2}\/\d{1,2})/g)]
    .map((match) => parseCompactRange(match[0], /(20\d{2}\/\d{1,2}\/\d{1,2})[－\-–—~～](20\d{2}\/\d{1,2}\/\d{1,2})/))
    .filter((range) => range && range.end.getTime() - range.start.getTime() >= 80 * 24 * 60 * 60 * 1000);
  ranges.sort((a, b) => b.end.getTime() - a.end.getTime() || b.start.getTime() - a.start.getTime());
  return ranges[0] || null;
}

function parseCompactRange(text, pattern) {
  const match = String(text || '').match(pattern);
  if (!match) return null;
  const start = match[1].split('/').map(Number);
  const end = match[2].split('/').map(Number);
  if (start.length < 3 || end.length < 3) return null;
  return {
    start: new Date(start[0], start[1] - 1, start[2]),
    end: new Date(end[0], end[1] - 1, end[2]),
    label: `${match[1]}~${match[2]}`,
  };
}

export function extractRichartPagePeriods(html) {
  const text = compactRichartText(html);
  const chill =
    parseCompactRange(text, /(20\d{2}\/\d{1,2}\/\d{1,2})[－\-–~～](20\d{2}\/\d{1,2}\/\d{1,2})快樂上市/) ||
    parseCompactRange(text, /Chill刷[\s\S]{0,80}?活動期間[：:]?(20\d{2}\/\d{1,2}\/\d{1,2})[－\-–~～](20\d{2}\/\d{1,2}\/\d{1,2})/) ||
    parseCompactRange(text, /活動期間[：:]?(20\d{2}\/\d{1,2}\/\d{1,2})[－\-–~～](20\d{2}\/\d{1,2}\/\d{1,2})[^。]{0,12}RichartLife/);
  const campaign = pickLatestLongRange(text);
  const chillEndOnly = text.match(/Chill刷[^。]{0,24}展延至(20\d{2}\/\d{1,2}\/\d{1,2})/);
  return {
    chill: chill || (chillEndOnly ? { start: null, end: null, label: `~${chillEndOnly[1]}` } : null),
    campaign,
  };
}

function merchantKey(name) {
  return String(name || '')
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/\s+/g, '')
    .toLowerCase();
}

function planKeys(rows) {
  return new Set((rows || []).map((row) => merchantKey(row?.[0])).filter(Boolean));
}

function comparePlanRows(hubRows, legacyRows) {
  const hub = planKeys(hubRows);
  const legacy = planKeys(legacyRows);
  let shared = 0;
  for (const key of hub) if (legacy.has(key)) shared += 1;
  const union = new Set([...hub, ...legacy]).size || 1;
  return {
    hub: hub.size,
    legacy: legacy.size,
    overlap: Number((shared / union).toFixed(3)),
    onlyHub: [...hub].filter((key) => !legacy.has(key)).slice(0, 12),
    onlyLegacy: [...legacy].filter((key) => !hub.has(key)).slice(0, 12),
  };
}

function periodCovers(period, today) {
  if (!period?.start || !period?.end || !(today instanceof Date)) return false;
  const time = today.getTime();
  return time >= period.start.getTime() && time <= period.end.getTime();
}

function samePeriod(left, right) {
  if (!left?.label || !right?.label) return false;
  return left.label === right.label;
}

const CLASSIC_PLANS = ['pay', 'day', 'big', 'eat', 'digital', 'travel'];
const CLASSIC_OVERLAP_MIN = 0.8;

export function compareRichartSources(hubParsed, legacyParsed, hubPeriods, legacyPeriods, today) {
  const plans = {};
  let classicMismatch = false;
  for (const plan of CLASSIC_PLANS) {
    const result = comparePlanRows(hubParsed?.[plan], legacyParsed?.[plan]);
    plans[plan] = result;
    if (result.overlap < CLASSIC_OVERLAP_MIN) classicMismatch = true;
  }
  const chill = comparePlanRows(hubParsed?.chill, legacyParsed?.chill);
  const chillPeriodsAgree = samePeriod(hubPeriods?.chill, legacyPeriods?.chill);
  const campaignPeriodsAgree = samePeriod(hubPeriods?.campaign, legacyPeriods?.campaign);
  const chillComparable = chillPeriodsAgree && periodCovers(hubPeriods?.chill, today);
  const chillMismatch = chillComparable && chill.overlap < CLASSIC_OVERLAP_MIN;
  return {
    hubPeriods: serializePeriods(hubPeriods),
    legacyPeriods: serializePeriods(legacyPeriods),
    campaignPeriodsAgree,
    chillPeriodsAgree,
    chillComparable,
    plans,
    chill,
    mismatch: classicMismatch || chillMismatch,
    reason: chillPeriodsAgree
      ? classicMismatch || chillMismatch
        ? 'dates agree but merchant lists diverged'
        : 'dates and lists agree'
      : 'chill dates differ, list drift is expected until both pages publish the same period',
  };
}

function serializePeriods(periods) {
  return {
    chill: periods?.chill?.label || '',
    campaign: periods?.campaign?.label || '',
  };
}

function hubLooksDegraded(hubParsed, legacyParsed, compare) {
  if (!hubParsed || !legacyParsed) return false;
  if ((hubParsed.day || []).length + 5 < (legacyParsed.day || []).length) return true;
  if (compare?.chillComparable && (hubParsed.chill || []).length < Math.max(15, (legacyParsed.chill || []).length * 0.6)) {
    return true;
  }
  return CLASSIC_PLANS.some((plan) => (compare?.plans?.[plan]?.overlap || 0) < 0.5);
}

export function chooseRichartSources({ hubParsed, legacyParsed, hubPeriods, legacyPeriods, previous, today }) {
  const compare =
    hubParsed && legacyParsed
      ? compareRichartSources(hubParsed, legacyParsed, hubPeriods, legacyPeriods, today)
      : null;

  let primary = hubParsed || legacyParsed;
  let primaryName = hubParsed ? 'hub' : 'legacy';
  if (hubParsed && legacyParsed && compare?.mismatch && hubLooksDegraded(hubParsed, legacyParsed, compare)) {
    primary = legacyParsed;
    primaryName = 'legacy';
  } else if (!hubParsed && legacyParsed) {
    primary = legacyParsed;
    primaryName = 'legacy';
  }

  const out = { ...primary, schemeNames: { ...(primary.schemeNames || {}) } };
  const hubChillActive = periodCovers(hubPeriods?.chill || hubParsed?.chillPeriod, today);
  const legacyChillActive = periodCovers(legacyPeriods?.chill, today);

  if (hubParsed && !hubChillActive) {
    if (legacyParsed && legacyChillActive && legacyParsed.chill?.length) out.chill = legacyParsed.chill;
    else if (Array.isArray(previous?.chill) && previous.chill.length) out.chill = previous.chill;
    out.chillPending = hubParsed.chill;
  } else if (primaryName === 'legacy' && hubParsed && hubChillActive && !compare?.mismatch) {
    out.chill = hubParsed.chill;
  }

  if (hubParsed?.chillPeriod) out.chillPeriod = hubParsed.chillPeriod;
  else if (legacyPeriods?.chill?.start) out.chillPeriod = legacyPeriods.chill;

  out.sourceCompare = {
    primary: primaryName,
    ...(compare || {
      mismatch: false,
      reason: hubParsed ? 'legacy page unavailable' : 'hub page unavailable, used legacy backup',
    }),
  };
  return out;
}
