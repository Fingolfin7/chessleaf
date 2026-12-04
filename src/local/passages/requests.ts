import type { Route } from "../router";
import { isObject } from "./lineTree";

type Location = (number | string)[];
type Issue = { type: string; loc: Location; msg: string; input: unknown; ctx?: Record<string, unknown> };

class RequestValidation extends Error {
  constructor(public readonly issues: Issue[]) { super("Invalid request"); }
}

export function validatedRoutes(routes: Route[]): Route[] {
  return routes.map(([method, pattern, handle]) => [method, pattern, async (context) => {
    try {
      return await handle(context);
    } catch (error) {
      if (!(error instanceof RequestValidation)) throw error;
      return Response.json({ detail: error.issues }, { status: 422 });
    }
  }]);
}

export function randomToken(size = 24): string {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(size))))
    .replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

const integer = (value: unknown) =>
  typeof value === "number" || typeof value === "boolean" ||
  (typeof value === "string" && /^[+-]?\d+(?:\.0+)?$/.test(value.trim())) ? Number(value) : NaN;

export function queryInteger(key: string, value: string): number {
  const number = integer(value);
  if (!Number.isInteger(number)) throw new RequestValidation([{
    type: "int_parsing", loc: ["query", key],
    msg: "Input should be a valid integer, unable to parse string as an integer", input: value,
  }]);
  return number;
}

export async function readBody(request: Request) {
  const raw = await request.text();
  if (!raw) throw new RequestValidation([{ type: "missing", loc: ["body"], msg: "Field required", input: null }]);
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    // Malformed settings bodies can contain credentials. Never reflect their text.
    throw new RequestValidation([{
      type: "json_invalid", loc: ["body", 0], msg: "JSON decode error", input: "", ctx: { error: "Malformed JSON" },
    }]);
  }
  if (!isObject(value)) throw new RequestValidation([{
    type: "model_attributes_type", loc: ["body"], msg: "Input should be a valid dictionary or object to extract fields from",
    input: request.url.endsWith("/api/ai/settings") ? null : value,
  }]);
  return new Body(value);
}

class Body {
  private issues: Issue[] = [];

  constructor(private fields: Record<string, unknown>) {}

  private add(loc: Location, type: string, msg: string, input: unknown, ctx?: Issue["ctx"]) {
    this.issues.push({ type, loc: ["body", ...loc], msg, input, ...(ctx ? { ctx } : {}) });
  }

  private field(key: string, fallback?: unknown): unknown {
    if (Object.hasOwn(this.fields, key)) return this.fields[key];
    if (fallback !== undefined) return fallback;
    const { apiKey: _, ...input } = this.fields;
    this.add([key], "missing", "Field required", input);
    return undefined;
  }

  string(key: string, options: { min?: number; max?: number; pattern?: RegExp; fallback?: string } = {}): string {
    return this.checkString(key, this.field(key, options.fallback), options);
  }

  optionalString(key: string, options: { min?: number; max?: number; pattern?: RegExp } = {}): string | null {
    const value = this.field(key, null);
    return value === null ? null : this.checkString(key, value, options);
  }

  private checkString(key: string, value: unknown, { min = 0, max = Infinity, pattern }: { min?: number; max?: number; pattern?: RegExp }): string {
    const input = key === "apiKey" ? null : value;
    if (value === undefined) return "";
    if (typeof value !== "string") {
      this.add([key], "string_type", "Input should be a valid string", input);
      return "";
    }
    const length = [...value].length;
    if (length < min) this.add([key], "string_too_short", "String should have at least " + min + " character" + (min === 1 ? "" : "s"), input, { min_length: min });
    else if (length > max) this.add([key], "string_too_long", "String should have at most " + max + " characters", input, { max_length: max });
    else if (pattern && !pattern.test(value)) this.add([key], "string_pattern_mismatch", "String should match pattern '" + pattern.source + "'", input, { pattern: pattern.source });
    return value;
  }

  choice<T extends string>(key: string, choices: readonly [T, T, T], fallback?: T): T {
    const value = this.field(key, fallback);
    if (value !== undefined && !choices.includes(value as T)) {
      const expected = "'" + choices[0] + "', '" + choices[1] + "' or '" + choices[2] + "'";
      this.add([key], "literal_error", "Input should be " + expected, value, { expected });
    }
    return value as T;
  }

  page(key: string): number {
    const value = this.field(key);
    const page = integer(value);
    if (typeof value === "number" && !Number.isInteger(value)) {
      this.add([key], "int_from_float", "Input should be a valid integer, got a number with a fractional part", value);
    } else if (typeof value === "string" && !Number.isInteger(page)) {
      this.add([key], "int_parsing", "Input should be a valid integer, unable to parse string as an integer", value);
    } else if (value !== undefined && !Number.isInteger(page)) {
      this.add([key], "int_type", "Input should be a valid integer", value);
    } else if (page < 0) {
      this.add([key], "greater_than_equal", "Input should be greater than or equal to 0", value, { ge: 0 });
    } else if (page > 10000) {
      this.add([key], "less_than_equal", "Input should be less than or equal to 10000", value, { le: 10000 });
    }
    return page;
  }

  rects(): number[][] {
    const value = this.field("rects", []);
    if (!Array.isArray(value)) {
      this.add(["rects"], "list_type", "Input should be a valid list", value);
      return [];
    }
    if (value.length > 8) {
      this.add(["rects"], "too_long", "List should have at most 8 items after validation, not " + value.length, value,
        { field_type: "List", max_length: 8, actual_length: value.length });
      return [];
    }
    return value.map((rect: unknown, i) => {
      if (!Array.isArray(rect)) {
        this.add(["rects", i], "list_type", "Input should be a valid list", rect);
        return [];
      }
      return rect.map((entry: unknown, j) => {
        if (typeof entry === "boolean" || typeof entry === "number") return Number(entry);
        if (typeof entry !== "string") {
          this.add(["rects", i, j], "float_type", "Input should be a valid number", entry);
        } else {
          const number = entry.trim();
          if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(number)) return Number(number);
          if (/^[+-]?(?:nan|inf(?:inity)?)$/i.test(number)) return NaN; // crop validation handles nonfinite values
          this.add(["rects", i, j], "float_parsing", "Input should be a valid number, unable to parse string as a number", entry);
        }
        return NaN;
      });
    });
  }

  boolean(key: string, fallback: boolean): boolean {
    const value = this.field(key, fallback);
    const normalized = typeof value === "string" ? value.toLowerCase() : value;
    if (typeof value === "boolean") return value;
    if ([1, "1", "on", "t", "true", "y", "yes"].includes(normalized as string | number)) return true;
    if ([0, "0", "off", "f", "false", "n", "no"].includes(normalized as string | number)) return false;
    if (typeof value === "string" || typeof value === "number") {
      this.add([key], "bool_parsing", "Input should be a valid boolean, unable to interpret input", value);
    } else this.add([key], "bool_type", "Input should be a valid boolean", value);
    return false;
  }

  check() {
    if (this.issues.length) throw new RequestValidation(this.issues);
  }
}
