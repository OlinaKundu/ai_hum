/**
 * Shared helpers for LLM provider adapters.
 */

export async function readErrorDetail(res) {
  try {
    const data = await res.json();
    return data?.error?.message || data?.error || data?.message || "";
  } catch {
    try {
      return (await res.text()).slice(0, 300);
    } catch {
      return "";
    }
  }
}

export function getTemperature(defaultTemp = 0.65) {
  const raw = process.env.TEMPERATURE;
  if (raw === undefined || raw === "") return defaultTemp;
  const parsed = Number(raw);
  if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 2) return parsed;
  return defaultTemp;
}

export function makeProviderError(message, status = 502, code = "PROVIDER_ERROR") {
  return Object.assign(new Error(message), { status, code });
}
