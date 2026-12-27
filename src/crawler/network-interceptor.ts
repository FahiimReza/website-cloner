import { Page, Request, Response } from "playwright";
import pino from "pino";
import { ApiEndpoint, ApiParameter, ApiResponse } from "../types/site-spec.js";
import { inferTypeScriptInterface, inferMockFixture } from "../utils/schema-inferrer.js";

const logger = pino({ name: "network-interceptor" });

export interface NetworkInterceptorOptions {
  captureGraphQL: boolean;
  captureWebSockets: boolean;
  captureEventSource: boolean;
  maxBodySize: number;
  ignoredDomains: string[];
  ignoredPaths: string[];
}

export interface InterceptedCall {
  url: string;
  method: string;
  requestHeaders: Record<string, string>;
  requestBody: unknown;
  responseHeaders: Record<string, string>;
  responseBody: unknown;
  status: number;
  statusText: string;
  timing: {
    requestStart: number;
    responseStart: number;
    responseEnd: number;
  };
  resourceType: string;
  timestamp: string;
  pageUrl: string;
}

export class NetworkInterceptor {
  private options: NetworkInterceptorOptions;
  private interceptedCalls: InterceptedCall[] = [];
  private requestMap: Map<string, Request> = new Map();
  private currentPageUrl: string = "";

  constructor(options: NetworkInterceptorOptions) {
    this.options = options;
  }

  attach(page: Page, pageUrl: string): void {
    this.currentPageUrl = pageUrl;
    page.on("request", this.onRequest.bind(this));
    page.on("response", this.onResponse.bind(this));
    page.on("requestfailed", this.onRequestFailed.bind(this));
  }

  detach(page: Page): void {
    page.off("request", this.onRequest.bind(this));
    page.off("response", this.onResponse.bind(this));
    page.off("requestfailed", this.onRequestFailed.bind(this));
    this.currentPageUrl = "";
  }

  private onRequest(request: Request): void {
    const url = request.url();

    if (this.shouldIgnore(url)) return;

    this.requestMap.set(request.url(), request);
  }

  private async onResponse(response: Response): Promise<void> {
    const request = response.request();
    const url = request.url();

    if (this.shouldIgnore(url)) return;

    const requestObj = this.requestMap.get(url);
    if (!requestObj) return;

    this.requestMap.delete(url);

    let requestBody: unknown;
    try {
      const postData = requestObj.postData();
      if (postData) {
        requestBody = this.parseBody(postData, requestObj.headers()["content-type"]);
      }
    } catch {
    }

    let responseBody: unknown;
    try {
      if (this.isCaptureableResponse(response)) {
        const buffer = await response.body();
        if (buffer.length <= this.options.maxBodySize) {
          responseBody = this.parseBody(buffer.toString(), response.headers()["content-type"]);
        }
      }
    } catch {
    }

    const now = Date.now();
    const call: InterceptedCall = {
      url,
      method: requestObj.method(),
      requestHeaders: requestObj.headers(),
      requestBody,
      responseHeaders: response.headers(),
      responseBody,
      status: response.status(),
      statusText: response.statusText(),
      timing: {
        requestStart: now - 100,
        responseStart: now - 50,
        responseEnd: now,
      },
      resourceType: requestObj.resourceType(),
      timestamp: new Date().toISOString(),
      pageUrl: this.currentPageUrl,
    };

    this.interceptedCalls.push(call);
  }

  private onRequestFailed(request: Request): void {
    this.requestMap.delete(request.url());
  }

  private shouldIgnore(url: string): boolean {
    try {
      const parsed = new URL(url);

      for (const domain of this.options.ignoredDomains) {
        if (parsed.hostname.includes(domain)) return true;
      }

      for (const path of this.options.ignoredPaths) {
        if (parsed.pathname.includes(path)) return true;
      }

      return false;
    } catch {
      return true;
    }
  }

