import sanitizeHtml from "sanitize-html";

const ALIGN = /^(left|center|right|justify)$/;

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
      a: (tagName, attribs) => ({
        tagName,
        attribs: {
          href: attribs.href ?? "",
          rel: "noopener noreferrer",
          target: "_blank",
        },
      }),
    },
  });
  const text = cleaned
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  return text.length === 0 ? "" : cleaned;
}
