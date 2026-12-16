/**
 * Strict YAML subset for Pi's frontmatter parser (`utils/frontmatter.js`).
 *
 * Pi calls `parse()` on the block between the two `---` fences of SKILL.md and
 * prompt templates, then reads exactly four keys: `name`, `description`,
 * `disable-model-invocation` and `argument-hint`. The full `yaml` package costs
 * ~104 KB of the runtime bundle for a feature set (anchors, aliases, tags,
 * multi-document streams, custom schemas, `stringify`) that no caller in this
 * app reaches.
 *
 * Supported: a flat mapping of `key: value`, plus one level of nested mapping
 * (the Agent Skills `metadata:` field) and flow sequences of plain scalars.
 * Scalars may be plain, single-quoted, double-quoted or block (`|` / `>`).
 * Anything else throws, so Pi records a parse diagnostic for that file instead
 * of silently misreading it.
 */

export type YamlScalar = string | number | boolean | null;
/** A parsed frontmatter value: scalar, flat sequence, or a one-level nested map. */
export type YamlValue = YamlScalar | YamlScalar[] | Record<string, YamlScalar>;
export type YamlMapping = Record<string, YamlValue>;

const NUMBER_RE = /^[-+]?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][-+]?\d+)?$/;
const KEY_RE = /^[A-Za-z_][A-Za-z0-9_.-]*$/;

/** Thrown for constructs outside the supported subset; carries the 1-based line. */
export class YamlSubsetError extends Error {
  constructor(line: number, detail: string) {
    super(`yaml line ${line}: ${detail}`);
    this.name = "YamlSubsetError";
  }
}

function resolvePlain(text: string): YamlScalar {
  if (text === "" || text === "~" || text === "null" || text === "Null" || text === "NULL") {
    return null;
  }
  if (text === "true" || text === "True" || text === "TRUE") return true;
  if (text === "false" || text === "False" || text === "FALSE") return false;
  if (NUMBER_RE.test(text)) return Number(text);
  return text;
}

/** Strips an unquoted trailing `# comment` (a `#` that follows whitespace). */
function stripComment(text: string): string {
  for (let i = 1; i < text.length; i++) {
    if (text[i] === "#" && /\s/.test(text[i - 1]!)) return text.slice(0, i).trimEnd();
  }
  return text;
}

function parseDoubleQuoted(text: string, line: number): string {
  let out = "";
  for (let i = 1; i < text.length; i++) {
    const char = text[i]!;
    if (char === "\\") {
      const next = text[++i];
      if (next === undefined) throw new YamlSubsetError(line, "unterminated escape");
      switch (next) {
        case "n": out += "\n"; break;
        case "t": out += "\t"; break;
        case "r": out += "\r"; break;
        case "0": out += "\0"; break;
        case '"': out += '"'; break;
        case "\\": out += "\\"; break;
        case "u": {
          const hex = text.slice(i + 1, i + 5);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw new YamlSubsetError(line, "bad \\u escape");
          out += String.fromCharCode(parseInt(hex, 16));
          i += 4;
          break;
        }
        default:
          throw new YamlSubsetError(line, `unsupported escape \\${next}`);
      }
      continue;
    }
    if (char === '"') {
      if (stripComment(text.slice(i + 1)).trim() !== "") {
        throw new YamlSubsetError(line, "trailing content after quoted scalar");
      }
      return out;
    }
    out += char;
  }
  throw new YamlSubsetError(line, "unterminated double-quoted scalar");
}

function parseSingleQuoted(text: string, line: number): string {
  let out = "";
  for (let i = 1; i < text.length; i++) {
    const char = text[i]!;
    if (char === "'") {
      if (text[i + 1] === "'") {
        out += "'";
        i++;
        continue;
      }
      if (stripComment(text.slice(i + 1)).trim() !== "") {
        throw new YamlSubsetError(line, "trailing content after quoted scalar");
      }
      return out;
    }
    out += char;
  }
  throw new YamlSubsetError(line, "unterminated single-quoted scalar");
}

