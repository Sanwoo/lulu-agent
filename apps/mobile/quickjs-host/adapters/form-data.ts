/**
 * Minimal `FormData` for the QuickJS host.
 *
 * The host provides Blob, File and ReadableStream but not FormData. Every
 * consumer here (the OpenAI SDK's multipart uploads and this adapter's own
 * encodeBody) only needs the standard field list plus `formDataToBlob`, so the
 * whole surface is a flat entry array instead of the browser's tree walk.
 */

export type FormDataEntryValue = string | File;

function normalizeValue(name: string, value: unknown, filename?: string): [string, FormDataEntryValue] {
  const isBlob = value instanceof Blob;
  if (isBlob) {
    const blob = value as Blob & { name?: string };
    const fileName = filename !== undefined ? String(filename) : blob instanceof File ? blob.name : "blob";
    if (blob instanceof File && blob.name === fileName) return [name, blob];
    return [name, new File([blob], fileName, { type: blob.type })];
  }
  return [name, String(value)];
}

export class FormData {
  #entries: Array<[string, FormDataEntryValue]> = [];

  constructor(form?: unknown) {
    if (form !== undefined) {
      throw new TypeError("Failed to construct 'FormData': parameter 1 is not of type 'HTMLFormElement'.");
    }
  }

  append(name: string, value: unknown, filename?: string): void {
    this.#entries.push(normalizeValue(String(name), value, filename));
  }

  set(name: string, value: unknown, filename?: string): void {
    const key = String(name);
    const entry = normalizeValue(key, value, filename);
    const index = this.#entries.findIndex(([existing]) => existing === key);
    if (index === -1) {
      this.#entries.push(entry);
      return;
    }
    this.#entries[index] = entry;
    this.#entries = this.#entries.filter(([existing], i) => existing !== key || i === index);
  }

  get(name: string): FormDataEntryValue | null {
    const key = String(name);
    for (const [existing, value] of this.#entries) {
      if (existing === key) return value;
    }
    return null;
  }

  getAll(name: string): FormDataEntryValue[] {
    const key = String(name);
    return this.#entries.filter(([existing]) => existing === key).map(([, value]) => value);
  }

  has(name: string): boolean {
    const key = String(name);
    return this.#entries.some(([existing]) => existing === key);
  }

  delete(name: string): void {
    const key = String(name);
    this.#entries = this.#entries.filter(([existing]) => existing !== key);
  }

  *entries(): IterableIterator<[string, FormDataEntryValue]> {
    yield* this.#entries;
  }

  *keys(): IterableIterator<string> {
    for (const [name] of this.#entries) yield name;
  }

  *values(): IterableIterator<FormDataEntryValue> {
    for (const [, value] of this.#entries) yield value;
  }

  forEach(
    visitor: (value: FormDataEntryValue, key: string, parent: FormData) => void,
    thisArg?: unknown,
  ): void {
    for (const [name, value] of this.#entries) visitor.call(thisArg, value, name, this);
  }

  [Symbol.iterator](): IterableIterator<[string, FormDataEntryValue]> {
    return this.entries();
  }

  get [Symbol.toStringTag](): string {
    return "FormData";
  }
}

function escapeField(value: string, escapeNewlines = false): string {
  const text = escapeNewlines ? value : value.replace(/\r?\n|\r/g, "\r\n");
  return text.replace(/\n/g, "%0A").replace(/\r/g, "%0D").replace(/"/g, "%22");
}

/** Serializes a FormData into a `multipart/form-data` Blob with a random boundary. */
export function formDataToBlob(form: FormData, BlobCtor: typeof Blob = Blob): Blob {
  // Blob.type 会被规范化成小写，boundary 必须只含小写字母与数字，否则头部与正文对不上。
  const boundary = `----luluformboundary${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
  const parts: BlobPart[] = [];
  form.forEach((value, name) => {
    const prefix = `--${boundary}\r\nContent-Disposition: form-data; name="`;
    if (typeof value === "string") {
      parts.push(`${prefix}${escapeField(name)}"\r\n\r\n${value.replace(/\r(?!\n)|(?<!\r)\n/g, "\r\n")}\r\n`);
      return;
    }
    parts.push(
      `${prefix}${escapeField(name)}"; filename="${escapeField(value.name, true)}"\r\nContent-Type: ${value.type || "application/octet-stream"}\r\n\r\n`,
      value,
      "\r\n",
    );
  });
  parts.push(`--${boundary}--`);
  return new BlobCtor(parts, { type: `multipart/form-data; boundary=${boundary}` });
}
