// Vercel Serverless Function  ->  GET /api/icai
// Reads the public ICAI announcement pages on the server (browsers can't, because of CORS)
// and returns them as clean JSON for the "Alerts" section of CA Connect.
// Vercel's edge caches the answer for 10 minutes, so icai.org is hit at most a few times per hour.

const SOURCES = [
  { url: "https://www.icai.org/category/announcements", tag: "ICAI Announcements" },
  { url: "https://www.icai.org/category/bos-important-announcements", tag: "BoS (Students)" }
];

// ---- Student-only filter -------------------------------------------------
// Notices from the BoS (Students) page are always kept. Notices from the general
// ICAI page are kept only if they look student/exam related AND are not office/admin items.
const KEEP = /\b(exam|examination|examinations|result|results|mock test|mtp|rtp|revisionary|lvc|lvrc|virtual (class|classes|session|sessions)|live (virtual )?class|foundation|intermediate|final course|ca final|syllabus|scheme|registration|enrol|enroll|icitss|aicitss|orientation|articleship|articled|practical training|question paper|suggested answer|candidates|students?|bos|board of studies|study material|time ?table|admit card|attempt)\b/i;
const DROP = /\b(land|property|tender|tenders|recruitment|vacancy|vacancies|nomination|nominations|award|awards|public notice|admeasuring|empanelment|observers|expression of interest|managing director|exposure draft|valuation standards|ibvsb|asb|contribution|quiz|utsav|branch|chapter|election|tenure|rfp|bid|bids)\b/i;

function isForStudents(it) {
  if (it.source === "BoS (Students)") return true;
  return KEEP.test(it.title) && !DROP.test(it.title);
}

function decode(s) {
  return s
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&#(\d+);/g, (m, n) => String.fromCharCode(+n))
    .replace(/&#x([0-9a-f]+);/gi, (m, n) => String.fromCharCode(parseInt(n, 16)));
}

// ICAI lists every notice as  <a href="...">Title - (dd-mm-yyyy)</a>
function parse(html, base, tag) {
  const out = [];
  const re = /<a\b[^>]*?href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html))) {
    const text = decode(m[2].replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
    const d = text.match(/^(.*?)\s*-?\s*\((\d{2})-(\d{2})-(\d{4})\)\s*$/);
    if (!d || d[1].length < 8) continue;
    let link;
    try { link = new URL(decode(m[1]), base).href; } catch (e) { continue; }
    if (!/^https?:/i.test(link)) continue;
    out.push({
      id: link,
      title: d[1].replace(/[\s-]+$/, ""),
      date: d[4] + "-" + d[3] + "-" + d[2],
      link,
      source: tag
    });
  }
  return out;
}

module.exports = async (req, res) => {
  const details = [];
  const results = await Promise.allSettled(SOURCES.map(async s => {
    const r = await fetch(s.url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; CAConnect/1.0; +https://ca-study-hub-three.vercel.app)",
        "Accept": "text/html,application/xhtml+xml"
      },
      signal: AbortSignal.timeout(8000)
    });
    if (!r.ok) throw new Error(s.url + " -> HTTP " + r.status);
    return parse(await r.text(), s.url, s.tag);
  }));

  const seen = new Set();
  const items = [];
  results.forEach((r, i) => {
    if (r.status !== "fulfilled") { details.push(String(r.reason && r.reason.message || r.reason)); return; }
    r.value.forEach(it => { if (!seen.has(it.id)) { seen.add(it.id); items.push(it); } });
  });
  const showAll = !!(req && req.query && (req.query.all === "1" || req.query.all === "true"));
  const total = items.length;
  const kept = showAll ? items : items.filter(isForStudents);
  items.length = 0; kept.forEach(x => items.push(x));
  items.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));

  if (!items.length) {
    res.setHeader("Cache-Control", "no-store");
    return res.status(502).json({ error: "Could not read icai.org right now", details });
  }
  res.setHeader("Cache-Control", "public, s-maxage=600, stale-while-revalidate=3600");
  res.status(200).json({ items: items.slice(0, 25), fetchedAt: new Date().toISOString(), source: "icai.org", filtered: showAll ? 0 : total - items.length });
};