  private isCaptureableResponse(response: Response): boolean {
    const contentType = response.headers()["content-type"] || "";
    const resourceType = response.request().resourceType();

    if (["image", "media", "font", "stylesheet", "manifest", "other"].includes(resourceType)) {
      return false;
    }

    return (
      contentType.includes("application/json") ||
      contentType.includes("application/ld+json") ||
      contentType.includes("text/") ||
      contentType.includes("application/xml") ||
      contentType.includes("application/graphql")
    );
  }

  private parseBody(body: string, contentType?: string): unknown {
    if (!contentType) return body;

    if (contentType.includes("application/json") || contentType.includes("application/ld+json")) {
      try {
        return JSON.parse(body);
      } catch {
        return body;
      }
    }

    if (contentType.includes("application/graphql")) {
      return { query: body };
    }

    if (contentType.includes("application/x-www-form-urlencoded")) {
      const params = new URLSearchParams(body);
      const obj: Record<string, string> = {};
      for (const [key, value] of params) {
        obj[key] = value;
      }
      return obj;
    }

    return body;
  }

  getInterceptedCalls(): InterceptedCall[] {
    return this.interceptedCalls;
  }

  clear(): void {
    this.interceptedCalls = [];
    this.requestMap.clear();
  }

  buildApiEndpoints(): ApiEndpoint[] {
    const endpointMap = new Map<string, ApiEndpoint>();

    for (const call of this.interceptedCalls) {
      const key = `${call.method}:${this.normalizeUrl(call.url)}`;

      let endpoint = endpointMap.get(key);

      if (!endpoint) {
        endpoint = this.createEndpointFromCall(call);
        endpointMap.set(key, endpoint);
      } else {
        endpoint.observedCount++;
        if (!endpoint.referrerPages.includes(call.pageUrl)) {
          endpoint.referrerPages.push(call.pageUrl);
        }
        this.mergeCallIntoEndpoint(endpoint, call);
      }
    }

    for (const endpoint of endpointMap.values()) {
      this.finalizeEndpoint(endpoint);
    }

    return Array.from(endpointMap.values());
  }

  private normalizeUrl(url: string): string {
    try {
      const parsed = new URL(url);
      parsed.search = "";
      parsed.hash = "";
      return parsed.href;
    } catch {
      return url;
    }
  }

  private createEndpointFromCall(call: InterceptedCall): ApiEndpoint {
    const parsed = new URL(call.url);
    const rawBody = call.requestBody as unknown;
    const requestBodyObj =
      rawBody && typeof rawBody === "object" && !Array.isArray(rawBody)
        ? (rawBody as Record<string, unknown>)
        : undefined;
    const isGraphQL = (call.requestHeaders["content-type"]?.includes("application/graphql") ||
      (requestBodyObj !== undefined && "query" in requestBodyObj)) as boolean;

    const endpoint: ApiEndpoint = {
      url: call.url,
      method: call.method as ApiEndpoint["method"],
      parameters: [],
      requestBody: requestBodyObj,
      responses: [],
      authentication: this.inferAuth(call.requestHeaders),
      isGraphQL,
      graphQLQuery: isGraphQL && requestBodyObj ? String(requestBodyObj.query || "") : undefined,
      graphQLVariables: isGraphQL && requestBodyObj ? (requestBodyObj.variables as Record<string, unknown> | undefined) : undefined,
      observedCount: 1,
      referrerPages: [call.pageUrl],
    };

    this.extractParameters(endpoint, call);
    this.addResponse(endpoint, call);

    return endpoint;
  }

  private inferAuth(headers: Record<string, string>): ApiEndpoint["authentication"] {
    const authHeader = headers["authorization"] || headers["Authorization"];
    if (authHeader) {
      if (authHeader.startsWith("Bearer ")) return { type: "bearer", scheme: "Bearer" };
      if (authHeader.startsWith("Basic ")) return { type: "basic", scheme: "Basic" };
      if (authHeader.startsWith("ApiKey ") || authHeader.startsWith("Api-Key ")) return { type: "apiKey", scheme: "ApiKey" };
    }

    const cookie = headers["cookie"] || headers["Cookie"];
    if (cookie) return { type: "cookie", scheme: "Cookie" };

    return { type: "none" };
  }

