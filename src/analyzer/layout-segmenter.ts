import pino from "pino";
import { DomNode, Rect, LayoutZone, Component } from "../types/site-spec.js";

const logger = pino({ name: "layout-segmenter" });

export interface LayoutSegmenterOptions {
  similarityThreshold: number;
  minComponentUsage: number;
  extractSharedLayouts: boolean;
}

export interface LayoutAnalysis {
  zones: LayoutZone[];
  sharedComponents: Component[];
  pageComponents: Map<string, Component[]>;
}

export class LayoutSegmenter {
  private options: LayoutSegmenterOptions;
  private pageDomTrees: Map<string, DomNode> = new Map();
  private pageRects: Map<string, Map<string, Rect>> = new Map();

  constructor(options: LayoutSegmenterOptions) {
    this.options = options;
  }

  analyze(pages: Array<{ url: string; domTree: DomNode; components?: Component[] }>): LayoutAnalysis {
    this.pageDomTrees.clear();
    this.pageRects.clear();

    for (const page of pages) {
      this.pageDomTrees.set(page.url, page.domTree);
      this.pageRects.set(page.url, this.extractRects(page.domTree));
    }

    const zones = this.identifyLayoutZones();
    const sharedComponents = this.identifySharedComponents(pages);
    const pageComponents = this.assignComponentsToPages(pages, sharedComponents);

    return { zones, sharedComponents, pageComponents };
  }

  private extractRects(node: DomNode, rectMap: Map<string, Rect> = new Map()): Map<string, Rect> {
    if (node.boundingRect && node.cssSelector) {
      rectMap.set(node.cssSelector, node.boundingRect);
    }
    if (node.xpath) {
      rectMap.set(node.xpath, node.boundingRect!);
    }
    if (node.children) {
      for (const child of node.children) {
        this.extractRects(child, rectMap);
      }
    }
    return rectMap;
  }

  private identifyLayoutZones(): LayoutZone[] {
    const zones: LayoutZone[] = [];
    const zoneCandidates = new Map<string, { rects: Rect[]; pages: string[]; selectors: string[]; xpaths: string[] }>();

    for (const [pageUrl, rectMap] of this.pageRects) {
      for (const [selector, rect] of rectMap) {
        const zoneKey = this.generateZoneKey(selector, rect);
        const existing = zoneCandidates.get(zoneKey) || { rects: [], pages: [], selectors: [], xpaths: [] };
        existing.rects.push(rect);
        existing.pages.push(pageUrl);
        if (selector.startsWith("/")) {
          existing.xpaths.push(selector);
        } else {
          existing.selectors.push(selector);
        }
        zoneCandidates.set(zoneKey, existing);
      }
    }

    for (const [key, data] of zoneCandidates) {
      if (data.pages.length >= 2 || this.isLikelyGlobalZone(key, data)) {
        const zone = this.createLayoutZone(key, data);
        if (zone) zones.push(zone);
      }
    }

    return this.mergeOverlappingZones(zones);
  }

  private generateZoneKey(selector: string, rect: Rect): string {
    const positionalKey = `${Math.round(rect.x / 50) * 50}-${Math.round(rect.y / 50) * 50}-${Math.round(rect.width / 50) * 50}-${Math.round(rect.height / 50) * 50}`;
    return `${selector}:${positionalKey}`;
  }

  private isLikelyGlobalZone(key: string, data: { rects: Rect[]; pages: string[] }): boolean {
    const selector = key.split(":")[0];
    const globalSelectors = ["header", "footer", "nav", "aside", "main", "[role=banner]", "[role=contentinfo]", "[role=navigation]", "[role=complementary]", ".header", ".footer", ".navbar", ".sidebar", "#header", "#footer", "#nav", "#sidebar"];
    return globalSelectors.some((gs) => selector.includes(gs)) && data.pages.length >= 1;
  }

