import * as fs from "fs/promises";
import * as path from "path";
import pino from "pino";
import { DesignTokens, ColorToken, FontToken, SpacingToken, BorderRadiusToken, ShadowToken, BreakpointToken, ZIndexToken, TransitionToken, ComputedStyle, DomNode } from "../types/site-spec.js";

const logger = pino({ name: "token-extractor" });

export interface TokenExtractorOptions {
  colorClusterThreshold: number;
  fontMinUsage: number;
  spacingBaseUnit: number;
  extractCssVariables: boolean;
}

export class TokenExtractor {
  private options: TokenExtractorOptions;
  private colorMap: Map<string, { count: number; contexts: Set<string>; formats: Set<string> }> = new Map();
  private fontMap: Map<string, { count: number; contexts: Set<string>; weights: Set<number>; styles: Set<string>; sources: Set<string> }> = new Map();
  private spacingMap: Map<string, { count: number; contexts: Set<string>; values: Set<number> }> = new Map();
  private borderRadiusMap: Map<string, { count: number; contexts: Set<string> }> = new Map();
  private shadowMap: Map<string, { count: number; contexts: Set<string> }> = new Map();
  private breakpointMap: Map<string, { count: number; contexts: Set<string>; minWidth?: number; maxWidth?: number }> = new Map();
  private zIndexMap: Map<number, { count: number; contexts: Set<string> }> = new Map();
  private transitionMap: Map<string, { count: number; contexts: Set<string> }> = new Map();
  private cssVariables: Map<string, string> = new Map();

  constructor(options: TokenExtractorOptions) {
    this.options = options;
  }

  extractFromPages(pages: Array<{ url: string; domTree?: DomNode; elements?: Array<{ tag: string; className?: string; styles: Record<string, string> }>; computedStyles?: string }>): DesignTokens {
    this.reset();

    for (const page of pages) {
      if (page.domTree) {
        this.extractFromDomTree(page.domTree, page.url);
      }
      if (page.elements) {
        for (const el of page.elements) {
          const context = `${page.url}:${el.tag}${el.className ? "." + el.className.split(" ")[0] : ""}`;
          const styles = el.styles as unknown as ComputedStyle;
          this.extractColors(styles, context);
          this.extractFonts(styles, context);
          this.extractSpacing(styles, context);
          this.extractBorderRadius(styles, context);
          this.extractShadows(styles, context);
          this.extractZIndices(styles, context);
          this.extractTransitions(styles, context);
        }
      }
      if (page.computedStyles) {
        this.extractFromCss(page.computedStyles, page.url);
      }
    }

    return this.buildDesignTokens();
  }

  extractFromDomTree(node: DomNode, pageUrl: string): void {
    this.extractFromNode(node, pageUrl);

    if (node.children) {
      for (const child of node.children) {
        this.extractFromDomTree(child, pageUrl);
      }
    }
  }

  private extractFromNode(node: DomNode, pageUrl: string): void {
    if (!node.computedStyles) return;

    const styles = node.computedStyles;
    const context = `${pageUrl}:${node.tagName}${node.className ? "." + node.className.split(" ")[0] : ""}`;

    this.extractColors(styles, context);
    this.extractFonts(styles, context);
    this.extractSpacing(styles, context);
    this.extractBorderRadius(styles, context);
    this.extractShadows(styles, context);
    this.extractZIndices(styles, context);
    this.extractTransitions(styles, context);
  }

