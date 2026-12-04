import sanitizeHtml from "sanitize-html";

const ALIGN = /^(left|center|right|justify)$/;

function stripToPlainText(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}

export function sanitizeDescriptionHtml(dirty: string): string {
  const cleaned = sanitizeHtml(dirty, {
    allowedTags: ["p", "br", "strong", "em", "a", "ul", "ol", "li"],
    allowedAttributes: {
      a: ["href", "rel", "target"],
      p: ["style"],
      li: ["style"],
    },
    allowedStyles: {
      p: { "text-align": [ALIGN] },
      li: { "text-align": [ALIGN] },
    },
    allowedSchemes: ["http", "https", "mailto"],
    transformTags: {
      b: "strong",
      i: "em",
      a: (_tagName, attribs) => ({
        tagName: "a",
        attribs: {
          href: attribs.href ?? "",
          rel: "noopener noreferrer",
          target: "_blank",
        },
      }),
    },
  });
  const text = stripToPlainText(cleaned);
  return text.length === 0 ? "" : cleaned;
}

/** Plain-text excerpt from Tiptap/HTML descriptions for compact cards/table rows. */
export function descriptionPlainText(dirty: string): string {
  if (!dirty.trim()) {
    return "";
  }
  const cleaned = sanitizeHtml(dirty, {
    allowedTags: ["p", "br", "strong", "em", "a", "ul", "ol", "li"],
    allowedAttributes: {},
    allowedSchemes: ["http", "https", "mailto"],
  });
  return stripToPlainText(cleaned);
}