  private createLayoutZone(key: string, data: { rects: Rect[]; pages: string[]; selectors: string[]; xpaths: string[] }): LayoutZone | null {
    const avgRect = this.averageRect(data.rects);
    const primarySelector = this.selectPrimarySelector(data.selectors, data.xpaths);
    const zoneType = this.inferZoneType(primarySelector, avgRect);
    const isSticky = this.checkSticky(data.selectors);
    const isFixed = this.checkFixed(data.selectors);

    return {
      name: this.generateZoneName(zoneType, data.pages.length),
      type: zoneType,
      selector: primarySelector,
      xpath: data.xpaths[0],
      pages: [...new Set(data.pages)],
      rect: avgRect,
      components: [],
      isSticky,
      isFixed,
      zIndex: this.extractZIndex(data.selectors),
      breakpointBehavior: {},
    };
  }

  private averageRect(rects: Rect[]): Rect {
    if (rects.length === 0) return { x: 0, y: 0, width: 0, height: 0, top: 0, right: 0, bottom: 0, left: 0 };

    const sum = rects.reduce(
      (acc, r) => ({
        x: acc.x + r.x,
        y: acc.y + r.y,
        width: acc.width + r.width,
        height: acc.height + r.height,
        top: acc.top + r.top,
        right: acc.right + r.right,
        bottom: acc.bottom + r.bottom,
        left: acc.left + r.left,
      }),
      { x: 0, y: 0, width: 0, height: 0, top: 0, right: 0, bottom: 0, left: 0 }
    );

    const n = rects.length;
    return {
      x: sum.x / n,
      y: sum.y / n,
      width: sum.width / n,
      height: sum.height / n,
      top: sum.top / n,
      right: sum.right / n,
      bottom: sum.bottom / n,
      left: sum.left / n,
    };
  }

  private selectPrimarySelector(selectors: string[], xpaths: string[]): string {
    if (selectors.length > 0) {
      const scored = selectors.map((s) => ({ selector: s, score: this.scoreSelector(s) }));
      scored.sort((a, b) => b.score - a.score);
      return scored[0].selector;
    }
    return xpaths[0] || "body";
  }

  private scoreSelector(selector: string): number {
    let score = 0;
    if (selector.startsWith("#")) score += 100;
    if (selector.startsWith(".")) score += 50;
    if (selector.includes("[role=")) score += 80;
    if (selector.match(/^(header|footer|nav|main|aside|section)/)) score += 60;
    if (selector.split(" ").length > 3) score -= 10;
    return score;
  }

  private inferZoneType(selector: string, rect: Rect): LayoutZone["type"] {
    const lower = selector.toLowerCase();

    if (lower.includes("header") || lower.includes("[role=banner]") || lower.includes("navbar") || lower.includes("top-bar")) {
      return "header";
    }
    if (lower.includes("footer") || lower.includes("[role=contentinfo]") || lower.includes("bottom-bar")) {
      return "footer";
    }
    if (lower.includes("sidebar") || lower.includes("aside") || lower.includes("[role=complementary]")) {
      return "sidebar";
    }
    if (lower.includes("nav") || lower.includes("[role=navigation]") || lower.includes("menu")) {
      return "navigation";
    }
    if (lower.includes("hero") || lower.includes("banner") || (rect.y < 100 && rect.height > 200)) {
      return "hero";
    }
    if (lower.includes("main") || lower.includes("[role=main]") || lower.includes("content") || lower.includes("#content")) {
      return "main";
    }
    if (rect.y < 0 || rect.y > 2000) {
      return "overlay";
    }

    return "custom";
  }

  private checkSticky(selectors: string[]): boolean {
    return selectors.some((s) => s.includes("sticky") || s.includes("fixed-top") || s.includes("fixed-header"));
  }

  private checkFixed(selectors: string[]): boolean {
    return selectors.some((s) => s.includes("fixed") && !s.includes("sticky"));
  }

  private extractZIndex(selectors: string[]): number | undefined {
    for (const selector of selectors) {
      const match = selector.match(/z-index[:\s]*(\d+)/i);
      if (match) return parseInt(match[1], 10);
    }
    return undefined;
  }

  private generateZoneName(type: LayoutZone["type"], pageCount: number): string {
    const baseNames: Record<LayoutZone["type"], string> = {
      header: "Header",
      footer: "Footer",
      sidebar: "Sidebar",
      main: "MainContent",
      hero: "Hero",
      navigation: "Navigation",
      content: "Content",
      aside: "Aside",
      overlay: "Overlay",
      modal: "Modal",
      toast: "Toast",
      custom: "CustomZone",
    };
    return `${baseNames[type]}${pageCount > 1 ? "Shared" : ""}`;
  }

