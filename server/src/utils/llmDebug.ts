const DEBUG_FLAG = (process.env.OLLAMA_DEBUG ?? "false")
  .trim()
  .toLowerCase();

const DEBUG_ENABLED = DEBUG_FLAG === "1" || DEBUG_FLAG === "true";

const MAX_LENGTH = Number(process.env.OLLAMA_DEBUG_MAX_CHARS ?? 1200);

function truncate(value: string): string {
  if (!Number.isFinite(MAX_LENGTH) || MAX_LENGTH <= 0) {
    return value;
  }

  if (value.length <= MAX_LENGTH) {
    return value;
  }

  return `${value.slice(0, MAX_LENGTH)}… (truncated)`;
}

export function logLlmTranscript(
  stage: string,
  prompt: string,
  output: string
): void {
  if (!DEBUG_ENABLED) {
    return;
  }

  console.log(`\n[LLM][${stage}] Prompt:\n${truncate(prompt)}\n`);
  console.log(`[LLM][${stage}] Output:\n${truncate(output)}\n`);
}

export function isLlmDebugEnabled(): boolean {
  return DEBUG_ENABLED;
}
