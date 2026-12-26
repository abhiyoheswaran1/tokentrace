export type InferredProvider = {
  id: string;
  name: string;
};

const knownProviders = [
  { id: "openai", name: "OpenAI" },
  { id: "anthropic", name: "Anthropic" },
  { id: "google", name: "Google" },
  { id: "xai", name: "xAI" },
  { id: "deepseek", name: "DeepSeek" },
  { id: "mistral", name: "Mistral AI" },
  { id: "cohere", name: "Cohere" }
] as const satisfies readonly InferredProvider[];

const routingPrefixes = /^(?:openrouter|bedrock|vertex_ai|vertex|azure|litellm)\//;

function unwrapModelName(model: string) {
  let current = model;
  while (routingPrefixes.test(current)) {
    current = current.replace(routingPrefixes, "");
  }
  return current;
}

function matchProvider(candidate: string): InferredProvider | null {
  if (/^(?:openai\/|gpt(?:[-0-9]|$)|o[0-9](?:-|$)|codex(?:-|$)|chatgpt(?:-|$))/.test(candidate)) {
    return knownProviders[0];
  }
  if (/^(?:anthropic\/|claude\b|anthropic\b)/.test(candidate)) return knownProviders[1];
  if (/^(?:google\/|gemini\b|learnlm\b)/.test(candidate)) return knownProviders[2];
  if (/^(?:xai\/|grok\b|xai\b)/.test(candidate)) return knownProviders[3];
  if (/^(?:deepseek\/|deepseek\b)/.test(candidate)) return knownProviders[4];
  if (/^(?:mistral\/|mistral\b|ministral\b|magistral\b|codestral\b|devstral\b|pixtral\b|voxtral\b)/.test(candidate)) {
    return knownProviders[5];
  }
  if (/^(?:cohere\/|command\b|aya\b|cohere\b)/.test(candidate)) return knownProviders[6];
  return null;
}

export function inferProviderFromModel(modelName: string | null | undefined): InferredProvider | null {
  const model = modelName?.trim().toLowerCase();
  if (!model) return null;

  const unwrapped = unwrapModelName(model);
  const directMatch = matchProvider(unwrapped);
  if (directMatch) return directMatch;

  const segments = unwrapped.split("/").filter(Boolean);
  const lastSegment = segments.at(-1);
  if (segments.length > 1 && lastSegment) {
    return matchProvider(lastSegment);
  }

  return null;
}
