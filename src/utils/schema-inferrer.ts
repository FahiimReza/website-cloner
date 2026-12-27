import { ApiEndpoint, ApiResponse } from "../types/site-spec.js";

export function inferTypeScriptInterface(
  name: string,
  requestBody: Record<string, unknown> | undefined,
  responseExample: unknown
): string {
  const interfaces: string[] = [];

  if (requestBody && Object.keys(requestBody).length > 0) {
    interfaces.push(generateInterface(`${name}Request`, requestBody));
  }

  if (responseExample !== undefined && responseExample !== null) {
    interfaces.push(generateInterface(`${name}Response`, responseExample));
  }

  return interfaces.join("\n\n");
}

function generateInterface(name: string, example: unknown, seen: Set<string> = new Set()): string {
  if (seen.has(name)) return "";
  seen.add(name);

  const lines: string[] = [`export interface ${name} {`];

  if (example === null) {
    lines.push(`  // null`);
    lines.push("}");
    return lines.join("\n");
  }

  if (Array.isArray(example)) {
    if (example.length === 0) {
      lines.push(`  // unknown[]`);
    } else {
      const itemType = inferType(example[0], `${name}Item`, seen);
      lines.push(`  items: ${itemType}[];`);
    }
    lines.push("}");
    return lines.join("\n");
  }

  if (typeof example === "object") {
    const obj = example as Record<string, unknown>;
    for (const [key, value] of Object.entries(obj)) {
      const tsKey = key.replace(/[^a-zA-Z0-9_$]/g, "_");
      const type = inferType(value, `${name}${capitalize(tsKey)}`, seen);
      const optional = value === undefined || value === null ? "?" : "";
      lines.push(`  ${tsKey}${optional}: ${type};`);
    }
    lines.push("}");
    return lines.join("\n");
  }

  lines.push(`  // ${typeof example}`);
  lines.push("}");
  return lines.join("\n");
}

function inferType(value: unknown, typeName: string, seen: Set<string>): string {
  if (value === null) return "null";
  if (value === undefined) return "undefined";

  const type = typeof value;

  switch (type) {
    case "string":
      const strValue = value as string;
      if (isDateString(strValue)) return "Date";
      if (isUrlString(strValue)) return "string";
      if (isUuidString(strValue)) return "string";
      return "string";
    case "number":
      return "number";
    case "boolean":
      return "boolean";
    case "object":
      if (Array.isArray(value)) {
        if (value.length === 0) return "unknown[]";
        const itemType = inferType(value[0], `${typeName}Item`, seen);
        return `${itemType}[]`;
      }
      return typeName;
    default:
      return "unknown";
  }
}

function isDateString(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(value);
}

function isUrlString(value: string): boolean {
  try {
    new URL(value);
    return true;
  } catch {
    return false;
  }
}

function isUuidString(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

function capitalize(str: string): string {
  return str.charAt(0).toUpperCase() + str.slice(1);
}

export function inferMockFixture(example: unknown): unknown {
  if (example === null || example === undefined) return null;

  if (Array.isArray(example)) {
    if (example.length === 0) return [];
    return [inferMockFixture(example[0])];
  }

  if (typeof example === "object") {
    const obj = example as Record<string, unknown>;
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(obj)) {
      result[key] = inferMockFixture(value);
    }
    return result;
  }

  switch (typeof example) {
    case "string":
      if (isDateString(example)) return new Date().toISOString();
      if (isUrlString(example)) return "https://example.com";
      if (isUuidString(example)) return "00000000-0000-0000-0000-000000000000";
      if (example.length > 100) return "Lorem ipsum dolor sit amet...";
      return example;
    case "number":
      return 0;
    case "boolean":
      return false;
    default:
      return null;
  }
}

export function generateApiRouteHandler(endpoint: ApiEndpoint): string {
  const method = endpoint.method.toLowerCase();
  const path = new URL(endpoint.url).pathname;
  const params = endpoint.parameters.filter((p) => p.in === "path").map((p) => p.name);

  let handler = `export async function ${method}${capitalize(path.replace(/[^a-zA-Z0-9]/g, ""))}Request(`;

  const paramNames = params.map((p) => `${p}: string`).join(", ");
  handler += `${paramNames}) {\n`;

  if (endpoint.requestBody) {
    handler += `  const body = ${JSON.stringify(endpoint.requestBody, null, 2)};\n`;
  }

  const successResponse = endpoint.responses.find((r) => r.statusCode >= 200 && r.statusCode < 300);
  if (successResponse?.example) {
    handler += `  return Response.json(${JSON.stringify(successResponse.example, null, 2)});\n`;
  } else {
    handler += `  return Response.json({});\n`;
  }

  handler += "}\n";

  return handler;
}

export function generateMockServerCode(endpoints: ApiEndpoint[]): string {
  const lines: string[] = [
    "// Auto-generated mock API server",
    "import { http, HttpResponse } from 'msw';",
    "",
    "export const handlers = [",
  ];

  for (const endpoint of endpoints) {
    const path = new URL(endpoint.url).pathname;
    const method = endpoint.method.toLowerCase();
    const successResponse = endpoint.responses.find((r) => r.statusCode >= 200 && r.statusCode < 300);

    lines.push(`  http.${method}('${path}', async ({ request, params }) => {`);

    if (endpoint.requestBody) {
      lines.push(`    const body = await request.json();`);
    }

    if (successResponse?.example) {
      lines.push(`    return HttpResponse.json(${JSON.stringify(successResponse.example, null, 4).replace(/\n/g, "\n    ")});`);
    } else {
      lines.push(`    return HttpResponse.json({});`);
    }

    lines.push("  }),");
    lines.push("");
  }

  lines.push("];");

  return lines.join("\n");
}

export function generateOpenApiSpec(endpoints: ApiEndpoint[]): string {
  const spec: any = {
    openapi: "3.0.0",
    info: {
      title: "Cloned Site API",
      version: "1.0.0",
      description: "Auto-generated API specification from cloned website",
    },
    paths: {},
    components: {
      schemas: {},
    },
  };

  for (const endpoint of endpoints) {
    const path = new URL(endpoint.url).pathname;
    const method = endpoint.method.toLowerCase();

    if (!spec.paths[path]) spec.paths[path] = {};

    const operation: any = {
      summary: `${method.toUpperCase()} ${path}`,
      responses: {},
    };

    for (const response of endpoint.responses) {
      operation.responses[String(response.statusCode)] = {
        description: response.description || `HTTP ${response.statusCode}`,
        content: {
          [response.contentType || "application/json"]: {
            schema: response.schema || { type: "object" },
            example: response.example,
          },
        },
      };
    }

    if (endpoint.parameters.length > 0) {
      operation.parameters = endpoint.parameters.map((p) => ({
        name: p.name,
        in: p.in,
        required: p.required,
        schema: p.schema || { type: "string" },
        example: p.example,
      }));
    }

    if (endpoint.requestBody) {
      operation.requestBody = {
        content: {
          "application/json": {
            schema: { type: "object", properties: endpoint.requestBody },
            example: endpoint.requestBody,
          },
        },
      };
    }

    spec.paths[path][method] = operation;
  }

  return JSON.stringify(spec, null, 2);
}