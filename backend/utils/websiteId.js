// utils/websiteId.js
// Decides when two website links point to the same page. Used to match duplicate
// cards (ocrController) and to de-duplicate links in exports (exportService).
// The frontend mirrors this in frontend/src/utils/websiteId.js - keep them in sync.

// Free-mail hosts are never a business website
const NON_WEBSITE_HOSTS = ["gmail.com", "yahoo.com", "hotmail.com", "outlook.com", "rediff.com"];

// Hosts where the bare domain identifies no business; only a profile path does
const SHARED_PLATFORM_HOSTS = [
  "facebook.com", "fb.com", "instagram.com", "linkedin.com", "twitter.com", "x.com",
  "youtube.com", "wa.me", "whatsapp.com", "t.me", "linktr.ee", "google.com", "goo.gl", "bit.ly",
];

// Ad-click ids that never identify a page on any site (plus every utm_* tag)
const GLOBAL_TRACKING_PARAMS = ["fbclid", "gclid"];

// Share tags that are only tracking on their own platform; elsewhere a parameter
// like ref= or si= can identify the page (e.g. a directory's branch listing)
const PLATFORM_TRACKING_PARAMS = {
  "facebook.com": ["ref", "mibextid"],
  "fb.com": ["ref", "mibextid"],
  "instagram.com": ["igsh", "igshid"],
  "youtube.com": ["si", "feature"],
  "youtu.be": ["si", "feature"],
};

// Platforms whose profile paths ignore case (instagram.com/AcmeFoods is /acmefoods).
// Not YouTube: its /channel/ ids are case-sensitive.
const CASE_INSENSITIVE_PATH_HOSTS = ["instagram.com", "facebook.com", "fb.com", "twitter.com", "x.com", "linkedin.com"];

function isTrackingParam(host, key) {
  const name = key.toLowerCase();
  return name.startsWith("utm_") ||
    GLOBAL_TRACKING_PARAMS.includes(name) ||
    (PLATFORM_TRACKING_PARAMS[host] || []).includes(name);
}

/**
 * Identifier for the page a link points to, or "" when the link identifies no
 * business page (unparseable, a free-mail host, or a bare platform host).
 * Two links point to the same page when their ids are equal, e.g.
 * "https://m.facebook.com/profile.php?id=100&fbclid=x" -> "https://facebook.com/profile.php?id=100"
 */
function websiteId(url) {
  const raw = String(url || "").trim();
  let parsed;
  try {
    parsed = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return "";
  }
  const host = parsed.hostname.toLowerCase().replace(/^(www|m)\./, "");
  if (!host.includes(".") || NON_WEBSITE_HOSTS.includes(host)) return "";

  // An explicit scheme is part of the endpoint: http://x:443 is not https://x:443.
  // A link with no scheme is read as https.
  const scheme = parsed.protocol;

  // Paths keep their case (they can be case-sensitive), except on platforms whose
  // profile names ignore case
  let pagePath = parsed.pathname.replace(/\/+$/, "");
  if (CASE_INSENSITIVE_PATH_HOSTS.includes(host)) pagePath = pagePath.toLowerCase();

  // Query parameters keep their case and order (a site can use the first of
  // repeated values); URLSearchParams re-encodes them, so an escaped "&" stays
  // part of its value
  const kept = [...parsed.searchParams].filter(([key]) => !isTrackingParam(host, key));
  const query = new URLSearchParams(kept).toString();

  // The fragment can be the page on hash-routed sites (#/branch/East), and a
  // non-default port can be a different service, so both are part of the id
  const port = parsed.port ? `:${parsed.port}` : "";
  const fragment = parsed.hash;

  // A bare shared-platform host ("instagram.com") identifies no business
  if (!port && !pagePath && !query && !fragment && SHARED_PLATFORM_HOSTS.includes(host)) return "";
  return `${scheme}//${host}${port}${pagePath}${query ? `?${query}` : ""}${fragment}`;
}

/**
 * Drop links that point to the same page as an earlier one, keeping the first.
 * Links without an id (see websiteId) are compared as written.
 */
function deduplicateWebsites(urls) {
  if (!Array.isArray(urls)) return [];
  const seen = new Set();
  const unique = [];
  for (const url of urls) {
    if (!url || typeof url !== "string" || !url.trim()) continue;
    const key = websiteId(url) || url.trim();
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(url.trim());
    }
  }
  return unique;
}

module.exports = { websiteId, deduplicateWebsites };
