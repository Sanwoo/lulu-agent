import { contentText } from "@earendil-works/pi-ai";

export function extractResultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    try {
      return contentText(content as Parameters<typeof contentText>[0]).trim();
    } catch {
      // Fallback for non-standard content blocks.
    }
  }
  return "";
}

export function extractErrorCodeFromMessage(
  message?: string,
): string | number | undefined {
  if (!message) return undefined;
  // 只识别明确的方括号前缀、HTTP 状态或 code 字段，不从任意数字猜错误码。
  const bracketed = message.match(/^\[([A-Za-z0-9_.-]+)\]/);
  if (bracketed?.[1]) return bracketed[1];
  const httpStatus = message.match(/\b(400|401|402|403|404|408|409|413|422|429|500|502|503|504)\b/);
  if (httpStatus?.[1]) return Number(httpStatus[1]);
  const codeField = message.match(/\b(?:code|error_code)[:=\s]+["']?([A-Za-z0-9_.-]+)["']?/i);
  if (codeField?.[1]) return codeField[1];
  return undefined;
}

export function extractObjectCode(error: unknown): string | number | undefined {
  if (!error || typeof error !== "object") return undefined;
  const candidate = error as {
    code?: unknown;
    status?: unknown;
    statusCode?: unknown;
    $metadata?: { httpStatusCode?: unknown };
  };
  // provider SDK 的错误形状不一致，按 code -> status -> $metadata 的顺序保留首个可靠错误码。
  if (typeof candidate.code === "string" || typeof candidate.code === "number") {
    return candidate.code;
  }
  if (typeof candidate.status === "number") return candidate.status;
  if (typeof candidate.statusCode === "number") return candidate.statusCode;
  if (typeof candidate.$metadata?.httpStatusCode === "number") {
    return candidate.$metadata.httpStatusCode;
  }
  if (error instanceof Error) {
    return extractErrorCodeFromMessage(error.message);
  }
  return undefined;
}
