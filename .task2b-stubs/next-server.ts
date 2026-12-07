// Memory-light stub for scoped typecheck only (mirrors real signatures).
export class NextResponse extends Response {
  static json(body?: unknown, init?: ResponseInit): NextResponse { return undefined as unknown as NextResponse; }
}
export class NextRequest extends Request {
  headers: Headers;
  url: string;
  constructor(input: RequestInfo | URL, init?: RequestInit) { super(input as any, init); this.headers = new Headers(); this.url = ''; }
}
export type NextFetchRequestConfig = unknown;
