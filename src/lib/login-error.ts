/** Only a rejected credential should be described as an invalid password. */
export function loginErrorMessage(status: number, body: { error?: unknown } = {}): string {
  if (status === 401) return "Invalid password";
  if (status === 429 || status === 503) {
    if (typeof body.error === "string" && body.error) return body.error;
    return status === 429
      ? "Too many attempts. Try again later."
      : "Login is temporarily unavailable. Try again in a few minutes.";
  }
  if (status === 403) return "Login request rejected. Refresh the page and try again.";
  return "Login is temporarily unavailable. Try again in a few minutes.";
}
