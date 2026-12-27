import { DomNode, ComputedStyle } from "../types/site-spec.js";

const NOISE_TAGS = new Set([
  "script",
  "noscript",
  "style",
  "link",
  "meta",
  "template",
  "head",
  "iframe",
  "svg",
  "path",
  "g",
  "defs",
  "symbol",
  "use",
  "marker",
  "mask",
  "clipPath",
  "filter",
  "linearGradient",
  "radialGradient",
  "pattern",
]);

const NOISE_CLASSES = [
  "analytics",
  "tracking",
  "pixel",
  "beacon",
  "ads",
  "advertisement",
  "doubleclick",
  "googletag",
  "facebook",
  "twitter",
  "linkedin",
  "pinterest",
  "share",
  "social",
  "cookie",
  "consent",
  "gdpr",
  "popup",
  "modal",
  "overlay",
  "toast",
  "notification",
  "chat",
  "widget",
  "iframe",
  "embedded",
];

const NOISE_IDS = [
  "google-analytics",
  "gtm",
  "facebook",
  "twitter",
  "linkedin",
  "ads",
  "advertisement",
  "cookie",
  "consent",
  "popup",
  "modal",
  "chat",
];

const SEMANTIC_TAGS = new Set([
  "header",
  "footer",
  "nav",
  "main",
  "aside",
  "section",
  "article",
  "figure",
  "figcaption",
  "details",
  "summary",
  "dialog",
  "menu",
  "menuitem",
  "form",
  "fieldset",
  "legend",
  "label",
  "input",
  "button",
  "select",
  "textarea",
  "option",
  "optgroup",
  "datalist",
  "output",
  "progress",
  "meter",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "th",
  "td",
  "caption",
  "colgroup",
  "col",
  "ul",
  "ol",
  "li",
  "dl",
  "dt",
  "dd",
  "blockquote",
  "cite",
  "q",
  "time",
  "address",
  "hr",
  "pre",
  "code",
  "kbd",
  "samp",
  "var",
  "math",
  "svg",
  "canvas",
  "audio",
  "video",
  "source",
  "track",
  "map",
  "area",
  "img",
  "picture",
  "map",
  "iframe",
  "embed",
  "object",
  "param",
]);

const LAYOUT_TAGS = new Set([
  "div",
  "span",
  "header",
  "footer",
  "nav",
  "main",
  "aside",
  "section",
  "article",
  "form",
  "fieldset",
  "table",
  "ul",
  "ol",
  "dl",
]);

export interface CompressOptions {
  maxDepth: number;
  maxNodes: number;
  removeNoise: boolean;
  keepSemantic: boolean;
  keepLayout: boolean;
  keepInteractive: boolean;
  keepStyles: string[];
  minTextLength: number;
}

export function compressDomTree(
  node: DomNode,
  options: CompressOptions = {
    maxDepth: 50,
    maxNodes: 10000,
    removeNoise: true,
    keepSemantic: true,
    keepLayout: true,
    keepInteractive: true,
    keepStyles: [
      "display",
      "position",
      "width",
      "height",
      "margin",
      "padding",
      "border",
      "borderRadius",
      "backgroundColor",
      "color",
      "fontFamily",
      "fontSize",
      "fontWeight",
      "lineHeight",
      "textAlign",
      "flexDirection",
      "flexWrap",
      "justifyContent",
      "alignItems",
      "gap",
      "gridTemplateColumns",
      "gridTemplateRows",
      "zIndex",
      "opacity",
      "visibility",
      "overflow",
      "transform",
      "transition",
      "animation",
      "boxShadow",
    ],
    minTextLength: 1,
  }
): string {
  let nodeCount = 0;
  const lines: string[] = [];

  function shouldKeep(node: DomNode): boolean {
    if (options.removeNoise) {
      if (NOISE_TAGS.has(node.tagName.toLowerCase())) return false;
      if (node.id && NOISE_IDS.some((id) => node.id!.toLowerCase().includes(id))) return false;
      if (node.className && NOISE_CLASSES.some((cls) => node.className!.toLowerCase().includes(cls))) return false;
    }

    if (node.depth > options.maxDepth) return false;

    const isSemantic = SEMANTIC_TAGS.has(node.tagName.toLowerCase());
    const isLayout = LAYOUT_TAGS.has(node.tagName.toLowerCase());
    const isInteractive = node.isInteractive;

    if (options.keepSemantic && isSemantic) return true;
    if (options.keepLayout && isLayout) return true;
    if (options.keepInteractive && isInteractive) return true;
    if (node.textContent && node.textContent.trim().length >= options.minTextLength) return true;
    if (node.children && node.children.length > 0) return true;

    return false;
  }

  function filterStyles(styles: ComputedStyle | undefined): ComputedStyle {
    if (!styles) return {};
    const filtered: ComputedStyle = {};
    for (const key of options.keepStyles) {
      if (styles[key as keyof ComputedStyle]) {
        filtered[key as keyof ComputedStyle] = styles[key as keyof ComputedStyle]!;
      }
    }
    return filtered;
  }

  function serialize(node: DomNode, indent = 0): void {
    if (nodeCount >= options.maxNodes) return;
    if (!shouldKeep(node)) return;

    nodeCount++;

    const prefix = "  ".repeat(indent);
    let line = `${prefix}<${node.tagName}`;

    if (node.id) line += ` id="${node.id}"`;
    if (node.className) line += ` class="${node.className}"`;
    if (node.role) line += ` role="${node.role}"`;

    const filteredStyles = filterStyles(node.computedStyles);
    if (Object.keys(filteredStyles).length > 0) {
      const styleStr = Object.entries(filteredStyles)
        .map(([k, v]) => `${k}: ${v}`)
        .join("; ");
      line += ` style="${styleStr}"`;
    }

    if (node.attributes) {
      for (const [key, value] of Object.entries(node.attributes)) {
        if (!["class", "id", "style", "role"].includes(key)) {
          line += ` ${key}="${value}"`;
        }
      }
    }

    if (node.dataset && Object.keys(node.dataset).length > 0) {
      for (const [key, value] of Object.entries(node.dataset)) {
        line += ` data-${key}="${value}"`;
      }
    }

    if (node.aria && Object.keys(node.aria).length > 0) {
      for (const [key, value] of Object.entries(node.aria)) {
        line += ` ${key}="${value}"`;
      }
    }

    line += ">";

    if (node.textContent && node.textContent.trim().length >= options.minTextLength) {
      const text = node.textContent.trim().slice(0, 200);
      line += ` "${text}"`;
    }

    lines.push(line);

    if (node.children) {
      for (const child of node.children) {
        serialize(child, indent + 1);
      }
    }

    lines.push(`${prefix}</${node.tagName}>`);
  }

  serialize(node);
  return lines.join("\n");
}