  private mergeOverlappingZones(zones: LayoutZone[]): LayoutZone[] {
    const merged: LayoutZone[] = [];

    for (const zone of zones) {
      let foundOverlap = false;

      for (const existing of merged) {
        if (this.rectsOverlap(zone.rect!, existing.rect!) && this.sameZoneType(zone.type, existing.type)) {
          existing.pages = [...new Set([...existing.pages, ...zone.pages])];
          existing.components = [...new Set([...existing.components, ...zone.components])];
          foundOverlap = true;
          break;
        }
      }

      if (!foundOverlap) {
        merged.push(zone);
      }
    }

    return merged;
  }

  private rectsOverlap(r1: Rect, r2: Rect): boolean {
    return !(r1.right < r2.left || r2.right < r1.left || r1.bottom < r2.top || r2.bottom < r1.top);
  }

  private sameZoneType(t1: LayoutZone["type"], t2: LayoutZone["type"]): boolean {
    return t1 === t2;
  }

  private identifySharedComponents(pages: Array<{ url: string; domTree: DomNode; components?: Component[] }>): Component[] {
    const componentSignatures = new Map<string, { component: Component; pages: string[] }>();

    for (const page of pages) {
      if (page.components) {
        for (const component of page.components) {
          const signature = this.generateComponentSignature(component);
          const existing = componentSignatures.get(signature);
          if (existing) {
            existing.pages.push(page.url);
            existing.component.usageCount++;
            existing.component.instances.push({
              pageUrl: page.url,
              rect: component.instances[0]?.rect,
              parentSelector: component.instances[0]?.parentSelector,
              props: component.instances[0]?.props,
              state: component.instances[0]?.state,
            });
          } else {
            componentSignatures.set(signature, { component: { ...component, isShared: true }, pages: [page.url] });
          }
        }
      } else {
        const extracted = this.extractComponentsFromDom(page.domTree, page.url);
        for (const component of extracted) {
          const signature = this.generateComponentSignature(component);
          const existing = componentSignatures.get(signature);
          if (existing) {
            existing.pages.push(page.url);
            existing.component.usageCount++;
            existing.component.instances.push({
              pageUrl: page.url,
              rect: component.instances[0]?.rect,
              parentSelector: component.instances[0]?.parentSelector,
              props: component.instances[0]?.props,
              state: component.instances[0]?.state,
            });
          } else {
            componentSignatures.set(signature, { component: { ...component, isShared: true }, pages: [page.url] });
          }
        }
      }
    }

    return Array.from(componentSignatures.values())
      .filter((v) => v.pages.length >= this.options.minComponentUsage || v.component.type === "layout")
      .map((v) => v.component);
  }

  private generateComponentSignature(component: Component): string {
    const structure = component.htmlStructure || "";
    const classes = component.cssClasses.sort().join("|");
    const tokens = [
      ...component.designTokens.colors.sort(),
      ...component.designTokens.fonts.sort(),
      ...component.designTokens.spacing.sort(),
    ].join("|");
    return `${component.type}:${classes}:${tokens}:${structure.slice(0, 200)}`;
  }

