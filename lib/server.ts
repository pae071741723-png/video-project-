import { timingSafeEqual } from "node:crypto";

export function isAuthorized(request: Request): boolean {
  const expected = process.env.APP_ACCESS_PASSWORD;
  const supplied = request.headers.get("x-app-password") ?? "";
  if (!expected || !supplied) return false;

  const expectedBytes = Buffer.from(expected);
  const suppliedBytes = Buffer.from(supplied);
  return expectedBytes.length === suppliedBytes.length
    && timingSafeEqual(expectedBytes, suppliedBytes);
}

export function missingEnvironment(...names: string[]): string[] {
  return names.filter((name) => !process.env[name]?.trim());
}

export function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

export function providerFailure(provider: string, status: number): Response {
  return Response.json(
    { error: `${provider} rejected the request (HTTP ${status}). Check its credentials, access, and usage limits.` },
    { status: 502 },
  );
}