export function extractSemanticStructure(node: DomNode): string {
  const lines: string[] = [];

  function traverse(n: DomNode, depth: number): void {
    const prefix = "  ".repeat(depth);
    const parts: string[] = [n.tagName];

    if (n.id) parts.push(`#${n.id}`);
    if (n.className) parts.push(`.${n.className.split(" ").filter((c: string) => c).join(".")}`);
    if (n.role) parts.push(`[role=${n.role}]`);

    if (n.attributes) {
      for (const [key, value] of Object.entries(n.attributes)) {
        if (key.startsWith("data-") || key.startsWith("aria-")) {
          parts.push(`[${key}="${value}"]`);
        }
      }
    }

    lines.push(`${prefix}${parts.join("")}`);

    if (n.children) {
      for (const child of n.children) {
        traverse(child, depth + 1);
      }
    }
  }

  traverse(node, 0);
  return lines.join("\n");
}

export function extractLayoutTree(node: DomNode): string {
  const lines: string[] = [];

  function traverse(n: DomNode, depth: number): void {
    if (!LAYOUT_TAGS.has(n.tagName.toLowerCase()) && !n.isInteractive && !SEMANTIC_TAGS.has(n.tagName.toLowerCase())) {
      if (n.children) {
        for (const child of n.children) {
          traverse(child, depth);
        }
      }
      return;
    }

    const prefix = "  ".repeat(depth);
    const parts: string[] = [n.tagName];

    if (n.id) parts.push(`#${n.id}`);
    if (n.className) parts.push(`.${n.className.split(" ").filter((c: string) => c).join(".")}`);
    if (n.role) parts.push(`[role=${n.role}]`);

    if (n.computedStyles) {
      const layoutStyles: string[] = [];
      const layoutProps = [
        "display",
        "position",
        "flexDirection",
        "flexWrap",
        "justifyContent",
        "alignItems",
        "gap",
        "gridTemplateColumns",
        "gridTemplateRows",
        "width",
        "height",
        "minWidth",
        "maxWidth",
        "margin",
        "padding",
      ];
      for (const prop of layoutProps) {
        if (n.computedStyles[prop as keyof ComputedStyle]) {
          layoutStyles.push(`${prop}: ${n.computedStyles[prop as keyof ComputedStyle]}`);
        }
      }
      if (layoutStyles.length > 0) {
        parts.push(`{${layoutStyles.join("; ")}}`);
      }
    }

    if (n.boundingRect) {
      parts.push(`@${Math.round(n.boundingRect.x)},${Math.round(n.boundingRect.y)} ${Math.round(n.boundingRect.width)}x${Math.round(n.boundingRect.height)}`);
    }

    lines.push(`${prefix}${parts.join(" ")}`);

    if (n.children) {
      for (const child of n.children) {
        traverse(child, depth + 1);
      }
    }
  }

  traverse(node, 0);
  return lines.join("\n");
}

export function extractComponentCandidates(node: DomNode): Array<{ selector: string; type: string; html: string; styles: ComputedStyle }> {
  const candidates: Array<{ selector: string; type: string; html: string; styles: ComputedStyle }> = [];

  function traverse(n: DomNode): void {
    const isComponent =
      n.className &&
      n.className.split(" ").some((c: string) => c.length > 2 && !c.match(/^\d+$/) && !["container", "wrapper", "inner", "outer", "content", "main", "header", "footer"].includes(c.toLowerCase())) ||
      n.id ||
      n.role ||
      (n.attributes && Object.keys(n.attributes).some((k: string) => k.startsWith("data-")));

    if (isComponent && n.outerHTML) {
      candidates.push({
        selector: n.cssSelector || n.xpath || "",
        type: n.tagName,
        html: n.outerHTML.slice(0, 2000),
        styles: n.computedStyles || {},
      });
    }

    if (n.children) {
      for (const child of n.children) {
        traverse(child);
      }
    }
  }

  traverse(node);
  return candidates;
}

export function calculateDomSimilarity(tree1: string, tree2: string): number {
  const lines1 = tree1.split("\n").filter((l) => l.trim());
  const lines2 = tree2.split("\n").filter((l) => l.trim());

  const set1 = new Set(lines1);
  const set2 = new Set(lines2);

  let intersection = 0;
  for (const line of set1) {
    if (set2.has(line)) intersection++;
  }

  const union = set1.size + set2.size - intersection;
  return union > 0 ? intersection / union : 0;
}