  private extractComponentsFromDom(domTree: DomNode, pageUrl: string): Component[] {
    const components: Component[] = [];

    const traverse = (node: DomNode, depth: number) => {
      if (!node.isVisible) return;

      const isLayout = ["header", "footer", "nav", "main", "aside", "section"].includes(node.tagName) ||
        node.attributes?.role === "banner" ||
        node.attributes?.role === "contentinfo" ||
        node.attributes?.role === "navigation" ||
        node.attributes?.role === "main" ||
        node.attributes?.role === "complementary";

      const isSection = node.tagName === "section" || node.attributes?.role === "region";
      const isUI = ["button", "a", "input", "select", "textarea", "dialog", "menu"].includes(node.tagName) ||
        node.attributes?.role === "button" ||
        node.attributes?.role === "dialog" ||
        node.attributes?.role === "menu";

      let type: Component["type"] = "atomic";
      if (isLayout) type = "layout";
      else if (isSection) type = "section";
      else if (isUI) type = "ui";

      if (type !== "atomic" || (node.className && node.className.length > 0)) {
        const component: Component = {
          name: this.generateComponentName(node, type),
          type,
          selector: node.cssSelector,
          xpath: node.xpath,
          instances: [
            {
              pageUrl,
              rect: node.boundingRect,
              parentSelector: node.cssSelector?.split(" ").slice(0, -1).join(" "),
              props: this.extractProps(node),
              state: this.extractState(node),
            },
          ],
          designTokens: {
            colors: [],
            fonts: [],
            spacing: [],
            borderRadius: [],
            shadows: [],
          },
          htmlStructure: node.outerHTML?.slice(0, 1000),
          cssClasses: node.className ? node.className.split(" ").filter((c: string) => c && !c.startsWith("col-") && !c.match(/^\d+$/)) : [],
          tailwindClasses: [],
          dependencies: [],
          isShared: false,
          usageCount: 1,
          variations: [],
        };
        components.push(component);
      }

      if (node.children) {
        for (const child of node.children) {
          traverse(child, depth + 1);
        }
      }
    }

    traverse(domTree, 0);
    return components;
  }

  private generateComponentName(node: DomNode, type: Component["type"]): string {
    if (node.id) return this.toPascalCase(node.id);
    if (node.className) {
      const classes = node.className.split(" ").filter((c: string) => c && !c.startsWith("col-") && !c.match(/^\d+$/));
      if (classes.length > 0) return this.toPascalCase(classes[0]);
    }
    return `${this.toPascalCase(type)}${node.tagName}`;
  }

  private toPascalCase(str: string): string {
    return str
      .replace(/[-_](.)/g, (_, c) => c.toUpperCase())
      .replace(/^(.)/, (_, c) => c.toUpperCase())
      .replace(/[^a-zA-Z0-9]/g, "");
  }

  private extractProps(node: DomNode): Record<string, unknown> {
    const props: Record<string, unknown> = {};
    if (node.attributes) {
      for (const [key, value] of Object.entries(node.attributes)) {
        if (!["class", "id", "style", "role"].includes(key)) {
          props[key] = value;
        }
      }
    }
    return props;
  }

  private extractState(node: DomNode): Record<string, unknown> {
    const state: Record<string, unknown> = {};
    if (node.attributes) {
      if (node.attributes["aria-expanded"] !== undefined) state.expanded = node.attributes["aria-expanded"] === "true";
      if (node.attributes["aria-selected"] !== undefined) state.selected = node.attributes["aria-selected"] === "true";
      if (node.attributes["aria-checked"] !== undefined) state.checked = node.attributes["aria-checked"] === "true";
      if (node.attributes["aria-disabled"] !== undefined) state.disabled = node.attributes["aria-disabled"] === "true";
      if (node.attributes["aria-hidden"] !== undefined) state.hidden = node.attributes["aria-hidden"] === "true";
      if (node.attributes["data-state"]) state.dataState = node.attributes["data-state"];
    }
    return state;
  }

  private assignComponentsToPages(
    pages: Array<{ url: string; domTree: DomNode; components?: Component[] }>,
    sharedComponents: Component[]
  ): Map<string, Component[]> {
    const pageComponents = new Map<string, Component[]>();

    for (const page of pages) {
      const components: Component[] = [];

      if (page.components) {
        for (const component of page.components) {
          const shared = sharedComponents.find((sc) => this.componentsMatch(sc, component));
          if (shared) {
            components.push(shared);
          } else {
            components.push(component);
          }
        }
      }

      pageComponents.set(page.url, components);
    }

    return pageComponents;
  }

  private componentsMatch(c1: Component, c2: Component): boolean {
    if (c1.selector && c2.selector && c1.selector === c2.selector) return true;
    if (c1.xpath && c2.xpath && c1.xpath === c2.xpath) return true;
    if (c1.htmlStructure && c2.htmlStructure && c1.htmlStructure === c2.htmlStructure) return true;
    return false;
  }
}

export function createLayoutSegmenter(options: LayoutSegmenterOptions): LayoutSegmenter {
  return new LayoutSegmenter(options);
}