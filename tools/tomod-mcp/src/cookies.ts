/**
 * Minimal in-memory cookie jar for a single host.
 * The session cookie is never written to disk.
 */
export class CookieJar {
  private readonly cookies = new Map<string, string>();

  setFromCookieHeader(header: string): void {
    for (const part of header.split(";")) {
      const pair = part.trim();
      if (pair === "") continue;
      const index = pair.indexOf("=");
      if (index <= 0) continue;
      const name = pair.slice(0, index).trim();
      const value = pair.slice(index + 1).trim();
      if (name !== "") this.cookies.set(name, value);
    }
  }

  setFromResponse(response: Response): void {
    const withGetSetCookie = response.headers as Headers & { getSetCookie?: () => string[] };
    const setCookies =
      typeof withGetSetCookie.getSetCookie === "function"
        ? withGetSetCookie.getSetCookie()
        : (() => {
            const single = response.headers.get("set-cookie");
            return single ? [single] : [];
          })();

    for (const header of setCookies) this.setFromSetCookie(header);
  }

  private setFromSetCookie(header: string): void {
    const parts = header.split(";");
    const pair = parts[0]?.trim() ?? "";
    const index = pair.indexOf("=");
    if (index <= 0) return;

    const name = pair.slice(0, index).trim();
    const value = pair.slice(index + 1).trim();
    if (name === "") return;

    const expired = parts.slice(1).some((attribute) => {
      const attr = attribute.trim().toLowerCase();
      return attr === "max-age=0" || attr === "max-age=-1" || (attr.startsWith("expires=") && isPastDate(attr.slice("expires=".length)));
    });

    if (expired || value === "") {
      this.cookies.delete(name);
    } else {
      this.cookies.set(name, value);
    }
  }

  header(): string | undefined {
    if (this.cookies.size === 0) return undefined;
    return [...this.cookies.entries()].map(([name, value]) => `${name}=${value}`).join("; ");
  }

  clear(): void {
    this.cookies.clear();
  }

  get size(): number {
    return this.cookies.size;
  }
}

function isPastDate(value: string): boolean {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && timestamp <= Date.now();
}
