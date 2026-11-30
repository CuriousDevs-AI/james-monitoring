// The model providers a new company can start with (same list and wording as config.py), grouped the way setup shows them.
export interface ProviderOpt { id: string; label: string; note: string }

export const PROVIDERS: ProviderOpt[] = [
  { id: 'claude-code', label: 'Claude subscription', note: 'claude CLI, no API key' },
  { id: 'codex-cli', label: 'ChatGPT / Codex subscription', note: 'codex CLI, no API key' },
  { id: 'opencode', label: 'OpenCode', note: 'any model: GLM, Claude, GPT, Gemini, free models' },
  { id: 'ollama', label: 'Ollama', note: 'models on this machine (free, private)' },
  { id: 'openrouter', label: 'OpenRouter', note: 'many models, one API key' },
  { id: 'gemini', label: 'Gemini API', note: 'API key' },
  { id: 'groq', label: 'Groq API', note: 'limited Free plan available' },
  { id: 'mistral', label: 'Mistral API', note: 'limited Free mode available' },
  { id: 'bedrock', label: 'Amazon Bedrock', note: 'Bedrock API key' },
  { id: 'anthropic', label: 'Anthropic API', note: 'API key' },
  { id: 'openai', label: 'OpenAI API', note: 'API key' },
]

/** Runs on this machine — detected first. */
export const LOCAL = ['claude-code', 'codex-cli', 'opencode', 'ollama']
/** Pay-per-use or free-tier cloud APIs. */
export const CLOUD = ['openrouter', 'gemini', 'groq', 'mistral', 'bedrock', 'anthropic', 'openai']
/** UI-only choice: an OpenAI-compatible server you run (LM Studio, vLLM, a company gateway) → provider "openai" + base URL. */
export const PRIVATE = 'private'

export const NEEDS_BASE_URL = ['ollama', 'openrouter']
export const NEEDS_KEY = ['anthropic', 'openai', 'openrouter', 'gemini', 'groq', 'mistral', 'bedrock']

export const MODEL_PLACEHOLDER: Record<string, string> = {
  opencode: 'provider/model — e.g. opencode/big-pickle (free), zai/glm-4.6',
  ollama: 'e.g. llama3.1',
  openrouter: 'e.g. z-ai/glm-4.6',
  'claude-code': 'blank = default · e.g. sonnet',
  'codex-cli': 'blank = default · e.g. gpt-5-codex',
  [PRIVATE]: 'the model name your server expects',
}