/** Splits `[a, 'b', "c"]` into raw item texts, respecting quotes. */
function splitFlowSequence(text: string, line: number): string[] {
  if (!text.endsWith("]")) throw new YamlSubsetError(line, "unterminated flow sequence");
  const inner = text.slice(1, -1);
  const items: string[] = [];
  let current = "";
  let quote: string | null = null;
  for (let i = 0; i < inner.length; i++) {
    const char = inner[i]!;
    if (quote) {
      current += char;
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      current += char;
      continue;
    }
    if (char === "[") throw new YamlSubsetError(line, "nested flow collections are not supported");
    if (char === ",") {
      items.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  if (quote) throw new YamlSubsetError(line, "unterminated quoted flow item");
  if (current.trim() !== "") items.push(current.trim());
  return items;
}

function parseFlowItem(text: string, line: number): YamlScalar {
  if (text.startsWith('"')) return parseDoubleQuoted(text, line);
  if (text.startsWith("'")) return parseSingleQuoted(text, line);
  if (text.startsWith("[") || text.startsWith("{")) {
    throw new YamlSubsetError(line, "nested flow collections are not supported");
  }
  return resolvePlain(stripComment(text));
}

interface BlockHeader {
  folded: boolean;
  chomp: "clip" | "strip" | "keep";
  indentHint?: number;
}

function parseBlockHeader(text: string, line: number): BlockHeader {
  const match = /^([|>])([-+]?)(\d?)([-+]?)$/.exec(text);
  if (!match) throw new YamlSubsetError(line, "unsupported block scalar header");
  const chompFlags = `${match[2]!}${match[4]!}`;
  if (chompFlags.length > 1) throw new YamlSubsetError(line, "conflicting block chomping");
  return {
    folded: match[1] === ">",
    chomp: chompFlags === "-" ? "strip" : chompFlags === "+" ? "keep" : "clip",
    ...(match[3] ? { indentHint: Number(match[3]) } : {}),
  };
}

/** YAML line folding: single newlines become spaces, blank lines become newlines. */
function foldLines(lines: readonly string[]): string {
  let out = "";
  let pendingBreaks = 0;
  for (const line of lines) {
    if (line === "") {
      pendingBreaks++;
      continue;
    }
    if (out !== "") out += pendingBreaks === 0 ? " " : "\n".repeat(pendingBreaks);
    out += line;
    pendingBreaks = 0;
  }
  return out;
}

const indentOf = (line: string): number => line.length - line.trimStart().length;

function isBlankOrComment(line: string): boolean {
  return line.trim() === "" || line.trimStart().startsWith("#");
}

/** Reads the indented block that follows `|` / `>` starting at `index`. */
function readBlockScalar(
  lines: readonly string[],
  index: number,
  header: BlockHeader,
): { value: string; next: number } {
  const body: string[] = [];
  let blockIndent = header.indentHint ?? null;
  while (index < lines.length) {
    const bodyLine = lines[index]!;
    if (bodyLine.trim() === "") {
      body.push("");
      index++;
      continue;
    }
    const indent = indentOf(bodyLine);
    if (indent === 0) break;
    blockIndent ??= indent;
    if (indent < blockIndent) break;
    body.push(bodyLine.slice(blockIndent));
    index++;
  }
  let trailing = 0;
  while (body.length > 0 && body[body.length - 1] === "") {
    body.pop();
    trailing++;
  }
  const content = header.folded ? foldLines(body) : body.join("\n");
  return {
    value:
      header.chomp === "strip"
        ? content
        : header.chomp === "keep"
          ? `${content}\n${"\n".repeat(trailing)}`
          : `${content}\n`,
    next: index,
  };
}

export function parse(source: string): YamlMapping {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const result: YamlMapping = {};
  let index = 0;

  while (index < lines.length) {
    const line = lines[index]!;
    const lineNo = index + 1;
    if (isBlankOrComment(line)) {
      index++;
      continue;
    }
    if (indentOf(line) > 0) {
      throw new YamlSubsetError(lineNo, "indented content without a parent key");
    }
    if (line.startsWith("- ") || line === "-" || line.startsWith("? ")) {
      throw new YamlSubsetError(lineNo, "block sequences are not supported");
    }
    const colon = line.indexOf(":");
    if (colon === -1) throw new YamlSubsetError(lineNo, "expected `key: value`");
    const key = line.slice(0, colon).trimEnd();
    if (!KEY_RE.test(key)) {
      throw new YamlSubsetError(lineNo, `unsupported key ${JSON.stringify(key)}`);
    }
    if (line[colon + 1] !== undefined && line[colon + 1] !== " ") {
      throw new YamlSubsetError(lineNo, "expected a space after `:`");
    }
    index++;

    let rest = line.slice(colon + 1).trim();

    if (rest.startsWith("|") || rest.startsWith(">")) {
      const header = parseBlockHeader(stripComment(rest), lineNo);
      const block = readBlockScalar(lines, index, header);
      result[key] = block.value;
      index = block.next;
      continue;
    }

    if (rest.startsWith("[")) {
      result[key] = splitFlowSequence(stripComment(rest), lineNo).map((item) =>
        parseFlowItem(item, lineNo),
      );
      continue;
    }

    if (rest === "") {
      // One level of nested mapping: `metadata:` followed by indented `k: v`.
      const nested: Record<string, YamlScalar> = {};
      let sawNested = false;
      while (index < lines.length) {
        const nextLine = lines[index]!;
        if (isBlankOrComment(nextLine)) {
          index++;
          continue;
        }
        if (indentOf(nextLine) === 0) break;
        const nestedColon = nextLine.indexOf(":");
        if (nestedColon === -1) {
          throw new YamlSubsetError(index + 1, "expected `key: value` in nested mapping");
        }
        const nestedKey = nextLine.slice(0, nestedColon).trim();
        if (!KEY_RE.test(nestedKey)) {
          throw new YamlSubsetError(index + 1, `unsupported nested key ${JSON.stringify(nestedKey)}`);
        }
        const nestedValueText = stripComment(nextLine.slice(nestedColon + 1).trim());
        if (nestedValueText.startsWith("[") || nestedValueText.startsWith("{") || nestedValueText === "") {
          throw new YamlSubsetError(index + 1, "nested mappings only support scalar values");
        }
        nested[nestedKey] = parseFlowItem(nestedValueText, index + 1);
        sawNested = true;
        index++;
      }
      if (!sawNested) {
        result[key] = null;
      } else {
        result[key] = nested;
      }
      continue;
    }

    if (rest.startsWith('"')) {
      result[key] = parseDoubleQuoted(rest, lineNo);
      continue;
    }
    if (rest.startsWith("'")) {
      result[key] = parseSingleQuoted(rest, lineNo);
      continue;
    }
    if (/^[&*!%@`{]/.test(rest)) {
      throw new YamlSubsetError(
        lineNo,
        "anchors, aliases, tags and flow mappings are not supported",
      );
    }

    rest = stripComment(rest);
    const continuation: string[] = rest === "" ? [] : [rest];
    while (index < lines.length) {
      const nextLine = lines[index]!;
      if (nextLine.trim() === "") {
        // A blank line ends a plain scalar unless another indented line follows.
        let lookahead = index + 1;
        while (lookahead < lines.length && lines[lookahead]!.trim() === "") lookahead++;
        if (lookahead >= lines.length || indentOf(lines[lookahead]!) === 0) break;
        continuation.push("");
        index = lookahead;
        continue;
      }
      if (indentOf(nextLine) === 0) break;
      continuation.push(stripComment(nextLine.trim()));
      index++;
    }
    result[key] = resolvePlain(foldLines(continuation));
  }

  return result;
}
