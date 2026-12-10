export const CONTENT_CACHE_PREFIX = "link-v1:";

export function buildLinkClassificationInfo(tab) {
  const parsed = parseHttpUrl(tab?.url);
  if (!parsed) {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  const path = compactLinkText(safeDecodeURIComponent(parsed.pathname), 96) || "/";
  const title = compactLinkText(tab.title, 120) || "untitled";
  const cacheTitle = title.toLowerCase().replace(/^\(\d+\)\s*/, "");

  return {
    cacheKey: `${CONTENT_CACHE_PREFIX}${host}|${path.toLowerCase()}|${cacheTitle}`,
    host,
    path,
    title
  };
}

export function buildBatchUserContent(chunk, categoryKeys) {
  const lines = chunk.map((item, index) =>
    `${index}|${item.host}|${item.path}|${item.title}`
  );
  return [
    "Classify each row by likely content. Format: id|host|path|title.",
    `Return JSON mapping every id to one of: ${categoryKeys.join(", ")}.`,
    ...lines
  ].join("\n");
}

export function extractBatchCategories(content, chunk, categoryKeys) {
  const json = extractJsonBlock(content);
  if (!json) {
    return null;
  }

  let parsed;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }

  const allowedCategories = new Set(categoryKeys);
  const byCacheKey = new Map();
  const assign = (id, category) => {
    const index = typeof id === "number"
      ? id
      : /^\d+$/.test(id) ? Number.parseInt(id, 10) : NaN;
    const normalized = typeof category === "string" ? category.trim().toLowerCase() : "";
    const cacheKey = Number.isInteger(index) ? chunk[index]?.cacheKey : null;
    if (cacheKey && allowedCategories.has(normalized)) {
      byCacheKey.set(cacheKey, normalized);
    }
  };

  if (Array.isArray(parsed)) {
    parsed.forEach((item) => assign(item?.id, item?.category));
  } else if (parsed && typeof parsed === "object") {
    Object.entries(parsed).forEach(([id, value]) =>
      assign(id, typeof value === "string" ? value : value?.category)
    );
  } else {
    return null;
  }

  return byCacheKey.size > 0 ? byCacheKey : null;
}

function extractJsonBlock(content) {
  if (!content || typeof content !== "string") {
    return null;
  }

  const stripped = content.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
  const arrStart = stripped.indexOf("[");
  const arrEnd = stripped.lastIndexOf("]");
  if (arrStart !== -1 && arrEnd > arrStart) {
    return stripped.slice(arrStart, arrEnd + 1);
  }

  const objStart = stripped.indexOf("{");
  const objEnd = stripped.lastIndexOf("}");
  return objStart !== -1 && objEnd > objStart
    ? stripped.slice(objStart, objEnd + 1)
    : null;
}

function compactLinkText(value, limit) {
  return (value || "")
    .replace(/[\r\n|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, limit);
}

function safeDecodeURIComponent(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function parseHttpUrl(url) {
  if (!url || typeof url !== "string") {
    return null;
  }

  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed : null;
  } catch {
    return null;
  }
}
