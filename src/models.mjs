import { ChatCompletionsCompatibleProvider } from "@future-agi/omega-core";

export const DEFAULT_NIM_BASE_URL = "https://integrate.api.nvidia.com/v1";
export const DEFAULT_NIM_MODEL = "nvidia/nemotron-3.5-super-vl-120b-a12b";

export function collectNimKeys(env = process.env) {
  const candidates = [
    env.NVIDIA_API_KEY,
    env.NVIDIA_API_KEY_2,
    env.NVIDIA_API_KEY_3,
  ];
  const unique = new Set();
  for (const key of candidates) {
    if (key && key.trim().length > 0) {
      unique.add(key.trim());
    }
  }
  return Array.from(unique);
}

export function createNimProvider({ apiKey, model = DEFAULT_NIM_MODEL, baseUrl = DEFAULT_NIM_BASE_URL, id } = {}) {
  if (!apiKey || apiKey.trim().length === 0) {
    throw new Error("Missing NVIDIA API key: provide apiKey or set NVIDIA_API_KEY in environment");
  }
  return new ChatCompletionsCompatibleProvider({
    id: id ?? `nvidia:${model}`,
    baseUrl,
    model,
    apiKey: apiKey.trim(),
  });
}

export function selectKeyForRole(keys, roleIndex = 0) {
  if (!keys || keys.length === 0) {
    return null;
  }
  return keys[roleIndex % keys.length];
}