  private extractColors(styles: ComputedStyle, context: string): void {
    const colorProps = [
      "color",
      "backgroundColor",
      "borderColor",
      "borderTopColor",
      "borderRightColor",
      "borderBottomColor",
      "borderLeftColor",
      "outlineColor",
      "caretColor",
      "accentColor",
      "fill",
      "stroke",
      "stopColor",
      "floodColor",
      "lightingColor",
    ];

    for (const prop of colorProps) {
      const value = styles[prop as keyof ComputedStyle];
      if (value) {
        const normalized = this.normalizeColor(value);
        if (normalized) {
          const existing = this.colorMap.get(normalized) || { count: 0, contexts: new Set(), formats: new Set() };
          existing.count++;
          existing.contexts.add(context);
          existing.formats.add(this.detectColorFormat(value));
          this.colorMap.set(normalized, existing);
        }
      }
    }

    if (styles.backgroundImage) {
      const gradients = this.extractGradients(styles.backgroundImage);
      for (const gradient of gradients) {
        const colors = this.extractColorsFromGradient(gradient);
        for (const color of colors) {
          const existing = this.colorMap.get(color) || { count: 0, contexts: new Set(), formats: new Set() };
          existing.count++;
          existing.contexts.add(context);
          existing.formats.add("gradient");
          this.colorMap.set(color, existing);
        }
      }
    }
  }

  private normalizeColor(value: string): string | null {
    const trimmed = value.trim().toLowerCase();

    if (trimmed === "transparent" || trimmed === "currentcolor" || trimmed === "inherit" || trimmed === "initial" || trimmed === "unset") {
      return null;
    }

    if (trimmed.startsWith("rgb")) {
      return this.normalizeRgb(trimmed);
    }

    if (trimmed.startsWith("hsl")) {
      return this.normalizeHsl(trimmed);
    }

    if (trimmed.startsWith("#")) {
      return this.normalizeHex(trimmed);
    }

    if (trimmed.startsWith("oklch")) {
      return trimmed;
    }

    return trimmed;
  }

  private normalizeRgb(value: string): string {
    const match = value.match(/rgba?\(([^)]+)\)/);
    if (!match) return value;

    const parts = match[1].split(/[\s,]+/).map((p) => p.trim());
    const r = parseFloat(parts[0]);
    const g = parseFloat(parts[1]);
    const b = parseFloat(parts[2]);
    const a = parts[3] ? parseFloat(parts[3]) : 1;

