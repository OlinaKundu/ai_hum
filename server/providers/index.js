import * as groq from "./groq.js";

const PROVIDERS = { groq };

export function getProviderName() {
  return "groq";
}

export function getProvider() {
  return { name: "groq", ...groq };
}

export async function checkProviderReadiness() {
  return await groq.checkReadiness();
}

export function listProviders() {
  return Object.keys(PROVIDERS);
}