  private extractParameters(endpoint: ApiEndpoint, call: InterceptedCall): void {
    const parsed = new URL(call.url);

    for (const [key, value] of parsed.searchParams) {
      endpoint.parameters.push({
        name: key,
        in: "query",
        required: false,
        schema: { type: typeof value, example: value },
        example: value,
      });
    }

    const pathParams = parsed.pathname.match(/\/([^/]+)\//g) || [];
    for (const param of pathParams) {
      const clean = param.replace(/\//g, "");
      if (clean.match(/^[a-f0-9-]{36}$/i) || clean.match(/^\d+$/)) {
        endpoint.parameters.push({
          name: clean,
          in: "path",
          required: true,
          schema: { type: "string" },
        });
      }
    }

    for (const [key, value] of Object.entries(call.requestHeaders)) {
      if (key.toLowerCase().startsWith("x-") || key.toLowerCase() === "authorization") {
        endpoint.parameters.push({
          name: key,
          in: "header",
          required: false,
          schema: { type: typeof value },
          example: value,
        });
      }
    }
  }

  private addResponse(endpoint: ApiEndpoint, call: InterceptedCall): void {
    const existing = endpoint.responses.find((r) => r.statusCode === call.status);
    if (!existing) {
      endpoint.responses.push({
        statusCode: call.status,
        contentType: call.responseHeaders["content-type"],
        schema: this.inferSchema(call.responseBody),
        example: call.responseBody,
        headers: call.responseHeaders,
        description: call.statusText,
      });
    }
  }

  private mergeCallIntoEndpoint(endpoint: ApiEndpoint, call: InterceptedCall): void {
    if (call.requestBody && !endpoint.requestBody) {
      endpoint.requestBody = call.requestBody as Record<string, unknown>;
    }

    this.addResponse(endpoint, call);

    const parsed = new URL(call.url);
    for (const [key, value] of parsed.searchParams) {
      if (!endpoint.parameters.some((p) => p.name === key && p.in === "query")) {
        endpoint.parameters.push({
          name: key,
          in: "query",
          required: false,
          schema: { type: typeof value },
          example: value,
        });
      }
    }
  }

  private inferSchema(data: unknown): Record<string, unknown> | undefined {
    if (data === null || data === undefined) return undefined;
    if (typeof data !== "object") return { type: typeof data };

    if (Array.isArray(data)) {
      if (data.length === 0) return { type: "array", items: {} };
      return { type: "array", items: this.inferSchema(data[0]) };
    }

    const properties: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(data)) {
      properties[key] = this.inferSchema(value);
    }

    return { type: "object", properties };
  }

  private finalizeEndpoint(endpoint: ApiEndpoint): void {
    endpoint.parameters = this.deduplicateParameters(endpoint.parameters);
    endpoint.responses.sort((a, b) => a.statusCode - b.statusCode);

    if (endpoint.isGraphQL && endpoint.graphQLQuery) {
      endpoint.inferredTypeScriptInterface = inferTypeScriptInterface(
        `GraphQL_${endpoint.method}_${endpoint.url.split("/").pop()}`,
        endpoint.graphQLVariables || {},
        endpoint.responses[0]?.example
      );
      endpoint.mockFixture = inferMockFixture(endpoint.responses[0]?.example);
    } else if (endpoint.requestBody || endpoint.responses.length > 0) {
      const example = endpoint.responses[0]?.example || endpoint.requestBody;
      if (example) {
        endpoint.inferredTypeScriptInterface = inferTypeScriptInterface(
          `API_${endpoint.method}_${endpoint.url.split("/").pop()}`,
          endpoint.requestBody || {},
          example
        );
        endpoint.mockFixture = inferMockFixture(example);
      }
    }
  }

  private deduplicateParameters(params: ApiParameter[]): ApiParameter[] {
    const seen = new Set<string>();
    return params.filter((p) => {
      const key = `${p.in}:${p.name}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }
}

export function createNetworkInterceptor(options: NetworkInterceptorOptions): NetworkInterceptor {
  return new NetworkInterceptor(options);
}