    if (a === 1) {
      return `#${this.toHex(r)}${this.toHex(g)}${this.toHex(b)}`;
    }
    return `rgba(${r}, ${g}, ${b}, ${a})`;
  }

  private normalizeHsl(value: string): string {
    const match = value.match(/hsla?\(([^)]+)\)/);
    if (!match) return value;

    const parts = match[1].split(/[\s,]+/).map((p) => p.trim());
    const h = parseFloat(parts[0]);
    const s = parseFloat(parts[1].replace("%", "")) / 100;
    const l = parseFloat(parts[2].replace("%", "")) / 100;
    const a = parts[3] ? parseFloat(parts[3]) : 1;

    const { r, g, b } = this.hslToRgb(h, s, l);

    if (a === 1) {
      return `#${this.toHex(r)}${this.toHex(g)}${this.toHex(b)}`;
    }
    return `rgba(${r}, ${g}, ${b}, ${a})`;
  }

  private normalizeHex(value: string): string {
    let hex = value.replace("#", "");
    if (hex.length === 3) {
      hex = hex.split("").map((c) => c + c).join("");
    }
    if (hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      const a = parseInt(hex.slice(6, 8), 16) / 255;
      return a === 1 ? `#${hex.slice(0, 6)}` : `rgba(${r}, ${g}, ${b}, ${a.toFixed(2)})`;
    }
    return `#${hex}`;
  }

  private toHex(value: number): string {
    const clamped = Math.max(0, Math.min(255, Math.round(value)));
    return clamped.toString(16).padStart(2, "0");
  }

  private hslToRgb(h: number, s: number, l: number): { r: number; g: number; b: number } {
    h = h / 360;
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const x = c * (1 - Math.abs(((h * 6) % 2) - 1));
    const m = l - c / 2;

    let r = 0,
      g = 0,
      b = 0;
    if (h < 1 / 6) {
      r = c;
      g = x;
    } else if (h < 2 / 6) {
      r = x;
      g = c;
    } else if (h < 3 / 6) {
      g = c;
      b = x;
    } else if (h < 4 / 6) {
      g = x;
      b = c;
    } else if (h < 5 / 6) {
      r = x;
      b = c;
    } else {
      r = c;
      b = x;
    }

    return {
      r: Math.round((r + m) * 255),
      g: Math.round((g + m) * 255),
      b: Math.round((b + m) * 255),
    };
  }

  private detectColorFormat(value: string): string {
    const trimmed = value.trim().toLowerCase();
    if (trimmed.startsWith("#")) return "hex";
    if (trimmed.startsWith("rgb")) return trimmed.includes("a") ? "rgba" : "rgb";
    if (trimmed.startsWith("hsl")) return trimmed.includes("a") ? "hsla" : "hsl";
    if (trimmed.startsWith("oklch")) return "oklch";
    return "named";
  }

  private extractGradients(value: string): string[] {
    const gradients: string[] = [];
    const gradientRegex = /(linear|radial|conic|repeating-(linear|radial|conic))-gradient\([^)]+\)/g;
    let match;
    while ((match = gradientRegex.exec(value)) !== null) {
      gradients.push(match[0]);
    }
    return gradients;
  }

  private extractColorsFromGradient(gradient: string): string[] {
    const colors: string[] = [];
    const colorStops = gradient.match(/#[0-9a-fA-F]{3,8}|rgba?\([^)]+\)|hsla?\([^)]+\)|oklch\([^)]+\)|\b[a-z]+\b/g) || [];
    for (const stop of colorStops) {
      const normalized = this.normalizeColor(stop);
      if (normalized) colors.push(normalized);
    }
    return colors;
  }

  private extractFonts(styles: ComputedStyle, context: string): void {
    const fontFamily = styles.fontFamily;
    if (!fontFamily) return;

    const families = fontFamily.split(",").map((f) => f.trim().replace(/^["']|["']$/g, ""));

    for (const family of families) {
      if (this.isSystemFont(family)) continue;

      const existing = this.fontMap.get(family) || { count: 0, contexts: new Set(), weights: new Set(), styles: new Set(), sources: new Set() };
      existing.count++;
      existing.contexts.add(context);

      const weight = this.parseFontWeight(styles.fontWeight);
      if (weight) existing.weights.add(weight);

      const style = this.parseFontStyle(styles.fontStyle);
      if (style) existing.styles.add(style);

      this.fontMap.set(family, existing);
    }
  }

  private isSystemFont(family: string): boolean {
    const systemFonts = [
      "system-ui",
      "-apple-system",
      "blinkmacsystemfont",
      "segoe ui",
      "roboto",
      "helvetica neue",
      "arial",
      "sans-serif",
      "serif",
      "monospace",
      "cursive",
      "fantasy",
      "ui-sans-serif",
      "ui-serif",
      "ui-monospace",
      "ui-rounded",
    ];
    return systemFonts.some((sf) => family.toLowerCase().includes(sf));
  }

  private parseFontWeight(value?: string): number | null {
    if (!value) return null;
    const numeric = parseInt(value, 10);
    if (!isNaN(numeric)) return numeric;
    const weightMap: Record<string, number> = {
      thin: 100,
      extralight: 200,
      light: 300,
      normal: 400,
      regular: 400,
      medium: 500,
      semibold: 600,
      bold: 700,
      extrabold: 800,
      black: 900,
      heavy: 900,
    };
    return weightMap[value.toLowerCase()] || null;
  }

  private parseFontStyle(value?: string): string | null {
    if (!value) return null;
    if (["normal", "italic", "oblique"].includes(value)) return value;
    return null;
  }

  private extractSpacing(styles: ComputedStyle, context: string): void {
    const spacingProps = [
      "margin",
      "marginTop",
      "marginRight",
      "marginBottom",
      "marginLeft",
      "padding",
      "paddingTop",
      "paddingRight",
      "paddingBottom",
      "paddingLeft",
      "gap",
      "rowGap",
      "columnGap",
      "top",
      "right",
      "bottom",
      "left",
      "width",
      "height",
      "minWidth",
      "minHeight",
      "maxWidth",
      "maxHeight",
      "borderWidth",
      "borderTopWidth",
      "borderRightWidth",
      "borderBottomWidth",
      "borderLeftWidth",
      "outlineWidth",
      "columnWidth",
      "flexBasis",
    ];

    for (const prop of spacingProps) {
      const value = styles[prop as keyof ComputedStyle];
      if (value) {
        const parsed = this.parseLength(value);
        if (parsed !== null) {
          const key = `${parsed.value}${parsed.unit}`;
          const existing = this.spacingMap.get(key) || { count: 0, contexts: new Set(), values: new Set() };
          existing.count++;
          existing.contexts.add(context);
          existing.values.add(parsed.value);
          this.spacingMap.set(key, existing);
        }
      }
    }
  }

  private parseLength(value: string): { value: number; unit: string } | null {
    const match = value.match(/^([+-]?\d*\.?\d+)(px|rem|em|%|vw|vh|vmin|vmax|ch|ex|cm|mm|in|pt|pc)?$/);
    if (!match) return null;
    const num = parseFloat(match[1]);
    const unit = match[2] || "px";
    return { value: num, unit };
  }

  private extractBorderRadius(styles: ComputedStyle, context: string): void {
    const radiusProps = [
      "borderRadius",
      "borderTopLeftRadius",
      "borderTopRightRadius",
      "borderBottomRightRadius",
      "borderBottomLeftRadius",
    ];

    for (const prop of radiusProps) {
      const value = styles[prop as keyof ComputedStyle];
      if (value && value !== "0px") {
        const existing = this.borderRadiusMap.get(value) || { count: 0, contexts: new Set() };
        existing.count++;
        existing.contexts.add(context);
        this.borderRadiusMap.set(value, existing);
      }
    }
  }

  private extractShadows(styles: ComputedStyle, context: string): void {
    const shadowProps = ["boxShadow", "textShadow", "filter"];

    for (const prop of shadowProps) {
      const value = styles[prop as keyof ComputedStyle];
      if (value && value !== "none") {
        const existing = this.shadowMap.get(value) || { count: 0, contexts: new Set() };
        existing.count++;
        existing.contexts.add(context);
        this.shadowMap.set(value, existing);
      }
    }
  }

  private extractZIndices(styles: ComputedStyle, context: string): void {
    const zIndex = styles.zIndex;
    if (zIndex && zIndex !== "auto") {
      const value = parseInt(zIndex, 10);
      if (!isNaN(value)) {
        const existing = this.zIndexMap.get(value) || { count: 0, contexts: new Set() };
        existing.count++;
        existing.contexts.add(context);
        this.zIndexMap.set(value, existing);
      }
    }
  }

  private extractTransitions(styles: ComputedStyle, context: string): void {
    const transitionProps = ["transition", "transitionProperty", "transitionDuration", "transitionTimingFunction", "transitionDelay", "animation"];

    for (const prop of transitionProps) {
      const value = styles[prop as keyof ComputedStyle];
      if (value && value !== "none" && value !== "0s") {
        const existing = this.transitionMap.get(value) || { count: 0, contexts: new Set() };
        existing.count++;
        existing.contexts.add(context);
        this.transitionMap.set(value, existing);
      }
    }
  }

  private extractFromCss(css: string, pageUrl: string): void {
    const cssVarRegex = /--([\w-]+)\s*:\s*([^;]+);/g;
    let match;
    while ((match = cssVarRegex.exec(css)) !== null) {
      this.cssVariables.set(match[1], match[2].trim());
    }

    const mediaQueryRegex = /@media\s+([^{]+)\{([^}]+)\}/g;
    while ((match = mediaQueryRegex.exec(css)) !== null) {
      const condition = match[1].trim();
      const minWidthMatch = condition.match(/min-width:\s*(\d+(?:\.\d+)?)px/);
      const maxWidthMatch = condition.match(/max-width:\s*(\d+(?:\.\d+)?)px/);
      const key = condition;
      const existing = this.breakpointMap.get(key) || { count: 0, contexts: new Set(), minWidth: undefined, maxWidth: undefined };
      existing.count++;
      existing.contexts.add(pageUrl);
      if (minWidthMatch) existing.minWidth = parseInt(minWidthMatch[1], 10);
      if (maxWidthMatch) existing.maxWidth = parseInt(maxWidthMatch[1], 10);
      this.breakpointMap.set(key, existing);
    }
  }

  private buildDesignTokens(): DesignTokens {
    const colors: ColorToken[] = Array.from(this.colorMap.entries())
      .filter(([, data]) => data.count >= 2)
      .sort((a, b) => b[1].count - a[1].count)
      .slice(0, 50)
      .map(([value, data], index) => ({
        name: this.generateColorName(value, index),
        value,
        format: this.detectColorFormat(value) as ColorToken["format"],
        usageCount: data.count,
        contexts: Array.from(data.contexts),
        isSemantic: index < 12,
        semanticRole: this.inferSemanticRole(value, index),
        cssVariable: `--color-${this.generateColorName(value, index).toLowerCase().replace(/\s+/g, "-")}`,
        tailwindClass: this.generateColorName(value, index).toLowerCase().replace(/\s+/g, "-"),
      }));

    const fonts: FontToken[] = Array.from(this.fontMap.entries())
      .filter(([, data]) => data.count >= this.options.fontMinUsage)
      .sort((a, b) => b[1].count - a[1].count)
      .map(([family, data]) => ({
        family,
        weights: Array.from(data.weights).sort((a, b) => a - b),
        styles: Array.from(data.styles),
        display: "swap" as const,
        usageCount: data.count,
        contexts: Array.from(data.contexts),
        isSystemFont: this.isSystemFont(family),
        isVariableFont: false,
        cssVariable: `--font-${family.toLowerCase().replace(/\s+/g, "-")}`,
        tailwindClass: family.toLowerCase().replace(/\s+/g, "-"),
      }));

    const spacing: SpacingToken[] = Array.from(this.spacingMap.entries())
      .filter(([, data]) => data.count >= 2)
      .sort((a, b) => b[1].count - a[1].count)
      .map(([value, data], index) => {
        const parsed = this.parseLength(value);
        return {
          name: `space-${index + 1}`,
          value: parsed?.value || 0,
          unit: (parsed?.unit as SpacingToken["unit"]) || "px",
          usageCount: data.count,
          contexts: Array.from(data.contexts),
          isBaseUnit: parsed?.value === this.options.spacingBaseUnit && parsed?.unit === "px",
          scaleStep: index,
          cssVariable: `--spacing-${index + 1}`,
          tailwindClass: `${index + 1}`,
        };
      });

    const borderRadius: BorderRadiusToken[] = Array.from(this.borderRadiusMap.entries())
      .filter(([, data]) => data.count >= 2)
      .sort((a, b) => b[1].count - a[1].count)
      .map(([value, data], index) => ({
        name: `radius-${index + 1}`,
        value,
        usageCount: data.count,
        contexts: Array.from(data.contexts),
        cssVariable: `--radius-${index + 1}`,
        tailwindClass: `rounded-${this.mapRadiusToTailwind(value)}`,
      }));

    const shadows: ShadowToken[] = Array.from(this.shadowMap.entries())
      .filter(([, data]) => data.count >= 2)
      .sort((a, b) => b[1].count - a[1].count)
      .map(([value, data], index) => ({
        name: `shadow-${index + 1}`,
        value,
        usageCount: data.count,
        contexts: Array.from(data.contexts),
        cssVariable: `--shadow-${index + 1}`,
        tailwindClass: `shadow-${this.mapShadowToTailwind(value)}`,
      }));

    const breakpoints: BreakpointToken[] = Array.from(this.breakpointMap.entries())
      .filter(([, data]) => data.count >= 2)
      .sort((a, b) => (a[1].minWidth || 0) - (b[1].minWidth || 0))
      .map(([condition, data]) => ({
        name: this.generateBreakpointName(condition),
        minWidth: data.minWidth,
        maxWidth: data.maxWidth,
        usageCount: data.count,
        contexts: Array.from(data.contexts),
        tailwindClass: this.generateBreakpointName(condition),
      }));

    const zIndices: ZIndexToken[] = Array.from(this.zIndexMap.entries())
      .filter(([, data]) => data.count >= 2)
      .sort((a, b) => b[1].count - a[1].count)
      .map(([value, data], index) => ({
        name: `z-${index + 1}`,
        value,
        usageCount: data.count,
        contexts: Array.from(data.contexts),
        cssVariable: `--z-${index + 1}`,
        tailwindClass: `z-${value}`,
      }));

    const transitions: TransitionToken[] = Array.from(this.transitionMap.entries())
      .filter(([, data]) => data.count >= 2)
      .sort((a, b) => b[1].count - a[1].count)
      .map(([value, data], index) => ({
        name: `transition-${index + 1}`,
        value,
        usageCount: data.count,
        contexts: Array.from(data.contexts),
        cssVariable: `--transition-${index + 1}`,
        tailwindClass: `transition-${this.mapTransitionToTailwind(value)}`,
      }));

    return {
      colors,
      fonts,
      spacing,
      borderRadius,
      shadows,
      breakpoints,
      zIndices,
      transitions,
      rawCssVariables: Object.fromEntries(this.cssVariables),
      extractedAt: new Date().toISOString(),
      sourceUrl: "",
    };
  }

  private generateColorName(value: string, index: number): string {
    const hueNames = [
      "red",
      "orange",
      "amber",
      "yellow",
      "lime",
      "green",
      "emerald",
      "teal",
      "cyan",
      "sky",
      "blue",
      "indigo",
      "violet",
      "purple",
      "fuchsia",
      "pink",
      "rose",
      "slate",
      "gray",
      "zinc",
      "neutral",
      "stone",
    ];

    const semanticNames = [
      "primary",
      "secondary",
      "tertiary",
      "success",
      "warning",
      "error",
      "info",
      "background",
      "surface",
      "border",
      "text",
      "text-muted",
    ];

    if (index < semanticNames.length) return semanticNames[index];

    return `color-${index + 1}`;
  }

  private inferSemanticRole(value: string, index: number): ColorToken["semanticRole"] {
    const semanticRoles: ColorToken["semanticRole"][] = [
      "primary",
      "secondary",
      "tertiary",
      "success",
      "warning",
      "error",
      "info",
      "background",
      "surface",
      "border",
      "text",
      "textMuted",
    ];
    return semanticRoles[index] || undefined;
  }

  private mapRadiusToTailwind(value: string): string {
    const num = parseFloat(value);
    if (num <= 2) return "none";
    if (num <= 4) return "sm";
    if (num <= 8) return "md";
    if (num <= 12) return "lg";
    if (num <= 16) return "xl";
    if (num <= 24) return "2xl";
    return "full";
  }

  private mapShadowToTailwind(value: string): string {
    if (value.includes("0 0")) return "none";
    if (value.includes("0 1px")) return "sm";
    if (value.includes("0 4px")) return "md";
    if (value.includes("0 10px")) return "lg";
    if (value.includes("0 20px")) return "xl";
    return "2xl";
  }

  private mapTransitionToTailwind(value: string): string {
    if (value.includes("150ms") || value.includes("0.15s")) return "fast";
    if (value.includes("200ms") || value.includes("0.2s")) return "normal";
    if (value.includes("300ms") || value.includes("0.3s")) return "slow";
    return "normal";
  }

  private generateBreakpointName(condition: string): string {
    const match = condition.match(/(\d+)px/);
    if (match) {
      const width = parseInt(match[1], 10);
      if (width <= 640) return "sm";
      if (width <= 768) return "md";
      if (width <= 1024) return "lg";
      if (width <= 1280) return "xl";
      return "2xl";
    }
    return condition.replace(/[^a-zA-Z0-9]/g, "-");
  }

  private reset(): void {
    this.colorMap.clear();
    this.fontMap.clear();
    this.spacingMap.clear();
    this.borderRadiusMap.clear();
    this.shadowMap.clear();
    this.breakpointMap.clear();
    this.zIndexMap.clear();
    this.transitionMap.clear();
    this.cssVariables.clear();
  }
}

export function createTokenExtractor(options: TokenExtractorOptions): TokenExtractor {
  return new TokenExtractor(options);
}